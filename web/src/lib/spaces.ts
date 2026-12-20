import { TITLE_MAX } from "../../../src/limits.ts";
import type {
    AgentName,
    GoalState,
    GoalView,
    RouteView,
    RoutineView,
    SpaceCard,
    SpaceDetail,
    SpaceMessage,
    SpaceProject,
    SpaceQuestion,
    SpaceView,
    TrackedTask,
    WaitingView,
} from "./types.ts";

// The panel's view of workspaces and goals, as in Cezar: its pages live under /spaces, so the
// address alone tells the view.

export const SPACES_HOME = "/spaces";
export const NEW_SPACE = "/spaces/new";
// What waits for the person in every workspace at once, Cezar's For you.
export const FOR_YOU = "/spaces/for-you";

export const spacePath = (id: string) => `${SPACES_HOME}/${id}`;
export const spaceSettingsPath = (id: string) => `${SPACES_HOME}/${id}/settings`;
export const finishedGoalsPath = (id: string) => `${SPACES_HOME}/${id}/finished`;
export const routinesPath = (id: string) => `${SPACES_HOME}/${id}/routines`;
// On a phone a workspace opens on its goals; its own chat is one step further.
export const spaceChatPath = (id: string) => `${spacePath(id)}?chat=1`;
export const goalPath = (space: string, goal: string) => `${SPACES_HOME}/${space}/goals/${goal}`;
export const goalSettingsPath = (space: string, goal: string) =>
    `${goalPath(space, goal)}/settings`;

export const isSpacesPath = (pathname: string) =>
    pathname === SPACES_HOME || pathname.startsWith(`${SPACES_HOME}/`);

const ID = "[0-9a-f]{12}";

// The workspace a page belongs to, and the goal.
export const spaceIdOf = (pathname: string) =>
    new RegExp(`^/spaces/(${ID})(?:/|$)`).exec(pathname)?.[1] ?? null;
export const goalIdOf = (pathname: string) =>
    new RegExp(`^/spaces/${ID}/goals/(${ID})(?:/|$)`).exec(pathname)?.[1] ?? null;

// A workspace's chat and a goal's fill the window, as a task's page does.
export const isChatPage = (pathname: string) =>
    new RegExp(`^/spaces/${ID}(?:/goals/${ID})?$`).test(pathname);

// Where an address of the Manager mode before workspaces leads now: a manager was a goal with the
// same id, whose workspace the panel reads first (`goal`); its Approvals and Now are For you; the
// rest go to the workspaces.
export function legacyTarget(pathname: string): { goal: string; settings: boolean } | string {
    const goal = new RegExp(`^/manager/(${ID})(/settings)?/?$`).exec(pathname);
    if (goal) return { goal: goal[1] as string, settings: !!goal[2] };
    if (/^\/manager\/new\/?$/.test(pathname)) return NEW_SPACE;
    if (/^\/manager\/(?:approvals|now)\/?$/.test(pathname)) return FOR_YOU;
    return SPACES_HOME;
}

// The agents a workspace runs on, as the API takes them (MANAGER_AGENTS in src/managers.ts).
export const MANAGER_AGENTS: readonly AgentName[] = ["claude"];

// ---- Workspaces and goals in lists ----

type Waits = Pick<SpaceView, "pendingCards" | "openQuestions">;

// What waits for the person: cards to decide and questions to answer.
export const waitingOf = (item: Waits) => item.pendingCards + item.openQuestions;

export const isFinished = (state: GoalState) => state === "done" || state === "closed";

// The goals the sidebar and the workspace list: open ones first, then paused, each the oldest
// first (a goal keeps its place); finished ones go to their own page.
export function activeGoals<T extends Pick<GoalView, "state" | "createdAt">>(goals: T[]): T[] {
    const rank = (g: T) => (g.state === "open" ? 0 : 1);
    return goals
        .filter((g) => !isFinished(g.state))
        .sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt));
}

// Finished goals, the latest finished first.
export function finishedGoals<T extends Pick<GoalView, "state" | "stateChangedAt" | "updatedAt">>(
    goals: T[],
): T[] {
    const at = (g: T) => g.stateChangedAt ?? g.updatedAt;
    return goals.filter((g) => isFinished(g.state)).sort((a, b) => at(b).localeCompare(at(a)));
}

