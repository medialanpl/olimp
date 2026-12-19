import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { AGENT_SPECS } from "../agents.ts";
import type { Config } from "../config.ts";
import { ghJson, METHODS, type MergeMethod } from "../github.ts";
import { HttpError, readJson, requireAdmin, text } from "../http.ts";
import {
    MANAGER_CADENCE_DEFAULT,
    MANAGER_CADENCE_MAX,
    MANAGER_CADENCE_MIN,
    MANAGER_CHARACTER,
    MANAGER_GOAL_MAX,
    MANAGER_INSTRUCTIONS_MAX,
    MANAGER_MESSAGE_MAX,
    MANAGER_MESSAGES_MAX,
    MANAGER_MESSAGES_PAGE,
    MANAGER_OPTION_MAX,
    MANAGER_OPTION_NOTE_MAX,
    MANAGER_OPTIONS_MAX,
    MANAGER_OPTIONS_MIN,
    MANAGER_PROJECTS_MAX,
    MANAGER_QUESTION_MAX,
    MANAGER_REASON_MAX,
    MANAGER_TURN_TASKS_MAX,
    NAME_MAX,
} from "../limits.ts";
import {
    accessOf,
    answerQuestion,
    automationRepo,
    automationVersion,
    countTurnTask,
    DEFAULT_CHARACTER,
    type Decision,
    decideCard,
    forgetManager,
    MANAGER_AGENTS,
    managerTokenHash,
    newManagerToken,
    ownerMerges,
    removeManagerFiles,
    stopManager,
    turnRunning,
    WAKING_ROLES,
    wakeManager,
    writeManagerFiles,
} from "../managers.ts";
import { projectNow } from "../now.ts";
import { refKey } from "../refs.ts";
import type {
    Manager,
    ManagerAccess,
    ManagerInput,
    ManagerProject,
    Store,
    Task,
    User,
} from "../store.ts";
import { userHome } from "../users.ts";
import { githubRoute } from "./github.ts";
import { type Answer, agentOf, effortOf, modelOf, oneLineText } from "./shared.ts";
import { tasksRoute } from "./tasks.ts";

const ID = "([0-9a-f]{12})";
const MANAGER_PATH = new RegExp(
    `^/api/managers/${ID}(?:/(messages|stop|check|cards/${ID}/(approve|reject|dismiss)|questions/${ID}/answer))?$`,
);

// ---- Input ----

function projectsOf(value: unknown): ManagerProject[] {
    if (!Array.isArray(value) || value.length > MANAGER_PROJECTS_MAX)
        throw new HttpError(400, "manager.invalidProjects", { max: MANAGER_PROJECTS_MAX });
    const seen = new Set<string>();
    return value.map((entry) => {
        const { repo, access } = (entry ?? {}) as Record<string, unknown>;
        if (
            typeof repo !== "string" ||
            seen.has(repo) ||
            (access !== undefined && access !== "write" && access !== "read")
        )
            throw new HttpError(400, "manager.invalidProjects", { max: MANAGER_PROJECTS_MAX });
        seen.add(repo);
        return { repo, access: (access ?? "read") as ManagerAccess };
    });
}

function cadenceOf(value: unknown): number {
    if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < MANAGER_CADENCE_MIN ||
        value > MANAGER_CADENCE_MAX
    )
        throw new HttpError(400, "manager.invalidCadence", {
            min: MANAGER_CADENCE_MIN,
            max: MANAGER_CADENCE_MAX,
        });
    return value;
}

function characterOf(value: unknown): string {
    if (typeof value !== "string" || !MANAGER_CHARACTER.test(value))
        throw new HttpError(400, "manager.invalidCharacter");
    return value;
}

