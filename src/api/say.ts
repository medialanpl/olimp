import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { Config } from "../config.ts";
import { HttpError } from "../http.ts";
import { type Locale, t } from "../i18n.ts";
import { MANAGER_GOAL_MAX, MANAGER_OPTION_MAX, TITLE_MAX } from "../limits.ts";
import { DEFAULT_CHARACTER } from "../managers.ts";
import { planSay, type SayGoal, type SayPlan, sayTitle } from "../say.ts";
import type {
    Goal,
    Space,
    SpaceMessage,
    SpaceQuestion,
    SpaceRoute,
    SpaceRouteChoice,
    Store,
    Task,
    User,
} from "../store.ts";
import { userHome } from "../users.ts";
import { tasksRoute } from "./tasks.ts";

// "Say something": what OLIMP does at once with each request of a person's message in a
// workspace's own chat (src/say.ts reads where it goes). A task starts in the open goal it clearly
// means, or under no goal; a new goal starts with the request in its chat; a note goes into a
// goal's chat; the rest stays with the workspace's agent, whose turn learns what went where. Only
// a truly unclear request asks, with a question of the workspace's chat that OLIMP answers itself.

// The tasks of a goal the router reads, newest first.
const GOAL_TASKS_READ = 20;

interface Ctx {
    store: Store;
    cfg: Config;
    space: Space;
    // The person's message the requests come from.
    source: string;
    actor: User | null;
}

type Outcome = Pick<SpaceRoute, "kind" | "goal" | "task">;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const quote = (text: string, max = 120) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// The tasks the workspace follows under a goal, newest first.
async function goalTasks(store: Store, space: string, goal: string): Promise<Task[]> {
    const tasks: Task[] = [];
    for (const tracked of (await store.spaceTasks(space, { goal })).reverse()) {
        const task = await store.task(tracked.task);
        if (task) tasks.push(task);
        if (tasks.length >= GOAL_TASKS_READ) break;
    }
    return tasks;
}

// Where a task for `text` runs: a project the workspace may write to that the text names, else
// the one the goal's newest task runs in, else the only one it may write to. Null when it cannot
// tell, and the agent picks.
async function projectFor(
    ctx: Ctx,
    text: string,
    preferred: string[] = [],
): Promise<string | null> {
    const writable: string[] = [];
    for (const p of ctx.space.projects)
        if (p.access === "write" && (await ctx.store.repo(p.repo))) writable.push(p.repo);
    const named = writable.filter((repo) =>
        new RegExp(
            `(?:^|[^\\p{L}\\p{N}_-])${escapeRegExp(repo)}(?=$|[^\\p{L}\\p{N}_-])`,
            "iu",
        ).test(text),
    );
    if (named.length === 1) return named[0] as string;
    const own = preferred.find((repo) => writable.includes(repo));
    if (own) return own;
    return writable.length === 1 ? (writable[0] as string) : null;
}

// A plain task in its own worktree, started as the person; null when the project refuses it.
async function startTask(
    ctx: Ctx,
    repo: string,
    title: string,
    body: string,
): Promise<Task | null> {
    const req = Object.assign(
        Readable.from([
            Buffer.from(
                JSON.stringify({ repo, title: title.slice(0, TITLE_MAX), body, worktree: true }),
            ),
        ]),
        { method: "POST", url: "/api/tasks", headers: { "content-type": "application/json" } },
    ) as unknown as IncomingMessage;
    const home = ctx.actor ? userHome(ctx.cfg, ctx.actor.id) : ctx.cfg.installationHome;
    try {
        const answer = await tasksRoute(
            ctx.store,
            ctx.cfg,
            req,
            new URL("http://localhost/api/tasks"),
            ctx.actor,
            home,
        );
        return answer ? (answer[1] as Task) : null;
    } catch (error) {
        console.error(`space ${ctx.space.id}: a task for the chat could not start: ${error}`);
        return null;
    }
}

