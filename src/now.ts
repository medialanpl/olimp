import type { AgentName } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { askOf } from "./refs.ts";
import type {
    AgentEvent,
    JobKind,
    NowMark,
    Reads,
    Reference,
    RunStatus,
    Store,
    Task,
    WorkflowRun,
} from "./store.ts";
import { type AskOption, labelOf, nodeById, ownWords } from "./workflow-graph.ts";

// The Now page of a project: what waits for a person, what is at work, and what was waiting but
// probably got handled meanwhile. The items are worked out here from the stored tasks, runs and
// pull requests, so the panel, MCP and anything later (a manager looking at projects) see the same.

// A finished task or run, or a pull request, stays on the page this long after it changed.
export const RECENT_MS = 7 * 24 * 60 * 60_000;
// Threads quieter than this are not read at all; an open pull request older than that is too.
export const WINDOW_MS = 30 * 24 * 60 * 60_000;
// A dismissal lapses after this, so what still holds comes back once; a snooze ends at its time.
export const DISMISS_MS = 30 * 24 * 60 * 60_000;
// How far a snooze may reach, and how many dismissals and snoozes one account keeps.
export const SNOOZE_MAX_MS = 60 * 24 * 60 * 60_000;
export const MARKS_MAX = 500;
export const NOW_KEY_MAX = 200;
// How often the clock ends the snoozes whose time came.
export const CLOCK_MS = 30_000;

export type NowSection = "needs" | "progress" | "settled";
// `answer`: a run waits at a gate or a question; `done`: finished and not read; `failed`: the
// newest step failed; `pr`: its pull request is ready to merge, has failing checks or a conflict;
// `work`: queued, running, or a run waiting for CI or its subtasks.
export type NowKind = "answer" | "done" | "failed" | "pr" | "work";
export type NowPr = "conflict" | "failing" | "ready";
// Why an item probably needs no one any more: its pull request was merged or closed after the
// item began, or the question stopped waiting (someone else answered it, or its time ran out).
export type NowSettled = "merged" | "closed" | "answered" | "timedOut";

export interface NowJob {
    kind: JobKind;
    // The page that opens it: a task thread's first task, or the run.
    id: string;
    // The newest step of a task's thread, whose read counts; a run's own id.
    step: string;
    title: string;
    status: RunStatus;
    agent: AgentName | null;
    // A run's current node, by its name.
    node: string | null;
    author: string | null;
    // The first line of a failure, as git, gh or the agent wrote it.
    error: string | null;
    // The newest line of its trace while it works.
    activity: string | null;
    unread: boolean;
    pr: Reference | null;
    createdAt: string;
    updatedAt: string;
}

export interface NowWait {
    kind: "gate" | "ask";
    node: string;
    label: string;
    question: string;
    options: AskOption[];
    until: string | null;
}

export interface NowItem {
    // Stable while the item keeps its state: kind, what it is and since when it is so.
    key: string;
    section: NowSection;
    kind: NowKind;
    since: string;
    job: NowJob;
    pr?: NowPr;
    wait?: NowWait;
    settled?: NowSettled;
    // Who answered a question someone else answered.
    answeredBy?: string | null;
}

export interface NowList {
    repo: string;
    needs: NowItem[];
    progress: NowItem[];
    settled: NowItem[];
    // Snoozed items that still hold, with the time each comes back.
    snoozed: (NowItem & { until: string })[];
    // How many items here the account dismissed.
    dismissed: number;
}

export const nowKey = (kind: NowKind, id: string, since: string) => `${kind}:${id}:${since}`;

// What a key looks like; the API takes only these.
const SINCE = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z`;
export const NOW_KEY = new RegExp(
    String.raw`^(?:(?:answer|done|failed|work):[0-9a-f]{12}|pr:[\w.-]+/[\w.-]+#\d{1,9}):${SINCE}$`,
);

// The state a pull request asks a person about; null when it waits for no one. Its item's `since`
// is the stored `changedAt`, which moves only when this answer does (see `askOf`).
export function prAttention(ref: Reference | null): NowPr | null {
    const ask = ref ? askOf(ref) : null;
    return ask === "none" ? null : ask;
}

// When a pull request ended, merged or closed, by GitHub's own time of it; null while it is open,
// not read, or the time is not known (a pull request closed before OLIMP read the time).
export function prEnded(ref: Reference | null): { how: "merged" | "closed"; at: string } | null {
    if (ref?.state === "merged" && ref.mergedAt) return { how: "merged", at: ref.mergedAt };
    if (ref?.state === "closed" && ref.closedAt) return { how: "closed", at: ref.closedAt };
    return null;
}

const firstLine = (text: string | null) => text?.trim().split("\n")[0]?.slice(0, 300) || null;

const ACTIVE = new Set<RunStatus>(["queued", "running"]);

interface Context {
    user: string;
    read: Set<string>;
    now: number;
    activity: Map<string, string>;
}

