import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { headers, reportUnauthorized } from "./api";
import { useMe } from "./auth";
import { notifyEnabled } from "./notify";
import { keys, type Trace, taskSource } from "./queries";
import { rereadWaiting, spaceKeys } from "./space-queries";
import type {
    AgentEvent,
    BusEvent,
    JobRefs,
    NowList,
    Reference,
    RunSummary,
    Task,
    TaskSummary,
    ThreadPr,
    TrackedTask,
} from "./types";

export type LiveState = "connecting" | "live" | "offline";

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;
// A hidden tab gives its connection back (6 per origin over HTTP/1.1) unless notifications need it.
const HIDDEN_RELEASE_MS = 30_000;
const FINISHED = new Set(["done", "failed", "cancelled"]);

function upsert<T extends { id: string }>(list: T[] | undefined, item: T): T[] | undefined {
    if (!list) return list;
    const at = list.findIndex((entry) => entry.id === item.id);
    if (at === -1) return [item, ...list];
    return list.map((entry, i) => (i === at ? { ...entry, ...item } : entry));
}

const sameRef = (a: Partial<Pick<Reference, "github" | "number">> | null, b: Reference) =>
    !!a?.github && a.number === b.number && a.github.toLowerCase() === b.github.toLowerCase();

// A job (or a list of jobs) with the new state of the reference wherever it names it; the same
// object when it names it nowhere, so React Query keeps what did not change.
function withRef<T>(data: T, ref: Reference): T {
    if (Array.isArray(data)) {
        let changed = false;
        const next = data.map((item) => {
            const after = withRef(item, ref);
            if (after !== item) changed = true;
            return after;
        });
        return (changed ? next : data) as T;
    }
    const refs = (data as { refs?: JobRefs } | null)?.refs;
    if (!refs) return data;
    const pr = sameRef(refs.pr, ref) ? ref : refs.pr;
    const issue = sameRef(refs.issue, ref) ? ref : refs.issue;
    return pr === refs.pr && issue === refs.issue ? data : { ...data, refs: { pr, issue } };
}

// The query caches that hold tasks or runs.
const JOB_CACHES = new Set([
    keys.tasks[0],
    "task",
    "thread",
    "subtasks",
    "variants",
    keys.runs[0],
    "run",
    "run-thread",
]);

function applyRef(client: QueryClient, ref: Reference): void {
    client.setQueriesData<unknown>(
        { predicate: (query) => JOB_CACHES.has(String(query.queryKey[0])) },
        (data: unknown) => (data === undefined ? data : withRef(data, ref)),
    );
    // What the task page read from GitHub itself, for the same pull request.
    client.setQueriesData<ThreadPr>({ queryKey: ["thread-pr"] }, (old) =>
        old && sameRef(old, ref) ? { ...old, ...ref, url: old.url } : old,
    );
}

// A burst of changes (a task's every update, several pull requests read at once) reads a
// project's Now page once, and at least every NOW_WAIT_MAX_MS while the burst goes on.
const NOW_DEBOUNCE_MS = 400;
const NOW_WAIT_MAX_MS = 2000;
const nowTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; first: number }>();

function rereadNow(client: QueryClient, repo: string): void {
    if (!client.getQueryState(keys.now(repo))) return;
    const pending = nowTimers.get(repo);
    const first = pending?.first ?? Date.now();
    clearTimeout(pending?.timer);
    const delay = Math.max(0, Math.min(NOW_DEBOUNCE_MS, first + NOW_WAIT_MAX_MS - Date.now()));
    const timer = setTimeout(() => {
        nowTimers.delete(repo);
        void client.invalidateQueries({ queryKey: keys.now(repo) });
    }, delay);
    nowTimers.set(repo, { timer, first });
}

// The newest line of an agent's trace on the Now cards of the job at work, without a read.
function applyActivity(client: QueryClient, event: AgentEvent): void {
    if (event.type !== "text" && event.type !== "tool") return;
    const step = event.task ?? event.run;
    if (!step) return;
    client.setQueriesData<NowList>({ queryKey: keys.nows }, (list) => {
        if (!list?.progress.some((item) => item.job.step === step)) return list;
        const progress = list.progress.map((item) =>
            item.job.step === step
                ? { ...item, job: { ...item.job, activity: event.summary.slice(0, 300) } }
                : item,
        );
        return { ...list, progress };
    });
}

const terminalListeners = new Map<string, Set<() => void>>();

