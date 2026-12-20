import type { IncomingMessage } from "node:http";
import { AGENT_SPECS, type AgentName, DEFAULT_LOGIN, LOGIN_NAME } from "../agents.ts";
import type { Config } from "../config.ts";
import { HttpError, readJson, requireAdmin, text } from "../http.ts";
import { type Locale, localeFrom } from "../i18n.ts";
import {
    GOAL_KINDS,
    GOAL_MEMORY_KEY,
    GOAL_MEMORY_MAX,
    GOAL_MEMORY_TEXT_MAX,
    GOAL_STATES,
    MANAGER_CHARACTER,
    MANAGER_GOAL_MAX,
    MANAGER_INSTRUCTIONS_MAX,
    MANAGER_MESSAGE_MAX,
    MANAGER_MESSAGES_MAX,
    MANAGER_MESSAGES_PAGE,
    MANAGER_OPTION_MAX,
    MANAGER_PROJECTS_MAX,
    NAME_MAX,
    SPACE_AUTONOMY,
    SPACE_BACKUPS_MAX,
    SPACE_FAILBACK,
    SPACE_MERGES,
    SPACE_NOTIFY,
    SPACE_STATES,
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
    ownerMerges,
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
    SpaceAgentSlot,
    SpaceInput,
    SpaceProject,
    SpaceRoute,
    Store,
    User,
} from "../store.ts";
import { agentLogins, userHome } from "../users.ts";
import { scheduled } from "./automations.ts";
import { moveRoute, routesView, sayInSpace, settleAsked } from "./say.ts";
import { type Answer, agentOf, effortOf, modelOf, oneLineText, registered } from "./shared.ts";

const ID = "([0-9a-f]{12})";
const SPACE_PATH = new RegExp(
    `^/api/spaces/${ID}(?:/(messages|stop|check|goals|seen|visit|routines|cards/${ID}/(approve|reject|dismiss)|questions/${ID}/answer|routes/${ID}/move|memory(?:/([^/]+))?))?$`,
);
const GOAL_PATH = new RegExp(
    `^/api/goals/${ID}(?:/(messages|memory(?:/([^/]+))?|tasks/${ID}|automations/${ID}))?$`,
);

// ---- Input ----

// The account a workspace runs for (null: no accounts).
async function ownerOf(store: Store, space: Space): Promise<User | null> {
    return space.author ? ((await store.user(space.author)) ?? null) : null;
}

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

// One of `values` for `field`.
function oneOf<T extends string>(value: unknown, field: string, values: readonly T[]): T {
    if (!values.includes(value as T))
        throw new HttpError(400, "space.invalidSetting", { field, values: values.join(", ") });
    return value as T;
}

// A login of the owner's agent, by its name (null or the default one's name: their default).
async function loginOf(
    cfg: Config,
    owner: string | null,
    agent: AgentName,
    value: unknown,
): Promise<string | null> {
    if (value === undefined || value === null || value === DEFAULT_LOGIN) return null;
    const known =
        typeof value === "string" && LOGIN_NAME.test(value)
            ? (await agentLogins(cfg, owner, agent)).some((login) => login.name === value)
            : false;
    if (!known)
        throw new HttpError(400, "space.unknownLogin", {
            login: String(value).slice(0, 40),
            agent: AGENT_SPECS[agent].label,
        });
    return value as string;
}

const managerAgent = (value: unknown): AgentName => {
    const agent = agentOf(value);
    if (!MANAGER_AGENTS.includes(agent))
        throw new HttpError(400, "manager.agentUnsupported", {
            agent: AGENT_SPECS[agent].label,
            agents: MANAGER_AGENTS.join(", "),
        });
    return agent;
};

