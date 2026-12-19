import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    checkoutRefusal,
    limitBytes,
    memoryDelegated,
    memoryLimits,
    parentLimits,
    parentWarnings,
    swapLimit,
    unitFile,
    watchdogStep,
    watchdogUnits,
} from "../src/service.ts";

test("the service unit starts OLIMP from its checkout with the shell's PATH and no secrets", () => {
    const unit = unitFile(
        "/opt/node/bin/node",
        "/opt/pnpm",
        {
            PATH: '/home/a/bin:/opt/"x"',
            OLIMP_PORT: "4850",
            OLIMP_SMTP_URL: "smtp://user:secret@mail",
        },
        "/srv/olimp 100%",
    );
    const lines = unit.split("\n");
    assert.ok(lines.includes("WorkingDirectory=/srv/olimp 100%%"));
    assert.ok(
        lines.includes('ExecStart="/opt/node/bin/node" --env-file-if-exists=.env src/main.ts'),
    );
    assert.ok(lines.includes('Environment="PATH=/home/a/bin:/opt/\\"x\\""'));
    assert.ok(lines.includes('Environment="OLIMP_PORT=4850"'));
    assert.ok(lines.includes("Environment=OLIMP_SERVICE=1"));
    assert.ok(!lines.some((line) => line.includes("OLIMP_HOME")));
    assert.ok(!unit.includes("secret"));
    // A failed install or build must not keep the last good build from starting.
    assert.ok(lines.includes('ExecStartPre=-"/opt/pnpm" build'));
    assert.ok(lines.includes("Restart=always"));
});

test("the service is installed only from a clean main, or from a copy without git", () => {
    assert.equal(checkoutRefusal("main", ""), null);
    assert.equal(checkoutRefusal(null, null), null);
    assert.match(checkoutRefusal("feat/x", "") ?? "", /on feat\/x, not main/);
    assert.match(checkoutRefusal("main", " M src/api.ts") ?? "", /uncommitted/);
});

test("the service unit of the npm package starts its build without pnpm", () => {
    const unit = unitFile(
        "/opt/node/bin/node",
        null,
        { PATH: "/usr/bin" },
        "/usr/lib/node_modules/olimp-run",
        ".js",
    );
    const lines = unit.split("\n");
    assert.ok(lines.includes("WorkingDirectory=/usr/lib/node_modules/olimp-run"));
    assert.ok(
        lines.includes('ExecStart="/opt/node/bin/node" --env-file-if-exists=.env src/main.js'),
    );
    assert.ok(!lines.some((line) => line.startsWith("ExecStartPre")));
});

test("the watchdog restarts after three failed checks in a row and starts counting again", () => {
    let failures = 0;
    const restarts = [1, 2, 3, 4].map(() => {
        const step = watchdogStep(failures, false);
        failures = step.failures;
        return step.restart;
    });
    assert.deepEqual(restarts, [false, false, true, false]);
    assert.deepEqual(watchdogStep(2, true), { failures: 0, restart: false });
});

test("the watchdog's timer runs the CLI's check every minute", () => {
    const units = watchdogUnits(
        "/opt/node",
        { PATH: "/bin", OLIMP_PORT: "4851" },
        "/srv/olimp",
        "/srv/olimp/src/cli.ts",
    );
    assert.ok(
        units.service.includes('ExecStart="/opt/node" "/srv/olimp/src/cli.ts" service watchdog'),
    );
    assert.ok(units.service.includes('Environment="OLIMP_PORT=4851"'));
    assert.ok(units.timer.includes("OnUnitActiveSec=1min"));
});

test("the unit beats systemd's watchdog and sets no memory limit unless one is asked for", () => {
    const unit = unitFile("/opt/node", "/opt/pnpm", { PATH: "/bin" }, "/srv/olimp");
    const lines = unit.split("\n");
    for (const line of [
        "Type=notify",
        "NotifyAccess=all",
        "WatchdogSec=120",
        "WatchdogSignal=SIGKILL",
        "OOMPolicy=continue",
    ])
        assert.ok(lines.includes(line), line);
    assert.ok(!/^Memory/m.test(unit), unit);
    assert.equal(
        unitFile("/opt/node", null, { OLIMP_MEMORY_MAX: "infinity" }, "/srv"),
        unitFile("/opt/node", null, {}, "/srv"),
    );
    // Without systemd-notify there is no heartbeat, so no watchdog either.
    const plain = unitFile("/opt/node", null, { PATH: "/bin" }, "/srv", ".js", false).split("\n");
    assert.ok(!plain.some((line) => /^(Type|WatchdogSec|NotifyAccess)=/.test(line)));
    // A limit asked for: no throttling by reclaim before it and no swap at it, so the OOM killer
    // acts at once.
    const custom = unitFile("/opt/node", null, { OLIMP_MEMORY_MAX: "10G" }, "/srv", ".js");
    for (const line of ["MemoryHigh=infinity", `MemoryMax=${10 * 2 ** 30}`, "MemorySwapMax=0"])
        assert.ok(custom.split("\n").includes(line), line);
    assert.ok(!custom.includes("OLIMP_MEMORY_MAX"));
    assert.ok(
        unitFile("/opt/node", null, { OLIMP_MEMORY_MAX: "75%" }, "/srv").includes(
            "MemoryMax=75%\n",
        ),
    );
    assert.throws(() => unitFile("/opt/node", null, { OLIMP_MEMORY_MAX: "lots" }, "/srv", ".js"));
    const swap = unitFile(
        "/opt/node",
        null,
        { OLIMP_MEMORY_MAX: "10G", OLIMP_MEMORY_SWAP_MAX: "2G" },
        "/srv",
        ".js",
    );
    assert.ok(swap.includes(`MemorySwapMax=${2 * 2 ** 30}\n`));
    assert.ok(!swap.includes("OLIMP_MEMORY_SWAP_MAX"));
    // The swap setting alone sets nothing: it belongs to a limit.
    const swapOnly = unitFile("/opt/node", null, { OLIMP_MEMORY_SWAP_MAX: "2G" }, "/srv", ".js");
    assert.ok(!/^Memory/m.test(swapOnly));
    assert.throws(() =>
        unitFile("/opt/node", null, { OLIMP_MEMORY_SWAP_MAX: "50%" }, "/srv", ".js"),
    );
});

