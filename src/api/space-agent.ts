import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { Config } from "../config.ts";
import { ghJson, METHODS, type MergeMethod } from "../github.ts";
import { HttpError, readJson, text } from "../http.ts";
import {
    GOAL_BRIEF_LINE_MAX,
    GOAL_BRIEF_LINES_MAX,
    GOAL_MEMORY_KEY,
    GOAL_TITLE_MAX,
    MANAGER_MESSAGE_MAX,
    MANAGER_OPTION_MAX,
    MANAGER_OPTION_NOTE_MAX,
    MANAGER_OPTIONS_MAX,
    MANAGER_OPTIONS_MIN,
    MANAGER_QUESTION_MAX,
    MANAGER_REASON_MAX,
    MANAGER_TURN_GOALS_MAX,
    MANAGER_TURN_TASKS_MAX,
    TITLE_MAX,
} from "../limits.ts";
import { effective } from "../manager-prompts.ts";
import {
    accessOf,
    automationRepo,
    automationVersion,
    conditionsOf,
    countTurnGoal,
    countTurnTask,
    decideCard,
    mayServe,
    moveTask,
    ownerMerges,
    readWatched,
    spaceOfToken,
    WATCH_CONDITIONS,
    WATCHES_MAX,
} from "../managers.ts";
import { projectNow } from "../now.ts";
import { refKey } from "../refs.ts";
import type {
    CleanupMode,
    Goal,
    Space,
    SpaceCard,
    SpaceMerges,
    SpaceTurnKind,
    Store,
    Task,
    User,
    WatchCondition,
} from "../store.ts";
import { userHome } from "../users.ts";
import { githubRoute } from "./github.ts";
import { type Answer, cancel, oneLineText } from "./shared.ts";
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