// A whole manager from a body, over `current` for a change: what the body leaves out stays.
async function managerInput(
    store: Store,
    cfg: Config,
    home: string,
    body: Record<string, unknown>,
    current?: Manager,
): Promise<ManagerInput> {
    const has = (key: string) => body[key] !== undefined;
    const projects = has("projects") ? projectsOf(body.projects) : (current?.projects ?? []);
    for (const { repo } of has("projects") ? projects : [])
        if (!(await store.repo(repo))) throw new HttpError(400, "repo.notRegistered", { repo });
    const agent = has("agent") ? agentOf(body.agent) : (current?.agent ?? "claude");
    if (!MANAGER_AGENTS.includes(agent))
        throw new HttpError(400, "manager.agentUnsupported", {
            agent: AGENT_SPECS[agent].label,
            agents: MANAGER_AGENTS.join(", "),
        });
    const model = has("model") ? modelOf(body.model) : (current?.model ?? null);
    // A new agent or model drops a level it may not take, as a continuation does.
    const effort = has("effort")
        ? await effortOf(store, cfg, home, body.effort, agent, model)
        : current && current.agent === agent && current.model === model
          ? current.effort
          : null;
    return {
        name: has("name")
            ? oneLineText(body.name, "name", NAME_MAX)
            : (current?.name ?? oneLineText(body.name, "name", NAME_MAX)),
        character: has("character")
            ? characterOf(body.character)
            : (current?.character ?? DEFAULT_CHARACTER),
        goal: has("goal")
            ? text(body.goal, "goal", MANAGER_GOAL_MAX, false)
            : (current?.goal ?? ""),
        instructions: has("instructions")
            ? text(body.instructions, "instructions", MANAGER_INSTRUCTIONS_MAX, false)
            : (current?.instructions ?? ""),
        projects,
        cadence: has("cadence")
            ? cadenceOf(body.cadence)
            : (current?.cadence ?? MANAGER_CADENCE_DEFAULT),
        agent,
        model,
        effort,
    };
}

// ---- Views ----

// What the manager and OLIMP write to the person, not the person's own messages and answers, nor
// the `event`s OLIMP writes to the manager.
const TOLD_ROLES = ["manager", "notice"];

// A manager as people see it: what waits in its chat and the latest it told the person (the
// panel's time and unread mark), never its token.
async function managerView(store: Store, manager: Manager) {
    const latest = await store.latestManagerMessage(manager.id, TOLD_ROLES);
    return {
        ...manager,
        queued: await store.queuedManagerMessages(manager.id, WAKING_ROLES),
        pendingCards: (await store.managerCards(manager.id, ["pending"])).length,
        openQuestions: (await store.managerQuestions(manager.id, true)).length,
        latest: latest
            ? {
                  seq: latest.seq,
                  role: latest.role,
                  notice: latest.notice,
                  createdAt: latest.createdAt,
              }
            : null,
    };
}

export type ManagerView = Awaited<ReturnType<typeof managerView>>;
export type ManagerDetail = ManagerView & { tasks: Awaited<ReturnType<typeof trackedTasks>> };

// The tasks it started or follows, each as it is now; a deleted task is left out.
async function trackedTasks(store: Store, manager: Manager) {
    const tasks = [];
    for (const tracked of await store.managerTasks(manager.id)) {
        const task = await store.task(tracked.task);
        if (task)
            tasks.push({
                ...tracked,
                repo: task.repo,
                title: task.title,
                status: task.status,
                prUrl: task.prUrl,
                pr: task.refs.pr,
                updatedAt: task.updatedAt,
            });
    }
    return tasks;
}

const ownerKey = (actor: User | null) => actor?.id ?? null;

// Whether the caller sees a manager: its own, and for an admin one made before accounts, which
// rests until an admin deletes it (it has no one whose login it could run on).
const sees = (manager: Manager, actor: User | null) =>
    !actor || manager.author === actor.id || (manager.author === null && actor.role === "admin");

// The caller's own manager: another account's is not found.
async function ownManager(store: Store, id: string, actor: User | null): Promise<Manager> {
    const manager = await store.manager(id);
    if (!manager || !sees(manager, actor))
        throw new HttpError(404, "manager.notFound", { manager: id });
    return manager;
}

// ---- People's routes ----