// A terminal's view reads its output again when the stream says it changed, and after a reconnect.
export function onTerminalOutput(id: string, listener: () => void): () => void {
    const set = terminalListeners.get(id) ?? new Set();
    terminalListeners.set(id, set);
    set.add(listener);
    return () => {
        set.delete(listener);
        if (!set.size) terminalListeners.delete(id);
    };
}

const pokeTerminals = (id?: string) => {
    for (const [session, set] of terminalListeners)
        if (!id || session === id) for (const listener of set) listener();
};

// A job that finished or failed just now, for a notification.
export interface Finished {
    kind: "task" | "run";
    id: string;
    title: string;
    status: "done" | "failed";
}

function finished<T extends { id: string; status: string }>(
    list: T[] | undefined,
    item: T,
): boolean {
    const before = list?.find((entry) => entry.id === item.id);
    return (
        !!before &&
        !FINISHED.has(before.status) &&
        (item.status === "done" || item.status === "failed")
    );
}

// A task or run an automation queued changes what the routines show.
const rereadRoutines = (client: QueryClient) => {
    void client.invalidateQueries({
        predicate: (query) =>
            query.queryKey[0] === spaceKeys.list[0] && query.queryKey[2] === "routines",
    });
    // A routine that failed is in For you too.
    rereadWaiting(client);
};

// `viewer` is the signed-in account ("" without accounts): a Now change of another one's own
// view (a read, a dismissal) is not this tab's.
function apply(
    client: QueryClient,
    event: BusEvent,
    onFinished: (job: Finished) => void,
    viewer: string,
): void {
    if (event.type === "task") {
        const task = event.task;
        if (finished(client.getQueryData<TaskSummary[]>(keys.tasks), task))
            onFinished({
                kind: "task",
                id: task.id,
                title: task.title,
                status: task.status as Finished["status"],
            });
        client.setQueryData<TaskSummary[]>(keys.tasks, (list) => upsert(list, task));
        // A workspace's and a goal's pages show the tasks they file as they are: read again
        // when one changes.
        void client.invalidateQueries({
            predicate: (query) =>
                query.queryKey[0] === spaceKeys.list[0] &&
                (query.queryKey[2] === "detail" ||
                    (query.queryKey[2] === "goals" && query.queryKey.length === 4)) &&
                !!(query.state.data as { tasks?: TrackedTask[] } | undefined)?.tasks?.some?.(
                    (tracked) =>
                        tracked.task === task.id &&
                        (tracked.status !== task.status ||
                            tracked.title !== task.title ||
                            tracked.prUrl !== task.prUrl),
                ),
        });
        if (task.automation) rereadRoutines(client);
        client.setQueryData<Task>(keys.task(task.id), (old) => (old ? { ...old, ...task } : old));
        void client.invalidateQueries({ queryKey: keys.thread(task.thread ?? task.id) });
        if (task.parent) void client.invalidateQueries({ queryKey: keys.subtasks(task.parent) });
        if (task.dispatch) void client.invalidateQueries({ queryKey: keys.subtasks(task.id) });
        if (task.variantGroup)
            void client.invalidateQueries({ queryKey: keys.variants(task.variantGroup) });
        // The answer (log) and the pushed branch arrive when the task finishes.
        if (FINISHED.has(task.status)) {
            void client.invalidateQueries({ queryKey: keys.task(task.id) });
            void client.invalidateQueries({ queryKey: keys.changes("task", task.id) });
            void client.invalidateQueries({ queryKey: keys.commits(taskSource(task.id)) });
            void client.invalidateQueries({ queryKey: keys.files(taskSource(task.id)) });
        }
    } else if (event.type === "run") {
        const run = event.run;
        if (finished(client.getQueryData<RunSummary[]>(keys.runs), run))
            onFinished({
                kind: "run",
                id: run.id,
                title: run.name,
                status: run.status as Finished["status"],
            });
        client.setQueryData<RunSummary[]>(keys.runs, (list) => upsert(list, run));
        if (run.automation) rereadRoutines(client);
        void client.invalidateQueries({ queryKey: keys.run(run.id) });
        void client.invalidateQueries({ queryKey: keys.runThread(run.thread ?? run.id) });
        if (FINISHED.has(run.status))
            void client.invalidateQueries({ queryKey: keys.changes("run", run.id) });
    } else if (event.type === "terminal") {
        pokeTerminals(event.id);
    } else if (event.type === "reference") {
        applyRef(client, event.reference);
    } else if (event.type === "now") {
        if (event.user === undefined || event.user === viewer) rereadNow(client, event.repo);
    } else if (event.type === "space") {
        // Another account's workspace is not this tab's; one made before accounts has no owner.
        if (event.user && event.user !== viewer) return;
        void client.invalidateQueries({ queryKey: spaceKeys.list, exact: true });
        rereadWaiting(client);
        // What was read elsewhere moves only the unread marks, not the chats.
        if (event.what === "seen") {
            void client.invalidateQueries({ queryKey: spaceKeys.detail(event.id) });
            if (event.goal)
                void client.invalidateQueries({
                    queryKey: spaceKeys.goal(event.id, event.goal),
                    exact: true,
                });
            return;
        }
        if (event.what === "deleted") client.removeQueries({ queryKey: spaceKeys.space(event.id) });
        else if (event.what === "goalDeleted" && event.goal)
            client.removeQueries({ queryKey: spaceKeys.goal(event.id, event.goal) });
        void client.invalidateQueries({ queryKey: spaceKeys.space(event.id) });
    } else {
        applyActivity(client, event.event);
        const { task, run } = event.event;
        const key = task ? keys.trace("task", task) : run ? keys.trace("run", run) : null;
        if (key)
            client.setQueryData<Trace>(key, (old) =>
                old && !old.events.some((e) => e.seq === event.event.seq)
                    ? { ...old, events: [...old.events, event.event] }
                    : old,
            );
    }
}