// OLIMP tells the agent in a chat what it did there with a task; it reads it in its next turn
// or look, unless the task moves out first.
const tell = (ctx: Ctx, goal: string | null, task: string, text: string) =>
    ctx.store.addSpaceMessage(ctx.space.id, goal, {
        role: "event",
        text,
        ref: task,
        queued: true,
    });

// Into a goal's chat, as the person's message there, for its agent's next turn.
async function passTo(ctx: Ctx, goal: Goal, text: string): Promise<Outcome> {
    await ctx.store.addSpaceMessage(ctx.space.id, goal.id, {
        role: "person",
        text,
        ref: ctx.source,
        author: ctx.actor?.id ?? null,
        queued: true,
    });
    return { kind: "passed", goal: goal.id, task: null };
}

// A task in an open goal; when OLIMP cannot tell the project, or it refuses the task, the
// request goes into the goal's chat and its agent starts it.
async function addTo(ctx: Ctx, goal: Goal, title: string, body: string, text: string) {
    const repos = (await goalTasks(ctx.store, ctx.space.id, goal.id)).map((task) => task.repo);
    const repo = await projectFor(ctx, text, repos);
    const task = repo ? await startTask(ctx, repo, title, body) : null;
    if (!task) return passTo(ctx, goal, text);
    await ctx.store.trackSpaceTask(ctx.space.id, task.id, true, goal.id);
    await tell(
        ctx,
        goal.id,
        task.id,
        `OLIMP started task ${task.id} ("${quote(task.title)}") in ${task.repo} for the ` +
            "person's request in the workspace's own chat. It is filed under this goal and you " +
            "follow it.",
    );
    return { kind: "added" as const, goal: goal.id, task: task.id };
}

// A task under no goal; null when OLIMP cannot tell the project or it refuses the task.
async function quickTask(ctx: Ctx, title: string, body: string, text: string) {
    const repo = await projectFor(ctx, text);
    const task = repo ? await startTask(ctx, repo, title, body) : null;
    if (!task) return null;
    await ctx.store.trackSpaceTask(ctx.space.id, task.id, true, null);
    await tell(
        ctx,
        null,
        task.id,
        `OLIMP started task ${task.id} ("${quote(task.title)}") in ${task.repo} for the ` +
            "person's request in this chat, filed under no goal. You follow it.",
    );
    return { kind: "task" as const, goal: null, task: task.id };
}

// A new open goal named after the request, which goes into its chat: its agent plans the steps.
async function newGoal(ctx: Ctx, title: string, text: string): Promise<Outcome> {
    const goal = await ctx.store.createGoal(ctx.space.id, {
        title: title.slice(0, TITLE_MAX),
        purpose: text.slice(0, MANAGER_GOAL_MAX),
        instructions: "",
        character: DEFAULT_CHARACTER,
    });
    await passTo(ctx, goal, text);
    return { kind: "goal", goal: goal.id, task: null };
}

const openGoal = async (ctx: Ctx, id: string | null) => {
    const goal = id ? await ctx.store.goal(id) : undefined;
    return goal && goal.space === ctx.space.id && goal.state === "open" ? goal : null;
};

// The options of an unclear request, recommended first: a new goal, the goal it shares a word
// with, and a quick task when OLIMP knows where one would run.
async function ask(
    ctx: Ctx,
    locale: Locale,
    plan: Extract<SayPlan, { kind: "ask" }>,
    near: Goal,
    text: string,
): Promise<{ question: SpaceQuestion; choices: SpaceRouteChoice[] }> {
    const label = (key: Parameters<typeof t>[1], params = {}) =>
        quote(t(locale, key, params), MANAGER_OPTION_MAX);
    const options: { choice: SpaceRouteChoice; label: string; description: string }[] = [
        {
            choice: "goal",
            label: label("say.newGoal"),
            description: t(locale, "say.newGoalNote", { title: quote(plan.title, 80) }),
        },
        {
            choice: "add",
            label: label("say.addTo", { goal: quote(near.title, 60) }),
            description: t(locale, "say.addToNote"),
        },
    ];
    if (await projectFor(ctx, text))
        options.push({
            choice: "task",
            label: label("say.quickTask"),
            description: t(locale, "say.quickTaskNote"),
        });
    const question = await ctx.store.addSpaceQuestion(
        ctx.space.id,
        null,
        t(locale, "say.question", { title: quote(plan.title, 160) }),
        options.map(({ label, description }) => ({ label, description })),
    );
    return { question, choices: options.map((o) => o.choice) };
}

