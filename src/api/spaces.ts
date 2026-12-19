import type { IncomingMessage } from "node:http";
import { AGENT_SPECS } from "../agents.ts";
import type { Config } from "../config.ts";
import { HttpError, readJson, requireAdmin, text } from "../http.ts";
import { type Locale, localeFrom } from "../i18n.ts";
import {
    GOAL_MEMORY_KEY,
    GOAL_MEMORY_MAX,
    GOAL_MEMORY_TEXT_MAX,
    GOAL_STATES,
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
    MANAGER_PROJECTS_MAX,
    NAME_MAX,
    TITLE_MAX,
} from "../limits.ts";
import {
    accessOf,
    answerQuestion,
    automationRepo,
    changeGoalState,
    DEFAULT_CHARACTER,
    type Decision,
    decideCard,
    forgetSpace,
    MANAGER_AGENTS,
    mayServe,
    moveTask,
    queuedIn,
    removeGoalFiles,
    removeSpaceFiles,
    stopSpace,
    wakeSpace,
} from "../managers.ts";
import type {
    ChatScope,
    Goal,
    GoalInput,
    GoalMemoryEntry,
    GoalState,
    Space,
    SpaceAccess,
    SpaceInput,
    SpaceProject,
    SpaceRoute,
    Store,
    User,
} from "../store.ts";
import { userHome } from "../users.ts";
import { moveRoute, routesView, sayInSpace, settleAsked } from "./say.ts";
import { type Answer, agentOf, effortOf, modelOf, oneLineText, registered } from "./shared.ts";

const ID = "([0-9a-f]{12})";
const SPACE_PATH = new RegExp(
    `^/api/spaces/${ID}(?:/(messages|stop|check|goals|cards/${ID}/(approve|reject|dismiss)|questions/${ID}/answer|routes/${ID}/move))?$`,
);
const GOAL_PATH = new RegExp(
    `^/api/goals/${ID}(?:/(messages|memory(?:/([^/]+))?|tasks/${ID}|automations/${ID}))?$`,
);

// ---- Input ----

