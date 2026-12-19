import type {
    AgentName,
    ManagerCard,
    ManagerDetail,
    ManagerMessage,
    ManagerQuestion,
    ManagerView,
} from "./types.ts";

// The panel's Manager mode: its pages live under /manager, so the address alone tells the mode.

export const MANAGER_HOME = "/manager";
export const NEW_MANAGER = "/manager/new";
export const MANAGER_APPROVALS = "/manager/approvals";
export const MANAGER_NOW = "/manager/now";
export const MANAGER_SETTINGS = "/manager/settings";

export const isManagerPath = (pathname: string) =>
    pathname === MANAGER_HOME || pathname.startsWith(`${MANAGER_HOME}/`);

export const managerPath = (id: string) => `${MANAGER_HOME}/${id}`;
export const managerSettingsPath = (id: string) => `${MANAGER_HOME}/${id}/settings`;

// The manager a page belongs to: its chat or its settings.
export const managerIdOf = (pathname: string) =>
    /^\/manager\/([0-9a-f]{12})(?:\/|$)/.exec(pathname)?.[1] ?? null;

// The chat fills the window, as a task's page does.
export const isManagerChat = (pathname: string) => /^\/manager\/[0-9a-f]{12}$/.test(pathname);

// The agents a manager runs on, as the API takes them (MANAGER_AGENTS in src/managers.ts).
export const MANAGER_AGENTS: readonly AgentName[] = ["claude"];

// ---- A manager in a list ----

type Counts = Pick<ManagerView, "pendingCards" | "openQuestions" | "queued" | "turn">;

// What waits for the person: cards to decide and questions to answer.
export const waitingOf = (m: Pick<ManagerView, "pendingCards" | "openQuestions">) =>
    m.pendingCards + m.openQuestions;

// `waiting` first: a manager at work that waits for an answer still needs the person.
export type ManagerState = "waiting" | "working" | "quiet";

export function managerState(m: Counts): ManagerState {
    if (waitingOf(m) > 0) return "waiting";
    if (m.turn || m.queued > 0) return "working";
    return "quiet";
}

// When it last told the person something, else when it changed.
export const activityOf = (m: Pick<ManagerView, "latest" | "updatedAt">) =>
    m.latest?.createdAt ?? m.updatedAt;

// Unread: the manager or OLIMP wrote after the last message the person saw in its chat.
export function isUnread(m: Pick<ManagerView, "latest">, seen: number | undefined): boolean {
    const latest = m.latest;
    return (
        !!latest &&
        (latest.role === "manager" || latest.role === "notice") &&
        latest.seq > (seen ?? 0)
    );
}

// The latest activity first.
export const byActivity = <T extends Pick<ManagerView, "latest" | "updatedAt">>(list: T[]) =>
    [...list].sort((a, b) => activityOf(b).localeCompare(activityOf(a)));

// ---- The chat ----

export type TrackedTask = ManagerDetail["tasks"][number];

export type ChatEntry =
    | { kind: "message"; at: string; message: ManagerMessage }
    | { kind: "card"; at: string; card: ManagerCard }
    | { kind: "question"; at: string; question: ManagerQuestion }
    | { kind: "task"; at: string; task: TrackedTask };

const ORDER: Record<ChatEntry["kind"], number> = { message: 0, task: 1, card: 2, question: 3 };

const isOpenCard = (card: ManagerCard) => card.status === "pending" || card.status === "approved";

