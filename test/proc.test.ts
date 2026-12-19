import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { headroom } from "../src/headroom.ts";
import { run, startJobs, stream } from "../src/proc.ts";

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
    const { out } = await lines("setsid sleep 30 </dev/null >/dev/null 2>&1 & echo $!");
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