export function projectsOf(value: unknown): SpaceProject[] {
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
        return { repo, access: (access ?? "read") as SpaceAccess };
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

export function characterOf(value: unknown): string {
    if (typeof value !== "string" || !MANAGER_CHARACTER.test(value))
        throw new HttpError(400, "manager.invalidCharacter");
    return value;
}

function stateOf(value: unknown): GoalState {
    if (!GOAL_STATES.includes(value as GoalState))
        throw new HttpError(400, "goal.invalidState", { states: GOAL_STATES.join(", ") });
    return value as GoalState;
}

// A whole space from a body, over `current` for a change: what the body leaves out stays.
export async function spaceInput(
    store: Store,
    cfg: Config,
    home: string,
    body: Record<string, unknown>,
    current?: Space,
): Promise<SpaceInput> {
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

// A whole goal from a body (the title under `field`), over `current` for a change.
export function goalInput(
    body: Record<string, unknown>,
    current?: Goal,
    field = "title",
    purpose = "purpose",
): GoalInput {
    const has = (key: string) => body[key] !== undefined;
    const max = field === "title" ? TITLE_MAX : NAME_MAX;
    return {
        title: has(field)
            ? oneLineText(body[field], field, max)
            : (current?.title ?? oneLineText(body[field], field, max)),
        purpose: has(purpose)
            ? text(body[purpose], purpose, MANAGER_GOAL_MAX, false)
            : (current?.purpose ?? ""),
        instructions: has("instructions")
            ? text(body.instructions, "instructions", MANAGER_INSTRUCTIONS_MAX, false)
            : (current?.instructions ?? ""),
        character: has("character")
            ? characterOf(body.character)
            : (current?.character ?? DEFAULT_CHARACTER),
    };
}

export function pageOf(url: URL): { limit: number; before: number | undefined } {
    const before = url.searchParams.get("before");
    const limit = Number(url.searchParams.get("limit") ?? MANAGER_MESSAGES_PAGE);
    if (
        (before !== null && !/^\d{1,15}$/.test(before)) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > MANAGER_MESSAGES_MAX
    )
        throw new HttpError(400, "manager.invalidPage", { max: MANAGER_MESSAGES_MAX });
    return { limit, before: before === null ? undefined : Number(before) };
}

// ---- Views ----

// What the agent and OLIMP write to the person, not the person's own messages and answers, nor
// the `event`s OLIMP writes to the agent.
export const TOLD_ROLES = ["manager", "notice"];

// What waits in a chat and the latest the agent told the person there (the panel's time and
// unread mark).
export async function chatState(store: Store, space: string, scope: ChatScope) {
    const latest = await store.latestSpaceMessage(space, scope, TOLD_ROLES);
    return {
        queued: await queuedIn(store, space, scope),
        pendingCards: (await store.spaceCards(space, scope, ["pending"])).length,
        openQuestions: (await store.spaceQuestions(space, scope, true)).length,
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

// A space as people see it: its goals counted, and what waits in all its chats; `latest` is of
// its own chat.
async function spaceView(store: Store, space: Space) {
    const goals = await store.goals(space.id);
    const own = await chatState(store, space.id, { goal: null });
    const all = await chatState(store, space.id, {});
    return {
        ...space,
        goalCount: goals.length,
        openGoals: goals.filter((g) => g.state === "open").length,
        queued: all.queued,
        pendingCards: all.pendingCards,
        openQuestions: all.openQuestions,
        latest: own.latest,
    };
}

export type SpaceView = Awaited<ReturnType<typeof spaceView>>;
export type GoalView = Awaited<ReturnType<typeof goalView>>;
export type TrackedTask = Awaited<ReturnType<typeof trackedTasks>>[number];
export type GoalAutomationView = Awaited<ReturnType<typeof goalAutomations>>[number];
// GET /api/spaces/:id and GET /api/goals/:id.
export type SpaceDetail = SpaceView & { goals: GoalView[]; tasks: TrackedTask[] };
export type GoalDetail = Omit<GoalView, "tasks" | "memory"> & {
    tasks: TrackedTask[];
    automations: GoalAutomationView[];
    memory: GoalMemoryEntry[];
};

async function goalView(store: Store, goal: Goal) {
    return {
        ...goal,
        ...(await chatState(store, goal.space, { goal: goal.id })),
        tasks: (await store.spaceTasks(goal.space, { goal: goal.id })).length,
        memory: (await store.goalMemory(goal.id)).length,
    };
}

// The tasks a space follows in a chat, each as it is now; a deleted task is left out.
export async function trackedTasks(store: Store, space: string, scope: ChatScope = {}) {
    const tasks = [];
    for (const tracked of await store.spaceTasks(space, scope)) {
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

// The automations serving a goal, each with its name and whether it is on.
async function goalAutomations(store: Store, goal: Goal) {
    const list = [];
    for (const link of await store.goalAutomations(goal.space, goal.id)) {
        const automation = await store.automation(link.automation);
        if (automation) list.push({ ...link, name: automation.name, enabled: automation.enabled });
    }
    return list;
}

const ownerKey = (actor: User | null) => actor?.id ?? null;

// Whether the caller sees a space: its own, and for an admin one made before accounts, which
// rests until an admin deletes it (it has no one whose login it could run on).
export const sees = (space: Space, actor: User | null) =>
    !actor || space.author === actor.id || (space.author === null && actor.role === "admin");

// The caller's own space: another account's is not found.
export async function ownSpace(store: Store, id: string, actor: User | null): Promise<Space> {
    const space = await store.space(id);
    if (!space || !sees(space, actor)) throw new HttpError(404, "space.notFound", { space: id });
    return space;
}

// A goal of one of the caller's spaces, with its space.
export async function ownGoal(
    store: Store,
    id: string,
    actor: User | null,
): Promise<{ goal: Goal; space: Space }> {
    const goal = await store.goal(id);
    const space = goal ? await store.space(goal.space) : undefined;
    if (!goal || !space || !sees(space, actor))
        throw new HttpError(404, "goal.notFound", { goal: id });
    return { goal, space };
}

// Deletes a space with everything of it once its loop ended; its tasks and automations stay.
export async function dropSpace(store: Store, cfg: Config, id: string): Promise<void> {
    await forgetSpace(id);
    await store.deleteSpace(id);
    removeSpaceFiles(cfg, id);
}

// Stopping a turn of the goal's own chat first; a look of the whole space goes on.
export async function dropGoal(store: Store, cfg: Config, goal: Goal): Promise<void> {
    if ((await store.space(goal.space))?.turn?.goal === goal.id) stopSpace(goal.space);
    await store.deleteGoal(goal.id);
    removeGoalFiles(cfg, goal.space, goal.id);
}

// A person's message in a chat, which starts a turn there; only an open goal takes one. In the
// workspace's own chat each of its requests first goes where it belongs (src/api/say.ts), and
// only what stays with the agent starts a turn; `route: false` sends it all to the agent.
export async function postMessage(
    store: Store,
    cfg: Config,
    space: Space,
    goal: Goal | null,
    body: Record<string, unknown>,
    actor: User | null,
    locale: Locale = "en",
) {
    if (goal && goal.state !== "open")
        throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
    const said = text(body.text, "text", MANAGER_MESSAGE_MAX);
    if (body.route !== undefined && typeof body.route !== "boolean")
        throw new HttpError(400, "space.invalidRoute");
    // One made before accounts rests once they exist: nothing starts work for it.
    const routing = !goal && body.route !== false && (!!space.author || !(await store.hasUsers()));
    const message = await store.addSpaceMessage(space.id, goal?.id ?? null, {
        role: "person",
        text: said,
        author: ownerKey(actor),
        queued: !routing,
    });
    let routes: SpaceRoute[] = [];
    if (routing)
        try {
            routes = await sayInSpace(store, cfg, space, message, actor, locale);
        } catch (error) {
            // Never lost: what OLIMP could not route, the agent reads whole.
            console.error(`space ${space.id}: routing a message failed: ${error}`);
            await store.queueSpaceMessage(space.id, message.id);
            routes = [];
        }
    wakeSpace(store, cfg, space.id);
    if (!routing) return message;
    const left = !routes.length || routes.some((route) => route.kind === "answer");
    return {
        ...message,
        status: left ? ("queued" as const) : null,
        routes: await routesView(store, routes),
    };
}

// A decision on a card of the space; `card.goal` must be one of `chats` when given.
export async function decide(
    store: Store,
    cfg: Config,
    space: Space,
    cardId: string,
    decision: Decision,
    actor: User | null,
    chats?: (string | null)[],
) {
    const found = await store.spaceCard(cardId);
    if (!found || found.space !== space.id || (chats && !chats.includes(found.goal)))
        throw new HttpError(404, "manager.cardNotFound", { card: cardId });
    // Merging asks of a person what the merge route asks: an admin.
    if (found.kind === "merge" && decision === "approve") requireAdmin(actor);
    return decideCard(store, cfg, space, found, decision, actor);
}

export async function answer(
    store: Store,
    cfg: Config,
    space: Space,
    questionId: string,
    body: Record<string, unknown>,
    actor: User | null,
    chats?: (string | null)[],
) {
    const found = await store.spaceQuestion(questionId);
    if (!found || found.space !== space.id || (chats && !chats.includes(found.goal)))
        throw new HttpError(404, "manager.questionNotFound", { question: questionId });
    // An answer starts a turn in the question's chat, which only an open goal takes.
    const goal = found.goal ? await store.goal(found.goal) : null;
    if (goal && goal.state !== "open")
        throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
    // OLIMP's own question of where a request goes: OLIMP carries the pick out, no turn.
    const route = await store.spaceRouteOfQuestion(found.id);
    const answered = await answerQuestion(
        store,
        found,
        text(body.answer, "answer", MANAGER_OPTION_MAX),
        actor,
        !route,
    );
    if (route)
        try {
            await settleAsked(store, cfg, space, route, answered.question, actor);
        } catch (error) {
            // The pick is not lost: the agent hears it with why OLIMP could not do it.
            console.error(`space ${space.id}: carrying out a pick failed: ${error}`);
            await store.updateSpaceRoute(route.id, { kind: "answer" }, "asked");
            await store.addSpaceMessage(space.id, null, {
                role: "event",
                text:
                    `OLIMP could not carry out the person's pick for the request "${route.text}": ` +
                    `${error instanceof Error ? error.message : String(error)}. It is yours now.`,
                queued: true,
            });
            await store.queueSpaceMessage(space.id, answered.message.id);
        }
    wakeSpace(store, cfg, space.id);
    return answered.question;
}

// ---- Routes ----

// Spaces of the calling account (every one without accounts), their goals, chats, cards and
// questions.
export async function spacesRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    url: URL,
    actor: User | null,
): Promise<Answer | undefined> {
    const path = url.pathname;
    if (path === "/api/spaces/say" && req.method === "POST") return sayNew(store, cfg, req, actor);
    if (path === "/api/spaces" || SPACE_PATH.test(path))
        return spaceRoute(store, cfg, req, url, actor);
    if (GOAL_PATH.test(path)) return goalRoute(store, cfg, req, url, actor);
    return undefined;
}

async function spaceRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    url: URL,
    actor: User | null,
): Promise<Answer | undefined> {
    const path = url.pathname;
    const method = req.method;
    const home = actor ? userHome(cfg, actor.id) : cfg.installationHome;
    if (path === "/api/spaces") {
        if (method === "GET") {
            const spaces = (await store.spaces()).filter((s) => sees(s, actor));
            return [200, await Promise.all(spaces.map((s) => spaceView(store, s)))];
        }
        if (method === "POST") {
            const input = await spaceInput(store, cfg, home, await readJson(req));
            return [201, await spaceView(store, await store.createSpace(input, ownerKey(actor)))];
        }
        return undefined;
    }
    const [, id = "", action, card, decision, question, route] = SPACE_PATH.exec(path) ?? [];
    const space = await ownSpace(store, id, actor);
    const locale = localeFrom(req.headers["accept-language"]);
    if (!action) {
        if (method === "GET") {
            const goals = await store.goals(id);
            return [
                200,
                {
                    ...(await spaceView(store, space)),
                    goals: await Promise.all(goals.map((g) => goalView(store, g))),
                    tasks: await trackedTasks(store, id),
                },
            ];
        }
        if (method === "PATCH") {
            const input = await spaceInput(store, cfg, home, await readJson(req), space);
            return [200, await spaceView(store, (await store.updateSpace(id, input)) as Space)];
        }
        if (method === "DELETE") {
            await dropSpace(store, cfg, id);
            return [200, space];
        }
        return undefined;
    }
    if (action === "messages") {
        if (method === "GET") {
            const { limit, before } = pageOf(url);
            const messages = await store.spaceMessages(id, { goal: null }, limit, before);
            const routes = await store.spaceRoutes(
                id,
                messages.map((m) => m.id),
            );
            return [
                200,
                {
                    messages,
                    // What became of each request of the person's messages on this page.
                    routes: await routesView(store, routes),
                    cards: await store.spaceCards(id),
                    questions: await store.spaceQuestions(id),
                    turn: space.turn,
                },
            ];
        }
        if (method === "POST")
            return [
                201,
                await postMessage(store, cfg, space, null, await readJson(req), actor, locale),
            ];
        return undefined;
    }
    if (action === "goals") {
        if (method === "GET") {
            const raw = url.searchParams.get("state");
            const states = raw ? raw.split(",").map(stateOf) : undefined;
            const goals = await store.goals(id, states);
            return [200, await Promise.all(goals.map((g) => goalView(store, g)))];
        }
        if (method === "POST") {
            const goal = await store.createGoal(id, goalInput(await readJson(req)));
            return [201, await goalView(store, goal)];
        }
        return undefined;
    }
    if (method !== "POST") return undefined;
    if (action === "stop") return [200, { stopped: stopSpace(id) }];
    if (action === "check") {
        wakeSpace(store, cfg, id, true);
        return [202, { checking: true }];
    }
    if (card && decision)
        return [200, await decide(store, cfg, space, card, decision as Decision, actor)];
    if (question)
        return [200, await answer(store, cfg, space, question, await readJson(req), actor)];
    if (route) {
        const moved = await moveRoute(store, cfg, space, route, await readJson(req), actor);
        return [200, (await routesView(store, [moved]))[0]];
    }
    return undefined;
}

// "Say something" with no workspace yet: the caller's workspace for the project (the one with
// the fewest projects, then the newest), or a new one named after it, takes the message.
async function sayNew(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    actor: User | null,
): Promise<Answer> {
    const body = await readJson(req);
    const repo = await registered(store, body.repo);
    const said = text(body.text, "text", MANAGER_MESSAGE_MAX);
    const access = body.access ?? "write";
    if (access !== "write" && access !== "read") throw new HttpError(400, "space.invalidAccess");
    const home = actor ? userHome(cfg, actor.id) : cfg.installationHome;
    const [found] = (await store.spaces())
        .filter((s) => s.author === ownerKey(actor) && accessOf(s, repo))
        .sort(
            (a, b) =>
                a.projects.length - b.projects.length || b.updatedAt.localeCompare(a.updatedAt),
        );
    const space =
        found ??
        (await store.createSpace(
            await spaceInput(store, cfg, home, {
                name: repo.slice(0, NAME_MAX),
                projects: [{ repo, access }],
            }),
            ownerKey(actor),
        ));
    const message = await postMessage(
        store,
        cfg,
        space,
        null,
        { text: said },
        actor,
        localeFrom(req.headers["accept-language"]),
    );
    return [found ? 200 : 201, { space: await spaceView(store, space), created: !found, message }];
}

async function goalRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    url: URL,
    actor: User | null,
): Promise<Answer | undefined> {
    const method = req.method;
    const [, id = "", action, key, task, automation] = GOAL_PATH.exec(url.pathname) ?? [];
    const { goal, space } = await ownGoal(store, id, actor);
    if (!action) {
        if (method === "GET")
            return [
                200,
                {
                    ...(await goalView(store, goal)),
                    tasks: await trackedTasks(store, space.id, { goal: id }),
                    automations: await goalAutomations(store, goal),
                    memory: await store.goalMemory(id),
                },
            ];
        if (method === "PATCH") {
            const body = await readJson(req);
            const state = body.state !== undefined ? stateOf(body.state) : undefined;
            const input = goalInput(body, goal);
            await store.updateGoal(id, input);
            const changed =
                state && state !== goal.state
                    ? await changeGoalState(
                          store,
                          id,
                          state,
                          { actor, agent: false },
                          body.resumeAutomations === true,
                      )
                    : undefined;
            const now = (await store.goal(id)) as Goal;
            return [
                200,
                { ...(await goalView(store, now)), pausedAutomations: changed?.automations ?? [] },
            ];
        }
        if (method === "DELETE") {
            await dropGoal(store, cfg, goal);
            return [200, goal];
        }
        return undefined;
    }
    if (action === "messages") {
        if (method === "GET") {
            const { limit, before } = pageOf(url);
            const scope = { goal: id };
            return [
                200,
                {
                    messages: await store.spaceMessages(space.id, scope, limit, before),
                    cards: await store.spaceCards(space.id, scope),
                    questions: await store.spaceQuestions(space.id, scope),
                    turn: space.turn,
                },
            ];
        }
        if (method === "POST")
            return [201, await postMessage(store, cfg, space, goal, await readJson(req), actor)];
        return undefined;
    }
    if (action === "memory" && !key)
        return method === "GET" ? [200, await store.goalMemory(id)] : undefined;
    if (action.startsWith("memory/")) {
        if (!GOAL_MEMORY_KEY.test(key ?? "")) throw new HttpError(400, "goal.invalidKey");
        return memoryRoute(store, req, goal, key as string, actor, false);
    }
    if (task) {
        if (method === "PUT") {
            const found = await store.task(task);
            if (!found) throw new HttpError(404, "task.notFound", { task });
            if (!accessOf(space, found.repo))
                throw new HttpError(400, "goal.outsideSpace", { repo: found.repo });
            if (goal.state !== "open")
                throw new HttpError(409, "goal.notOpen", { goal: id, state: goal.state });
            // A task the workspace follows moves here (its chat hears of it); another starts
            // being followed here.
            if ((await store.spaceTasks(space.id)).some((t) => t.task === task))
                await moveTask(store, space.id, task, id, "person");
            else await store.trackSpaceTask(space.id, task, false, id);
            return [200, await trackedTasks(store, space.id, { goal: id })];
        }
        if (method === "DELETE") {
            const filed = (await store.spaceTasks(space.id, { goal: id })).some(
                (t) => t.task === task,
            );
            if (!filed) throw new HttpError(404, "goal.taskNotFiled", { task });
            await moveTask(store, space.id, task, null, "person");
            return [200, await trackedTasks(store, space.id, { goal: id })];
        }
        return undefined;
    }
    if (automation) {
        if (method === "PUT") {
            const found = await store.automation(automation);
            const repo = found ? await automationRepo(store, found) : null;
            if (!found || !repo)
                throw new HttpError(404, "manager.automationNotFound", { automation });
            if (!accessOf(space, repo)) throw new HttpError(400, "goal.outsideSpace", { repo });
            // As approving a card that would turn it on for this goal.
            await mayServe(store, space.id, automation, goal);
            // Refused only when a change overtook the check: it tells which.
            if (!(await store.linkGoalAutomation(space.id, id, automation))) {
                await mayServe(store, space.id, automation, (await store.goal(id)) ?? null);
                throw new HttpError(409, "goal.automationElsewhere", { automation });
            }
            return [200, await goalAutomations(store, goal)];
        }
        if (method === "DELETE") {
            if (!(await store.unlinkGoalAutomation(id, automation)))
                throw new HttpError(404, "goal.automationNotLinked", { automation });
            return [200, await goalAutomations(store, goal)];
        }
    }
    return undefined;
}

// Writing and dropping an entry of a goal's memory, by a person or the goal's agent.
export async function memoryRoute(
    store: Store,
    req: IncomingMessage,
    goal: Goal,
    key: string,
    actor: User | null,
    byAgent: boolean,
): Promise<Answer | undefined> {
    if (req.method === "PUT") {
        const body = await readJson(req);
        const entry = await store.setGoalMemory(
            goal.id,
            key,
            oneLineText(body.text, "text", GOAL_MEMORY_TEXT_MAX),
            byAgent ? null : ownerKey(actor),
            byAgent,
            GOAL_MEMORY_MAX,
        );
        if (!entry) throw new HttpError(409, "goal.memoryFull", { max: GOAL_MEMORY_MAX });
        return [200, entry];
    }
    if (req.method === "DELETE") {
        if (!(await store.deleteGoalMemory(goal.id, key)))
            throw new HttpError(404, "goal.memoryNotFound", { key });
        return [200, await store.goalMemory(goal.id)];
    }
    return undefined;
}
