import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { freemem } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { runningJobs } from "./jobs.ts";

// systemd's watchdog (WatchdogSec= in the unit) restarts OLIMP when these stop: a timer on the event
// loop, so a stuck loop sends nothing.
export const HEARTBEAT_MS = 15_000;
const NOTIFY_TIMEOUT_MS = 10_000;
// The variables systemd hands the service for its notifications.
const NOTIFY_ENV = ["NOTIFY_SOCKET", "WATCHDOG_USEC", "WATCHDOG_PID"];

export type Notify = (socket: string, message: string) => void;

// Node cannot send a datagram to a unix socket, so systemd's own client does. It waits until systemd
// read the message, so it is credited to the service even after it exits (NotifyAccess=all).
const systemdNotify: Notify = (socket, message) => {
    const child = spawn("systemd-notify", [message], {
        env: { PATH: process.env.PATH, NOTIFY_SOCKET: socket },
        stdio: ["ignore", "ignore", "pipe"],
        timeout: NOTIFY_TIMEOUT_MS,
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
        stderr += chunk;
    });
    child.on("error", (error) => console.warn(`systemd-notify: ${error.message}`));
    child.on("exit", (code) => {
        if (code) console.warn(`systemd-notify ${message} failed (${code}): ${stderr.trim()}`);
    });
};

export interface NotifyEnv {
    socket: string | null;
    watchdogUsec: number | null;
}

// systemd's variables, taken out of the environment the agents, checks and terminals inherit: a tool
// there that speaks systemd's protocol must not talk for OLIMP.
export function takeNotifyEnv(env: NodeJS.ProcessEnv = process.env): NotifyEnv {
    const taken = {
        socket: env.NOTIFY_SOCKET || null,
        watchdogUsec: Number(env.WATCHDOG_USEC) || null,
    };
    for (const name of NOTIFY_ENV) delete env[name];
    return taken;
}

// READY=1 at once, then WATCHDOG=1 every `everyMs`; nothing without NOTIFY_SOCKET (dev, a terminal,
// a unit without Type=notify).
export function startHeartbeat(
    { socket, watchdogUsec }: NotifyEnv,
    notify: Notify = systemdNotify,
    everyMs = HEARTBEAT_MS,
): (() => void) | null {
    if (!socket) return null;
    // A shorter WatchdogSec= than the unit's gets four beats within it.
    const every = watchdogUsec ? Math.min(everyMs, Math.max(1000, watchdogUsec / 4000)) : everyMs;
    notify(socket, "--ready");
    const timer = setInterval(() => notify(socket, "WATCHDOG=1"), every);
    timer.unref();
    return () => clearInterval(timer);
}

// The system's available memory (MemAvailable: free memory plus what the kernel can reclaim).
export async function memAvailable(meminfo = "/proc/meminfo"): Promise<number> {
    const text = await readFile(meminfo, "utf8").catch(() => "");
    const kb = text.match(/^MemAvailable:\s+(\d+) kB$/m)?.[1];
    return kb ? Number(kb) * 1024 : freemem();
}

export const DELAY_WARN_MS = 1000;
export const AVAILABLE_WARN = 1 << 30;
export const WARN_EVERY_MS = 60_000;
const SAMPLE_MS = 10_000;

export interface LoopDelay {
    // Over the last sample, in milliseconds.
    p50: number;
    p99: number;
    max: number;
}

export interface LoadSample {
    delay: LoopDelay;
    available: number;
    rss: number;
    running: number;
}

const mib = (bytes: number) => `${Math.round(bytes / (1 << 20))} MiB`;

// The warning a sample deserves, or null when the loop and the memory are fine.
export function loadWarning(sample: LoadSample): string | null {
    const late = sample.delay.p99 > DELAY_WARN_MS;
    const short = sample.available < AVAILABLE_WARN;
    if (!late && !short) return null;
    const why = [
        late && `event loop delay p99 ${Math.round(sample.delay.p99)} ms`,
        short && `low memory`,
    ].filter(Boolean);
    return (
        `OLIMP under load (${why.join(", ")}): event loop p99 ${Math.round(sample.delay.p99)} ms, ` +
        `max ${Math.round(sample.delay.max)} ms; MemAvailable ${mib(sample.available)}; ` +
        `OLIMP RSS ${mib(sample.rss)}; ${sample.running} running job(s)`
    );
}