// Managers of the calling account (every one without accounts), their chat, cards and questions.
export async function managersRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    url: URL,
    actor: User | null,
): Promise<Answer | undefined> {
    const path = url.pathname;
    const method = req.method;
    const home = actor ? userHome(cfg, actor.id) : cfg.installationHome;
    if (path === "/api/managers") {
        if (method === "GET") {
            const managers = (await store.managers()).filter((m) => sees(m, actor));
            return [200, await Promise.all(managers.map((m) => managerView(store, m)))];
        }
        if (method === "POST") {
            const input = await managerInput(store, cfg, home, await readJson(req));
            const token = newManagerToken();
            const manager = await store.createManager(
                input,
                ownerKey(actor),
                managerTokenHash(token),
            );
            writeManagerFiles(cfg, manager.id, token);
            return [201, await managerView(store, manager)];
        }
        return undefined;
    }
    const match = MANAGER_PATH.exec(path);
    if (!match) return undefined;
    const [, id = "", action, card, decision, question] = match;
    const manager = await ownManager(store, id, actor);
    if (!action) {
        if (method === "GET")
            return [
                200,
                {
                    ...(await managerView(store, manager)),
                    tasks: await trackedTasks(store, manager),
                },
            ];
        if (method === "PATCH") {
            const input = await managerInput(store, cfg, home, await readJson(req), manager);
            const updated = (await store.updateManager(id, input)) as Manager;
            return [200, await managerView(store, updated)];
        }
        if (method === "DELETE") {
            await forgetManager(id);
            await store.deleteManager(id);
            removeManagerFiles(cfg, id);
            return [200, manager];
        }
        return undefined;
    }
    if (action === "messages") {
        if (method === "GET") {
            const before = url.searchParams.get("before");
            const limit = Number(url.searchParams.get("limit") ?? MANAGER_MESSAGES_PAGE);
            if (
                (before !== null && !/^\d{1,15}$/.test(before)) ||
                !Number.isInteger(limit) ||
                limit < 1 ||
                limit > MANAGER_MESSAGES_MAX
            )
                throw new HttpError(400, "manager.invalidPage", { max: MANAGER_MESSAGES_MAX });
            return [
                200,
                {
                    messages: await store.managerMessages(
                        id,
                        limit,
                        before === null ? undefined : Number(before),
                    ),
                    cards: await store.managerCards(id),
                    questions: await store.managerQuestions(id),
                    turn: manager.turn,
                },
            ];
        }
        if (method === "POST") {
            const body = await readJson(req);
            const message = await store.addManagerMessage(id, {
                role: "person",
                text: text(body.text, "text", MANAGER_MESSAGE_MAX),
                author: ownerKey(actor),
                queued: true,
            });
            wakeManager(store, cfg, id);
            return [201, message];
        }
        return undefined;
    }
    if (method !== "POST") return undefined;
    if (action === "stop") return [200, { stopped: stopManager(id) }];
    if (action === "check") {
        wakeManager(store, cfg, id, true);
        return [202, { checking: true }];
    }
    if (card && decision) {
        const found = await store.managerCard(card);
        if (!found || found.manager !== id)
            throw new HttpError(404, "manager.cardNotFound", { card });
        // Merging asks of a person what the merge route asks: an admin.
        if (found.kind === "merge" && decision === "approve") requireAdmin(actor);
        return [200, await decideCard(store, cfg, manager, found, decision as Decision, actor)];
    }
    if (question) {
        const found = await store.managerQuestion(question);
        if (!found || found.manager !== id)
            throw new HttpError(404, "manager.questionNotFound", { question });
        const body = await readJson(req);
        const answered = await answerQuestion(
            store,
            manager,
            found,
            text(body.answer, "answer", MANAGER_OPTION_MAX),
            actor,
        );
        wakeManager(store, cfg, id);
        return [200, answered];
    }
    return undefined;
}

// ---- The manager's own routes ----

// The request again, with a body the manager route already read and checked.
function replay(req: IncomingMessage, body: Record<string, unknown>): IncomingMessage {
    return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        method: req.method,
        url: req.url,
        headers: req.headers,
    }) as unknown as IncomingMessage;
}

const forbidden = (): never => {
    throw new HttpError(403, "manager.toolForbidden");
};

// The manager whose agent signs this call. Its token holds only while one of its turns runs.
async function signedManager(store: Store, req: IncomingMessage): Promise<Manager> {
    const token = req.headers["x-olimp-manager"];
    const manager =
        typeof token === "string" ? await store.managerByToken(managerTokenHash(token)) : undefined;
    if (!manager || !turnRunning(manager.id)) throw new HttpError(401, "manager.invalidToken");
    return manager;
}

