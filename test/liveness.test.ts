import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    LoadMonitor,
    type LoadSample,
    loadWarning,
    memAvailable,
    memoryControlled,
    startHeartbeat,
    takeNotifyEnv,
} from "../src/liveness.ts";

const GiB = 2 ** 30;
const calm: LoadSample = {
    delay: { p50: 10, p99: 20, max: 40 },
    available: 8 * GiB,
    rss: 300 * 2 ** 20,
    running: 2,
};

test("the heartbeat speaks to systemd only with NOTIFY_SOCKET, which children never inherit", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const sent: string[] = [];
    const notify = (socket: string, message: string) => sent.push(`${socket} ${message}`);

    const env: NodeJS.ProcessEnv = { PATH: "/bin" };
    assert.equal(startHeartbeat(takeNotifyEnv(env), notify, 1000), null);
    t.mock.timers.tick(5000);
    assert.deepEqual(sent, []);

    const service: NodeJS.ProcessEnv = {
        PATH: "/bin",
        NOTIFY_SOCKET: "/run/user/1000/systemd/notify",
        WATCHDOG_USEC: "120000000",
        WATCHDOG_PID: "42",
    };
    const stop = startHeartbeat(takeNotifyEnv(service), notify, 15_000);
    assert.deepEqual(service, { PATH: "/bin" });
    assert.deepEqual(sent, ["/run/user/1000/systemd/notify --ready"]);
    t.mock.timers.tick(30_000);
    assert.deepEqual(sent.slice(1), [
        "/run/user/1000/systemd/notify WATCHDOG=1",
        "/run/user/1000/systemd/notify WATCHDOG=1",
    ]);
    stop?.();
    t.mock.timers.tick(30_000);
    assert.equal(sent.length, 3);
});

test("a watchdog shorter than the heartbeat gets four beats within it", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let beats = 0;
    const stop = startHeartbeat({ socket: "/s", watchdogUsec: 8_000_000 }, () => beats++);
    t.mock.timers.tick(8000);
    assert.equal(beats, 1 + 4);
    stop?.();
});

test("the monitor warns past a threshold, at most once a minute", async () => {
    let now = 0;
    let sample = calm;
    const warnings: string[] = [];
    const monitor = new LoadMonitor(
        async () => sample,
        (line) => warnings.push(line),
        () => now,
    );
    await monitor.check();
    assert.deepEqual(warnings, []);

    sample = { ...calm, delay: { p50: 300, p99: 1500, max: 4000 } };
    await monitor.check();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /p99 1500 ms/);
    assert.match(warnings[0] ?? "", /MemAvailable 8192 MiB/);
    assert.match(warnings[0] ?? "", /RSS 300 MiB/);
    assert.match(warnings[0] ?? "", /2 running job/);

    now = 30_000;
    sample = { ...calm, available: 512 * 2 ** 20 };
    await monitor.check();
    assert.equal(warnings.length, 1);
    now = 60_000;
    await monitor.check();
    assert.equal(warnings.length, 2);
    assert.match(warnings[1] ?? "", /low memory/);
    assert.equal(monitor.last, sample);
});

test("a sample within the thresholds is no warning", () => {
    assert.equal(loadWarning(calm), null);
    assert.equal(loadWarning({ ...calm, delay: { ...calm.delay, p99: 1000 } }), null);
    assert.equal(loadWarning({ ...calm, available: GiB }), null);
    assert.ok(loadWarning({ ...calm, available: GiB - 1 }));
});

test("MemAvailable comes from meminfo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "olimp-meminfo-"));
    const file = join(dir, "meminfo");
    writeFileSync(file, "MemTotal:       16000000 kB\nMemAvailable:    2048000 kB\n");
    assert.equal(await memAvailable(file), 2048000 * 1024);
    assert.ok((await memAvailable(join(dir, "missing"))) > 0);
});

test("the memory limit is read from the process's own cgroup when memory is controlled", async () => {
    const root = mkdtempSync(join(tmpdir(), "olimp-cgroup-"));
    const self = join(root, "self");
    const group = join(root, "user.slice", "olimp.service");
    mkdirSync(group, { recursive: true });
    writeFileSync(self, "0::/user.slice/olimp.service\n");
    writeFileSync(join(group, "cgroup.controllers"), "cpu pids\n");
    assert.deepEqual(await memoryControlled(root, self), {
        controlled: false,
        max: null,
        high: null,
    });
    writeFileSync(join(group, "cgroup.controllers"), "cpu memory pids\n");
    writeFileSync(join(group, "memory.max"), "1000\n");
    writeFileSync(join(group, "memory.high"), "max\n");
    assert.deepEqual(await memoryControlled(root, self), {
        controlled: true,
        max: "1000",
        high: "max",
    });
});
