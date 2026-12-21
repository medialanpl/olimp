import { runAgent, threadBlock } from "./agent-step.ts";
import { resumes } from "./agents.ts";
import { isGitFolder, repoDir } from "./clones.ts";
import type { Config } from "./config.ts";
import {
    cancelSubtasks,
    dispatchRequest,
    dispatchServers,
    IN_FLIGHT_MAX,
    issueToken,
    mergedNote,
    mergeSubtasks,
    queueMerge,
    revokeToken,
    subtaskNote,
} from "./dispatch.ts";
import { labelPr, type PullState, parseType, typedTitle, typeRequest } from "./github.ts";
import { headroom } from "./headroom.ts";
import { HttpError } from "./http.ts";
import { checkCancelled, claim, finalStatus, message, parked } from "./jobs.ts";
import {
    editPullRequest,
    fetchPushed,
    mergeQuietly,
    missingCommits,
    openPullRequest,
    PR_FILE,
    PushRejected,
    parsePrFile,
    prFileRequest,
    readPrFile,
    requestedBy,
    stagedLines,
} from "./pull-requests.ts";
import { PUSH_REJECTED_PREFIX } from "./push-rejected.ts";
import { readPull } from "./references.ts";
import { type Pull, postReview, pullOf } from "./reviews.ts";
import type { Store, Task, TaskStatus } from "./store.ts";
import { threadBranch } from "./thread-branch.ts";
import { totalUsage } from "./trace.ts";
import { notifyJob, webhooksSent } from "./webhooks.ts";
import { runWorkflow, settleParent } from "./workflow-runner.ts";
import {
    branchOf,
    openCheckout,
    openWorktree,
    releaseWorktree,
    setUp,
    type Worktree,
} from "./worktrees.ts";

// A retry of a task from an issue has no issue of its own (one task per issue), but its text is
// still the issue's.
async function issueOf(store: Store, task: Task): Promise<number | null> {
    let current: Task | undefined = task;
    for (let hops = 0; current && hops < 50; hops++) {
        if (current.issue) return current.issue;
        current = current.retryOf ? await store.task(current.retryOf) : undefined;
    }
    return null;
}

// What the agent is asked when the commits on GitHub's copy of the branch conflict with its own.
const mergeRequest = (ref: string, count: number, pushing: boolean) =>
    `${pushing ? "Pushing this branch was refused" : "Before you start"}: ${ref}, the branch on GitHub, ` +
    `has ${count} commit${count === 1 ? "" : "s"} this branch lacks, and merging ${count === 1 ? "it" : "them"} ` +
    "conflicts. Merge it with `git merge " +
    ref +
    "` (never a rebase or a force push), resolve the conflicts keeping what both sides meant, " +
    "check that the project still builds and its tests pass, and commit the merge." +
    (pushing ? " OLIMP pushes it." : " Then do the request.");

// The branch on GitHub moved since the thread's last job (a person's commit, "Update branch" in
// the pull request): a continuation takes it in before its agent starts, merged by git alone
// when it can; otherwise its agent is asked to merge first.
async function catchUp(w: Worktree): Promise<string> {
    const ref = await fetchPushed(w, false);
    const count = ref ? await missingCommits(w.tree, ref) : 0;
    if (!ref || !count || (await mergeQuietly(w.tree, ref))) return "";
    return `\n\n${mergeRequest(ref, count, false)}`;
}

interface ThreadPr {
    // The thread's pull request the step's push updates; null when the step opens one.
    existing: string | null;
    // The pull request of the thread's earlier branch, which a new one follows.
    previous: string | null;
    // The thread's pull request was merged or closed on GitHub: the step moves to a new branch.
    moved: { url: string; state: Exclude<PullState, "open"> } | null;
    // What the task's log says when the pull request's state could not be read.
    notice: string;
}