function taskJob(first: Task, last: Task, ctx: Context): NowJob {
    return {
        kind: "task",
        id: first.id,
        step: last.id,
        title: first.title,
        status: last.status,
        agent: last.agent,
        node: null,
        author: last.author,
        error: last.status === "failed" ? firstLine(last.error) : null,
        activity: ctx.activity.get(last.id) ?? null,
        unread: !ctx.read.has(last.id),
        pr: null,
        createdAt: last.createdAt,
        updatedAt: last.updatedAt,
    };
}

function runJob(run: WorkflowRun, ctx: Context): NowJob {
    const node = run.currentNode ? nodeById(run.definition, run.currentNode) : undefined;
    return {
        kind: "run",
        id: run.id,
        step: run.id,
        title: run.name,
        status: run.status,
        agent: run.agent,
        node: node ? labelOf(node) : run.currentNode,
        author: run.author,
        error: run.status === "failed" ? firstLine(run.error) : null,
        activity: ctx.activity.get(run.id) ?? null,
        unread: !ctx.read.has(run.id),
        pr: run.refs.pr,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
    };
}

// The items of one finished thread: its failure or its unread answer, and its pull request. A
// pull request that waits for a person stands for the unread answer too; one merged or closed
// after the failure or the answer settles them.
function finishedItems(job: NowJob, ctx: Context, child: boolean): NowItem[] {
    const items: NowItem[] = [];
    const pr = job.pr;
    const recent = ctx.now - Date.parse(job.updatedAt) < RECENT_MS;
    const asks = prAttention(pr);
    if (pr && asks && pr.changedAt)
        items.push({
            key: nowKey("pr", `${pr.github.toLowerCase()}#${pr.number}`, pr.changedAt),
            section: "needs",
            kind: "pr",
            pr: asks,
            since: pr.changedAt,
            job,
        });
    const own: NowKind | null =
        child || !recent
            ? null
            : job.status === "failed"
              ? "failed"
              : job.status === "done" && job.unread && !asks
                ? "done"
                : null;
    if (own) {
        const since = job.updatedAt;
        const ended = prEnded(pr);
        const settled = ended && ended.at >= since ? ended.how : undefined;
        items.push({
            key: nowKey(own, job.step, since),
            section: settled ? "settled" : "needs",
            kind: own,
            since,
            job,
            ...(settled && { settled }),
        });
    }
    return items;
}

// A run's question: waiting for an answer, or no longer waiting without this account's answer
// (another account answered, or the wait ran out) while the run goes on or recently finished.
function answerItem(run: WorkflowRun, job: NowJob, ctx: Context): NowItem | null {
    const wait = run.state?.wait;
    if (!wait || (wait.kind !== "gate" && wait.kind !== "ask")) return null;
    const node = nodeById(run.definition, wait.node);
    const key = nowKey("answer", run.id, wait.since);
    const shown: NowWait = {
        kind: wait.kind,
        node: wait.node,
        label: node ? labelOf(node) : wait.node,
        question: wait.question
            ? ownWords(run.definition, run.state?.outputs ?? {}, wait.question)
            : "",
        options: wait.options ?? [],
        until: wait.until,
    };
    if (run.status === "waiting")
        return { key, section: "needs", kind: "answer", since: wait.since, job, wait: shown };
    if (ctx.now - Date.parse(run.updatedAt) >= RECENT_MS || run.status === "cancelled") return null;
    const someoneElse =
        wait.answer !== undefined && !!wait.answeredBy && wait.answeredBy !== ctx.user;
    if (!wait.timedOut && !someoneElse) return null;
    return {
        key,
        section: "settled",
        kind: "answer",
        since: wait.since,
        job,
        wait: shown,
        settled: wait.timedOut ? "timedOut" : "answered",
        answeredBy: wait.answeredBy ?? null,
    };
}

const workItem = (job: NowJob): NowItem => ({
    key: nowKey("work", job.step, job.createdAt),
    section: "progress",
    kind: "work",
    since: job.createdAt,
    job,
});

// Needs: answers first, then pull requests in trouble, failures, pull requests to merge and
// unread answers; the newest first within each.
const NEEDS_RANK = (item: NowItem) =>
    item.kind === "answer"
        ? 0
        : item.kind === "pr" && item.pr !== "ready"
          ? 1
          : item.kind === "failed"
            ? 2
            : item.kind === "pr"
              ? 3
              : 4;
// At work: running first, then waiting for CI or subtasks, then the queue in its order.
const WORK_RANK = (item: NowItem) =>
    item.job.status === "running" ? 0 : item.job.status === "waiting" ? 1 : 2;

const newest = (a: NowItem, b: NowItem) => b.since.localeCompare(a.since);