// The agents a workspace falls back on, each an agent with its model, level and login.
async function backupsOf(
    store: Store,
    cfg: Config,
    home: string,
    owner: string | null,
    value: unknown,
): Promise<SpaceAgentSlot[]> {
    if (!Array.isArray(value) || value.length > SPACE_BACKUPS_MAX)
        throw new HttpError(400, "space.invalidBackups", { max: SPACE_BACKUPS_MAX });
    const list: SpaceAgentSlot[] = [];
    for (const entry of value) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
            throw new HttpError(400, "space.invalidBackups", { max: SPACE_BACKUPS_MAX });
        const slot = entry as Record<string, unknown>;
        const agent = managerAgent(slot.agent);
        const model = modelOf(slot.model);
        list.push({
            agent,
            model,
            effort: await effortOf(store, cfg, home, slot.effort, agent, model),
            login: await loginOf(cfg, owner, agent, slot.login),
        });
    }
    return list;
}

// A whole space from a body, over `current` for a change: what the body leaves out stays.
// `owner` is the account whose logins the agents run on (null: the installation's).
export async function spaceInput(
    store: Store,
    cfg: Config,
    home: string,
    body: Record<string, unknown>,
    current?: Space,
    owner: string | null = current?.author ?? null,
): Promise<SpaceInput> {
    const has = (key: string) => body[key] !== undefined;
    const projects = has("projects") ? projectsOf(body.projects) : (current?.projects ?? []);
    for (const { repo } of has("projects") ? projects : [])
        if (!(await store.repo(repo))) throw new HttpError(400, "repo.notRegistered", { repo });
    const agent = has("agent") ? managerAgent(body.agent) : (current?.agent ?? "claude");
    const model = has("model") ? modelOf(body.model) : (current?.model ?? null);
    // A new agent or model drops a level it may not take, as a continuation does.
    const effort = has("effort")
        ? await effortOf(store, cfg, home, body.effort, agent, model)
        : current && current.agent === agent && current.model === model
          ? current.effort
          : null;
    // Another agent has logins of its own.
    const login = has("login")
        ? await loginOf(cfg, owner, agent, body.login)
        : current && current.agent === agent
          ? current.login
          : null;
    return {
        name: has("name")
            ? oneLineText(body.name, "name", NAME_MAX)
            : (current?.name ?? oneLineText(body.name, "name", NAME_MAX)),
        instructions: has("instructions")
            ? text(body.instructions, "instructions", MANAGER_INSTRUCTIONS_MAX, false)
            : (current?.instructions ?? ""),
        projects,
        agent,
        model,
        effort,
        login,
        backups: has("backups")
            ? await backupsOf(store, cfg, home, owner, body.backups)
            : (current?.backups ?? []),
        failback: has("failback")
            ? oneOf(body.failback, "failback", SPACE_FAILBACK)
            : (current?.failback ?? "auto"),
        character: has("character")
            ? characterOf(body.character)
            : (current?.character ?? DEFAULT_CHARACTER),
        autonomy: has("autonomy")
            ? oneOf(body.autonomy, "autonomy", SPACE_AUTONOMY)
            : (current?.autonomy ?? "routine"),
        notify: has("notify")
            ? oneOf(body.notify, "notify", SPACE_NOTIFY)
            : (current?.notify ?? "decisions"),
        merges: has("merges")
            ? oneOf(body.merges, "merges", SPACE_MERGES)
            : (current?.merges ?? "card"),
        followUp: has("followUp") ? flag(body.followUp, "followUp") : (current?.followUp ?? true),
        cancelAny: has("cancelAny")
            ? flag(body.cancelAny, "cancelAny")
            : (current?.cancelAny ?? false),
    };
}

function flag(value: unknown, field: string): boolean {
    if (typeof value !== "boolean")
        throw new HttpError(400, "space.invalidSetting", { field, values: "true, false" });
    return value;
}

// A goal's own setting over its workspace's, or null to follow the workspace.
function overrideOf<T extends string>(
    value: unknown,
    field: string,
    values: readonly T[],
): T | null {
    return value === null ? null : oneOf(value, field, values);
}

// Merging at once is an admin's, as merging is: only a workspace whose owner may merge takes it
// (`owner` null: no accounts).
export function mayMergeAuto(input: { merges: string | null }, owner: User | null): void {
    if (input.merges === "auto" && !ownerMerges(owner))
        throw new HttpError(403, "space.autoMergeNeedsAdmin");
}

