import type { JobRefs, Reads, Reference, RunStatus, Task } from "./types.ts";

export const FINISHED: RunStatus[] = ["done", "failed", "cancelled"];

export const prNumber = (url: string | null) => url?.match(/\/pull\/(\d+)/)?.[1] ?? null;

// A finished task or run the caller has not opened; until the reads load, none is.
export function unreadOf(reads: Reads | undefined) {
    const read = new Set([...(reads?.tasks ?? []), ...(reads?.runs ?? [])]);
    return (job: { id: string; status: RunStatus }) =>
        !!reads && FINISHED.includes(job.status) && !read.has(job.id);
}

type ThreadStep = Pick<
    Task,
    | "id"
    | "title"
    | "thread"
    | "retryOf"
    | "issue"
    | "automation"
    | "author"
    | "variantGroup"
    | "variant"
    | "archivedAt"
    | "createdAt"
    | "costUsd"
    | "prUrl"
    | "refs"
>;

// One entry per thread, as one task: the first task's identity (its id is what pins and archives),
// the newest step's state, the whole cost, the newest PR, and `last`, the newest step's id, whose read counts.
// A thread whose first task fell off the list starts at its oldest step there.
function earlierPrsOf(steps: ThreadStep[], shown: Reference | null | undefined): Reference[] {
    const prs = new Map<string, Reference>();
    for (const step of steps) {
        const pr = step.refs.pr;
        if (!pr || pr.url === shown?.url) continue;
        prs.delete(pr.url);
        prs.set(pr.url, pr);
    }
    return [...prs.values()];
}

export function threadsOf<T extends ThreadStep>(
    tasks: T[],
): (T & { last: string; earlierPrs: Reference[] })[] {
    const groups = new Map<string, T[]>();
    for (const task of tasks) {
        const root = task.thread ?? task.id;
        groups.set(root, [...(groups.get(root) ?? []), task]);
    }
    return [...groups].map(([root, group]) => {
        const steps = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const first = group.find((task) => task.id === root) ?? (steps[0] as T);
        const last = steps.at(-1) as T;
        const pr = steps.findLast((task) => task.refs.pr)?.refs.pr ?? null;
        return {
            ...last,
            id: first.id,
            title: first.title,
            thread: first.thread,
            retryOf: first.retryOf,
            issue: first.issue,
            automation: first.automation,
            author: first.author,
            variantGroup: first.variantGroup,
            variant: first.variant,
            archivedAt: first.archivedAt,
            createdAt: first.createdAt,
            costUsd: group.reduce<number | null>(
                (sum, task) => (task.costUsd === null ? sum : (sum ?? 0) + task.costUsd),
                null,
            ),
            // A step still running or failed has no PR of its own, the thread's stays.
            prUrl: steps.findLast((task) => task.prUrl)?.prUrl ?? null,
            // The newest pull request's state, and the issue the thread came from.
            refs: {
                pr,
                issue: first.refs.issue,
            },
            // The thread's other pull requests, oldest first, each once: a step moves to a new
            // one only after the one before was merged or closed.
            earlierPrs: earlierPrsOf(steps, pr),
            last: last.id,
        };
    });
}

// A run waiting at a gate or a question needs an answer before anything else.
export const needsYou = (job: { status: RunStatus; unread: boolean }) =>
    job.unread || job.status === "waiting";

// What a search finds a job's pull requests and issue by: the number as the chip shows it and the
// address, also one that is not on github.com (no chip, a plain link) and the thread's other
// pull requests.
export function refText(job: {
    prUrl: string | null;
    refs: JobRefs;
    earlierPrs?: Reference[];
}): string {
    const refs = [job.refs.pr, job.refs.issue, ...(job.earlierPrs ?? [])].filter(
        (ref): ref is Reference => !!ref,
    );
    const words = [
        ...refs.map((ref) => `#${ref.number}`),
        job.prUrl,
        ...refs.map((ref) => ref.url),
    ];
    return [...new Set(words.filter(Boolean))].join(" ");
}
