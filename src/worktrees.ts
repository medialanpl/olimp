import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    utimesSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { seedLocalLayer } from "./agent-config.ts";
import { ensureClone, inClone, isGitFolder, pushRemote, repoDir } from "./clones.ts";
import type { Config } from "./config.ts";
import { folderFile } from "./folder-files.ts";
import { HttpError } from "./http.ts";
import { isActive, message } from "./jobs.ts";
import { RUN_IMAGE_MAX, SCRATCH_KEEP_DAYS, SCRIPT_TIMEOUT_DEFAULT_S } from "./limits.ts";
import { archiveOutputs, SHOWN_DIR } from "./outputs.ts";
import { must, reapJob, run } from "./proc.ts";
import { maskSecrets, projectSecrets, type WorktreeScript } from "./project.ts";
import type { Repo, Store, WorkflowRun } from "./store.ts";
import { closeTerminalsIn } from "./terminals.ts";
import { branchOf } from "./thread-branch.ts";
import { isScratch } from "./workflow-graph.ts";
import { siteEnv } from "./workflow-nodes.ts";

export interface Worktree {
    repo: Repo;
    clone: string;
    tree: string;
    branch: string;
    // A folder that is not a git repository, or a task in the project's checkout: the agent works
    // in it.
    inPlace: boolean;
    // OLIMP commits the agent's changes on `branch` and pushes them.
    commits: boolean;
    // A continuation's kept worktree, already set up.
    reused?: boolean;
    // A scratch folder under OLIMP_HOME, not a checkout: no branch, nothing committed.
    scratch?: boolean;
}

export { branchOf, SHOWN_DIR };

export const OLIMP_DIR = ".olimp";

// One worktree per thread or workflow run. A first task or a run gets a new branch from the default
// branch; a continuation takes its thread's folder and branch as it is on GitHub (in a local project, in its
// folder), or a new one when nothing was committed yet. The repository must not have its own .olimp/: OLIMP puts each agent step's
// skill and notes file there.
export async function openWorktree(
    store: Store,
    cfg: Config,
    repoId: string,
    id: string,
    branch: string,
    continued = false,
    base: string | null = null,
    localBase = false,
) {
    const repo = await store.repo(repoId);
    if (!repo) throw new Error(`repository ${repoId} is not registered`);
    return inClone(repoDir(cfg, repo), () =>
        addWorktree(store, cfg, repo, id, branch, continued, base, localBase),
    );
}