// A continuation pushes to its thread's pull request while it is open. Once a person merged or
// closed it, pushing there would reach nothing: the step starts a new branch from the default
// branch instead and opens a new pull request. When GitHub cannot tell, it goes on as before.
async function threadPr(
    store: Store,
    cfg: Config,
    task: Task,
    earlier: Task[],
    branch: string,
    nested: boolean,
): Promise<ThreadPr> {
    const existing = earlier.findLast((t) => t.prUrl && t.branch === branch)?.prUrl ?? null;
    const previous =
        task.thread && !existing && branch !== branchOf(task.thread)
            ? (earlier.findLast((t) => t.prUrl)?.prUrl ?? null)
            : null;
    const same = { existing, previous, moved: null, notice: "" };
    if (!task.thread || task.workspace !== "worktree" || task.reviewPr !== null || nested)
        return same;
    if (!existing) return same;
    try {
        const { state } = await readPull(store, cfg, existing, { wait: false });
        if (state === "open") return same;
        return { existing: null, previous: existing, moved: { url: existing, state }, notice: "" };
    } catch (error) {
        const reason =
            error instanceof HttpError ? String(error.params.reason ?? error.code) : message(error);
        console.error(`task ${task.id}: the state of ${existing} is unknown: ${reason}`);
        return {
            ...same,
            notice:
                `\n\n---\nOLIMP warning: could not check whether ${existing} is still open ` +
                `(${reason}), so this step pushed to ${branch} as before; if the pull ` +
                "request was merged meanwhile, these commits are not in it.",
        };
    }
}

// What the agent is told when its thread's pull request was merged or closed. A failed step
// before it may have committed what never reached GitHub; that stays on the old local branch.
const movedRequest = (
    moved: NonNullable<ThreadPr["moved"]>,
    old: string,
    branch: string,
    base: string,
    afterFailure: boolean,
) =>
    `\n\nNote from OLIMP: this thread's pull request, ${moved.url}, was ` +
    (moved.state === "merged"
        ? `merged, so the commits it held are already in ${base}. `
        : `closed without merging, so the commits of the earlier steps are not in ${base}; ` +
          `the clone's local branch ${old} still has them (\`git log ${old}\`) if the request needs them. `) +
    (afterFailure
        ? `The thread's last step failed, so it may have left commits that never reached GitHub on the local branch ${old}; take what the request needs from them. `
        : "") +
    `This step works on a new branch, ${branch}, made from the current ${base}, and OLIMP opens ` +
    "a new pull request for it. Do not switch to the earlier branch.";