// Server-Sent Events read through fetch, so the token stays in the Authorization header (an
// EventSource can only send cookies). A lost stream reconnects after a growing pause, and the lists
// are fetched again in case something was missed meanwhile. A tab hidden for a while closes the
// stream and opens it again when shown.
export function useLiveEvents(onFinished: (job: Finished) => void = () => {}): LiveState {
    const client = useQueryClient();
    const [state, setState] = useState<LiveState>("connecting");
    const finishedRef = useRef(onFinished);
    finishedRef.current = onFinished;
    const viewer = useRef("");
    viewer.current = useMe()?.id ?? "";
    useEffect(() => {
        let conn: AbortController | null = null;
        let delay = RETRY_MIN_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let idle: ReturnType<typeof setTimeout> | undefined;
        const connect = async () => {
            const own = new AbortController();
            conn = own;
            setState("connecting");
            try {
                const res = await fetch("/api/events", {
                    headers: headers({ accept: "text/event-stream" }),
                    signal: own.signal,
                    cache: "no-store",
                });
                if (res.status === 401) {
                    reportUnauthorized();
                    return;
                }
                if (!res.ok || !res.body) throw new Error(`events: ${res.status}`);
                setState("live");
                delay = RETRY_MIN_MS;
                void client.invalidateQueries({ queryKey: keys.tasks });
                void client.invalidateQueries({ queryKey: keys.runs });
                void client.invalidateQueries({ queryKey: keys.traces });
                void client.invalidateQueries({ queryKey: keys.nows });
                void client.invalidateQueries({ queryKey: spaceKeys.list });
                pokeTerminals();
                const decoder = new TextDecoder();
                let buffer = "";
                const reader = res.body.getReader();
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    const frames = buffer.split("\n\n");
                    buffer = frames.pop() ?? "";
                    for (const frame of frames) {
                        const data = frame
                            .split("\n")
                            .filter((line) => line.startsWith("data:"))
                            .map((line) => line.slice(5).trim())
                            .join("\n");
                        if (data)
                            apply(
                                client,
                                JSON.parse(data) as BusEvent,
                                (job) => finishedRef.current(job),
                                viewer.current,
                            );
                    }
                }
                throw new Error("events: stream ended");
            } catch {
                if (own.signal.aborted) return;
                setState("offline");
                timer = setTimeout(connect, delay);
                delay = Math.min(delay * 2, RETRY_MAX_MS);
            }
        };
        const release = () => {
            conn?.abort();
            conn = null;
            clearTimeout(timer);
        };
        const onVisibility = () => {
            clearTimeout(idle);
            if (document.hidden) {
                if (!notifyEnabled()) idle = setTimeout(release, HIDDEN_RELEASE_MS);
            } else if (!conn) void connect();
        };
        void connect();
        onVisibility();
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            document.removeEventListener("visibilitychange", onVisibility);
            clearTimeout(idle);
            release();
        };
    }, [client]);
    return state;
}