// A task without a worktree works in the project's own checkout. With `branch` the checkout
// switches to it first (made from the base the first time) and OLIMP commits there; without, it
// stays on the branch it has and the changes are left uncommitted for the user to review.
export async function openCheckout(
    store: Store,
    cfg: Config,
    repoId: string,
    branch: string | null,
): Promise<Worktree> {
    const repo = await store.repo(repoId);
    if (!repo) throw new Error(`repository ${repoId} is not registered`);
    return inClone(repoDir(cfg, repo), async () => {
        const dir = await ensureClone(cfg, repo);
        if (existsSync(join(dir, OLIMP_DIR)))
            throw new Error("the folder already has .olimp/, where OLIMP puts a step's files");
        if (!branch) {
            const current = await must("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"]);
            return { repo, clone: dir, tree: dir, branch: current, inPlace: true, commits: false };
        }
        const ref = ["-C", dir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`];
        if ((await run("git", ref)).code === 0) await must("git", ["-C", dir, "switch", branch]);
        else {
            const base = repo.github ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
            await must("git", ["-C", dir, "switch", "--no-track", "-c", branch, base]);
        }
        return { repo, clone: dir, tree: dir, branch, inPlace: true, commits: true };
    });
}

// `base` is the branch a new one starts from, the default branch unless given (a subtask's is
// its dispatched task's branch). A workflow run's subtask starts from the run's branch in the
// clone, `localBase`, which holds commits never pushed; so does a run's continuation, and a task's
// after a failed job of its thread.
async function addWorktree(
    store: Store,
    cfg: Config,
    repo: Repo,
    id: string,
    branch: string,
    continued: boolean,
    base: string | null,
    localBase = false,
) {
    const clone = await ensureClone(cfg, repo);
    if (!isGitFolder(clone)) {
        if (existsSync(join(clone, OLIMP_DIR)))
            throw new Error("the folder already has .olimp/, where OLIMP puts a step's files");
        return { repo, clone, tree: clone, branch, inPlace: true, commits: false };
    }
    const w: Worktree = {
        repo,
        clone,
        tree: join(worktreesDir(cfg), id),
        branch,
        inPlace: false,
        commits: true,
    };
    const remote = repo.github ? "origin/" : "";
    // A continuation finds the branch where jobs push it: origin, or the clone's fork.
    const pushedTo = repo.github ? `${await pushRemote(w.clone)}/` : "";
    const git = (...args: string[]) => run("git", ["-C", w.clone, ...args]);
    const own = `refs/heads/${branch}`;
    try {
        const pushed =
            continued &&
            (
                await git(
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    repo.github ? `refs/remotes/${pushedTo}${branch}` : own,
                )
            ).code === 0;
        // A `localBase` continuation keeps the clone's copy when the pushed one lacks its commits
        // (no push node, a push that failed): starting from GitHub's would reset them away.
        const unpushed =
            continued &&
            localBase &&
            Boolean(repo.github) &&
            (await git("rev-parse", "--verify", "--quiet", own)).code === 0 &&
            (!pushed ||
                (await git("merge-base", "--is-ancestor", own, `${pushedTo}${branch}`)).code !== 0);
        const start = unpushed
            ? branch
            : pushed
              ? `${pushedTo}${branch}`
              : localBase && base
                ? base
                : `${remote}${base ?? repo.defaultBranch}`;
        // A finished job's kept worktree, or one left by a crash, may still hold the branch. A
        // continuation stays in its thread's, with the person's terminals, dependencies and env
        // files, when the branch only moves forward; otherwise the folder is made anew. The
        // thread's folder on another branch (its pull request was merged) is made anew too.
        for (const kept of await worktreesOf(w.clone, dirname(w.tree))) {
            const same = kept.branch === w.branch;
            if (kept.active || (!same && kept.path !== w.tree)) continue;
            const forward = ["-C", w.tree, "merge", "--ff-only", "-q", start];
            if (continued && same && kept.path === w.tree && (await run("git", forward)).code === 0)
                return { ...w, reused: true };
            const failed = await retireTree(store, cfg, repo, w.clone, kept);
            if (failed && kept.path === w.tree)
                throw new Error(`the worktree ${w.tree} could not be made anew: ${failed}`);
        }
        await must("git", [
            "-C",
            w.clone,
            "worktree",
            "add",
            // A continuation resets the clone's copy of the branch, left by an earlier task.
            continued ? "-B" : "-b",
            w.branch,
            w.tree,
            start,
        ]);
        if (existsSync(join(w.tree, OLIMP_DIR)))
            throw new Error(
                "the repository already has .olimp/, where OLIMP puts the skill, notes and memory " +
                    "of a step",
            );
    } catch (error) {
        await dropWorktree(w);
        throw error;
    }
    return w;
}

// Inside addWorktree, which already holds the clone.
const dropTree = (clone: string, tree: string) =>
    run("git", ["-C", clone, "worktree", "remove", "--force", tree]);
const dropWorktree = (w: Worktree) => dropTree(w.clone, w.tree);

export interface KeptWorktree {
    // The task or workflow run it was made for.
    id: string;
    path: string;
    branch: string | null;
    active: boolean;
    // When it last changed; null when its folder is gone and git still lists it.
    modifiedAt: string | null;
}

// The worktrees OLIMP made in `dir` from the clone, as git lists them, newest first.
async function worktreesOf(clone: string, dir: string): Promise<KeptWorktree[]> {
    const out = await run("git", ["-C", clone, "worktree", "list", "--porcelain"]);
    if (out.code !== 0) return [];
    return out.stdout
        .split("\n\n")
        .map((block) => {
            const path = /^worktree (.+)$/m.exec(block)?.[1] ?? "";
            const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
            const modified = existsSync(path) ? statSync(path).mtime.toISOString() : null;
            return { id: basename(path), path, branch, modifiedAt: modified };
        })
        .filter((tree) => tree.path && dirname(tree.path) === dir)
        .map((tree) => ({ ...tree, active: isActive(tree.id) }))
        .sort((a, b) => (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? ""));
}

export const worktreesDir = (cfg: Pick<Config, "home">) => join(cfg.home, "worktrees");

export async function projectWorktrees(cfg: Config, repo: Repo): Promise<KeptWorktree[]> {
    const clone = repoDir(cfg, repo);
    return isGitFolder(clone) ? worktreesOf(clone, worktreesDir(cfg)) : [];
}

// A worktree of a job that is not running; its branch stays, so the work can be recovered.
export async function removeProjectWorktree(store: Store, cfg: Config, repo: Repo, id: string) {
    const clone = repoDir(cfg, repo);
    return inClone(clone, async () => {
        const found = (await projectWorktrees(cfg, repo)).find((tree) => tree.id === id);
        if (!found) throw new HttpError(404, "worktree.notFound", { repo: repo.id, id });
        if (found.active) throw new HttpError(409, "worktree.busy", { id });
        const kept = await retireTree(store, cfg, repo, clone, found);
        if (kept) throw new HttpError(409, "worktree.cleanupFailed", { reason: kept });
        await run("git", ["-C", clone, "worktree", "prune"]);
        return found;
    });
}

// "Reclaim now": the finished worktrees beyond the ones the project keeps.
export async function reclaimProjectWorktrees(
    store: Store,
    cfg: Config,
    repo: Repo,
): Promise<KeptWorktree[]> {
    const clone = repoDir(cfg, repo);
    if (!isGitFolder(clone)) return [];
    return inClone(clone, async () => {
        const finished = (await projectWorktrees(cfg, repo)).filter((tree) => !tree.active);
        const gone = finished.slice(repo.settings.keepWorktrees);
        for (const tree of gone) await retireTree(store, cfg, repo, clone, tree);
        await run("git", ["-C", clone, "worktree", "prune"]);
        return gone;
    });
}

// Bytes on disk, as `du` counts them; null when it cannot tell in time.
export async function treeSize(path: string): Promise<number | null> {
    const out = await run("du", ["-sk", path], { timeoutMs: 10_000 });
    const kib = Number(out.stdout.split("\t")[0]);
    return out.code === 0 && Number.isFinite(kib) ? kib * 1024 : null;
}

// A project may keep its last finished worktrees; the oldest beyond that go, each with a copy of
// its .olimp-out/ kept. A job in the project's folder leaves that folder, which the next job
// shares: what it changed in .olimp-out/ since `job.since` (ms) is kept under `job.folder`, its
// folder's name, at once.
export async function releaseWorktree(
    store: Store,
    cfg: Pick<Config, "home">,
    w: Worktree,
    job: { folder: string; since: number },
) {
    if (w.scratch) return releaseScratch(store, cfg, w, job.folder);
    const repo = (await store.repo(w.repo.id)) ?? w.repo;
    const keep = repo.settings.keepWorktrees;
    if (w.inPlace) {
        await archiveOutputs(cfg.home, repo.id, job.folder, w.tree, job.since);
        rmSync(join(w.tree, OLIMP_DIR), { recursive: true, force: true });
        return;
    }
    if (!keep)
        return inClone(w.clone, () =>
            retireTree(store, cfg, repo, w.clone, { path: w.tree, branch: w.branch }),
        );
    rmSync(join(w.tree, OLIMP_DIR), { recursive: true, force: true });
    await inClone(w.clone, async () => {
        const id = basename(w.tree);
        const finished = (await worktreesOf(w.clone, dirname(w.tree))).filter(
            (tree) => !tree.active || tree.id === id,
        );
        for (const tree of finished.slice(keep)) await retireTree(store, cfg, repo, w.clone, tree);
    });
}

const SCRIPT_OUTPUT_MAX = 2000;

// The tag of what a worktree's scripts start: a service they detach (setsid) outlives the script
// and is stopped when the worktree is removed.
const treeJob = (path: string) => `tree-${basename(path)}`;

// One phase of the project's worktree scripts, in order, by Bash in the worktree, with the
// project's secrets and the worktree's facts as variables and without OLIMP's own; the first
// failure stops it. Its output comes back with every secret value masked, as it goes to the log,
// the job's error and the API.
async function runScripts(
    store: Store,
    cfg: Pick<Config, "home">,
    repo: Repo,
    scripts: WorktreeScript[],
    root: string,
    tree: { path: string; branch: string | null },
): Promise<string | null> {
    if (!scripts.length) return null;
    const secrets = await projectSecrets(store, cfg, repo.id);
    const env: Record<string, string> = {
        ...siteEnv({ ...process.env, ...secrets }),
        OLIMP_PROJECT_PATH: root,
        OLIMP_WORKTREE_PATH: tree.path,
        OLIMP_JOB_ID: basename(tree.path),
        OLIMP_BRANCH: tree.branch ?? "",
    };
    for (const [index, script] of scripts.entries()) {
        const done = await run("bash", ["-c", script.command], {
            cwd: tree.path,
            env,
            timeoutMs: (script.timeoutSeconds ?? SCRIPT_TIMEOUT_DEFAULT_S) * 1000,
            job: treeJob(tree.path),
        });
        if (done.code !== 0)
            return (
                `script ${script.name || index + 1} failed (code ${done.code}): ` +
                maskSecrets((done.stderr || done.stdout).trim(), Object.values(secrets)).slice(
                    -SCRIPT_OUTPUT_MAX,
                )
            );
    }
    return null;
}

// The worktree lifecycle, after creation: what a fresh checkout needs before the agent.
export async function setUp(store: Store, cfg: Pick<Config, "home">, w: Worktree): Promise<void> {
    if (w.inPlace || w.scratch) return;
    await seedLocalLayer(w.clone, w.tree);
    if (w.reused) return;
    const scripts = w.repo.settings.worktreeScripts.afterCreate;
    const failed = await runScripts(store, cfg, w.repo, scripts, w.clone, {
        path: w.tree,
        branch: w.branch,
    });
    if (failed) throw new Error(`worktree setup ${failed}`);
}

// Before removal its .olimp-out/ is kept and the cleanup scripts run while the files are there; a
// failing one keeps the folder for recovery and its reason comes back.
// shortcut: they run under the clone's lock, so a slow one delays the project's next worktree; run them outside it if that bites.
async function retireTree(
    store: Store,
    cfg: Pick<Config, "home">,
    repo: Repo,
    clone: string,
    tree: { path: string; branch: string | null },
): Promise<string | null> {
    closeTerminalsIn(tree.path);
    if (existsSync(tree.path)) {
        await archiveOutputs(cfg.home, repo.id, basename(tree.path), tree.path);
        const scripts = repo.settings.worktreeScripts.beforeRemove;
        const failed = await runScripts(store, cfg, repo, scripts, clone, tree);
        if (failed) {
            console.error(`worktree ${tree.path} kept: cleanup ${failed}`);
            return `cleanup ${failed}`;
        }
    }
    await reapJob(treeJob(tree.path));
    await dropTree(clone, tree.path);
    return null;
}

// The clone's info/exclude is shared by its worktrees, so `git add -A` never picks .olimp/ or
// .olimp-out/ up.
export async function openOlimpDir(tree: string): Promise<void> {
    mkdirSync(join(tree, OLIMP_DIR), { recursive: true });
    if (!isGitFolder(tree)) return;
    const exclude = resolve(
        tree,
        await must("git", ["-C", tree, "rev-parse", "--git-path", "info/exclude"]),
    );
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    const lines = current.split("\n");
    const missing = [OLIMP_DIR, SHOWN_DIR]
        .map((dir) => `/${dir}/`)
        .filter((line) => !lines.includes(line));
    if (missing.length) {
        mkdirSync(dirname(exclude), { recursive: true });
        appendFileSync(
            exclude,
            `${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`,
        );
    }
}

// A run works in its thread's folder, named after the thread's first run.
export const runFolder = (run: Pick<WorkflowRun, "id" | "thread">) => run.thread ?? run.id;

// Scratch folders of runs whose workflow does not touch the code, one per run's thread. They are
// not worktrees: no branch, no clone involved, and they never count against keepWorktrees.
export const scratchDir = (cfg: Pick<Config, "home">) => join(cfg.home, "scratch");

const SCRATCH_KEEP_MS = SCRATCH_KEEP_DAYS * 24 * 60 * 60 * 1000;

// Scratch folders a run works in now, by folder name, counted. A continuation is tracked as a job
// by its own id while it works in its thread's folder, so `isActive` alone does not cover it.
const scratchHeld = new Map<string, number>();

// Keeps a scratch folder from the sweep until the returned function is called (once is enough).
export function holdScratch(folder: string): () => void {
    scratchHeld.set(folder, (scratchHeld.get(folder) ?? 0) + 1);
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        const left = (scratchHeld.get(folder) ?? 1) - 1;
        if (left > 0) scratchHeld.set(folder, left);
        else scratchHeld.delete(folder);
    };
}

// A new run gets an empty folder; a continuation of its thread, or a parked run, the one it left.
export async function openScratch(
    store: Store,
    cfg: Config,
    repoId: string,
    folder: string,
): Promise<Worktree> {
    const repo = await store.repo(repoId);
    if (!repo) throw new Error(`repository ${repoId} is not registered`);
    const tree = join(scratchDir(cfg), folder);
    const reused = existsSync(tree);
    if (reused) rmSync(join(tree, OLIMP_DIR), { recursive: true, force: true });
    mkdirSync(tree, { recursive: true });
    // A thread's folder taken again starts its retention anew, as one just made.
    const now = new Date();
    utimesSync(tree, now, now);
    const clone = repoDir(cfg, repo);
    // The project's personal agent settings (git-ignored there) apply here as in a worktree.
    if (!reused && isGitFolder(clone)) await seedLocalLayer(clone, tree);
    return { repo, clone, tree, branch: "", inPlace: false, commits: false, scratch: true, reused };
}

// The folder stays for the Files tab; its own retention, by age, removes the old ones.
// What it left in .olimp-out/ is kept at once, as a job's in the project's folder, so the run's
// answers keep their images after the folder goes.
async function releaseScratch(
    store: Store,
    cfg: Pick<Config, "home">,
    w: Worktree,
    folder: string,
) {
    // It runs from a run's `finally`: a file it cannot remove or stamp is logged, never thrown,
    // so the run still ends and gives its slot back.
    try {
        await archiveOutputs(cfg.home, w.repo.id, folder, w.tree);
        rmSync(join(w.tree, OLIMP_DIR), { recursive: true, force: true });
        if (existsSync(w.tree)) {
            const now = new Date();
            utimesSync(w.tree, now, now);
        }
    } catch (error) {
        console.error(`scratch folder ${w.tree}: ${message(error)}`);
    }
    try {
        await sweepScratch(store, dirname(w.tree));
    } catch (error) {
        console.error(`scratch folders in ${dirname(w.tree)}: ${message(error)}`);
    }
}

// Removes the scratch folders that ended more than SCRATCH_KEEP_DAYS ago, but never one of a run
// that has not ended in the database (queued, also a resumed one or a continuation waiting for a
// slot, running or waiting), nor one held or active here, which covers the moment between a
// run's start and its status. After the one await the loop is synchronous, so a folder held
// before it runs is never removed.
export async function sweepScratch(store: Store, dir: string, now = Date.now()): Promise<string[]> {
    if (!existsSync(dir)) return [];
    const open = new Set(await store.openRunFolders());
    const gone: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const name = entry.name;
        if (!entry.isDirectory() || scratchHeld.has(name) || isActive(name) || open.has(name))
            continue;
        const path = join(dir, name);
        // One folder that cannot be read or removed (EACCES, EBUSY) is skipped, not the sweep.
        try {
            if (now - statSync(path).mtimeMs < SCRATCH_KEEP_MS) continue;
            closeTerminalsIn(path);
            rmSync(path, { recursive: true, force: true });
            gone.push(name);
        } catch (error) {
            console.error(`scratch folder ${path} kept: ${message(error)}`);
        }
    }
    return gone;
}

// A scratch run's folder starts its retention anew when the run parks or is resumed, so its age
// counts from the last time the run touched it.
export function touchScratch(
    cfg: Pick<Config, "home">,
    run: Pick<WorkflowRun, "id" | "thread" | "definition">,
) {
    if (!isScratch(run.definition)) return;
    const folder = join(scratchDir(cfg), runFolder(run));
    if (!existsSync(folder)) return;
    const now = new Date();
    try {
        utimesSync(folder, now, now);
    } catch (error) {
        console.error(`scratch folder ${folder}: ${message(error)}`);
    }
}

// Where a run works: its scratch folder or its worktree, null once it is gone.
export function runWorkFolder(cfg: Config, repo: Repo, run: WorkflowRun): string | null {
    if (!isScratch(run.definition)) return jobFolder(cfg, repo, runFolder(run));
    const folder = join(scratchDir(cfg), runFolder(run));
    return existsSync(folder) ? folder : null;
}

// A job's folder: its worktree while it is there, or the project's folder for a job that works
// in it (in a folder without git, or a task in the checkout).
export function jobFolder(cfg: Config, repo: Repo, tree: string | null): string | null {
    const dir = repoDir(cfg, repo);
    const folder = tree && isGitFolder(dir) ? join(worktreesDir(cfg), tree) : dir;
    return existsSync(folder) ? folder : null;
}

// A raster image in a job's folder, by its path there, also one git ignores, as `folderFile`
// reads it.
export async function folderImage(
    folder: string,
    path: string,
): Promise<{ data: Buffer; type: string } | null> {
    const file = await folderFile(folder, path, RUN_IMAGE_MAX);
    return file?.kind === "image" ? { data: file.data, type: file.type } : null;
}

// The worktree of a run that waited is still on disk; the worker opens it again. A resumed failed
// run's may be gone (the project keeps none, or reclaimed it): it comes back from the run's local
// branch, which holds the commits and the end-of-run autosave even when nothing was pushed.
export async function reopenWorktree(
    store: Store,
    cfg: Config,
    wr: WorkflowRun,
    restore = false,
): Promise<Worktree> {
    if (isScratch(wr.definition)) {
        const tree = join(scratchDir(cfg), runFolder(wr));
        // Nothing can bring its files back, unlike a worktree from its branch: a resume after the
        // folder's retention would go on without what the earlier steps left.
        if (!existsSync(tree))
            throw new Error(
                `the run's scratch folder is gone (kept ${SCRATCH_KEEP_DAYS} days after a run ` +
                    "ends), so the run cannot go on",
            );
        return openScratch(store, cfg, wr.repo, runFolder(wr));
    }
    const repo = await store.repo(wr.repo);
    if (!repo) throw new Error(`repository ${wr.repo} is not registered`);
    const clone = repoDir(cfg, repo);
    const branch = wr.branch ?? branchOf(runFolder(wr));
    if (!isGitFolder(clone))
        return { repo, clone, tree: clone, branch, inPlace: true, commits: false };
    const tree = join(worktreesDir(cfg), runFolder(wr));
    const w = { repo, clone, tree, branch, inPlace: false, commits: true };
    if (existsSync(tree)) return { ...w, reused: true };
    if (!restore) throw new Error("the run's worktree is gone, so the run cannot go on");
    await inClone(clone, async () => {
        await run("git", ["-C", clone, "worktree", "prune"]);
        await must("git", ["-C", clone, "worktree", "add", tree, branch]);
    });
    return w;
}