// Workspaces keep their place: the oldest first.
export const byCreation = <T extends Pick<SpaceView, "createdAt">>(list: T[]) =>
    [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

// A paused or closed workspace rests: its agent starts nothing and it takes no messages.
export const isResting = (space: Pick<SpaceView, "state">) => space.state !== "active";

// The sidebar's order, as Cezar's: the workspaces at work, then the paused ones, each the oldest
// first; the closed ones apart, under their own fold.
export function orderSpaces<T extends Pick<SpaceView, "state" | "createdAt">>(
    list: T[],
): { open: T[]; closed: T[] } {
    const sorted = byCreation(list);
    return {
        open: [
            ...sorted.filter((s) => s.state === "active"),
            ...sorted.filter((s) => s.state === "paused"),
        ],
        closed: sorted.filter((s) => s.state === "closed"),
    };
}

// The line under a workspace in the sidebar (Cezar's managerRowPreview): that it rests, what
// waits for the person, that its agent works, else the start of the latest it wrote. A catalog
// key under web.spaces.row, or the text itself.
export type SpacePreview =
    | { key: "closed" | "paused" | "working" | "empty" | "notice" }
    | { key: "questions" | "cards"; count: number }
    | { text: string };

export function spacePreview(
    space: Pick<
        SpaceView,
        "state" | "openQuestions" | "pendingCards" | "turn" | "queued" | "latest"
    >,
): SpacePreview {
    if (space.state === "closed") return { key: "closed" };
    if (space.state === "paused") return { key: "paused" };
    if (space.openQuestions > 0) return { key: "questions", count: space.openQuestions };
    if (space.pendingCards > 0) return { key: "cards", count: space.pendingCards };
    if (space.turn) return { key: "working" };
    const latest = space.latest;
    if (!latest) return { key: "empty" };
    if (latest.role !== "manager") return { key: "notice" };
    const text = plainLine(latest.text ?? "");
    return text ? { text } : { key: "notice" };
}

// The first line of Markdown with its marks left out.
export function plainLine(markdown: string): string {
    const line =
        markdown
            .replace(/```[\s\S]*?(```|$)/g, " ")
            .split("\n")
            .map((l) => l.trim())
            .find(Boolean) ?? "";
    return line
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/^(#+|>|[-*+]|\d+\.)\s+/, "")
        .replace(/[*_`~]+/g, "")
        .trim();
}

// What the workspaces had when the panel last looked: what waited and their own chat's latest.
export type SpaceSnapshot = Map<string, { waiting: number; seq: number }>;

export type SpaceAlert =
    | { space: string; name: string; kind: "decisions"; count: number }
    | { space: string; name: string; kind: "message"; text: string };

// What to tell the person of, by each workspace's setting (notify): more cards and questions
// for "decisions" and "everything", a new message of the manager also for "everything". The
// first look only takes the snapshot, and a workspace new since tells of nothing yet.
export function spaceAlerts(
    previous: SpaceSnapshot | null,
    list: Pick<SpaceView, "id" | "name" | "notify" | "pendingCards" | "openQuestions" | "latest">[],
): { alerts: SpaceAlert[]; snapshot: SpaceSnapshot } {
    const snapshot: SpaceSnapshot = new Map(
        list.map((s) => [s.id, { waiting: waitingOf(s), seq: s.latest?.seq ?? 0 }]),
    );
    const alerts: SpaceAlert[] = [];
    for (const space of previous ? list : []) {
        const before = previous?.get(space.id);
        const now = snapshot.get(space.id);
        if (!before || !now || space.notify === "off") continue;
        if (now.waiting > before.waiting)
            alerts.push({
                space: space.id,
                name: space.name,
                kind: "decisions",
                count: now.waiting,
            });
        else if (
            space.notify === "everything" &&
            now.seq > before.seq &&
            space.latest?.role === "manager"
        ) {
            const text = plainLine(space.latest.text ?? "");
            if (text) alerts.push({ space: space.id, name: space.name, kind: "message", text });
        }
    }
    return { alerts, snapshot };
}

// `waiting` first: a workspace at work that waits for an answer still needs the person.
export type SpaceState = "waiting" | "working" | "quiet";

export function spaceState(item: Waits & Pick<SpaceView, "turn" | "queued">): SpaceState {
    if (waitingOf(item) > 0) return "waiting";
    if (item.turn || item.queued > 0) return "working";
    return "quiet";
}

// Unread: the agent or OLIMP wrote after the last message the person read in that chat (`seen`,
// kept per account on the server).
export function isUnread(item: Pick<SpaceView, "latest" | "seen">): boolean {
    const latest = item.latest;
    return (
        !!latest &&
        (latest.role === "manager" || latest.role === "notice") &&
        latest.seq > item.seen
    );
}

// The catalog key of a card's kind: a goal card is named by the state it proposes.
export type CardKindKey =
    | "merge"
    | "automation"
    | "goal.done"
    | "goal.closed"
    | "goal.paused"
    | "move";
export function cardKindKey(card: Pick<SpaceCard, "kind" | "state">): CardKindKey {
    if (card.kind !== "goal") return card.kind;
    if (card.state === "closed") return "goal.closed";
    return card.state === "paused" ? "goal.paused" : "goal.done";
}

// ---- The chat ----

export type ChatEntry =
    | { kind: "message"; at: string; message: SpaceMessage }
    | { kind: "card"; at: string; card: SpaceCard }
    | { kind: "question"; at: string; question: SpaceQuestion }
    | { kind: "task"; at: string; task: TrackedTask };

const ORDER: Record<ChatEntry["kind"], number> = { message: 0, task: 1, card: 2, question: 3 };

const isOpenCard = (card: SpaceCard) => card.status === "pending" || card.status === "approved";

// One chat as one line in time: the messages a person reads, and the cards, questions and tasks
// of that chat (`goal`, null for the workspace's own) where they appeared. `complete` says the
// oldest message is loaded; until then what is older than the loaded messages waits for "Load
// earlier", except a card or question that still waits for the person, which is always there.
// An answer shows in its question, and OLIMP's events to the agent are not the person's to read.
export function chatEntries({
    goal,
    messages,
    cards,
    questions,
    tasks,
    complete,
}: {
    goal: string | null;
    messages: SpaceMessage[];
    cards: SpaceCard[];
    questions: SpaceQuestion[];
    tasks: TrackedTask[];
    complete: boolean;
}): ChatEntry[] {
    const from = complete ? "" : (messages[0]?.createdAt ?? "");
    const shown = (at: string, open = false) => open || at >= from;
    const entries: ChatEntry[] = [
        ...messages
            .filter((m) => m.goal === goal && m.role !== "event" && m.role !== "answer")
            .map((message) => ({ kind: "message" as const, at: message.createdAt, message })),
        ...cards
            .filter((card) => card.goal === goal && shown(card.createdAt, isOpenCard(card)))
            .map((card) => ({ kind: "card" as const, at: card.createdAt, card })),
        ...questions
            .filter((q) => q.goal === goal && shown(q.createdAt, q.answer === null))
            .map((question) => ({ kind: "question" as const, at: question.createdAt, question })),
        ...tasks
            .filter((task) => task.goal === goal && shown(task.createdAt))
            .map((task) => ({ kind: "task" as const, at: task.createdAt, task })),
    ];
    return entries.sort(
        (a, b) =>
            a.at.localeCompare(b.at) ||
            ORDER[a.kind] - ORDER[b.kind] ||
            (a.kind === "message" && b.kind === "message" ? a.message.seq - b.message.seq : 0),
    );
}

export const cardAnchor = (id: string) => `card-${id}`;
export const questionAnchor = (id: string) => `question-${id}`;

export const entryAnchor = (entry: ChatEntry): string | null =>
    entry.kind === "card"
        ? cardAnchor(entry.card.id)
        : entry.kind === "question"
          ? questionAnchor(entry.question.id)
          : null;

// What waits for the person in the chat, and where the first of it is.
export function waitingIn(entries: ChatEntry[]): {
    cards: number;
    questions: number;
    first: string | null;
} {
    let cards = 0;
    let questions = 0;
    let first: string | null = null;
    for (const entry of entries) {
        const open =
            (entry.kind === "card" && entry.card.status === "pending") ||
            (entry.kind === "question" && entry.question.answer === null);
        if (!open) continue;
        if (entry.kind === "card") cards++;
        else questions++;
        first ??= entryAnchor(entry);
    }
    return { cards, questions, first };
}

// A tool call of a turn, "mcp__olimp__olimp_create_task: {…}", as the name a person reads
// ("create task") and its input.
export function toolCall(summary: string): { name: string; input: string } {
    const at = summary.indexOf(": ");
    const raw = at > 0 ? summary.slice(0, at) : summary;
    const input = at > 0 ? summary.slice(at + 2) : "";
    const name = raw
        .replace(/^mcp__.+?__/, "")
        .replace(/^olimp_/, "")
        .replace(/_/g, " ");
    return { name: name || raw, input };
}

// ---- Say something ----

// The routes of each person's message of the workspace's chat, in the order of its requests.
export function routesByMessage(routes: RouteView[]): Map<string, RouteView[]> {
    const out = new Map<string, RouteView[]>();
    for (const route of [...routes].sort((a, b) => a.part - b.part)) {
        const list = out.get(route.message) ?? [];
        list.push(route);
        out.set(route.message, list);
    }
    return out;
}

// A request whose task the person may move elsewhere: OLIMP started a task for it that the
// workspace still files.
export const movable = (route: RouteView, tasks: Pick<TrackedTask, "task">[]) =>
    !!route.task &&
    route.kind !== "answer" &&
    route.kind !== "asked" &&
    tasks.some((t) => t.task === route.task);

// ---- What waits, and what changed ----

export type WaitingItem =
    | { kind: "card"; at: string; card: SpaceCard }
    | { kind: "question"; at: string; question: SpaceQuestion };

// Every card and question of a workspace that waits for the person, the oldest first; OLIMP's
// own questions included (a request it could not place).
export function waitingItems(cards: SpaceCard[], questions: SpaceQuestion[]): WaitingItem[] {
    return [
        ...cards
            .filter((card) => card.status === "pending")
            .map((card) => ({ kind: "card" as const, at: card.createdAt, card })),
        ...questions
            .filter((q) => q.answer === null)
            .map((question) => ({ kind: "question" as const, at: question.createdAt, question })),
    ].sort((a, b) => a.at.localeCompare(b.at));
}

export type Change =
    | { kind: "goal"; at: string; goal: GoalView }
    | { kind: "state"; at: string; goal: GoalView }
    | { kind: "task"; at: string; task: TrackedTask };

const ENDED = new Set(["done", "failed", "cancelled"]);

// What changed in a workspace since the person last opened it (`since`, null the first time):
// goals made, goals that changed state and tasks it files that finished, the latest first.
export function changesSince(
    detail: Pick<SpaceDetail, "goals" | "tasks">,
    since: string | null,
    max = 12,
): Change[] {
    if (!since) return [];
    const changes: Change[] = [];
    for (const goal of detail.goals) {
        if (goal.createdAt > since) changes.push({ kind: "goal", at: goal.createdAt, goal });
        else if (goal.stateChangedAt && goal.stateChangedAt > since)
            changes.push({ kind: "state", at: goal.stateChangedAt, goal });
    }
    for (const task of detail.tasks)
        if (ENDED.has(task.status) && task.updatedAt > since)
            changes.push({ kind: "task", at: task.updatedAt, task });
    return changes.sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}

// ---- Time ----

// The cadences the panel offers, in minutes (the API takes 5 to 1440).
export const CADENCES = [5, 15, 30, 60, 240, 1440] as const;

// A cadence as the panel says it: in minutes, whole hours or days.
export function cadenceParts(minutes: number): {
    unit: "minutes" | "hours" | "days";
    count: number;
} {
    if (minutes % 1440 === 0) return { unit: "days", count: minutes / 1440 };
    if (minutes % 60 === 0) return { unit: "hours", count: minutes / 60 };
    return { unit: "minutes", count: minutes };
}

// How long ago, as a short age beside a name: now, minutes, hours, days.
export function ageParts(
    iso: string,
    now = Date.now(),
): { unit: "now" | "minutes" | "hours" | "days"; count: number } {
    const minutes = Math.floor(Math.max(0, now - Date.parse(iso)) / 60_000);
    if (minutes < 1) return { unit: "now", count: 0 };
    if (minutes < 60) return { unit: "minutes", count: minutes };
    if (minutes < 24 * 60) return { unit: "hours", count: Math.floor(minutes / 60) };
    return { unit: "days", count: Math.floor(minutes / (24 * 60)) };
}

// How the last look at the projects went: at work now, never yet, failed (the failures in a row
// space the next ones out), told something in the chat since, or found nothing worth it.
export type CheckResult = "running" | "never" | "failed" | "reported" | "quiet";

export function lastCheck(
    item: Pick<SpaceView, "checkedAt" | "failures" | "turn" | "latest">,
): CheckResult {
    if (item.turn?.kind === "check") return "running";
    if (!item.checkedAt) return "never";
    if (item.failures > 0) return "failed";
    if (item.latest?.role === "manager" && item.latest.createdAt >= item.checkedAt)
        return "reported";
    return "quiet";
}

// The tasks closing a goal cancels, as `changeGoalState` in src/managers.ts does: those the
// workspace started, queued or running, in a project it may write to today.
export function cancelledOnClose(
    tasks: Pick<TrackedTask, "started" | "status" | "repo">[],
    projects: Pick<SpaceProject, "repo" | "access">[],
): number {
    const writes = new Set(projects.filter((p) => p.access === "write").map((p) => p.repo));
    return tasks.filter(
        (task) =>
            task.started &&
            (task.status === "queued" || task.status === "running") &&
            writes.has(task.repo),
    ).length;
}

// ---- The first run ----

type Project = { id: string; github: string | null };

// A new workspace's name from its projects, as in Cezar: one names it; several that mostly share
// a GitHub owner take the owner's name; otherwise the first one's. `why` says which for the hint.
export function spaceNameFor(projects: Project[]): {
    name: string;
    why: "repository" | "owner" | "ownerOfMost" | "first" | null;
} {
    const [first] = projects;
    if (!first) return { name: "", why: null };
    if (projects.length === 1) return { name: first.id, why: "repository" };
    const counts = new Map<string, number>();
    for (const project of projects) {
        const owner = project.github?.split("/")[0];
        if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
    const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (top && top[1] >= 2)
        return { name: top[0], why: top[1] === projects.length ? "owner" : "ownerOfMost" };
    return { name: first.id, why: "first" };
}

// A goal's title from what the person wrote first: its first line without the closing period.
export function goalTitleFrom(text: string): string {
    const line = text.trim().split("\n")[0]?.trim() ?? "";
    const title = line.replace(/[.!]+$/, "").trimEnd() || line;
    return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

// ---- Routines ----

export type RoutineGroup = { goal: GoalView | null; routines: RoutineView[] };

// The routines as one list by the goals they serve, in the sidebar's order (open, paused, then
// finished goals), and last those that serve none; each group by name.
export function groupRoutines(routines: RoutineView[], goals: GoalView[]): RoutineGroup[] {
    const byName = (list: RoutineView[]) =>
        [...list].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const order = [...activeGoals(goals), ...finishedGoals(goals)];
    const groups: RoutineGroup[] = order
        .map((goal) => ({ goal, routines: byName(routines.filter((r) => r.goal === goal.id)) }))
        .filter((group) => group.routines.length > 0);
    const known = new Set(goals.map((goal) => goal.id));
    const loose = routines.filter((r) => !r.goal || !known.has(r.goal));
    if (loose.length) groups.push({ goal: null, routines: byName(loose) });
    return groups;
}

// How a routine stands: off, never run, at work now, or how its latest run ended.
export type RoutineState = "off" | "never" | "running" | "done" | "failed" | "cancelled";

export function routineState(routine: Pick<RoutineView, "enabled" | "last">): RoutineState {
    const status = routine.last?.status;
    if (status === "queued" || status === "running" || status === "waiting") return "running";
    if (!routine.enabled) return "off";
    if (!status) return "never";
    return status;
}

// What the routines cost over the week, and how many failed then.
export function routinesWeek(routines: RoutineView[]): {
    runs: number;
    failed: number;
    costUsd: number;
} {
    return routines.reduce(
        (sum, r) => ({
            runs: sum.runs + r.week.runs,
            failed: sum.failed + r.week.failed,
            costUsd: sum.costUsd + r.week.costUsd,
        }),
        { runs: 0, failed: 0, costUsd: 0 },
    );
}

// The address of a routine's latest task or run: the task page opens both.
export const jobPath = (job: { id: string }) => `/tasks/${job.id}`;

// ---- For you ----

// How many things wait for the person, the count beside For you: cards, questions and failing
// routines (an unread chat is a dot, not a count).
export const forYouCount = (view: Pick<WaitingView, "items" | "failing"> | undefined) =>
    view ? view.items.length + view.failing.length : 0;

// Where an item of For you opens: its card or question in its chat. The workspace's own chat is
// asked for by name, since on a phone the workspace opens on its goals.
export function waitingHref(
    space: string,
    goal: string | null,
    anchor: string | null = null,
): string {
    const base = goal ? goalPath(space, goal) : spaceChatPath(space);
    return anchor ? `${base}#${anchor}` : base;
}

// ---- The phone ----

// The tab of the phone's bottom bar an address belongs to.
export type PhoneTab = "forYou" | "spaces" | "routines";

export function phoneTab(pathname: string): PhoneTab {
    if (pathname === FOR_YOU) return "forYou";
    if (new RegExp(`^/spaces/${ID}/routines$`).test(pathname)) return "routines";
    return "spaces";
}
