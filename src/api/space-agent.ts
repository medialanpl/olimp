import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { Config } from "../config.ts";
import { ghJson, METHODS, type MergeMethod } from "../github.ts";
import { HttpError, readJson, text } from "../http.ts";
import {
    GOAL_MEMORY_KEY,
    MANAGER_OPTION_MAX,
    MANAGER_OPTION_NOTE_MAX,
    MANAGER_OPTIONS_MAX,
    MANAGER_OPTIONS_MIN,
    MANAGER_QUESTION_MAX,
    MANAGER_REASON_MAX,
    MANAGER_TURN_TASKS_MAX,
} from "../limits.ts";
import {
    accessOf,
    automationRepo,
    automationVersion,
    countTurnTask,
    mayServe,
    ownerMerges,
    spaceOfToken,
} from "../managers.ts";
import { projectNow } from "../now.ts";
import { refKey } from "../refs.ts";
import type { Goal, Space, Store, Task, User } from "../store.ts";
import { userHome } from "../users.ts";
import { githubRoute } from "./github.ts";
import { type Answer, oneLineText } from "./shared.ts";
import { memoryRoute, trackedTasks } from "./spaces.ts";
import { tasksRoute } from "./tasks.ts";

// The request again, with a body the agent's route already read and checked.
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

// The space whose agent signs this call, and the goal whose chat its turn answers. The token
// holds only while that turn runs.
async function signedSpace(
    store: Store,
    req: IncomingMessage,
): Promise<{ space: Space; chat: string | null }> {
    const token = req.headers["x-olimp-manager"];
    const turn = typeof token === "string" ? spaceOfToken(token) : null;
    const space = turn ? await store.space(turn.space) : undefined;
    if (!turn || !space) throw new HttpError(401, "manager.invalidToken");
    return { space, chat: turn.goal };
}

