import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

export interface Result {
    code: number;
    stdout: string;
    stderr: string;
}

// git and gh get OLIMP's environment. No git prompt: nobody would answer it.
export function ownEnv(): NodeJS.ProcessEnv {
    return { ...process.env, GIT_TERMINAL_PROMPT: "0" };
}

// A git fetch hung on its credential helper for hours: nothing OLIMP runs goes without a limit.
export const RUN_TIMEOUT_MS = 10 * 60_000;
// For a clone or an install and build, which may take longer.
export const LONG_MS = 30 * 60_000;

// Without `env` the child is one of OLIMP's own tools; an agent gets only the `env` it is given.
// The child runs in a process group of its own: when it exits, or its timeout comes, the rest of
// the group (helpers such as git's credential helper, a script's `pnpm dev &`) gets SIGTERM, then
// SIGKILL after KILL_GRACE_MS. `job` tags the child's processes for reapJob(), which finds the ones
// that left the group (setsid, a daemon): a worktree script's service lives until its worktree goes.
export function run(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeoutMs?: number; env?: Record<string, string>; job?: string } = {},
): Promise<Result> {
    return new Promise((resolve) => {
        const env = opts.env ?? ownEnv();
        const child = spawn(cmd, args, {
            cwd: opts.cwd,
            env: opts.job ? { ...env, [JOB_VAR]: jobTag(opts.job) } : env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
        });
        const pid = child.pid;
        const timer = setTimeout(() => {
            if (pid) signalGroup(pid, "SIGKILL");
        }, opts.timeoutMs ?? RUN_TIMEOUT_MS);
        child.on("exit", () => {
            if (pid) endGroup(pid);
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        child.on("error", (error) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: `${stderr}${error}` });
        });
        child.on("close", (code, signal) => {
            clearTimeout(timer);
            resolve({ code: code ?? (signal ? 124 : -1), stdout, stderr });
        });
    });
}

export const shellQuote = (arg: string) =>
    /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;

export const KILL_GRACE_MS = 5000;
const LINE_MAX = 16 * 1024 * 1024;
const STDERR_MAX = 100_000;

export interface Streamed {
    code: number;
    stderr: string;
    // Why OLIMP stopped the process, if it did.
    stopped: "timeout" | "idle" | "cancelled" | null;
}

// How a caller talks to an agent that reads its stdin (ACP, pi's RPC): `finish` ends a session the
// caller saw complete, so its exit (or the kill after KILL_GRACE_MS) counts as success.
export interface Stdin {
    write(line: string): void;
    finish(): void;
}

const groups = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
    try {
        process.kill(-pid, signal);
    } catch {}
}

