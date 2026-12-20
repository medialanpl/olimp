import type {
    AgentName,
    SpaceCard,
    SpaceMessage,
    SpaceQuestion,
    SpaceView,
    TrackedTask,
    WaitingView,
} from "./types.ts";

// The panel's Manager mode, as Cezar's Classic view: a workspace is a manager, its own chat is
// the manager's chat, and every page lives under /manager, so the address alone tells the mode.
// Goals stay in the API; the panel shows none of them.

export const MANAGER_HOME = "/manager";
export const NEW_MANAGER = "/manager/new";
// Pending cards of every manager, Cezar's Approvals.
export const MANAGER_APPROVALS = "/manager/approvals";
// What waits for the person from every manager, and what the managers' tasks run, Cezar's Now.
export const MANAGER_NOW = "/manager/now";
// Every manager at once: on or off, and the way to each one's settings.
export const MANAGER_SETTINGS = "/manager/settings";
// The list as a screen of its own, the phone's way back from a chat.
export const MANAGER_LIST = "/manager?all=1";

export const managerPath = (id: string) => `${MANAGER_HOME}/${id}`;
export const managerSettingsPath = (id: string) => `${MANAGER_HOME}/${id}/settings`;

export const isManagerPath = (pathname: string) =>
    pathname === MANAGER_HOME || pathname.startsWith(`${MANAGER_HOME}/`);

const ID = "[0-9a-f]{12}";

// The manager a page belongs to.
export const managerIdOf = (pathname: string) =>
    new RegExp(`^/manager/(${ID})(?:/|$)`).exec(pathname)?.[1] ?? null;

// A manager's chat fills the window, as a task's page does.
export const isChatPage = (pathname: string) => new RegExp(`^/manager/${ID}$`).test(pathname);

// Where an address of the workspaces view before Manager mode leads now: a workspace and all its
// pages (its goals, finished goals and routines included) to its manager's chat, its settings to
// the manager's settings, For you to Now and a new workspace to a new manager.
export function legacyTarget(pathname: string): string {
    const space = new RegExp(`^/spaces/(${ID})(/.*)?$`).exec(pathname);
    if (space?.[1])
        return /^\/settings\/?$/.test(space[2] ?? "")
            ? managerSettingsPath(space[1])
            : managerPath(space[1]);
    if (/^\/spaces\/new\/?$/.test(pathname)) return NEW_MANAGER;
    if (/^\/spaces\/for-you\/?$/.test(pathname)) return MANAGER_NOW;
    return MANAGER_HOME;
}

// The agents a workspace runs on, as the API takes them (MANAGER_AGENTS in src/managers.ts).
export const MANAGER_AGENTS: readonly AgentName[] = ["claude"];

// ---- What waits ----

type Waits = Pick<SpaceView, "pendingCards" | "openQuestions">;

// What waits for the person: cards to decide and questions to answer.
export const waitingOf = (item: Waits) => item.pendingCards + item.openQuestions;

// A paused workspace rests: its agent starts nothing and it takes no messages.
export const isResting = (space: Pick<SpaceView, "state">) => space.state !== "active";

// The line under a workspace in the sidebar (Cezar's managerRowPreview): that it rests, what
// waits for the person, that its agent works, else the start of the latest it wrote. A catalog
// key under web.spaces.row, or the text itself.
export type SpacePreview =
    | { key: "paused" | "working" | "empty" | "notice" }
    | { key: "questions" | "cards"; count: number }
    | { text: string };