// What a manager's agent may call, and only for its own projects: reading them, starting and
// continuing tasks where it may write, following tasks, proposing cards and asking questions.
// Merging and turning automations on are not here: only a person's decision does that.
export async function managerAgentRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
): Promise<Answer> {
    const manager = await signedManager(store, req);
    const owner = manager.author ? ((await store.user(manager.author)) ?? null) : null;
    if (manager.author && !owner) throw new HttpError(401, "manager.invalidToken");
    const home = owner ? userHome(cfg, owner.id) : cfg.installationHome;
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method;
    const may = (repo: string, write = false) => {
        const access = accessOf(manager, repo);
        if (!access || (write && access !== "write"))
            throw new HttpError(403, "manager.projectForbidden", { repo });
    };
    const counted = () => {
        if (!countTurnTask(manager.id))
            throw new HttpError(429, "manager.turnTasksLimit", { max: MANAGER_TURN_TASKS_MAX });
    };
    const taskIn = async (id: string, write = false): Promise<Task> => {
        const task = await store.task(id);
        if (!task) throw new HttpError(404, "task.notFound", { task: id });
        may(task.repo, write);
        return task;
    };
    if (path === "/api/manager" && method === "GET")
        return [
            200,
            {
                id: manager.id,
                name: manager.name,
                goal: manager.goal,
                projects: manager.projects,
                cards: await store.managerCards(manager.id, ["pending", "approved"]),
                questions: await store.managerQuestions(manager.id, true),
                tasks: await trackedTasks(store, manager),
            },
        ];
    const now = /^\/api\/repos\/([a-z0-9][a-z0-9-]*)\/now$/.exec(path);
    if (now && method === "GET") {
        const repo = now[1] as string;
        may(repo);
        if (!(await store.repo(repo))) throw new HttpError(404, "repo.notRegistered", { repo });
        return [200, await projectNow(store, repo, owner?.id ?? "")];
    }
    const github = /^\/api\/repos\/([a-z0-9][a-z0-9-]*)\/github\/prs(?:\/\d{1,9})?$/.exec(path);
    if (github && method === "GET") {
        may(github[1] as string);
        return (await githubRoute(store, cfg, req, path, owner)) ?? forbidden();
    }
    const task = /^\/api\/tasks\/([0-9a-f]{12})(?:\/(thread|continue))?$/.exec(path);
    if (task && method === "GET" && task[2] !== "continue") {
        await taskIn(task[1] as string);
        return (await tasksRoute(store, cfg, req, url, owner, home)) ?? forbidden();
    }
    if (task && method === "POST" && task[2] === "continue") {
        await taskIn(task[1] as string, true);
        const body = await readJson(req);
        counted();
        const answer = await tasksRoute(
            store,
            cfg,
            replay(req, {
                body: body.body,
                ...(body.model !== undefined && { model: body.model }),
                ...(body.effort !== undefined && { effort: body.effort }),
            }),
            url,
            owner,
            home,
        );
        if (answer) await store.trackManagerTask(manager.id, (answer[1] as Task).id, true);
        return answer ?? forbidden();
    }
    if (path === "/api/tasks" && method === "POST") {
        const body = await readJson(req);
        if (typeof body.repo !== "string")
            throw new HttpError(400, "repo.notRegistered", { repo: "" });
        may(body.repo, true);
        counted();
        // A plain task: no variants, subtasks or the project's own checkout.
        const allowed = ["repo", "title", "body", "agent", "model", "effort", "skill"];
        const plain = {
            ...Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k))),
            worktree: true,
        };
        const answer = await tasksRoute(store, cfg, replay(req, plain), url, owner, home);
        if (answer) await store.trackManagerTask(manager.id, (answer[1] as Task).id, true);
        return answer ?? forbidden();
    }
    const tracked = /^\/api\/manager\/tasks\/([0-9a-f]{12})$/.exec(path);
    if (tracked && (method === "PUT" || method === "DELETE")) {
        const found = await taskIn(tracked[1] as string);
        if (method === "PUT") await store.trackManagerTask(manager.id, found.id, false);
        else await store.untrackManagerTask(manager.id, found.id);
        return [200, await trackedTasks(store, manager)];
    }
    if (path === "/api/automations" && method === "GET") {
        const own = [];
        for (const automation of await store.automations()) {
            const repo = await automationRepo(store, automation);
            if (repo && accessOf(manager, repo)) own.push({ ...automation, repo });
        }
        return [200, own];
    }
    if (path === "/api/manager/proposals" && method === "POST")
        return proposal(store, cfg, manager, await readJson(req), may, owner);
    if (path === "/api/manager/questions" && method === "POST") {
        const body = await readJson(req);
        const question = text(body.question, "question", MANAGER_QUESTION_MAX);
        if (
            !Array.isArray(body.options) ||
            body.options.length < MANAGER_OPTIONS_MIN ||
            body.options.length > MANAGER_OPTIONS_MAX
        )
            throw new HttpError(400, "manager.invalidOptions", {
                min: MANAGER_OPTIONS_MIN,
                max: MANAGER_OPTIONS_MAX,
            });
        const options = body.options.map((option: unknown) => {
            const { label, description } = (option ?? {}) as Record<string, unknown>;
            return {
                label: oneLineText(label, "label", MANAGER_OPTION_MAX),
                description: text(description ?? "", "description", MANAGER_OPTION_NOTE_MAX, false),
            };
        });
        if (new Set(options.map((o) => o.label)).size !== options.length)
            throw new HttpError(400, "manager.invalidOptions", {
                min: MANAGER_OPTIONS_MIN,
                max: MANAGER_OPTIONS_MAX,
            });
        return [201, await store.addManagerQuestion(manager.id, question, options)];
    }
    return forbidden();
}