// The chat as one line in time: the messages a person reads, and the cards, questions and tasks
// where they appeared. `complete` says the oldest message is loaded; until then what is older
// than the loaded messages waits for "Load earlier", except a card or question that still waits
// for the person, which is always there. An answer shows in its question, and OLIMP's events
// to the manager are not the person's to read.
export function chatEntries({
    messages,
    cards,
    questions,
    tasks,
    complete,
}: {
    messages: ManagerMessage[];
    cards: ManagerCard[];
    questions: ManagerQuestion[];
    tasks: TrackedTask[];
    complete: boolean;
}): ChatEntry[] {
    const from = complete ? "" : (messages[0]?.createdAt ?? "");
    const shown = (at: string, open = false) => open || at >= from;
    const entries: ChatEntry[] = [
        ...messages
            .filter((message) => message.role !== "event" && message.role !== "answer")
            .map((message) => ({ kind: "message" as const, at: message.createdAt, message })),
        ...cards
            .filter((card) => shown(card.createdAt, isOpenCard(card)))
            .map((card) => ({ kind: "card" as const, at: card.createdAt, card })),
        ...questions
            .filter((question) => shown(question.createdAt, question.answer === null))
            .map((question) => ({ kind: "question" as const, at: question.createdAt, question })),
        ...tasks
            .filter((task) => shown(task.createdAt))
            .map((task) => ({ kind: "task" as const, at: task.createdAt, task })),
    ];
    return entries.sort(
        (a, b) =>
            a.at.localeCompare(b.at) ||
            ORDER[a.kind] - ORDER[b.kind] ||
            (a.kind === "message" && b.kind === "message" ? a.message.seq - b.message.seq : 0),
    );
}

export const entryAnchor = (entry: ChatEntry): string | null =>
    entry.kind === "card"
        ? `card-${entry.card.id}`
        : entry.kind === "question"
          ? `question-${entry.question.id}`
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

// ---- A new manager ----

export const NAME_FROM_GOAL_MAX = 40;

// A name from the goal when none was given: its first line, without the closing punctuation, cut
// at a word within NAME_FROM_GOAL_MAX characters.
export function nameFromGoal(goal: string, max = NAME_FROM_GOAL_MAX): string {
    const line =
        goal
            .split("\n")
            .map((part) => part.trim())
            .find(Boolean) ?? "";
    const plain = line.replace(/[\s.!?:;,…]+$/u, "");
    if (plain.length <= max) return plain;
    const cut = plain.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/u, "")}…`;
}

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

// ---- Across managers ----

export interface ManagerItems {
    manager: ManagerView;
    cards: ManagerCard[];
    questions: ManagerQuestion[];
    tasks: TrackedTask[];
}

export type NowEntry =
    | { kind: "card"; at: string; manager: ManagerView; card: ManagerCard }
    | { kind: "question"; at: string; manager: ManagerView; question: ManagerQuestion }
    | { kind: "task"; at: string; manager: ManagerView; task: TrackedTask };

const RUNNING = new Set(["queued", "running"]);

// The Now of the managers (one, with `only`): what waits for the person, the oldest first, and
// the tasks they started or follow that are at work, the latest first.
export function managersNow(
    all: ManagerItems[],
    only: string | null = null,
): { needs: NowEntry[]; running: NowEntry[] } {
    const needs: NowEntry[] = [];
    const running: NowEntry[] = [];
    for (const { manager, cards, questions, tasks } of all) {
        if (only && manager.id !== only) continue;
        for (const card of cards)
            if (card.status === "pending")
                needs.push({ kind: "card", at: card.createdAt, manager, card });
        for (const question of questions)
            if (question.answer === null)
                needs.push({ kind: "question", at: question.createdAt, manager, question });
        for (const task of tasks)
            if (RUNNING.has(task.status))
                running.push({ kind: "task", at: task.updatedAt, manager, task });
    }
    needs.sort((a, b) => a.at.localeCompare(b.at));
    running.sort((a, b) => b.at.localeCompare(a.at));
    return { needs, running };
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
    m: Pick<ManagerView, "checkedAt" | "failures" | "turn" | "latest">,
): CheckResult {
    if (m.turn?.kind === "check") return "running";
    if (!m.checkedAt) return "never";
    if (m.failures > 0) return "failed";
    if (m.latest?.role === "manager" && m.latest.createdAt >= m.checkedAt) return "reported";
    return "quiet";
}