export function spacePreview(
    space: Pick<
        SpaceView,
        "state" | "openQuestions" | "pendingCards" | "turn" | "queued" | "latest"
    >,
): SpacePreview {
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

// What the workspaces had when the panel last looked: what waited, their own chat's latest and
// the latest answer marked important.
export type SpaceSnapshot = Map<string, { waiting: number; seq: number; important: number }>;

export type SpaceAlert =
    | { space: string; name: string; kind: "decisions"; count: number }
    | {
          space: string;
          name: string;
          kind: "important";
          goal: string | null;
          // The agent's headline, or null for a status card the panel words from `notice`.
          text: string | null;
          notice: { kind: string; text: string } | null;
      }
    | { space: string; name: string; kind: "message"; text: string };

// What to tell the person of, by each workspace's setting (notify), as in Cezar: an answer its
// agent marked important (the server leaves out a goal whose notifications are off) and more
// cards and questions unless it is off, a new message of the manager also for "everything". The
// first look only takes the snapshot, and a workspace new since tells of nothing yet.
export function spaceAlerts(
    previous: SpaceSnapshot | null,
    list: Pick<
        SpaceView,
        "id" | "name" | "notify" | "pendingCards" | "openQuestions" | "latest" | "important"
    >[],
): { alerts: SpaceAlert[]; snapshot: SpaceSnapshot } {
    const snapshot: SpaceSnapshot = new Map(
        list.map((s) => [
            s.id,
            { waiting: waitingOf(s), seq: s.latest?.seq ?? 0, important: s.important?.seq ?? 0 },
        ]),
    );
    const alerts: SpaceAlert[] = [];
    for (const space of previous ? list : []) {
        const before = previous?.get(space.id);
        const now = snapshot.get(space.id);
        if (!before || !now) continue;
        if (space.important && now.important > before.important)
            alerts.push({
                space: space.id,
                name: space.name,
                kind: "important",
                goal: space.important.goal,
                text: space.important.headline,
                notice: space.important.notice,
            });
        if (space.notify === "off") continue;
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
            now.seq !== now.important &&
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

// The catalog key of a card's kind: a goal card is named by the state it proposes, a move that
// splits work off a goal is a split.
export type CardKindKey =
    | "merge"
    | "automation"
    | "goal.done"
    | "goal.paused"
    | "move"
    | "split"
    | "cleanup"
    | "handoff";
export function cardKindKey(card: Pick<SpaceCard, "kind" | "state" | "target">): CardKindKey {
    if (card.kind === "move") return card.target.startsWith("split:") ? "split" : "move";
    if (card.kind !== "goal") return card.kind;
    return card.state === "paused" ? "goal.paused" : "goal.done";
}

// ---- The chat ----

export type ChatEntry =
    | { kind: "message"; at: string; message: SpaceMessage }
    | { kind: "card"; at: string; card: SpaceCard }
    | { kind: "question"; at: string; question: SpaceQuestion }
    | { kind: "task"; at: string; task: TrackedTask };

const ORDER: Record<ChatEntry["kind"], number> = { message: 0, task: 1, card: 2, question: 3 };

const HIDDEN_ROLES = new Set<SpaceMessage["role"]>(["event", "answer", "followup"]);

const isOpenCard = (card: SpaceCard) => card.status === "pending" || card.status === "approved";

// One chat as one line in time: the messages a person reads, and the cards, questions and tasks
// of that chat (`goal`, null for the workspace's own) where they appeared. `complete` says the
// oldest message is loaded; until then what is older than the loaded messages waits for "Load
// earlier", except a card or question that still waits for the person, which is always there.
// An answer shows in its question, and OLIMP's events and follow-ups to the agent are not the
// person's to read (the status card OLIMP posted with a follow-up is).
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
            .filter((m) => m.goal === goal && !HIDDEN_ROLES.has(m.role))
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

// ---- Time ----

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

// How the last look at the projects the person asked for (Check now) went: at work now, never
// yet, failed, told something in the chat since, or found nothing worth it.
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

// The address of a routine's latest task or run: the task page opens both.
export const jobPath = (job: { id: string }) => `/tasks/${job.id}`;

// ---- Now and Approvals ----

// How many things wait for the person, the count beside Now: cards, questions and failing
// routines (an unread chat is a dot, not a count).
export const needsYouCount = (view: Pick<WaitingView, "items" | "failing"> | undefined) =>
    view ? view.items.length + view.failing.length : 0;

// Where an item of Now or Approvals opens: its card or question in the manager's chat. One that
// waits in a goal's chat, which the panel no longer shows, opens the manager's chat itself.
export function waitingHref(
    space: string,
    goal: string | null,
    anchor: string | null = null,
): string {
    return anchor && !goal ? `${managerPath(space)}#${anchor}` : managerPath(space);
}

// ---- Managers in lists ----

// When a manager last did something: its own chat's latest, else when it was made.
export const lastActivity = (manager: Pick<SpaceView, "latest" | "createdAt">) =>
    manager.latest?.createdAt ?? manager.createdAt;

// The sidebar's order, as Cezar's: the active managers, then the inactive (paused) ones, each the
// one that did something last first.
export function orderManagers<T extends Pick<SpaceView, "state" | "latest" | "createdAt">>(
    list: T[],
): T[] {
    const resting = (m: T) => (isResting(m) ? 1 : 0);
    return [...list].sort(
        (a, b) => resting(a) - resting(b) || lastActivity(b).localeCompare(lastActivity(a)),
    );
}

// Waits on the person: a card to decide or a question to answer.
export const waitsOnYou = (manager: Waits) => waitingOf(manager) > 0;

// ---- A new manager ----

// The suggestion chips of a new manager, as Cezar's: the chip's label, the name the manager gets
// and the instructions it fills in, all under web.manager.presets.<id>.
export const MANAGER_PRESETS = ["watch", "prs", "tasks"] as const;
export type ManagerPreset = (typeof MANAGER_PRESETS)[number];

const MANAGER_NAME_LIMIT = 40;

// Every manager called "Manager" can't be told apart in the sidebar: a preset names a role
// (`presetName`), a typed prompt lends its first line, cut at a word.
export function managerNameFrom(
    prompt: string,
    preset: { prompt: string; name: string } | null = null,
): string {
    const text = prompt.trim();
    if (preset && preset.prompt.trim() === text) return preset.name;
    const line = (text.split("\n")[0] ?? "").replace(/[.!?:,;]+$/, "").trim();
    if (line.length <= MANAGER_NAME_LIMIT) return line;
    const cut = line.slice(0, MANAGER_NAME_LIMIT);
    const space = cut.lastIndexOf(" ");
    return `${(space > 12 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