test("OLIMP_MEMORY_MAX takes systemd's sizes and shares of RAM, nothing or infinity for none", () => {
    assert.deepEqual(memoryLimits(undefined), { max: null });
    assert.deepEqual(memoryLimits(" "), { max: null });
    assert.deepEqual(memoryLimits("infinity"), { max: null });
    assert.deepEqual(memoryLimits("75%"), { max: "75%" });
    assert.deepEqual(memoryLimits("512m"), { max: String(512 * 2 ** 20) });
    for (const wrong of ["0%", "120%", "12 G", "-1G", "1G5", "100M", "12.25%"])
        assert.equal(memoryLimits(wrong), null, wrong);
});

test("OLIMP_MEMORY_SWAP_MAX is 0 by default, a size or infinity", () => {
    assert.equal(swapLimit(undefined), "0");
    assert.equal(swapLimit(""), "0");
    assert.equal(swapLimit("0"), "0");
    assert.equal(swapLimit("1G"), String(2 ** 30));
    assert.equal(swapLimit("infinity"), "infinity");
    for (const wrong of ["50%", "-1", "lots", "1 G"]) assert.equal(swapLimit(wrong), null, wrong);
});

test("install warns when a slice above OLIMP holds memory at or below the unit's limit", () => {
    const GiB = 2 ** 30;
    assert.equal(limitBytes("50%", 16 * GiB), 8 * GiB);
    assert.equal(limitBytes(String(12 * GiB)), 12 * GiB);
    assert.equal(limitBytes(null), null);

    const root = mkdtempSync(join(tmpdir(), "olimp-cgroup-"));
    const slice = join(root, "user.slice", "user-1000.slice");
    mkdirSync(join(slice, "user@1000.service", "app.slice"), { recursive: true });
    writeFileSync(join(root, "user.slice", "memory.max"), "max\n");
    writeFileSync(join(slice, "memory.max"), `${10 * GiB}\n`);
    writeFileSync(join(slice, "memory.high"), "max\n");
    const parents = parentLimits(root, 1000);
    assert.deepEqual(parents[1], {
        group: join("user.slice", "user-1000.slice"),
        max: String(10 * GiB),
        high: "max",
    });
    assert.deepEqual(parents[0], { group: "user.slice", max: "max", high: null });
    assert.equal(parents[3]?.max, null);

    // The slice's 10G holds a service with no limit, or with a higher one that never acts.
    const [lower] = parentWarnings(parents, 12 * GiB);
    assert.match(lower ?? "", /user-1000\.slice has memory\.max 10240 MiB/);
    assert.match(
        lower ?? "",
        /sudo systemctl set-property user-1000\.slice MemoryHigh=infinity MemoryMax=infinity/,
    );
    assert.deepEqual(parentWarnings(parents, null), [lower]);
    // A unit below the slice acts first: nothing to say.
    assert.deepEqual(parentWarnings(parents, 8 * GiB), []);
    // A slice's MemoryHigh= throttles OLIMP whatever the unit's limit; the user manager's own
    // slice is lifted without sudo.
    writeFileSync(join(slice, "memory.high"), `${9 * GiB}\n`);
    writeFileSync(join(slice, "user@1000.service", "app.slice", "memory.high"), `${GiB}\n`);
    const [high, app] = parentWarnings(parentLimits(root, 1000), 8 * GiB);
    assert.match(high ?? "", /user-1000\.slice has memory\.high 9216 MiB:/);
    assert.match(app ?? "", /\n {2}systemctl --user set-property app\.slice /);
});

test("the memory controller counts as delegated only when the user manager lists it", () => {
    const root = mkdtempSync(join(tmpdir(), "olimp-cgroup-"));
    const manager = join(root, "user.slice", "user-1000.slice", "user@1000.service");
    mkdirSync(manager, { recursive: true });
    assert.equal(memoryDelegated(root, 1000), false);
    writeFileSync(join(manager, "cgroup.controllers"), "cpu pids\n");
    assert.equal(memoryDelegated(root, 1000), false);
    writeFileSync(join(manager, "cgroup.controllers"), "cpu memory pids\n");
    assert.equal(memoryDelegated(root, 1000), true);
    assert.equal(memoryDelegated(root, 1001), false);
});