// The open goals as the router reads them, with their tasks' titles.
async function sayGoals(store: Store, space: string): Promise<SayGoal[]> {
    const goals: SayGoal[] = [];
    for (const goal of await store.goals(space, ["open"]))
        goals.push({
            id: goal.id,
            title: goal.title,
            purpose: goal.purpose,
            tasks: (await goalTasks(store, space, goal.id)).map((task) => task.title),
        });
    return goals;
}

// Each request of a person's message in the workspace's own chat goes where it belongs, at once;
// the message is queued for the agent's turn when any of it stays with the agent.
export async function sayInSpace(
    store: Store,
    cfg: Config,
    space: Space,
    message: SpaceMessage,
    actor: User | null,
    locale: Locale,
): Promise<SpaceRoute[]> {
    const ctx: Ctx = { store, cfg, space, source: message.id, actor };
    const routes: SpaceRoute[] = [];
    const parts = planSay(await sayGoals(store, space.id), message.text);
    for (const [part, { text, plan }] of parts.entries()) {
        let outcome: Outcome = { kind: "answer", goal: null, task: null };
        let asked: { question: SpaceQuestion; choices: SpaceRouteChoice[] } | null = null;
        // A request OLIMP fails to route is not lost: it stays with the agent.
        try {
            const goal =
                "goal" in plan && plan.kind !== "talk" ? await openGoal(ctx, plan.goal) : null;
            if (plan.kind === "talk") outcome = { kind: "answer", goal: plan.goal, task: null };
            else if (plan.kind === "add" && goal)
                outcome = await addTo(ctx, goal, plan.title, plan.body, text);
            else if (plan.kind === "pass" && goal) outcome = await passTo(ctx, goal, text);
            else if (plan.kind === "task")
                outcome = (await quickTask(ctx, plan.title, plan.body, text)) ?? outcome;
            else if (plan.kind === "goal") outcome = await newGoal(ctx, plan.title, text);
            else if (plan.kind === "ask" && goal) {
                asked = await ask(ctx, locale, plan, goal, text);
                outcome = { kind: "asked", goal: goal.id, task: null };
            }
        } catch (error) {
            console.error(`space ${space.id}: routing a request failed: ${error}`);
        }
        routes.push(
            await store.addSpaceRoute(space.id, {
                message: message.id,
                part,
                text,
                ...outcome,
                question: asked?.question.id ?? null,
                choices: asked?.choices ?? [],
            }),
        );
    }
    if (routes.some((route) => route.kind === "answer"))
        await store.queueSpaceMessage(space.id, message.id);
    return routes;
}

// The person picked where an unclear request goes: OLIMP does it, as it would have at once. A
// goal that left open meanwhile, or a quick task OLIMP cannot start, makes a new goal instead.
export async function settleAsked(
    store: Store,
    cfg: Config,
    space: Space,
    route: SpaceRoute,
    question: SpaceQuestion,
    actor: User | null,
): Promise<SpaceRoute | undefined> {
    const ctx: Ctx = { store, cfg, space, source: route.message, actor };
    const picked = question.options.findIndex((o) => o.label === question.answer);
    const choice = route.choices[picked] ?? "goal";
    const title = sayTitle(route.text);
    const near = choice === "add" ? await openGoal(ctx, route.goal) : null;
    const outcome =
        (near ? await addTo(ctx, near, title, route.text, route.text) : null) ??
        (choice === "task" ? await quickTask(ctx, title, route.text, route.text) : null) ??
        (await newGoal(ctx, title, route.text));
    return store.updateSpaceRoute(route.id, outcome, "asked");
}

