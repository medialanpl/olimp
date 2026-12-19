import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { headroom } from "../src/headroom.ts";
import { JOB_VAR, reap, reapJob, run, startJobs, stream } from "../src/proc.ts";

const linux = existsSync("/proc/self/environ");
const alive = (pid: number) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

const lines = async (command: string, opts: { idleMs?: number } = {}) => {
    const out: string[] = [];
    const done = await stream("sh", ["-c", command], {
        cwd: tmpdir(),
        env: { PATH: process.env.PATH ?? "" },
        timeoutMs: 10_000,
        onLine: (line) => out.push(line),
        ...opts,
    });
    return { out, done };
};

test("an agent's process that left its group is stopped when the agent ends", {
    skip: !linux,
}, async () => {
    const { out } = await lines("setsid sleep 30 </dev/null >/dev/null 2>&1 & echo $!; sleep 0.3");
    const pid = Number(out[0]);
    assert.ok(pid > 0);
    assert.equal(alive(pid), false);
});

test("an agent gets a TMPDIR of its own on disk, removed when it ends", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "olimp-jobs-")), "tmp");
    await startJobs(dir);
    const { out } = await lines('touch "$TMPDIR/x" && echo "$TMPDIR"');
    assert.ok(out[0]?.startsWith(`${dir}/`));
    assert.equal(existsSync(out[0] as string), false);
});

test("an agent silent longer than idleMs is stopped", async () => {
    const started = Date.now();
    const { done } = await lines("echo hi; sleep 20", { idleMs: 300 });
    assert.equal(done.stopped, "idle");
    assert.ok(Date.now() - started < 10_000);
});

test("run's timeout stops the child's helpers too, which hold its output open", async () => {
    const started = Date.now();
    const res = await run("sh", ["-c", "sleep 30 & sleep 30"], { timeoutMs: 300 });
    assert.equal(res.code, 124);
    assert.ok(Date.now() - started < 10_000);
});

// The SIGTERM after the leader's exit is not awaited: give it a moment to land.
const gone = async (pid: number) => {
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
    return !alive(pid);
};

test("what run's child leaves in its group is stopped when the child exits normally", async () => {
    const res = await run("sh", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"]);
    assert.equal(res.code, 0);
    const pid = Number(res.stdout.trim());
    assert.ok(pid > 0);
    assert.equal(await gone(pid), true);
});

test("run's timeout kills a grandchild that keeps no output open", async () => {
    const out = mkdtempSync(join(tmpdir(), "olimp-run-"));
    const file = join(out, "pid");
    const res = await run(
        "sh",
        ["-c", `sh -c 'sleep 30 >/dev/null 2>&1 & echo $! > ${file}; wait'`],
        {
            timeoutMs: 300,
        },
    );
    assert.equal(res.code, 124);
    const pid = Number(readFileSync(file, "utf8"));
    assert.equal(await gone(pid), true);
});

test("a process a run job detached from its group lives until reapJob", {
    skip: !linux,
}, async () => {
    const job = `test-${process.hrtime.bigint()}`;
    const res = await run(
        "sh",
        ["-c", "setsid sleep 30 </dev/null >/dev/null 2>&1 & echo $!; sleep 0.3"],
        {
            env: { PATH: process.env.PATH ?? "" },
            job,
        },
    );
    const pid = Number(res.stdout.trim());
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(alive(pid), true, "a detached service outlives its script");
    assert.deepEqual(await reapJob(`other-${job}`), []);
    assert.deepEqual(await reapJob(job), [pid]);
    assert.equal(await gone(pid), true);
});

// A shell without environment reads like a process caught in execve, whose environ is empty for
// that moment; it takes its tag only after reap's first look.
test("reap looks again for a process that may be in the middle of execve", {
    skip: !linux,
}, async () => {
    const tag = `late-${process.hrtime.bigint()}`;
    const child = spawn("/bin/sh", ["-c", `sleep 0.05; exec env ${JOB_VAR}=${tag} sleep 30`], {
        env: {},
        stdio: "ignore",
        detached: true,
    });
    child.unref();
    assert.deepEqual(await reap((t) => t === tag), [child.pid]);
    assert.equal(await gone(child.pid as number), true);
});

test("headroom is the nearest cgroup limit less what is not page cache", async () => {
    const root = mkdtempSync(join(tmpdir(), "olimp-cgroup-"));
    const self = join(root, "self");
    writeFileSync(self, "0::/user.slice/app.service\n");
    const slice = join(root, "user.slice");
    mkdirSync(join(slice, "app.service"), { recursive: true });
    const GiB = 2 ** 30;
    writeFileSync(join(slice, "memory.max"), `${8 * GiB}\n`);
    writeFileSync(join(slice, "memory.high"), `${7 * GiB}\n`);
    writeFileSync(join(slice, "memory.current"), `${6 * GiB}\n`);
    writeFileSync(join(slice, "memory.stat"), `anon 1\nactive_file ${GiB}\ninactive_file 0\n`);
    writeFileSync(join(slice, "app.service", "memory.max"), "max\n");
    assert.equal(await headroom(root, self, 64 * GiB), 2 * GiB);
    writeFileSync(join(slice, "memory.current"), `${7.5 * GiB}\n`);
    writeFileSync(join(slice, "memory.stat"), "anon 1\nactive_file 0\ninactive_file 0\n");
    assert.ok((await headroom(root, self, 64 * GiB)) < 0);
});
