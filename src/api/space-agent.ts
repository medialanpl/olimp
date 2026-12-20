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
    MANAGER_TURN_GOALS_MAX,
    MANAGER_TURN_TASKS_MAX,
} from "../limits.ts";
import {
    accessOf,
    automationRepo,
    automationVersion,
    changeGoalState,
    countTurnGoal,
    countTurnTask,
    decideCard,
    mayServe,
    moveTask,
    ownerMerges,
    spaceOfToken,
} from "../managers.ts";
import { projectNow } from "../now.ts";
import { refKey } from "../refs.ts";
import type {
    Goal,
    GoalState,
    Space,
    SpaceCard,
    SpaceTurnKind,
    Store,
    Task,
    User,
} from "../store.ts";
import { userHome } from "../users.ts";
import { githubRoute } from "./github.ts";
import { type Answer, oneLineText } from "./shared.ts";
import { goalInput, memoryRoute, spaceMemoryRoute, trackedTasks } from "./spaces.ts";
import { tasksRoute } from "./tasks.ts";

// The request again, with a body the agent's route already read and checked.
function replay(req: IncomingMessage, body: Record<string, unknown>): IncomingMessage {
    return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        method: req.method,
        url: req.url,
        headers: req.headers,
    }) as unknown as IncomingMessage;
}

// The states the agent may ask for: it proposes to pause, finish or close a goal with a card the
// person approves, as in Cezar, where every change of a goal's state confirms; reopening one,
// and turning its automations on again, is the person's.
const AGENT_GOAL_STATES: GoalState[] = ["paused", "done", "closed"];

const forbidden = (): never => {
    throw new HttpError(403, "manager.toolForbidden");
};

// The space whose agent signs this call, and the goal whose chat its turn answers. The token
// holds only while that turn runs.
async function signedSpace(
    store: Store,
    req: IncomingMessage,
): Promise<{ space: Space; chat: string | null; kind: SpaceTurnKind }> {
    const token = req.headers["x-olimp-manager"];
    const turn = typeof token === "string" ? spaceOfToken(token) : null;
    const space = turn ? await store.space(turn.space) : undefined;
    if (!turn || !space) throw new HttpError(401, "manager.invalidToken");
    return { space, chat: turn.goal, kind: turn.kind };
}