const groupAlive = (pid: number) => {
    try {
        process.kill(-pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
};

// What is left of a group whose leader exited: SIGTERM, then SIGKILL for what outlives the grace.
function endGroup(pid: number): void {
    if (!groupAlive(pid)) return;
    signalGroup(pid, "SIGTERM");
    setTimeout(() => {
        if (groupAlive(pid)) signalGroup(pid, "SIGKILL");
    }, KILL_GRACE_MS).unref();
}

// Kills every agent still running, e.g. when OLIMP itself is stopped.
export function killAgents(): void {
    for (const pid of groups) signalGroup(pid, "SIGKILL");
}

// Every process an agent starts inherits this variable, also one that left the agent's process
// group (Claude's Bash tool starts each command in a session of its own): its value finds them.
export const JOB_VAR = "OLIMP_JOB";
let jobsTmp: string | null = null;
// The tag of a run() job: OLIMP's pid first, as stream()'s, so startJobs() finds what a dead
// OLIMP left.
const jobTag = (job: string) => `${process.pid}-${job}`;

const alive = (pid: number) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
};

// The job tags of this user's processes, and whether one of them may be in the middle of execve,
// whose environ reads empty for that moment; nothing without /proc (macOS).
async function tagged(): Promise<{ found: Map<number, string>; unsure: boolean }> {
    const found = new Map<number, string>();
    let unsure = false;
    const pids = await readdir("/proc").catch(() => []);
    const prefix = `${JOB_VAR}=`;
    await Promise.all(
        pids
            .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
            .map(async (name) => {
                const environ = await readFile(`/proc/${name}/environ`, "latin1").catch(() => null);
                if (environ === "" && (await execing(name))) unsure = true;
                const tag = environ?.split("\0").find((entry) => entry.startsWith(prefix));
                if (tag) found.set(Number(name), tag.slice(prefix.length));
            }),
    );
    return { found, unsure };
}

// A zombie and a kernel thread (a child of kthreadd, pid 2) read an empty environ too.
async function execing(pid: string): Promise<boolean> {
    const stat = await readFile(`/proc/${pid}/stat`, "latin1").catch(() => "");
    const [state, ppid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return /^[^ZX]$/.test(state ?? "") && ppid !== "2" && pid !== "2";
}

// How long a process caught in execve gets before reap looks again: an agent that forks a
// service just before it exits leaves it there.
const LOOK_AGAIN_MS = 200;

// Stops the processes whose tag matches: SIGTERM, then SIGKILL for those left after the grace.
export async function reap(match: (tag: string) => boolean, graceMs = KILL_GRACE_MS) {
    const pids: number[] = [];
    const look = async () => {
        const { found, unsure } = await tagged();
        for (const [pid, tag] of found) {
            if (!match(tag) || pids.includes(pid)) continue;
            pids.push(pid);
            quietKill(pid, "SIGTERM");
        }
        return unsure;
    };
    if (await look()) {
        await sleep(LOOK_AGAIN_MS);
        await look();
    }
    for (let waited = 0; waited < graceMs && pids.some(alive); waited += 200) await sleep(200);
    for (const pid of pids.filter(alive)) quietKill(pid, "SIGKILL");
    return pids;
}

function quietKill(pid: number, signal: NodeJS.Signals) {
    try {
        process.kill(pid, signal);
    } catch {}
}

// Stops what a run() with this `job` left running, e.g. a worktree's services when it is removed.
export const reapJob = (job: string, graceMs = KILL_GRACE_MS) =>
    reap((tag) => tag === jobTag(job), graceMs);

// At startup: agents' temp files go to `dir` from now on, and what earlier OLIMPs left behind
// (their temp files, the processes their agents started) goes.
export async function startJobs(dir: string): Promise<number> {
    jobsTmp = dir;
    await rm(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const left = await reap((tag) => !alive(Number(tag.split("-")[0])));
    return left.length;
}

// Runs an agent in a process group of its own, handing stdout over line by line. A timeout, `idleMs`
// without output or the signal stops the whole group: SIGTERM, then SIGKILL after KILL_GRACE_MS.
// When it ends, whatever it started and left running is stopped and its TMPDIR removed.
export function stream(
    cmd: string,
    args: string[],
    opts: {
        cwd: string;
        env: Record<string, string>;
        timeoutMs: number;
        idleMs?: number;
        signal?: AbortSignal;
        onLine: (line: string) => void;
        onStdin?: (stdin: Stdin) => void;
        // Written to stdin, which then closes.
        input?: string;
    },
): Promise<Streamed> {
    return new Promise((resolve) => {
        if (opts.signal?.aborted) {
            resolve({ code: -1, stderr: "", stopped: "cancelled" });
            return;
        }
        const tag = `${process.pid}-${randomBytes(4).toString("hex")}`;
        const tmp = jobsTmp && join(jobsTmp, tag);
        if (tmp) mkdirSync(tmp, { mode: 0o700 });
        const child = spawn(cmd, args, {
            cwd: opts.cwd,
            env: {
                ...opts.env,
                [JOB_VAR]: tag,
                // On disk: /tmp may be a tmpfs, whose files hold memory until someone deletes them.
                ...(tmp && { TMPDIR: tmp, TMP: tmp, TEMP: tmp }),
            },
            stdio: [opts.onStdin || opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
            detached: true,
        });
        const pid = child.pid;
        if (pid) groups.add(pid);
        let stopped: Streamed["stopped"] = null;
        let finished = false;
        let killer: NodeJS.Timeout | undefined;
        let idle: NodeJS.Timeout | undefined;
        const stop = (why: NonNullable<Streamed["stopped"]>) => {
            if (stopped || !pid) return;
            stopped = why;
            signalGroup(pid, "SIGTERM");
            killer = setTimeout(() => signalGroup(pid, "SIGKILL"), KILL_GRACE_MS);
        };
        const timer = setTimeout(() => stop("timeout"), opts.timeoutMs);
        const active = () => {
            if (!opts.idleMs || stopped) return;
            clearTimeout(idle);
            idle = setTimeout(() => stop("idle"), opts.idleMs);
        };
        active();
        if (opts.onStdin && child.stdin) {
            const stdin = child.stdin;
            stdin.on("error", () => {});
            opts.onStdin({
                write: (line) => {
                    if (!finished && stdin.writable) stdin.write(`${line}\n`);
                },
                finish: () => {
                    if (finished || stopped || !pid) return;
                    finished = true;
                    stdin.end();
                    killer = setTimeout(() => signalGroup(pid, "SIGTERM"), KILL_GRACE_MS);
                },
            });
        }
        if (opts.input !== undefined && child.stdin) {
            child.stdin.on("error", () => {});
            child.stdin.end(opts.input);
        }
        const onAbort = () => stop("cancelled");
        opts.signal?.addEventListener("abort", onAbort, { once: true });
        let pending = "";
        let stderr = "";
        // Both are pipes whatever stdin is; the spawn overloads cannot tell.
        const out = child.stdout as Readable;
        out.setEncoding("utf8");
        out.on("data", (chunk: string) => {
            active();
            pending += chunk;
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            if (pending.length > LINE_MAX) pending = "";
            for (const line of lines) opts.onLine(line);
        });
        (child.stderr as Readable).on("data", (chunk) => {
            active();
            stderr = `${stderr}${chunk}`.slice(-STDERR_MAX);
        });
        let done = false;
        const finish = (code: number, extra = "") => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearTimeout(killer);
            clearTimeout(idle);
            opts.signal?.removeEventListener("abort", onAbort);
            if (pid) groups.delete(pid);
            if (pending) opts.onLine(pending);
            pending = "";
            void reap((t) => t === tag)
                .then(() => (tmp ? rm(tmp, { recursive: true, force: true }) : undefined))
                .catch(() => {})
                .finally(() => resolve({ code, stderr: `${stderr}${extra}`, stopped }));
        };
        child.on("error", (error) => finish(-1, String(error)));
        child.on("close", (code, signal) =>
            finish(finished && !stopped ? 0 : (code ?? (signal ? 124 : -1))),
        );
    });
}

// Runs a command that must succeed and returns its trimmed stdout.
export async function must(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeoutMs?: number } = {},
): Promise<string> {
    const res = await run(cmd, args, opts);
    if (res.code !== 0) {
        const last = (res.stderr || res.stdout).trim().split("\n").at(-1);
        throw new Error(`${cmd} ${args[0] ?? ""}: ${last || `exit ${res.code}`}`);
    }
    return res.stdout.trim();
}