// A merge pinned to the head the manager looked at, or an automation's start pinned to its
// settings: checked now, so a card never names a head the pull request does not have.
async function proposal(
    store: Store,
    cfg: Config,
    manager: Manager,
    body: Record<string, unknown>,
    may: (repo: string) => void,
    owner: User | null,
): Promise<Answer> {
    const reason = text(body.reason, "reason", MANAGER_REASON_MAX);
    if (body.kind === "merge") {
        // Its owner could not approve the card: only an admin merges.
        if (!ownerMerges(owner)) throw new HttpError(403, "manager.mergeNeedsAdmin");
        if (typeof body.repo !== "string")
            throw new HttpError(400, "repo.notRegistered", { repo: "" });
        may(body.repo);
        const repo = await store.repo(body.repo);
        if (!repo) throw new HttpError(404, "repo.notRegistered", { repo: body.repo });
        if (!repo.github) throw new HttpError(400, "manager.noGithub", { repo: repo.id });
        const number = body.number;
        if (typeof number !== "number" || !Number.isInteger(number) || number < 1)
            throw new HttpError(400, "manager.invalidPull");
        const sha = typeof body.sha === "string" ? body.sha.toLowerCase() : "";
        if (!/^[0-9a-f]{40}$/.test(sha)) throw new HttpError(400, "manager.invalidSha");
        const method = (body.method ?? "squash") as MergeMethod;
        if (!METHODS.includes(method))
            throw new HttpError(400, "github.invalidMethod", { methods: METHODS.join(", ") });
        const pr = await ghJson<Record<string, unknown>>(cfg, [
            "pr",
            "view",
            String(number),
            "--repo",
            repo.github,
            "--json",
            "number,title,url,state,headRefOid",
        ]);
        if (String(pr.state).toUpperCase() !== "OPEN")
            throw new HttpError(409, "manager.pullNotOpen", { number });
        if (String(pr.headRefOid).toLowerCase() !== sha)
            throw new HttpError(409, "manager.headMoved", { head: String(pr.headRefOid) });
        return created(
            await store.proposeManagerCard(manager.id, {
                kind: "merge",
                repo: repo.id,
                target: refKey(repo.github, number),
                title: String(pr.title ?? ""),
                reason,
                number,
                url: String(pr.url ?? ""),
                sha,
                method,
                automation: null,
                version: null,
            }),
        );
    }
    if (body.kind === "automation") {
        const id = typeof body.automation === "string" ? body.automation : "";
        const automation = /^[0-9a-f]{12}$/.test(id) ? await store.automation(id) : undefined;
        if (!automation) throw new HttpError(404, "manager.automationNotFound", { automation: id });
        const repo = await automationRepo(store, automation);
        if (!repo) throw new HttpError(404, "manager.automationNotFound", { automation: id });
        may(repo);
        if (automation.enabled)
            throw new HttpError(409, "manager.automationOn", { automation: id });
        return created(
            await store.proposeManagerCard(manager.id, {
                kind: "automation",
                repo,
                target: `automation:${automation.id}`,
                title: automation.name,
                reason,
                number: null,
                url: null,
                sha: null,
                method: null,
                automation: automation.id,
                version: automationVersion(automation),
            }),
        );
    }
    throw new HttpError(400, "manager.invalidProposal");
}

function created(result: Awaited<ReturnType<Store["proposeManagerCard"]>>): Answer {
    if ("busy" in result) throw new HttpError(409, "manager.cardBusy", { card: result.busy.id });
    return [result.existing ? 200 : 201, result];
}