// The agent that answers now: 0 the first, else a backup's number.
function slotOf(value: unknown, input: Pick<SpaceInput, "backups">): number {
    if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > input.backups.length
    )
        throw new HttpError(400, "space.invalidSlot", { max: input.backups.length });
    return value;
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
        kind: has("kind") ? oneOf(body.kind, "kind", GOAL_KINDS) : (current?.kind ?? "ongoing"),
        autonomy: has("autonomy")
            ? overrideOf(body.autonomy, "autonomy", SPACE_AUTONOMY)
            : (current?.autonomy ?? null),
        merges: has("merges")
            ? overrideOf(body.merges, "merges", SPACE_MERGES)
            : (current?.merges ?? null),
        notify: has("notify")
            ? overrideOf(body.notify, "notify", SPACE_NOTIFY)
            : (current?.notify ?? null),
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
// With `preview`, the latest comes with the start of its text (the sidebar's line under a
// workspace).
export async function chatState(store: Store, space: string, scope: ChatScope, preview = false) {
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
                  ...(preview && { text: latest.text.slice(0, PREVIEW_MAX) }),
              }
            : null,
    };
}

const PREVIEW_MAX = 200;

// Whose marks of what was seen a request reads and writes: the account's, '' without accounts.
const viewerOf = (actor: User | null) => actor?.id ?? "";

// What the viewer saw in each chat of a space (`""` the space's own) and when it last opened it.
async function seenOf(store: Store, space: string, actor: User | null) {
    const rows = await store.spaceSeen(viewerOf(actor), space);
    const seq = new Map(rows.map((row) => [row.goal ?? "", row.seq]));
    return {
        seq: (goal: string | null) => seq.get(goal ?? "") ?? 0,
        visitedAt: rows.find((row) => row.goal === null)?.visitedAt ?? null,
    };
}

type Seen = Awaited<ReturnType<typeof seenOf>>;

// A space as people see it: its goals counted, and what waits in all its chats; `latest` is of
// its own chat, `seen` the latest message the viewer read there and `visitedAt` when the viewer
// last opened the space.
async function spaceView(store: Store, space: Space, actor: User | null, known?: Seen) {
    const goals = await store.goals(space.id);
    const own = await chatState(store, space.id, { goal: null }, true);
    const all = await chatState(store, space.id, {});
    const seen = known ?? (await seenOf(store, space.id, actor));
    return {
        ...space,
        memory: (await store.spaceMemory(space.id)).length,
        goalCount: goals.length,
        openGoals: goals.filter((g) => g.state === "open").length,
        queued: all.queued,
        pendingCards: all.pendingCards,
        openQuestions: all.openQuestions,
        latest: own.latest,
        // The panel's notification of what the agent marked important, in any chat.
        important: await importantOf(store, space.id),
        seen: seen.seq(null),
        visitedAt: seen.visitedAt,
    };
}