// Samples the loop and the memory; warns at most once a minute while either is past its threshold.
export class LoadMonitor {
    last: LoadSample | null = null;
    private warnedAt = Number.NEGATIVE_INFINITY;
    private readonly sample: () => Promise<LoadSample>;
    private readonly warn: (line: string) => void;
    private readonly now: () => number;

    constructor(
        sample: () => Promise<LoadSample>,
        warn: (line: string) => void = console.warn,
        now: () => number = Date.now,
    ) {
        this.sample = sample;
        this.warn = warn;
        this.now = now;
    }

    async check(): Promise<LoadSample> {
        const sample = await this.sample();
        this.last = sample;
        const line = loadWarning(sample);
        const at = this.now();
        if (line && at - this.warnedAt >= WARN_EVERY_MS) {
            this.warnedAt = at;
            this.warn(line);
        }
        return sample;
    }
}

const ms = (ns: number) => Math.round((Number.isFinite(ns) ? ns : 0) / 1e4) / 100;

// The histogram's window since the previous read, which starts a new one.
function delayOf(histogram: ReturnType<typeof monitorEventLoopDelay>): LoopDelay {
    const delay = {
        p50: ms(histogram.percentile(50)),
        p99: ms(histogram.percentile(99)),
        max: ms(histogram.max),
    };
    histogram.reset();
    return delay;
}

let monitor: LoadMonitor | null = null;

export function startLoadMonitor(): void {
    if (monitor) return;
    const histogram = monitorEventLoopDelay({ resolution: 20 });
    histogram.enable();
    const current = new LoadMonitor(async () => ({
        delay: delayOf(histogram),
        available: await memAvailable(),
        rss: process.memoryUsage.rss(),
        running: runningJobs(),
    }));
    monitor = current;
    setInterval(() => void current.check().catch(() => {}), SAMPLE_MS).unref();
}

// For /api/machine: the last sample's loop delay, null before the monitor's first sample.
export const loopDelay = (): LoopDelay | null => monitor?.last?.delay ?? null;

// The cgroup v2 controllers of this process's own group: whether systemd's MemoryMax= and
// MemorySwapMax= can apply, which needs the user manager to have the memory controller delegated.
export async function memoryControlled(
    root = "/sys/fs/cgroup",
    self = "/proc/self/cgroup",
): Promise<{ controlled: boolean; max: string | null; high: string | null }> {
    const path = (await readFile(self, "utf8").catch(() => "")).match(/^0::(\/.*)$/m)?.[1];
    const read = (file: string) =>
        path
            ? readFile(join(root, path, file), "utf8").then(
                  (text) => text.trim(),
                  () => null,
              )
            : Promise.resolve(null);
    const [controllers, max, high] = await Promise.all(
        ["cgroup.controllers", "memory.max", "memory.high"].map(read),
    );
    const controlled = (controllers ?? "").split(/\s+/).includes("memory");
    return { controlled, max: controlled ? max : null, high: controlled ? high : null };
}

// At the start of the service: its memory limit. The unit sets none unless OLIMP_MEMORY_MAX asked
// for one, and only then is a memory controller the user manager lacks worth a warning.
export async function reportMemoryLimit(asked = process.env.OLIMP_MEMORY_MAX): Promise<void> {
    const { controlled, max, high } = await memoryControlled();
    const wanted = Boolean(asked?.trim()) && asked?.trim() !== "infinity";
    if (!controlled) {
        if (wanted)
            console.warn(
                "the memory controller is not delegated to the systemd user manager: MemoryMax= " +
                    "and MemorySwapMax= of the unit have no effect (see the guide, As a service)",
            );
        return;
    }
    const shown = (value: string | null) =>
        value && /^\d+$/.test(value) ? mib(Number(value)) : (value ?? "unknown");
    console.log(`memory limit: high ${shown(high)}, max ${shown(max)}`);
}