// Tells the agent in the chat a task moved into (a goal's, or the workspace's for none) that it
// follows it there now; with `request`, that the goal was made for that request, which the task
// already carries out. What OLIMP told about the task in the chat it left and no turn read yet
// leaves that chat's queue.
export async function tellMoved(
    store: Store,
    space: string,
    task: string,
    from: string | null,
    to: string | null,
    by: "person" | "agent",
    request?: string,
): Promise<void> {
    if (from === to) return;
    await store.unqueueSpaceEvents(space, from, task);
    const found = await store.task(task);
    await store.addSpaceMessage(space, to, {
        role: "event",
        text:
            `${by === "person" ? "The person" : "You"} moved task ${task}` +
            `${found ? ` ("${quote(found.title)}")` : ""} here from ` +
            `${from ? `the goal ${from}` : "under no goal"}; you follow it here now.` +
            (request === undefined
                ? ""
                : " This goal was made for the person's request in the workspace's own chat, " +
                  `which task ${task} already carries out, so do not start another task for ` +
                  `it. The request: "${quote(request, MANAGER_GOAL_MAX)}"`),
        ref: task,
        queued: true,
    });
}

// The task a request started moved, by the person or the agent: the route follows it.
export async function followMoved(
    store: Store,
    space: string,
    task: string,
    goal: string | null,
): Promise<void> {
    const route = await store.spaceRouteOfTask(space, task);
    if (route && route.goal !== goal)
        await store.updateSpaceRoute(route.id, {
            kind: goal ? "added" : "task",
            goal,
            moved: true,
        });
}

// The person moves the task a request started: to another open goal of the workspace (`goal`),
// under no goal (`goal: null`) or into a new goal named after the request (`newGoal`), whose chat
// gets the request in OLIMP's note with the task: not the person's message, which would wake its
// agent to start the same work again. The task is filed there and the route follows it.
export async function moveRoute(
    store: Store,
    space: Space,
    id: string,
    body: Record<string, unknown>,
): Promise<SpaceRoute> {
    const route = await store.spaceRoute(id);
    if (!route || route.space !== space.id)
        throw new HttpError(404, "space.routeNotFound", { route: id });
    const followed = route.task
        ? (await store.spaceTasks(space.id)).find((t) => t.task === route.task)
        : undefined;
    if (!route.task || !followed) throw new HttpError(409, "space.routeNotMovable");
    let target: Goal | null = null;
    let kind: SpaceRoute["kind"];
    if (body.newGoal === true && body.goal === undefined) {
        target = await store.createGoal(space.id, {
            title: sayTitle(route.text),
            purpose: route.text.slice(0, MANAGER_GOAL_MAX),
            instructions: "",
            character: DEFAULT_CHARACTER,
        });
        kind = "goal";
    } else if (body.goal === null && body.newGoal === undefined) kind = "task";
    else if (typeof body.goal === "string" && body.newGoal === undefined) {
        const goal = await store.goal(body.goal);
        if (!goal || goal.space !== space.id)
            throw new HttpError(404, "goal.notFound", { goal: body.goal });
        if (goal.state !== "open")
            throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
        target = goal;
        kind = "added";
    } else throw new HttpError(400, "space.invalidMove");
    const to = target?.id ?? null;
    await store.trackSpaceTask(space.id, route.task, false, to);
    await tellMoved(
        store,
        space.id,
        route.task,
        followed.goal,
        to,
        "person",
        kind === "goal" ? route.text : undefined,
    );
    const moved = await store.updateSpaceRoute(route.id, { kind, goal: to, moved: true });
    return moved as SpaceRoute;
}

// Routes as people read them: each with the title and state of the goal it went to.
export async function routesView(store: Store, routes: SpaceRoute[]) {
    const goals = new Map<string, Goal | undefined>();
    const out = [];
    for (const route of routes) {
        if (route.goal && !goals.has(route.goal))
            goals.set(route.goal, await store.goal(route.goal));
        const goal = route.goal ? goals.get(route.goal) : undefined;
        out.push({ ...route, goalTitle: goal?.title ?? null, goalState: goal?.state ?? null });
    }
    return out;
}