// A continuation works on its thread's branch in the thread's worktree, resumes the agent's session
// or sees the earlier tasks of the thread, and updates the thread's pull request instead of opening
// a second one.
export async function runTask(store: Store, cfg: Config, task: Task): Promise<void> {
    let w: Worktree | null = null;
    // What the job leaves in a shared project folder's .olimp-out/ is what changed after this.
    const started = Date.now();
    // The thread's branch is settled before the claim, so the step is stored on it from the start:
    // a step cancelled or failed before its worktree must not point the thread elsewhere.
    let thread: Task[] = [];
    let unread: unknown = null;
    try {
        thread = task.thread ? await store.threadTasks(task.thread) : [];
    } catch (error) {
        unread = error;
    }
    const earlier = thread.filter((t) => t.id !== task.id && t.createdAt <= task.createdAt);
    const branch =
        task.workspace === "branch" && task.branchName
            ? task.branchName
            : task.workspace === "worktree" && task.thread
              ? threadBranch(task.thread, earlier)
              : branchOf(task.thread ?? task.id);
    const job = await claim(store, "task", task.id, branch);
    if (!job) return;
    // A subtask has a parent and no thread; the step that merges them has both.
    const parent = (task.parent && (await store.task(task.parent))) || null;
    const subtask = parent !== null && task.thread === null;
    const merging = parent !== null && task.thread !== null;
    // A workflow run's fork or dispatch node: its branch starts from the run's, and a reviewer
    // commits nothing.
    const parentRun = (task.parentRun && (await store.run(task.parentRun))) || null;
    const review = Boolean(
        parentRun?.state?.wait?.children?.some((c) => c.id === task.id && c.review),
    );
    const token = task.dispatch ? issueToken(task.id) : null;
    let status: TaskStatus = "failed";
    try {
        if (unread) throw unread;
        checkCancelled(job.signal);
        // A review reads its pull request as it is now and starts from its head.
        let pull: Pull | null = null;
        if (task.reviewPr !== null) {
            const github = (await store.repo(task.repo))?.github;
            if (!github) throw new Error(`project ${task.repo} is not on GitHub`);
            pull = await pullOf(cfg, github, task.reviewPr);
        }
        const thePr = await threadPr(
            store,
            cfg,
            task,
            earlier,
            branch,
            merging || parentRun !== null,
        );
        const { existing, previous, moved } = thePr;
        let notice = thePr.notice;
        const workBranch = moved ? branchOf(task.id) : branch;
        // Reading the pull request's state may take a while; a cancel meanwhile stops here.
        checkCancelled(job.signal);
        // A thread works in one folder, named after its first task, because Claude keeps a session
        // by the folder it ran in. After a failed job (a push that failed) the clone's copy of the
        // branch may hold commits GitHub's lacks; only then does it win over GitHub's.
        w =
            task.workspace === "worktree"
                ? await openWorktree(
                      store,
                      cfg,
                      task.repo,
                      task.thread ?? task.id,
                      workBranch,
                      task.thread !== null,
                      subtask
                          ? parent.branch
                          : parentRun
                            ? (parentRun.branch ?? branchOf(parentRun.id))
                            : (pull?.headRefName ?? null),
                      parentRun !== null || (!pull && earlier.at(-1)?.status === "failed"),
                  )
                : await openCheckout(
                      store,
                      cfg,
                      task.repo,
                      task.workspace === "branch" ? branch : null,
                  );
        // The thread's worktree is this job's now; parked, nothing reclaims it meanwhile.
        if (task.thread) parked.add(task.thread);
        if (w.branch !== branch) await store.update(task.id, { branch: w.branch });
        await setUp(store, cfg, w);
        const issue = await issueOf(store, task);
        let extra = "";
        if (subtask) extra = subtaskNote(parent);
        if (merging && !w.inPlace)
            extra = mergedNote(
                await mergeSubtasks(
                    w.tree,
                    await store.subtasks(parent.id),
                    w.repo.github ? "origin/" : "",
                ),
            );
        if (token && task.dispatch) extra = dispatchRequest(task.dispatch);
        if (moved && !w.inPlace) {
            const base = `origin/${w.repo.defaultBranch}`;
            extra += movedRequest(
                moved,
                branch,
                w.branch,
                base,
                earlier.at(-1)?.status === "failed",
            );
            notice = `\n\n---\nOLIMP: ${moved.url} was ${moved.state} on GitHub, so this step worked on a new branch, ${w.branch}, made from ${base}, with a new pull request.`;
        }
        if (task.thread && !pull && !review && !w.inPlace) extra += await catchUp(w);
        const typed =
            !!w.repo.github && w.repo.settings.typeLabel && !subtask && !parentRun && !pull;
        let notes = typed ? typeRequest() : "";
        // The step's own pull request may take its title and description from the agent's file;
        // one left by an earlier step of the thread counts only once this step changes it.
        const ownsPr = !!w.repo.github && w.commits && !subtask && !parentRun && !pull && !review;
        if (ownsPr) notes += prFileRequest();
        const prFileBefore = ownsPr ? await readPrFile(w.tree) : null;
        const step = {
            ...task,
            issue,
            review: pull,
            body: `${task.body}${extra}`,
            notes,
            ...(token ? { servers: dispatchServers(cfg, token) } : {}),
        };
        const source = {
            repo: task.repo,
            task: task.id,
            run: null,
            node: null,
            author: task.author,
        };
        // The same agent on the same account picks the conversation up; the session already holds
        // the thread, so the prompt leaves it out.
        const before = earlier.at(-1);
        const session =
            before?.sessionId && before.agent === task.agent && before.author === task.author
                ? before.sessionId
                : null;
        const resume = session && resumes(task.agent) ? session : null;
        let agent = await runAgent(
            store,
            cfg,
            w.tree,
            { ...step, resume },
            source,
            job.signal,
            resume ? "" : threadBlock(earlier),
        );
        // Another login, or a session folder cleared since: the step starts over with the thread.
        if (
            resume &&
            !agent.ok &&
            /no conversation found/i.test(`${agent.error}\n${agent.output}`)
        ) {
            checkCancelled(job.signal);
            agent = await runAgent(
                store,
                cfg,
                w.tree,
                step,
                source,
                job.signal,
                threadBlock(earlier),
            );
        }
        const answer = typed ? parseType(agent.output) : { type: null, text: agent.output };
        await store.update(task.id, {
            log: answer.text + notice,
            ...agent.usage,
            sessionId: agent.sessionId ?? null,
            usedModel: agent.model,
            usedEffort: agent.effort,
        });
        checkCancelled(job.signal);
        if (!agent.ok) throw new Error(agent.error ?? "agent failed");
        if (pull) {
            await postReview(cfg, pull, w.tree, task.id, answer.text);
            await store.update(task.id, { status: "done", prUrl: pull.url });
            status = "done";
            return;
        }
        const prFile = ownsPr ? await readPrFile(w.tree) : null;
        const written = prFile !== null && prFile !== prFileBefore ? parsePrFile(prFile) : null;
        const title = typedTitle(answer.type, written?.title ?? task.title);
        // The issue is already on GitHub, so its PR only links it.
        const lead = written
            ? `${written.body}${issue ? `\n\nCloses #${issue}` : ""}`.trim()
            : issue
              ? `Closes #${issue}`
              : task.body;
        const body =
            `${lead}\n\n---\n` +
            (previous && !existing ? `Follows ${previous} in the same OLIMP thread.\n\n` : "") +
            `OLIMP task \`${task.id}\`${await requestedBy(store, task.author)}`;
        const lines = w.commits && !review ? await stagedLines(w.tree) : {};
        const tree = w;
        const publish = (committed: boolean) =>
            openPullRequest(cfg, tree, title, body, existing, {
                pr: !subtask && !parentRun,
                committed: committed || merging,
            });
        let prUrl: string | null = null;
        let log = answer.text + notice;
        if (!review)
            try {
                prUrl = await publish(false);
            } catch (error) {
                // The branch on GitHub got commits while the agent worked: they are fetched and
                // merged, by git alone or by one more round of the agent, and pushed once more.
                if (!(error instanceof PushRejected)) throw error;
                checkCancelled(job.signal);
                const ref = await fetchPushed(w);
                const count = ref ? await missingCommits(w.tree, ref) : 0;
                if (!ref || !count) throw error;
                const commits = `${count} commit${count === 1 ? "" : "s"}`;
                if (await mergeQuietly(w.tree, ref))
                    log += `\n\n---\nOLIMP: the push was refused, since ${ref} had ${commits} the task lacked; they merged without conflicts and the branch was pushed again.`;
                else {
                    const resume = agent.sessionId && resumes(task.agent) ? agent.sessionId : null;
                    const again = await runAgent(
                        store,
                        cfg,
                        w.tree,
                        { ...step, body: mergeRequest(ref, count, true), resume },
                        source,
                        job.signal,
                        resume
                            ? ""
                            : threadBlock([
                                  ...earlier,
                                  { ...task, status: "running", log: answer.text },
                              ]),
                    );
                    log += `\n\n---\nOLIMP: the push was refused, since ${ref} had ${commits} the task lacked and they conflicted; the agent merged them:\n\n${again.output}`;
                    await store.update(task.id, {
                        log,
                        ...totalUsage([agent.usage, again.usage]),
                        sessionId: again.sessionId ?? agent.sessionId ?? null,
                    });
                    checkCancelled(job.signal);
                    if (!again.ok)
                        throw new Error(
                            `${PUSH_REJECTED_PREFIX} the agent could not merge ${ref}: ${again.error ?? "agent failed"}`,
                        );
                }
                try {
                    prUrl = await publish(true);
                } catch (retry) {
                    if (!(retry instanceof PushRejected)) throw retry;
                    throw new Error(
                        `${PUSH_REJECTED_PREFIX} ${ref} is still ahead: ${retry.message}`,
                    );
                }
            }
        if (written && existing && prUrl === existing)
            try {
                await editPullRequest(cfg, existing, title, body);
            } catch (error) {
                log += `\n\n---\nOLIMP: the pull request's title and description from ${PR_FILE} were not updated: ${message(error)}`;
            }
        if (prUrl && prUrl !== existing && !subtask && !parentRun)
            try {
                await labelPr(cfg, w.repo, prUrl, [
                    ...w.repo.settings.prLabels,
                    ...(answer.type ? [answer.type] : []),
                ]);
            } catch (error) {
                log += `\n\n---\nOLIMP: the pull request's labels were not added: ${message(error)}`;
            }
        // A pull request just opened is read at once, so its chip does not wait for the
        // background read; whatever fails here, that read comes within a minute.
        if (prUrl && prUrl !== existing) await readPull(store, cfg, prUrl).catch(() => {});
        await store.update(task.id, { status: "done", prUrl, log, ...lines });
        status = "done";
    } catch (error) {
        const final = finalStatus(error);
        status = final.status;
        await store.update(task.id, final);
    } finally {
        if (token) revokeToken(task.id);
        if (w)
            await releaseWorktree(store, cfg, w, {
                folder: task.thread ?? task.id,
                since: started,
            });
        if (task.thread) parked.delete(task.thread);
        job.done();
        void notifyJob(store, cfg, "task", task.id);
        if (task.dispatch && status !== "done")
            await cancelSubtasks(store, task.id, `the dispatched task ${task.id} did not finish`);
        if (subtask) await queueMerge(store, parent.id);
        if (parentRun) await settleParent(store, cfg, "task", task.id);
    }
}