// Every item of a project, before what the account dismissed or snoozed.
export function nowItems(
    tasks: Task[],
    runs: WorkflowRun[],
    reads: Reads,
    user: string,
    events: AgentEvent[],
    now = Date.now(),
): NowItem[] {
    const ctx: Context = {
        user,
        read: new Set([...reads.tasks, ...reads.runs]),
        now,
        activity: new Map(
            events.map((event) => [event.task ?? event.run ?? "", event.summary.slice(0, 300)]),
        ),
    };
    const items: NowItem[] = [];
    const threads = new Map<string, Task[]>();
    for (const task of tasks) {
        const root = task.thread ?? task.id;
        threads.set(root, [...(threads.get(root) ?? []), task]);
    }
    for (const [root, steps] of threads) {
        const first = steps.find((task) => task.id === root) ?? (steps[0] as Task);
        // A task queued by a dispatch or a run reports to it; its work still shows.
        const child = !!(first.parent || first.parentRun);
        for (const step of steps)
            if (ACTIVE.has(step.status)) items.push(workItem(taskJob(first, step, ctx)));
        if (first.archivedAt) continue;
        const last = steps.at(-1) as Task;
        if (ACTIVE.has(last.status)) continue;
        // The newest pull request of the thread: a later step without one keeps the earlier's.
        const opened = steps.findLast((task) => task.prUrl)?.refs.pr ?? null;
        const job = { ...taskJob(first, last, ctx), pr: opened };
        items.push(...finishedItems(job, ctx, child));
    }
    const runThreads = new Map<string, WorkflowRun[]>();
    for (const run of runs) {
        const root = run.thread ?? run.id;
        runThreads.set(root, [...(runThreads.get(root) ?? []), run]);
    }
    for (const thread of runThreads.values()) {
        const last = thread.at(-1) as WorkflowRun;
        for (const run of thread) {
            const job = runJob(run, ctx);
            const answer = answerItem(run, job, ctx);
            if (answer) items.push(answer);
            if (ACTIVE.has(run.status) || (run.status === "waiting" && !answer))
                items.push(workItem(job));
        }
        if (ACTIVE.has(last.status) || last.status === "waiting") continue;
        const job = runJob(last, ctx);
        items.push(...finishedItems(job, ctx, !!last.parentRun));
    }
    // One item per pull request: two threads naming one keep the newer.
    const seen = new Set<string>();
    return items
        .sort((a, b) => b.job.updatedAt.localeCompare(a.job.updatedAt))
        .filter((item) => {
            if (seen.has(item.key)) return false;
            seen.add(item.key);
            return true;
        });
}

// The page as one account sees it: dismissed items left out, snoozed ones apart until their time.
export function nowList(repo: string, items: NowItem[], marks: NowMark[]): NowList {
    const byItem = new Map(marks.map((mark) => [mark.item, mark]));
    const list: NowList = {
        repo,
        needs: [],
        progress: [],
        settled: [],
        snoozed: [],
        dismissed: 0,
    };
    for (const item of items) {
        const mark = byItem.get(item.key);
        if (mark?.until) list.snoozed.push({ ...item, until: mark.until });
        else if (mark) list.dismissed++;
        else list[item.section].push(item);
    }
    list.needs.sort((a, b) => NEEDS_RANK(a) - NEEDS_RANK(b) || newest(a, b));
    list.progress.sort(
        (a, b) =>
            WORK_RANK(a) - WORK_RANK(b) ||
            (a.job.status === "queued"
                ? a.since.localeCompare(b.since)
                : b.since.localeCompare(a.since)),
    );
    list.settled.sort(newest);
    list.snoozed.sort((a, b) => a.until.localeCompare(b.until));
    return list;
}

// Reads what the page needs from the store and works the page out for `user` ("" without accounts).
export async function projectNow(
    store: Store,
    repo: string,
    user: string,
    now = Date.now(),
): Promise<NowList> {
    const since = new Date(now - WINDOW_MS).toISOString();
    const [tasks, runs, reads, marks] = await Promise.all([
        store.nowTasks(repo, since),
        store.nowRuns(repo, since),
        store.reads(user),
        store.nowMarks(user, repo, new Date(now).toISOString()),
    ]);
    const working = (status: RunStatus) => status === "running";
    const events = await store.lastAgentEvents({
        tasks: tasks.filter((task) => working(task.status)).map((task) => task.id),
        runs: runs.filter((run) => working(run.status)).map((run) => run.id),
    });
    return nowList(repo, nowItems(tasks, runs, reads, user, events, now), marks);
}

// Ends the snoozes whose time came, and the dismissals old enough to lapse, telling each project
// whose page changed on the bus; runs until the returned function stops it.
export function startNowClock(store: Store, bus: EventBus): () => void {
    const tick = async () => {
        const now = Date.now();
        try {
            const repos = await store.endNowMarks(
                new Date(now).toISOString(),
                new Date(now - DISMISS_MS).toISOString(),
            );
            for (const repo of repos) bus.publish({ type: "now", repo });
        } catch (error) {
            console.error(`now: ${error}`);
        }
    };
    void tick();
    const timer = setInterval(tick, CLOCK_MS);
    return () => clearInterval(timer);
}