// What a space's agent may call, and only for the space's projects: reading them, starting and
// continuing tasks where it may write, filing and following tasks, proposing cards, asking
// questions and keeping a goal's memory. Merging and turning automations on are not here: only a
// person's decision does that.
export async function spaceAgentRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
): Promise<Answer> {
    const { space, chat } = await signedSpace(store, req);
    const owner = space.author ? ((await store.user(space.author)) ?? null) : null;
    if (space.author && !owner) throw new HttpError(401, "manager.invalidToken");
    const home = owner ? userHome(cfg, owner.id) : cfg.installationHome;
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method;
    const may = (repo: string, write = false) => {
        const access = accessOf(space, repo);
        if (!access || (write && access !== "write"))
            throw new HttpError(403, "manager.projectForbidden", { repo });
    };
    const counted = () => {
        if (!countTurnTask(space.id))
            throw new HttpError(429, "manager.turnTasksLimit", { max: MANAGER_TURN_TASKS_MAX });
    };
    const taskIn = async (id: string, write = false): Promise<Task> => {
        const task = await store.task(id);
        if (!task) throw new HttpError(404, "task.notFound", { task: id });
        may(task.repo, write);
        return task;
    };
    // The goal named in a body, which must be an open goal of this space; left out, the goal of
    // the turn's chat while it is open (null in the space's own, or once it is not).
    const goalOf = async (value: unknown): Promise<Goal | null> => {
        if (value === undefined || value === null) {
            const own = chat ? await store.goal(chat) : undefined;
            return own?.state === "open" ? own : null;
        }
        const goal = typeof value === "string" ? await store.goal(value) : undefined;
        if (!goal || goal.space !== space.id)
            throw new HttpError(404, "goal.notFound", { goal: String(value) });
        if (goal.state !== "open")
            throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
        return goal;
    };
    // Where a task the turn starts, continues or follows is filed: the goal named, else where it
    // already is, else the turn's own.
    // A goal paused meanwhile leaves it filed under none.
    const file = async (task: string, started: boolean, value: unknown) => {
        const known = (await store.spaceTasks(space.id)).some((t) => t.task === task);
        const own = chat ? await store.goal(chat) : undefined;
        const goal =
            value !== undefined && value !== null
                ? (await goalOf(value))?.id
                : known
                  ? undefined
                  : own?.state === "open"
                    ? own.id
                    : null;
        await store.trackSpaceTask(space.id, task, started, goal);
    };
    if (path === "/api/manager" && method === "GET") {
        const goals = await store.goals(space.id);
        return [
            200,
            {
                id: space.id,
                name: space.name,
                projects: space.projects,
                chat,
                goals: goals.map(({ id, title, purpose, state }) => ({
                    id,
                    title,
                    purpose,
                    state,
                })),
                cards: await store.spaceCards(space.id, {}, ["pending", "approved"]),
                questions: await store.spaceQuestions(space.id, {}, true),
                tasks: await trackedTasks(store, space.id),
                automations: await store.goalAutomations(space.id),
            },
        ];
    }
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
        if (answer) await file((answer[1] as Task).id, true, undefined);
        return answer ?? forbidden();
    }
    if (path === "/api/tasks" && method === "POST") {
        const body = await readJson(req);
        if (typeof body.repo !== "string")
            throw new HttpError(400, "repo.notRegistered", { repo: "" });
        may(body.repo, true);
        // Checked before the task starts, so a task is never started for a goal that refuses it.
        const goal = await goalOf(body.goal);
        counted();
        // A plain task: no variants, subtasks or the project's own checkout.
        const allowed = ["repo", "title", "body", "agent", "model", "effort", "skill"];
        const plain = {
            ...Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k))),
            worktree: true,
        };
        const answer = await tasksRoute(store, cfg, replay(req, plain), url, owner, home);
        if (answer)
            await store.trackSpaceTask(space.id, (answer[1] as Task).id, true, goal?.id ?? null);
        return answer ?? forbidden();
    }
    const tracked = /^\/api\/manager\/tasks\/([0-9a-f]{12})$/.exec(path);
    if (tracked && (method === "PUT" || method === "DELETE")) {
        const found = await taskIn(tracked[1] as string);
        if (method === "PUT") await file(found.id, false, (await readJson(req)).goal);
        else await store.untrackSpaceTask(space.id, found.id);
        return [200, await trackedTasks(store, space.id)];
    }
    if (path === "/api/automations" && method === "GET") {
        const own = [];
        for (const automation of await store.automations()) {
            const repo = await automationRepo(store, automation);
            if (repo && accessOf(space, repo)) own.push({ ...automation, repo });
        }
        return [200, own];
    }
    if (path === "/api/manager/proposals" && method === "POST") {
        const body = await readJson(req);
        return proposal(store, cfg, space, await goalOf(body.goal), body, may, owner);
    }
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
        const goal = await goalOf(body.goal);
        return [201, await store.addSpaceQuestion(space.id, goal?.id ?? null, question, options)];
    }
    const memory = /^\/api\/manager\/memory\/([^/]+)$/.exec(path);
    if (memory && (method === "PUT" || method === "DELETE")) {
        const key = memory[1] as string;
        if (!GOAL_MEMORY_KEY.test(key)) throw new HttpError(400, "goal.invalidKey");
        const body = await readJson(req);
        const goal = await goalOf(body.goal);
        if (!goal) throw new HttpError(400, "goal.required");
        return (await memoryRoute(store, replay(req, body), goal, key, owner, true)) ?? forbidden();
    }
    return forbidden();
}

// A merge pinned to the head the agent looked at, or an automation's start pinned to its
// settings: checked now, so a card never names a head the pull request does not have.
async function proposal(
    store: Store,
    cfg: Config,
    space: Space,
    goal: Goal | null,
    body: Record<string, unknown>,
    may: (repo: string) => void,
    owner: User | null,
): Promise<Answer> {
    const reason = text(body.reason, "reason", MANAGER_REASON_MAX);
    const chat = goal?.id ?? null;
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
            await store.proposeSpaceCard(space.id, chat, {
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
        await mayServe(store, space.id, automation.id, goal);
        return created(
            await store.proposeSpaceCard(space.id, chat, {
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

function created(result: Awaited<ReturnType<Store["proposeSpaceCard"]>>): Answer {
    if ("busy" in result) throw new HttpError(409, "manager.cardBusy", { card: result.busy.id });
    return [result.existing ? 200 : 201, result];
}