// One job at a time, tasks and workflow runs alike: the agent edits a shared clone.
let paused = false;

// While OLIMP updates itself no new job starts; the jobs running now finish.
export function pauseWorker(pause: boolean): void {
    paused = pause;
}

export const workerPaused = () => paused;

export interface Taken {
    repo: string;
    // The thread's first task; a workflow run is a thread of its own.
    thread: string;
    // A folder without git: its agent works in the folder itself.
    alone: boolean;
    // A subtask's dispatched task, which caps how many of its subtasks run at once.
    parent?: string | null;
}

// A job waits while its folder without git is busy, or while an earlier task of its thread works
// on the branch it continues.
export const waits = (taken: Taken[], job: Taken) =>
    taken.some((t) => t.thread === job.thread || ((t.alone || job.alone) && t.repo === job.repo));

const mb = (bytes: number) => Math.round(bytes / 2 ** 20);

// Up to cfg.maxParallel jobs at once, oldest first, skipping the ones that wait. Beside running jobs
// another starts only while memory allows: an agent's builds and dev servers take gigabytes.
// The function it returns stops it: no job starts and the queue is not read after it, and its
// promise settles once the tick under way, the jobs it started and their webhooks are done, so
// the store can close.
export function startWorker(
    store: Store,
    cfg: Config,
    intervalMs = 2000,
    free = headroom,
): () => Promise<void> {
    const taken = new Map<string, Taken>();
    const working = new Set<Promise<void>>();
    let busy = false;
    let short = false;
    let stopped = false;
    let ticking: Promise<void> | null = null;
    const tick = async () => {
        const waiting: string[] = [];
        try {
            while (taken.size < cfg.maxParallel && !paused && !stopped) {
                if (taken.size > 0) {
                    const left = await free();
                    if (left < cfg.minFreeBytes) {
                        if (!short)
                            console.warn(
                                `memory: ${mb(left)} MB free, below the minimum of ` +
                                    `${mb(cfg.minFreeBytes)} MB: the queue waits for running jobs`,
                            );
                        short = true;
                        return;
                    }
                }
                short = false;
                if (stopped) return;
                const jobs = [...taken.values()];
                const job = await store.nextJob({
                    ids: [...taken.keys(), ...waiting],
                    repos: jobs.filter((j) => j.alone).map((j) => j.repo),
                });
                if (!job) return;
                const id = job.kind === "task" ? job.task.id : job.run.id;
                const repoId = job.kind === "task" ? job.task.repo : job.run.repo;
                const repo = await store.repo(repoId);
                const parent = job.kind === "task" && !job.task.thread ? job.task.parent : null;
                const next: Taken = {
                    repo: repoId,
                    thread: job.kind === "task" ? (job.task.thread ?? id) : (job.run.thread ?? id),
                    // A task in the project's checkout takes turns with every other job there.
                    alone:
                        !repo ||
                        !isGitFolder(repoDir(cfg, repo)) ||
                        (job.kind === "task" && job.task.workspace !== "worktree"),
                    parent,
                };
                const inFlight = parent
                    ? ((await store.task(parent))?.dispatch?.inFlight ?? IN_FLIGHT_MAX)
                    : Number.POSITIVE_INFINITY;
                if (
                    waits(jobs, next) ||
                    jobs.filter((j) => parent && j.parent === parent).length >= inFlight
                ) {
                    waiting.push(id);
                    continue;
                }
                // Stopped while it read the queue: the job stays queued for the next start.
                if (stopped) return;
                taken.set(id, next);
                const work =
                    job.kind === "task"
                        ? runTask(store, cfg, job.task)
                        : runWorkflow(store, cfg, job.run);
                working.add(work);
                void work.finally(() => {
                    taken.delete(id);
                    working.delete(work);
                });
            }
        } finally {
            busy = false;
        }
    };
    const timer = setInterval(() => {
        if (busy || paused || stopped) return;
        // Set before the first await, so the next tick cannot take the same job meanwhile.
        busy = true;
        const run = tick();
        ticking = run;
        void run.finally(() => {
            if (ticking === run) ticking = null;
        });
    }, intervalMs);
    return async () => {
        stopped = true;
        clearInterval(timer);
        await Promise.allSettled([ticking, ...working]);
        // A job's last step sends its webhooks without waiting for them.
        await webhooksSent();
    };
}