// The agent's answer with its headline, or a status card OLIMP marked (a failed task, a watched
// pull request with failing checks or a conflict), which the panel words itself.
async function importantOf(store: Store, space: string) {
    const found = await store.latestImportant(space);
    if (!found) return null;
    const notice = found.role === "notice" && found.notice ? found.notice : null;
    return {
        seq: found.seq,
        goal: found.goal,
        headline: notice ? null : found.headline || found.text.slice(0, PREVIEW_MAX),
        notice: notice ? { kind: notice, text: found.text } : null,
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

// A goal as people see it; `seen` is the latest message of its chat the viewer read.
async function goalView(store: Store, goal: Goal, seen: Seen) {
    return {
        ...goal,
        ...(await chatState(store, goal.space, { goal: goal.id })),
        tasks: (await store.spaceTasks(goal.space, { goal: goal.id })).length,
        memory: (await store.goalMemory(goal.id)).length,
        seen: seen.seq(goal.id),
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

// ---- What the viewer saw, the routines and what waits ----

// The latest message the viewer read in a chat of the space (`goal` null for its own); the mark
// only moves forward.
async function markSeen(
    store: Store,
    space: Space,
    body: Record<string, unknown>,
    actor: User | null,
) {
    const goal = body.goal ?? null;
    if (goal !== null && typeof goal !== "string") throw new HttpError(400, "space.invalidSeen");
    if (goal !== null && (await store.goal(goal))?.space !== space.id)
        throw new HttpError(404, "goal.notFound", { goal });
    const seq = body.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0)
        throw new HttpError(400, "space.invalidSeen");
    const marked = await store.markSpaceSeen(viewerOf(actor), space.id, goal, seq);
    return { goal, seq: marked.seq };
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// The routines of a space, as in Cezar: every automation of its projects that serves no other
// workspace's goal, and those serving its goals wherever they run, each with the goal it serves
// (null: none yet), its latest task or run and what the last seven days cost.
// Every automation with its project, the goal it serves anywhere and, read once when first
// asked, its week: For you reads the routines of every workspace from one of these.
async function automationsOnce(store: Store) {
    const since = new Date(Date.now() - WEEK_MS).toISOString();
    const list = [];
    for (const automation of await store.automations()) {
        let activity: ReturnType<Store["automationActivity"]> | undefined;
        list.push({
            automation,
            repo: await automationRepo(store, automation),
            served: !!(await store.goalAutomation(automation.id)),
            activity: () => {
                activity ??= store.automationActivity(automation.id, since);
                return activity;
            },
        });
    }
    return list;
}

async function routinesView(
    store: Store,
    space: Space,
    every?: Awaited<ReturnType<typeof automationsOnce>>,
) {
    const links = new Map(
        (await store.goalAutomations(space.id)).map((link) => [link.automation, link]),
    );
    const routines = [];
    for (const { automation, repo, served, activity: week } of every ??
        (await automationsOnce(store))) {
        const link = links.get(automation.id);
        if (!link && (!repo || !accessOf(space, repo) || served)) continue;
        const activity = await week();
        routines.push({
            ...scheduled(automation),
            repo,
            goal: link?.goal ?? null,
            pausedWithGoal: link?.pausedWithGoal ?? false,
            last: activity.last,
            week: { runs: activity.runs, failed: activity.failed, costUsd: activity.costUsd },
        });
    }
    return routines;
}

export type RoutineView = Awaited<ReturnType<typeof routinesView>>[number];

// What waits for the person in all their workspaces at once, as Cezar's For you: the cards to
// decide and questions to answer (the oldest first), the chats where the agent or OLIMP wrote
// since the person last read them, the routines whose latest run failed, and the goals by title.
async function waitingView(store: Store, actor: User | null) {
    const items = [];
    const unread = [];
    const failing = [];
    // Every goal by its title, for the cards that name another goal (a move).
    const named: { id: string; title: string; space: string }[] = [];
    const listed = new Set<string>();
    let every: Awaited<ReturnType<typeof automationsOnce>> | undefined;
    for (const space of (await store.spaces()).filter((s) => sees(s, actor))) {
        const goals = await store.goals(space.id);
        const seen = await seenOf(store, space.id, actor);
        const where = { id: space.id, name: space.name, character: space.character };
        named.push(...goals.map((g) => ({ id: g.id, title: g.title, space: g.space })));
        const goalOf = (id: string | null) => {
            const goal = id ? goals.find((g) => g.id === id) : undefined;
            return goal
                ? { id: goal.id, title: goal.title, character: space.character, state: goal.state }
                : null;
        };
        for (const card of await store.spaceCards(space.id, {}, ["pending"]))
            items.push({
                kind: "card" as const,
                at: card.createdAt,
                space: where,
                goal: goalOf(card.goal),
                card,
            });
        for (const question of await store.spaceQuestions(space.id, {}, true))
            items.push({
                kind: "question" as const,
                at: question.createdAt,
                space: where,
                goal: goalOf(question.goal),
                question,
            });
        for (const chat of [null, ...goals.map((g) => g.id)]) {
            const latest = await store.latestSpaceMessage(space.id, { goal: chat }, TOLD_ROLES);
            if (!latest || latest.seq <= seen.seq(chat)) continue;
            unread.push({
                space: where,
                goal: goalOf(chat),
                latest: {
                    seq: latest.seq,
                    role: latest.role,
                    notice: latest.notice,
                    text: latest.text.slice(0, 300),
                    createdAt: latest.createdAt,
                },
            });
        }
        // A routine of projects two workspaces share shows once, under the first.
        every ??= await automationsOnce(store);
        for (const routine of await routinesView(store, space, every)) {
            if (!routine.enabled || routine.last?.status !== "failed" || listed.has(routine.id))
                continue;
            listed.add(routine.id);
            failing.push({
                space: where,
                goal: goalOf(routine.goal),
                automation: { id: routine.id, name: routine.name },
                last: routine.last,
            });
        }
    }
    return {
        items: items.sort((a, b) => a.at.localeCompare(b.at)),
        // The newest first; `seq` orders two written in the same millisecond.
        unread: unread.sort(
            (a, b) =>
                b.latest.createdAt.localeCompare(a.latest.createdAt) || b.latest.seq - a.latest.seq,
        ),
        failing,
        goals: named,
    };
}

export type WaitingView = Awaited<ReturnType<typeof waitingView>>;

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

// A paused or closed workspace takes nothing that would start a turn.
export function mustBeActive(space: Space): void {
    if (space.state !== "active")
        throw new HttpError(409, "space.notActive", { space: space.name, state: space.state });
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
    // A paused workspace holds the message for its agent, unrouted, until it is resumed (as
    // Cezar's "Say something" does); only OLIMP's own "Say something" asks for it.
    hold = false,
) {
    if (!(hold && space.state === "paused")) mustBeActive(space);
    if (goal && goal.state !== "open")
        throw new HttpError(409, "goal.notOpen", { goal: goal.id, state: goal.state });
    const said = text(body.text, "text", MANAGER_MESSAGE_MAX);
    if (body.route !== undefined && typeof body.route !== "boolean")
        throw new HttpError(400, "space.invalidRoute");
    if (space.state !== "active") {
        const held = await store.addSpaceMessage(space.id, goal?.id ?? null, {
            role: "person",
            text: said,
            author: ownerKey(actor),
            queued: true,
        });
        return { ...held, held: true };
    }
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
    // An answer starts a turn in the question's chat, which only an open goal takes, of an
    // active workspace.
    mustBeActive(space);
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
    if (path === "/api/spaces/waiting" && req.method === "GET")
        return [200, await waitingView(store, actor)];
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
            return [200, await Promise.all(spaces.map((s) => spaceView(store, s, actor)))];
        }
        if (method === "POST") {
            const input = await spaceInput(
                store,
                cfg,
                home,
                await readJson(req),
                undefined,
                ownerKey(actor),
            );
            mayMergeAuto(input, actor);
            return [
                201,
                await spaceView(store, await store.createSpace(input, ownerKey(actor)), actor),
            ];
        }
        return undefined;
    }
    const [, id = "", action, card, decision, question, route, key] = SPACE_PATH.exec(path) ?? [];
    const space = await ownSpace(store, id, actor);
    const locale = localeFrom(req.headers["accept-language"]);
    if (!action) {
        if (method === "GET") {
            const goals = await store.goals(id);
            const seen = await seenOf(store, id, actor);
            return [
                200,
                {
                    ...(await spaceView(store, space, actor, seen)),
                    goals: await Promise.all(goals.map((g) => goalView(store, g, seen))),
                    tasks: await trackedTasks(store, id),
                },
            ];
        }
        if (method === "PATCH") {
            const body = await readJson(req);
            const state =
                body.state !== undefined ? oneOf(body.state, "state", SPACE_STATES) : null;
            const input = await spaceInput(store, cfg, home, body, space);
            if (input.merges !== space.merges) mayMergeAuto(input, await ownerOf(store, space));
            const slot = body.agentSlot !== undefined ? slotOf(body.agentSlot, input) : undefined;
            await store.updateSpace(id, input, slot);
            if (state) {
                const changed = await store.setSpaceState(id, state, ownerKey(actor));
                // A turn at work ends with the pause: a resting workspace starts nothing.
                if (state !== "active") stopSpace(id);
                // What waited while it rested gets its turns now.
                if (changed && changed.previous !== "active" && state === "active")
                    wakeSpace(store, cfg, id);
            }
            return [200, await spaceView(store, (await store.space(id)) as Space, actor)];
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
            const seen = await seenOf(store, id, actor);
            return [200, await Promise.all(goals.map((g) => goalView(store, g, seen)))];
        }
        if (method === "POST") {
            const input = goalInput(await readJson(req));
            if (input.merges) mayMergeAuto(input, await ownerOf(store, space));
            const goal = await store.createGoal(id, input);
            return [201, await goalView(store, goal, await seenOf(store, id, actor))];
        }
        return undefined;
    }
    if (action === "routines")
        return method === "GET" ? [200, await routinesView(store, space)] : undefined;
    if (action === "memory")
        return method === "GET" ? [200, await store.spaceMemory(id)] : undefined;
    if (action?.startsWith("memory/")) {
        if (!GOAL_MEMORY_KEY.test(key ?? "")) throw new HttpError(400, "goal.invalidKey");
        return spaceMemoryRoute(store, req, space, key as string, actor, false);
    }
    if (method !== "POST") return undefined;
    if (action === "seen") return [200, await markSeen(store, space, await readJson(req), actor)];
    if (action === "visit") return [200, { previous: await store.visitSpace(viewerOf(actor), id) }];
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
        const moved = await moveRoute(store, space, route, await readJson(req));
        return [200, (await routesView(store, [moved]))[0]];
    }
    return undefined;
}

// "Say something" with no workspace yet: the caller's workspace for the project (the one with
// the fewest projects, then the newest), or a new one named after it, takes the message. As in
// Cezar, an active one comes first; a paused one holds the message until it is resumed; one
// closed before workspaces stopped closing is passed by.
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
    const own = (await store.spaces())
        .filter((s) => s.author === ownerKey(actor) && accessOf(s, repo) && !s.closedAt)
        .sort(
            (a, b) =>
                a.projects.length - b.projects.length || b.updatedAt.localeCompare(a.updatedAt),
        );
    const found = own.find((s) => s.state === "active") ?? own.find((s) => s.state === "paused");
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
        true,
    );
    return [
        found ? 200 : 201,
        { space: await spaceView(store, space, actor), created: !found, message },
    ];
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
                    ...(await goalView(store, goal, await seenOf(store, space.id, actor))),
                    tasks: await trackedTasks(store, space.id, { goal: id }),
                    automations: await goalAutomations(store, goal),
                    memory: await store.goalMemory(id),
                },
            ];
        if (method === "PATCH") {
            const body = await readJson(req);
            const state = body.state !== undefined ? stateOf(body.state) : undefined;
            const input = goalInput(body, goal);
            if (input.merges !== goal.merges) mayMergeAuto(input, await ownerOf(store, space));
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
            const seen = await seenOf(store, space.id, actor);
            return [
                200,
                {
                    ...(await goalView(store, now, seen)),
                    pausedAutomations: changed?.automations ?? [],
                },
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

// Writing and dropping an entry of a workspace's shared memory, by a person or its agent.
export async function spaceMemoryRoute(
    store: Store,
    req: IncomingMessage,
    space: Space,
    key: string,
    actor: User | null,
    byAgent: boolean,
): Promise<Answer | undefined> {
    if (req.method === "PUT") {
        const body = await readJson(req);
        const entry = await store.setSpaceMemory(
            space.id,
            key,
            oneLineText(body.text, "text", GOAL_MEMORY_TEXT_MAX),
            byAgent ? null : ownerKey(actor),
            byAgent,
            GOAL_MEMORY_MAX,
        );
        if (!entry) throw new HttpError(409, "space.memoryFull", { max: GOAL_MEMORY_MAX });
        return [200, entry];
    }
    if (req.method === "DELETE") {
        if (!(await store.deleteSpaceMemory(space.id, key)))
            throw new HttpError(404, "space.memoryNotFound", { key });
        return [200, await store.spaceMemory(space.id)];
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