// What a space's agent may call, and only for the space's projects: reading them, starting,
// continuing and cancelling tasks where it may write, filing, moving and following tasks,
// watching pull requests, creating goals, proposing cards (a merge, an automation, a goal's
// completion, a split, a clean-up, a hand-off), asking questions and keeping memory, all in its
// own space. Merging, turning automations on and finishing goals are not here: only a person's
// decision does that. A look at the projects is read-only: it may only ask and remember.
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
    // Paused during the turn: it may still read, but starts and changes nothing.
    if (method !== "GET" && space.state !== "active")
        throw new HttpError(409, "manager.spaceResting", { state: space.state });
    if (
        kind === "check" &&
        method !== "GET" &&
        path !== "/api/manager/questions" &&
        !path.startsWith("/api/manager/memory/")
    )
        throw new HttpError(403, "manager.lookReadOnly");
    const may = (repo: string, write = false) => {
        const access = accessOf(space, repo);
        if (!access || (write && access !== "write"))
            throw new HttpError(403, "manager.projectForbidden", { repo });
    };
    // A follow-up turn runs without the person: where they asked to be asked first, it starts
    // and continues nothing, as a look in an `ask` workspace did before. The stricter of the
    // chat's goal and the goal a write names (or the one its task is filed under): naming a goal
    // that asks first does not get around it, as the merge check does.
    const chatGoal = chat ? ((await store.goal(chat)) ?? null) : null;
    const asks = (named?: Goal | null) =>
        kind === "followup" &&
        [chatGoal, ...(named ? [named] : [])].some((g) => effective(space, g).autonomy === "ask");
    const unasked = (named?: Goal | null) => {
        if (asks(named)) throw new HttpError(403, "manager.autonomyAsk");
    };
    // The goal a task the workspace follows is filed under, if any.
    const filedGoal = async (task: string): Promise<Goal | null> => {
        const filed = (await store.spaceTasks(space.id)).find((t) => t.task === task);
        return filed?.goal ? ((await store.goal(filed.goal)) ?? null) : null;
    };
    const counted = (named?: Goal | null) => {
        unasked(named);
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
                goals: goals.map(({ id, title, purpose, kind, state }) => ({
                    id,
                    title,
                    purpose,
                    kind,
                    state,
                })),
                cards: await store.spaceCards(space.id, {}, ["pending", "approved"]),
                // OLIMP's own questions of where a request goes are not the agent's.
                questions: await agentQuestions(store, space.id),
                tasks: await trackedTasks(store, space.id),
                automations: await store.goalAutomations(space.id),
                watches: (await store.spaceWatches(space.id)).map(
                    ({ id, goal, repo, number, conditions }) => ({
                        id,
                        goal,
                        repo,
                        number,
                        conditions,
                    }),
                ),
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
        counted(await filedGoal(task[1] as string));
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
        counted(goal);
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
        const own = chat ? await store.goal(chat) : undefined;
        if (effective(space, own ?? null).autonomy === "all") {
            await moveTask(store, space.id, found.id, goal?.id ?? null, "agent");
            return [200, await trackedTasks(store, space.id)];
        }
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
        unasked();
        const body = await readJson(req);
        // Short, as Cezar's: the person's whole message belongs in the purpose.
        if (typeof body.title === "string" && body.title.trim().length > GOAL_TITLE_MAX)
            throw new HttpError(400, "goal.titleLong", { max: GOAL_TITLE_MAX });
        // Its own autonomy, merges and notifications are the person's to set, not the agent's.
        const input = { ...goalInput(body), autonomy: null, merges: null, notify: null };
        const brief = {
            purpose: input.purpose,
            steps: briefLines(body.steps, "steps"),
            asks: briefLines(body.asks, "asks"),
            done: briefLines(body.done, "done"),
        };
        if (!countTurnGoal(space.id))
            throw new HttpError(429, "manager.turnGoalsLimit", { max: MANAGER_TURN_GOALS_MAX });
        const goal = await store.createGoal(space.id, input);
        // As in Cezar: its chat opens with the person's request that led to it, when the turn
        // answers one (a follow-up or a check answers none), and the brief OLIMP writes from what
        // the agent said of it.
        const request = kind === "chat" ? await lastRequest(store, space.id, chat) : null;
        if (request)
            await store.addSpaceMessage(space.id, goal.id, {
                role: "person",
                text: request.text,
                author: request.author,
                ref: request.id,
            });
        await store.addSpaceMessage(space.id, goal.id, {
            role: "notice",
            notice: "brief",
            text: JSON.stringify(brief),
        });
        return [201, goal];
    }
    const completion = /^\/api\/manager\/goals\/([0-9a-f]{12})\/completion$/.exec(path);
    if (completion && method === "POST") {
        // Only the person marks a goal done, as in Cezar: the agent proposes it with the evidence.
        const goal = await store.goal(completion[1] as string);
        if (!goal || goal.space !== space.id)
            throw new HttpError(404, "goal.notFound", { goal: completion[1] as string });
        if (goal.state !== "open")
            throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
        const body = await readJson(req);
        return created(
            await store.proposeSpaceCard(space.id, goal.id, {
                ...NO_CARD,
                kind: "goal",
                repo: "",
                target: `goal:${goal.id}`,
                title: goal.title,
                reason: text(body.evidence, "evidence", MANAGER_REASON_MAX),
                state: "done",
            }),
        );
    }
    if (path === "/api/manager/splits" && method === "POST") {
        // Only in a goal's chat: the person's latest message there, or a task filed under it,
        // may belong to another goal or one of its own. One open split per goal.
        const own = chat ? await store.goal(chat) : undefined;
        if (own?.state !== "open") throw new HttpError(409, "manager.splitNeedsGoal");
        const body = await readJson(req);
        const to = body.to === undefined || body.to === null ? null : await goalOf(body.to);
        if (to?.id === own.id) throw new HttpError(409, "manager.splitSameGoal");
        const title = to ? null : oneLineText(body.title, "title", GOAL_TITLE_MAX);
        let task: Task | null = null;
        let message: { id: string; text: string } | null = null;
        if (body.task !== undefined && body.task !== null) {
            task = await taskIn(String(body.task));
            const filed = (await store.spaceTasks(space.id)).find((t) => t.task === task?.id);
            if (filed?.goal !== own.id)
                throw new HttpError(404, "manager.taskNotFollowed", { task: task.id });
        } else {
            message = await lastRequest(store, space.id, own.id);
            if (!message) throw new HttpError(409, "manager.splitNothing");
        }
        return created(
            await store.proposeSpaceCard(space.id, own.id, {
                ...NO_CARD,
                kind: "move",
                repo: task?.repo ?? "",
                target: `split:${own.id}`,
                title: task?.title ?? oneLine(message?.text ?? "", TITLE_MAX),
                reason: text(body.reason, "reason", MANAGER_REASON_MAX),
                task: task?.id ?? null,
                toGoal: to?.id ?? null,
                newGoal: title,
                message: message?.id ?? null,
                body: message?.text ?? null,
            }),
        );
    }
    if (path === "/api/manager/cleanups" && method === "POST") {
        const body = await readJson(req);
        const mode = body.mode as CleanupMode;
        if (!CLEANUP_MODES.includes(mode))
            throw new HttpError(400, "space.invalidSetting", {
                field: "mode",
                values: CLEANUP_MODES.join(", "),
            });
        if (!Array.isArray(body.goals) || !body.goals.length || body.goals.length > 20)
            throw new HttpError(400, "goal.required");
        const goals: Goal[] = [];
        for (const id of new Set(body.goals.map(String))) {
            const goal = await store.goal(id);
            if (!goal || goal.space !== space.id)
                throw new HttpError(404, "goal.notFound", { goal: id });
            goals.push(goal);
        }
        if (mode !== "delete" && (body.into === undefined || body.into === null))
            throw new HttpError(400, "goal.required");
        const into = mode === "delete" ? null : await goalOf(body.into);
        if (into && goals.some((g) => g.id === into.id))
            throw new HttpError(409, "manager.splitSameGoal");
        if (mode === "delete")
            for (const goal of goals)
                if (
                    (await store.spaceTasks(space.id, { goal: goal.id })).length ||
                    (await store.goalAutomations(space.id, goal.id)).length
                )
                    throw new HttpError(409, "manager.goalNotEmpty", { goal: goal.id });
        const ids = goals.map((g) => g.id).sort();
        return created(
            await store.proposeSpaceCard(space.id, (await goalOf(undefined))?.id ?? null, {
                ...NO_CARD,
                kind: "cleanup",
                repo: "",
                target: `cleanup:${ids.join(",")}`,
                title: goals.map((g) => g.title).join(", "),
                reason: text(body.reason ?? "", "reason", MANAGER_REASON_MAX, false),
                toGoal: into?.id ?? null,
                goals: ids,
                mode,
            }),
        );
    }
    if (path === "/api/manager/handoffs" && method === "POST") {
        // A fix in a project this workspace cannot write goes to a workspace of the same owner
        // that can, only through the person's card.
        const body = await readJson(req);
        const repo = typeof body.repo === "string" ? body.repo : "";
        if (!(await store.repo(repo))) throw new HttpError(404, "repo.notRegistered", { repo });
        if (accessOf(space, repo) === "write")
            throw new HttpError(409, "manager.handoffCanWrite", { repo });
        const others = (await store.spaces(space.author)).filter(
            (s) => s.id !== space.id && s.state === "active" && accessOf(s, repo) === "write",
        );
        const to =
            body.to === undefined || body.to === null
                ? others[0]
                : others.find((s) => s.id === body.to);
        if (!to) throw new HttpError(409, "manager.handoffNoWorkspace", { repo });
        const task =
            body.task === undefined || body.task === null ? null : await taskIn(String(body.task));
        const own = chat ? await store.goal(chat) : undefined;
        return created(
            await store.proposeSpaceCard(space.id, own?.state === "open" ? own.id : null, {
                ...NO_CARD,
                kind: "handoff",
                repo,
                target: `handoff:${own?.id ?? space.id}:${to.id}`,
                title: oneLineText(body.title, "title", GOAL_TITLE_MAX),
                reason: text(body.reason, "reason", MANAGER_REASON_MAX),
                task: task?.id ?? null,
                newGoal: oneLineText(body.title, "title", GOAL_TITLE_MAX),
                body: text(body.body, "body", MANAGER_MESSAGE_MAX),
                toSpace: to.id,
            }),
        );
    }
    if (path === "/api/manager/watches" && method === "PUT") {
        // Watching a pull request: OLIMP reads it and wakes the agent once per head for each
        // condition that starts to hold; what holds already is said at once and not fired again.
        const body = await readJson(req);
        const repo = typeof body.repo === "string" ? body.repo : "";
        may(repo);
        const number = body.number;
        if (typeof number !== "number" || !Number.isInteger(number) || number < 1)
            throw new HttpError(400, "manager.invalidPull");
        const on = Array.isArray(body.on) ? body.on : [];
        if (!on.length || on.some((c: unknown) => !WATCH_CONDITIONS.includes(c as WatchCondition)))
            throw new HttpError(400, "space.invalidSetting", {
                field: "on",
                values: WATCH_CONDITIONS.join(", "),
            });
        const watches = await store.spaceWatches(space.id);
        if (
            watches.length >= WATCHES_MAX &&
            !watches.some((w) => w.repo === repo && w.number === number)
        )
            throw new HttpError(429, "manager.watchesLimit", { max: WATCHES_MAX });
        const pr = await readWatched(store, cfg, repo, number);
        const holds = conditionsOf(pr);
        const conditions = [...new Set(on as WatchCondition[])];
        const fired = Object.fromEntries(
            conditions.filter((c) => holds[c]).map((c) => [c, holds[c] as string]),
        );
        const watch = await store.watchPull(
            space.id,
            (await goalOf(body.goal))?.id ?? null,
            repo,
            number,
            conditions,
            fired,
        );
        return [200, { watch, holdsNow: Object.keys(fired), head: String(pr.headRefOid ?? "") }];
    }
    const cancelled = /^\/api\/manager\/tasks\/([0-9a-f]{12})\/cancel$/.exec(path);
    if (cancelled && method === "POST") {
        // Only a task it started, unless the person let it cancel any task in its write projects.
        const found = await taskIn(cancelled[1] as string, true);
        unasked(await filedGoal(found.id));
        const filed = (await store.spaceTasks(space.id)).find((t) => t.task === found.id);
        if (!filed?.started && !space.cancelAny)
            throw new HttpError(403, "manager.cancelOwnOnly", { task: found.id });
        // Not in the person's name: they did not cancel it.
        await cancel(store, "task", found.id, found.status, null);
        return [200, await store.task(found.id)];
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
        const goal = await goalOf(body.goal);
        // Where the person asked to be asked first, a follow-up's card waits for them.
        return proposal(store, cfg, space, goal, chatGoal, body, may, owner, asks(goal));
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

const CLEANUP_MODES: CleanupMode[] = ["merge", "merge-and-delete", "delete"];

const oneLine = (value: string, max: number) => {
    const flat = value.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// A goal's brief lines from the agent: a few short lines, each one line.
function briefLines(value: unknown, field: string): string[] {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > GOAL_BRIEF_LINES_MAX)
        throw new HttpError(400, "goal.invalidBrief", {
            field,
            max: GOAL_BRIEF_LINES_MAX,
            length: GOAL_BRIEF_LINE_MAX,
        });
    return value.map((line) => oneLineText(line, field, GOAL_BRIEF_LINE_MAX));
}

// The person's latest message in a chat, which the turn answers.
async function lastRequest(store: Store, space: string, chat: string | null) {
    return (await store.latestSpaceMessage(space, { goal: chat }, ["person"])) ?? null;
}

const MERGE_RANK: Record<SpaceMerges, number> = { off: 0, card: 1, auto: 2 };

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
    // The goal of the turn's chat, whose settings hold too, whatever goal the agent names.
    own: Goal | null,
    body: Record<string, unknown>,
    may: (repo: string) => void,
    owner: User | null,
    // A follow-up where the person asked to be asked first: nothing is approved without them.
    asks = false,
): Promise<Answer> {
    const reason = text(body.reason, "reason", MANAGER_REASON_MAX);
    const chat = goal?.id ?? null;
    if (body.kind === "merge") {
        // Its owner could not approve the card: only an admin merges.
        if (!ownerMerges(owner)) throw new HttpError(403, "manager.mergeNeedsAdmin");
        // The stricter of the goal it names and the chat it talks in: naming a goal that merges
        // automatically does not get around the chat's own cards.
        const named = effective(space, goal).merges;
        const here = effective(space, own).merges;
        const merges = MERGE_RANK[named] <= MERGE_RANK[here] ? named : here;
        if (merges === "off") throw new HttpError(403, "manager.mergesOff");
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
        if (
            merges === "auto" &&
            !asks &&
            !proposed.existing &&
            accessOf(space, repo.id) === "write"
        )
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