// What a space's agent may call, and only for the space's projects: reading them, starting and
// continuing tasks where it may write, filing, moving and following tasks, creating goals and
// pausing, finishing or closing them, proposing cards, asking questions and keeping a goal's
// memory, all in its own space. Merging and turning automations on are not here: only a
// person's decision does that.
export async function spaceAgentRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
): Promise<Answer> {
    const { space, chat, kind } = await signedSpace(store, req);
    const owner = space.author ? ((await store.user(space.author)) ?? null) : null;
    if (space.author && !owner) throw new HttpError(401, "manager.invalidToken");
    const home = owner ? userHome(cfg, owner.id) : cfg.installationHome;
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method;
    // Paused or closed during the turn: it may still read, but starts and changes nothing.
    if (method !== "GET" && space.state !== "active")
        throw new HttpError(409, "manager.spaceResting", { state: space.state });
    const may = (repo: string, write = false) => {
        const access = accessOf(space, repo);
        if (!access || (write && access !== "write"))
            throw new HttpError(403, "manager.projectForbidden", { repo });
    };
    // A workspace that asks first starts no work in a look, only after the person's yes.
    const counted = () => {
        if (space.autonomy === "ask" && kind === "check")
            throw new HttpError(403, "manager.autonomyAsk");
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
                // OLIMP's own questions of where a request goes are not the agent's.
                questions: await agentQuestions(store, space.id),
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
    // A move of a task the workspace follows, to an open goal or under none, is a card the
    // person approves, in the turn's chat (the workspace's own once the goal of the chat is not
    // open).
    // A workspace that handles everything moves it at once.
    const proposeMove = async (
        found: Task,
        goal: Goal | null,
        reason: unknown,
    ): Promise<Answer> => {
        if (space.autonomy === "all") {
            await moveTask(store, space.id, found.id, goal?.id ?? null, "agent");
            return [200, await trackedTasks(store, space.id)];
        }
        const own = chat ? await store.goal(chat) : undefined;
        return created(
            await store.proposeSpaceCard(space.id, own?.state === "open" ? own.id : null, {
                ...NO_CARD,
                kind: "move",
                repo: found.repo,
                target: `task:${found.id}`,
                title: found.title,
                reason: text(reason ?? "", "reason", MANAGER_REASON_MAX, false),
                task: found.id,
                toGoal: goal?.id ?? null,
            }),
        );
    };
    const tracked = /^\/api\/manager\/tasks\/([0-9a-f]{12})$/.exec(path);
    if (tracked && (method === "PUT" || method === "DELETE")) {
        const found = await taskIn(tracked[1] as string);
        if (method === "PUT") {
            const body = await readJson(req);
            const filed = (await store.spaceTasks(space.id)).find((t) => t.task === found.id);
            // A task the workspace follows already, under another goal or under none: filing it
            // elsewhere is a move, which the person approves.
            if (filed && body.goal !== undefined && body.goal !== null) {
                const goal = await goalOf(body.goal);
                if (goal && goal.id !== filed.goal) return proposeMove(found, goal, body.reason);
            }
            await file(found.id, false, body.goal);
        } else {
            // Taking a task out of its goal is a move too; a task under none it stops following.
            const filed = (await store.spaceTasks(space.id)).find((t) => t.task === found.id);
            if (filed?.goal) return proposeMove(found, null, undefined);
            await store.untrackSpaceTask(space.id, found.id);
        }
        return [200, await trackedTasks(store, space.id)];
    }
    const move = /^\/api\/manager\/tasks\/([0-9a-f]{12})\/move$/.exec(path);
    if (move && method === "POST") {
        // Only a task the workspace follows, of a project it has, to an open goal or under none:
        // a card the person approves, in the turn's chat (the workspace's own once the goal of
        // the chat is not open).
        const found = await taskIn(move[1] as string);
        const followed = (await store.spaceTasks(space.id)).find((t) => t.task === found.id);
        if (!followed) throw new HttpError(404, "manager.taskNotFollowed", { task: found.id });
        const body = await readJson(req);
        if (body.goal !== null && typeof body.goal !== "string")
            throw new HttpError(400, "goal.required");
        const goal = body.goal === null ? null : await goalOf(body.goal);
        if (followed.goal === (goal?.id ?? null))
            throw new HttpError(409, "manager.taskThere", { task: found.id });
        return proposeMove(found, goal, body.reason);
    }
    if (path === "/api/manager/goals" && method === "POST") {
        const input = goalInput(await readJson(req));
        if (!countTurnGoal(space.id))
            throw new HttpError(429, "manager.turnGoalsLimit", { max: MANAGER_TURN_GOALS_MAX });
        return [201, await store.createGoal(space.id, input)];
    }
    const goalPath = /^\/api\/manager\/goals\/([0-9a-f]{12})$/.exec(path);
    if (goalPath && method === "PATCH") {
        const goal = await store.goal(goalPath[1] as string);
        if (!goal || goal.space !== space.id)
            throw new HttpError(404, "goal.notFound", { goal: goalPath[1] as string });
        const body = await readJson(req);
        const state = body.state as GoalState;
        if (!AGENT_GOAL_STATES.includes(state))
            throw new HttpError(400, "goal.invalidState", { states: AGENT_GOAL_STATES.join(", ") });
        if (goal.state === state || goal.state === "done" || goal.state === "closed")
            throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
        // A workspace that handles everything changes it at once; the goal's chat hears of it.
        if (space.autonomy === "all") {
            const changed = await changeGoalState(store, goal.id, state, {
                actor: null,
                agent: true,
            });
            return [
                200,
                { ...(changed?.goal ?? goal), pausedAutomations: changed?.automations ?? [] },
            ];
        }
        // Pausing, finishing and closing wait for the person's approval, in the goal's own chat.
        return created(
            await store.proposeSpaceCard(space.id, goal.id, {
                ...NO_CARD,
                kind: "goal",
                repo: "",
                target: `goal:${goal.id}`,
                title: goal.title,
                reason: text(body.reason ?? "", "reason", MANAGER_REASON_MAX, false),
                state,
            }),
        );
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
        if (body.shared === true)
            return (
                (await spaceMemoryRoute(store, replay(req, body), space, key, owner, true)) ??
                forbidden()
            );
        const goal = await goalOf(body.goal);
        if (!goal) throw new HttpError(400, "goal.required");
        return (await memoryRoute(store, replay(req, body), goal, key, owner, true)) ?? forbidden();
    }
    return forbidden();
}

// The fields a card of one kind leaves empty.
const NO_CARD = {
    number: null,
    url: null,
    sha: null,
    method: null,
    automation: null,
    version: null,
    state: null,
    task: null,
    toGoal: null,
} as const;

async function agentQuestions(store: Store, space: string) {
    const own = [];
    for (const q of await store.spaceQuestions(space, {}, true))
        if (!(await store.spaceRouteOfQuestion(q.id))) own.push(q);
    return own;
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
        if (space.merges === "off") throw new HttpError(403, "manager.mergesOff");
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
        const answer = created(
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
                state: null,
                task: null,
                toGoal: null,
            }),
        );
        // A workspace that merges automatically approves its own card at once, as its owner, on
        // the head just checked, in a project it may write to; a read-only project's card and
        // one another proposal left undecided wait for the person.
        const proposed = answer[1] as { card: SpaceCard; existing: boolean };
        if (space.merges === "auto" && !proposed.existing && accessOf(space, repo.id) === "write")
            return [
                201,
                {
                    ...proposed,
                    card: await decideCard(store, cfg, space, proposed.card, "approve", owner),
                },
            ];
        return answer;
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
                state: null,
                task: null,
                toGoal: null,
            }),
        );
    }
    throw new HttpError(400, "manager.invalidProposal");
}

function created(result: Awaited<ReturnType<Store["proposeSpaceCard"]>>): Answer {
    if ("busy" in result) throw new HttpError(409, "manager.cardBusy", { card: result.busy.id });
    return [result.existing ? 200 : 201, result];
}
