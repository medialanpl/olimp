import { spawnSync } from "node:child_process";
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readlinkSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { homedir, tmpdir, totalmem } from "node:os";
import { dirname, extname, join } from "node:path";
import { parseEnv } from "node:util";
import { resolveBin } from "./config.ts";
import { install as installKind, ROOT } from "./machine.ts";

const NAME = "olimp";
const UNITS = join(homedir(), ".config", "systemd", "user");
const UNIT = join(UNITS, `${NAME}.service`);
const WATCHDOG = `${NAME}-watchdog`;
const LINK = join(homedir(), ".local", "bin", NAME);
// .ts in a checkout, which installs and builds before every start; .js in the npm package.
const EXT = extname(import.meta.filename);
const CLI = join(import.meta.dirname, `cli${EXT}`);
// From the installing shell: where the agents' CLIs are, and which instance. Secrets stay in .env.
const PASSED = ["PATH", "OLIMP_HOME", "OLIMP_PORT"];

const STATUS_PROPERTIES = [
    "WatchdogUSec",
    "MemoryHigh",
    "MemoryMax",
    "MemorySwapMax",
    "MemoryCurrent",
];

export const SERVICE_USAGE = `olimp service <command>
  install     run OLIMP from this checkout (a clean main) or this npm install as a systemd user
              service, started with the system, and link \`olimp\` from a checkout
  restart     install dependencies, build the panel and restart (running tasks are interrupted)
  status      systemd's status, the watchdog's interval and the memory and swap limits
  start, stop
  logs        follow the log
  uninstall   remove the service and the link
  watchdog    one check of the service's /health (its timer runs it every minute)`;

// systemd expands % and reads backslashes and quotes inside a quoted word.
const word = (value: string) => `"${value.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;

const SIZE = /^(\d+(?:\.\d+)?)([KMGT]?)$/i;
const POWERS = { "": 0, K: 1, M: 2, G: 3, T: 4 } as const;

// No memory limit by default: OLIMP stops its agents' processes by the OLIMP_JOB marker in their
// environment, and a limit the kernel enforces by reclaim or swap hung OLIMP for hours instead.
// OLIMP_MEMORY_MAX, as systemd writes a size (`12G`, `75%`), sets MemoryMax= (the OOM killer acts
// inside OLIMP's group); `infinity` or nothing is no limit (max null). No MemoryHigh= either way:
// past it the kernel throttles the group with reclaim before the OOM killer acts. Null when the
// value is wrong.
export function memoryLimits(value: string | undefined): { max: string | null } | null {
    const given = value?.trim();
    if (!given || given === "infinity") return { max: null };
    const percent = /^(\d+(?:\.\d)?)%$/.exec(given)?.[1];
    if (percent !== undefined) {
        const share = Number(percent);
        if (share <= 0 || share > 100) return null;
        return { max: `${share}%` };
    }
    const bytes = sizeBytes(given);
    if (bytes === null || bytes < 256 << 20) return null;
    return { max: String(bytes) };
}

const sizeBytes = (value: string): number | null => {
    const size = SIZE.exec(value);
    if (!size) return null;
    const unit = (size[2] ?? "").toUpperCase() as keyof typeof POWERS;
    return Math.floor(Number(size[1]) * 1024 ** POWERS[unit]);
};

// MemorySwapMax= beside a MemoryMax=: 0 by default, so at MemoryMax= the OOM killer acts at once
// instead of the group swapping; OLIMP_MEMORY_SWAP_MAX gives a size (`2G`) or `infinity`. Null when the value is wrong.
export function swapLimit(value: string | undefined): string | null {
    const given = value?.trim();
    if (!given) return "0";
    if (given === "infinity") return given;
    const bytes = sizeBytes(given);
    return bytes === null ? null : String(bytes);
}

// MemoryMax= in bytes, null for none.
export function limitBytes(max: string | null, total = totalmem()): number | null {
    if (max === null || max === "infinity") return null;
    if (max.endsWith("%")) return Math.floor((total * Number(max.slice(0, -1))) / 100);
    return Number(max);
}

// The groups above the service's own in the user manager: their memory.max and memory.high, as
// the kernel holds them (`max` for none), null where the file is missing.
export function parentLimits(
    root = "/sys/fs/cgroup",
    uid = process.getuid?.() ?? 0,
): { group: string; max: string | null; high: string | null }[] {
    const read = (file: string) => {
        try {
            return readFileSync(file, "utf8").trim();
        } catch {
            return null;
        }
    };
    const groups = [
        "user.slice",
        join("user.slice", `user-${uid}.slice`),
        join("user.slice", `user-${uid}.slice`, `user@${uid}.service`),
        join("user.slice", `user-${uid}.slice`, `user@${uid}.service`, "app.slice"),
    ];
    return groups.map((group) => ({
        group,
        max: read(join(root, group, "memory.max")),
        high: read(join(root, group, "memory.high")),
    }));
}

// A group above OLIMP with a MemoryMax= holds OLIMP and the rest of the session there, by reclaim
// and swap before the OOM killer, and makes a lower unit limit never act; its MemoryHigh= throttles
// OLIMP the same way. Each warning says how to lift it.
export function parentWarnings(
    parents: { group: string; max: string | null; high: string | null }[],
    unitMax: number | null,
): string[] {
    const set = (value: string | null): value is string => value !== null && value !== "max";
    const warnings: string[] = [];
    for (const { group, max, high } of parents) {
        const capped = set(max) && (unitMax === null || Number(max) <= unitMax);
        if (!capped && !set(high)) continue;
        const what = [
            capped ? `memory.max ${mib(max as string)}` : null,
            set(high) ? `memory.high ${mib(high)}` : null,
        ]
            .filter(Boolean)
            .join(" and ");
        warnings.push(
            `${group} has ${what}: the kernel holds OLIMP there by reclaim and swap instead of ` +
                `the service's own setting; lift it with\n  ${liftCommand(group)}`,
        );
    }
    return warnings;
}

// The command that lifts a group's limits: the user manager's own slices are its units.
function liftCommand(group: string): string {
    const unit = group.split("/").at(-1) ?? group;
    const props = "MemoryHigh=infinity MemoryMax=infinity MemorySwapMax=infinity";
    return unit === "app.slice"
        ? `systemctl --user set-property ${unit} ${props}`
        : `sudo systemctl set-property ${unit} ${props}`;
}

const mib = (bytes: string) => `${Math.round(Number(bytes) / 2 ** 20)} MiB`;

// Without pnpm (the npm package) the unit starts the build it holds. `notify` is whether this
// machine has systemd-notify, which OLIMP's heartbeat to systemd's watchdog needs.
export function unitFile(
    node: string,
    pnpm: string | null,
    env: NodeJS.ProcessEnv,
    root = ROOT,
    ext = EXT,
    notify = true,
): string {
    const memory = memoryLimits(env.OLIMP_MEMORY_MAX);
    if (!memory) throw new Error(`OLIMP_MEMORY_MAX is not a size: ${env.OLIMP_MEMORY_MAX}`);
    const swap = swapLimit(env.OLIMP_MEMORY_SWAP_MAX);
    if (swap === null)
        throw new Error(`OLIMP_MEMORY_SWAP_MAX is not a size: ${env.OLIMP_MEMORY_SWAP_MAX}`);
    const passed = PASSED.filter((name) => env[name]).map(
        (name) => `Environment=${word(`${name}=${env[name]}`)}`,
    );
    return [
        "[Unit]",
        "Description=OLIMP: coding agents, API and panel",
        "After=network-online.target",
        "",
        "[Service]",
        // OLIMP tells systemd it listens (READY=1), then beats every 15 s from its event loop
        // through systemd-notify, a child: a loop stuck for 2 minutes gets OLIMP killed and started
        // again. The kill is SIGKILL: no core dump of a process that may hold gigabytes.
        ...(notify
            ? [
                  "Type=notify",
                  "NotifyAccess=all",
                  "WatchdogSec=120",
                  "WatchdogSignal=SIGKILL",
                  // The install and the build before it, then OLIMP's own start, until READY=1.
                  "TimeoutStartSec=15min",
              ]
            : []),
        // With OLIMP_MEMORY_MAX a leak fills OLIMP's group, not the machine: at MemoryMax= the OOM
        // killer picks inside it at once, since the group neither swaps nor is throttled by
        // reclaim before (no MemoryHigh=), which could hang OLIMP for hours. An agent killed
        // fails its task, OLIMP goes on; OLIMP killed is started again.
        // No specifiers here: systemd reads `90%` as a share of RAM, `90%%` as an error.
        ...(memory.max
            ? ["MemoryHigh=infinity", `MemoryMax=${memory.max}`, `MemorySwapMax=${swap}`]
            : []),
        // An agent the OOM killer picks, in this group or the machine's, fails its task alone.
        "OOMPolicy=continue",
        `WorkingDirectory=${root.replaceAll("%", "%%")}`,
        "Environment=OLIMP_SERVICE=1",
        ...passed,
        // After a merge: its dependencies and panel. A failed step still starts the last good build.
        ...(pnpm
            ? [
                  `ExecStartPre=-${word(pnpm)} install --frozen-lockfile --config.confirmModulesPurge=false`,
                  `ExecStartPre=-${word(pnpm)} build`,
              ]
            : []),
        `ExecStart=${word(node)} --env-file-if-exists=.env src/main${ext}`,
        "Restart=always",
        "RestartSec=3",
        // OLIMP's exit codes on SIGINT and SIGTERM: a stop, not a failure.
        "SuccessExitStatus=130 143",
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
    ].join("\n");
}

// A process stuck waiting for memory or disk keeps the service active but answers nothing.
export function watchdogUnits(node: string, env: NodeJS.ProcessEnv, root = ROOT, cli = CLI) {
    const passed = PASSED.filter((name) => env[name]).map(
        (name) => `Environment=${word(`${name}=${env[name]}`)}`,
    );
    return {
        service: [
            "[Unit]",
            "Description=OLIMP watchdog: restarts OLIMP when its /health stops answering",
            "",
            "[Service]",
            "Type=oneshot",
            `WorkingDirectory=${root.replaceAll("%", "%%")}`,
            ...passed,
            `ExecStart=${word(node)} ${word(cli)} service watchdog`,
            "",
        ].join("\n"),
        timer: [
            "[Unit]",
            "Description=OLIMP watchdog every minute",
            "",
            "[Timer]",
            "OnBootSec=5min",
            "OnUnitActiveSec=1min",
            "",
            "[Install]",
            "WantedBy=timers.target",
            "",
        ].join("\n"),
    };
}

export const WATCHDOG_FAILURES = 3;

// The failures in a row after this check, and whether it is time to restart.
export function watchdogStep(before: number, ok: boolean) {
    const failures = ok ? 0 : before + 1;
    return {
        failures: failures >= WATCHDOG_FAILURES ? 0 : failures,
        restart: failures >= WATCHDOG_FAILURES,
    };
}

async function watchdog(): Promise<number> {
    // Starting (installing, building) or stopped: nothing to answer yet.
    if (call("systemctl", ["--user", "is-active", "--quiet", NAME], true) !== 0) return 0;
    const state = join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), `${WATCHDOG}.failures`);
    const before = existsSync(state) ? Number(readFileSync(state, "utf8")) || 0 : 0;
    const ok = await fetch(`http://127.0.0.1:${servicePort()}/health`, {
        signal: AbortSignal.timeout(10_000),
    }).then(
        (res) => res.ok,
        () => false,
    );
    const step = watchdogStep(before, ok);
    writeFileSync(state, String(step.failures));
    if (!step.restart) return 0;
    console.warn(`/health did not answer ${WATCHDOG_FAILURES} times in a row: restarting ${NAME}`);
    return systemctl("restart", NAME);
}

const gitOut = (...args: string[]) => {
    const out = spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8" });
    return out.status === 0 ? out.stdout.trim() : null;
};

// The service runs whatever its checkout holds, so it is installed only from a clean main: a clone
// of its own, never the folder OLIMP is worked on in. A copy without git is left alone.
export function checkoutRefusal(branch: string | null, status: string | null): string | null {
    if (branch === null) return null;
    if (branch !== "main") return `this checkout is on ${branch}, not main`;
    return status ? "this checkout has uncommitted changes" : null;
}

const call = (command: string, args: string[], quiet = false) =>
    spawnSync(command, args, { stdio: quiet ? "ignore" : "inherit" }).status ?? 1;
const systemctl = (...args: string[]) => call("systemctl", ["--user", ...args]);

async function install(): Promise<number> {
    const kind = await installKind();
    if (kind === "npx") {
        console.error(
            "npx runs OLIMP from a cache npm may clear: install it to keep it as a service:\n" +
                "  npm install -g olimp-run && olimp service install",
        );
        return 1;
    }
    const refused =
        kind === "git"
            ? checkoutRefusal(
                  gitOut("rev-parse", "--abbrev-ref", "HEAD"),
                  gitOut("status", "--porcelain", "--untracked-files=no"),
              )
            : null;
    if (refused) {
        const origin = gitOut("remote", "get-url", "origin") ?? "<OLIMP's repository>";
        console.error(
            `${refused}. Install the service from a clone of its own and keep this folder for ` +
                `\`pnpm dev\`:\n  git clone ${origin} ~/.olimp/app\n  cd ~/.olimp/app && ` +
                "pnpm install && pnpm olimp service install",
        );
        return 1;
    }
    if (call("systemctl", ["--user", "show-environment"], true) !== 0) {
        console.error(
            "systemd user services are not available here (on WSL: systemd=true in /etc/wsl.conf)",
        );
        return 1;
    }
    const memoryMax = serviceSetting("OLIMP_MEMORY_MAX");
    const memory = memoryLimits(memoryMax);
    if (!memory) {
        console.error(
            `OLIMP_MEMORY_MAX=${memoryMax} is not a size of at least 256M: e.g. 12G, 75% or infinity`,
        );
        return 1;
    }
    const swapMax = serviceSetting("OLIMP_MEMORY_SWAP_MAX");
    if (swapLimit(swapMax) === null) {
        console.error(`OLIMP_MEMORY_SWAP_MAX=${swapMax} is not a size: e.g. 0, 2G or infinity`);
        return 1;
    }
    const notify = await resolveBin("systemd-notify").then(
        () => true,
        () => false,
    );
    if (!notify)
        console.warn("systemd-notify not found: the service runs without systemd's watchdog");
    if (memory.max && !memoryDelegated())
        console.warn(
            "the systemd user manager has no memory controller delegated: MemoryMax= and " +
                "MemorySwapMax= will have no effect (see the guide, As a service)",
        );
    for (const warning of parentWarnings(parentLimits(), limitBytes(memory.max)))
        console.warn(warning);
    mkdirSync(dirname(UNIT), { recursive: true });
    const pnpm = EXT === ".ts" ? await resolveBin("pnpm") : null;
    const env = { ...process.env, OLIMP_MEMORY_MAX: memoryMax, OLIMP_MEMORY_SWAP_MAX: swapMax };
    writeFileSync(UNIT, unitFile(process.execPath, pnpm, env, ROOT, EXT, notify));
    const units = watchdogUnits(process.execPath, process.env);
    writeFileSync(join(UNITS, `${WATCHDOG}.service`), units.service);
    writeFileSync(join(UNITS, `${WATCHDOG}.timer`), units.timer);
    const failed =
        systemctl("daemon-reload") ||
        systemctl("enable", NAME) ||
        systemctl("enable", "--now", `${WATCHDOG}.timer`);
    if (failed) return failed;
    // Without lingering the service waits for a login; WSL logs in when a terminal opens.
    if (call("loginctl", ["enable-linger"], true) !== 0)
        console.warn("could not enable lingering: OLIMP starts with your first login");
    // npm put the olimp command on PATH already.
    if (EXT === ".ts") link();
    console.log(`OLIMP is the systemd user service "${NAME}" (${UNIT})`);
    // Started against an OLIMP outside the service, it would rebuild and fail every few seconds.
    if (call("systemctl", ["--user", "is-active", NAME], true) !== 0 && (await portTaken())) {
        console.log("another OLIMP holds the port: stop it, then run `olimp service start`");
        return 0;
    }
    return systemctl("restart", NAME);
}

// A variable of the shell, else of the checkout's .env, which the service reads too.
function serviceSetting(name: string): string | undefined {
    const dotenv = join(ROOT, ".env");
    const fromFile = existsSync(dotenv) ? parseEnv(readFileSync(dotenv, "utf8"))[name] : undefined;
    return process.env[name] ?? fromFile;
}

const servicePort = () => serviceSetting("OLIMP_PORT") ?? "4850";

// Whether the user manager may set memory limits on its services (cgroup v2, `memory` delegated
// to user@<uid>.service, the default of current systemd).
export function memoryDelegated(root = "/sys/fs/cgroup", uid = process.getuid?.() ?? 0): boolean {
    const manager = join(root, "user.slice", `user-${uid}.slice`, `user@${uid}.service`);
    try {
        return readFileSync(join(manager, "cgroup.controllers"), "utf8")
            .split(/\s+/)
            .includes("memory");
    } catch {
        return false;
    }
}

async function portTaken(): Promise<boolean> {
    const port = servicePort();
    return fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) }).then(
        () => true,
        () => false,
    );
}

function linked(): boolean {
    try {
        return lstatSync(LINK).isSymbolicLink() && readlinkSync(LINK) === CLI;
    } catch {
        return false;
    }
}

// A link to another checkout's CLI, left by a service installed from there.
function otherLink(): boolean {
    try {
        return (
            lstatSync(LINK).isSymbolicLink() && readlinkSync(LINK).endsWith(join("src", "cli.ts"))
        );
    } catch {
        return false;
    }
}

function link(): void {
    if (linked()) return;
    const moved = otherLink();
    if (!existsSync(dirname(LINK)) || (existsSync(LINK) && !moved)) {
        console.warn(`not linking ${LINK}: run \`pnpm olimp\` in ${ROOT} instead`);
        return;
    }
    if (moved) rmSync(LINK);
    symlinkSync(CLI, LINK);
    console.log(`linked ${LINK}: \`olimp service restart\` works from anywhere`);
}

function uninstall(): number {
    systemctl("disable", "--now", `${WATCHDOG}.timer`);
    systemctl("disable", "--now", NAME);
    for (const file of [`${NAME}.service`, `${WATCHDOG}.service`, `${WATCHDOG}.timer`])
        rmSync(join(UNITS, file), { force: true });
    systemctl("daemon-reload");
    if (linked()) rmSync(LINK);
    return 0;
}

// The running OLIMP updates itself to origin, as from the panel: it waits for no job to be working,
// pulls, installs, builds and restarts. With accounts it needs an admin's OLIMP_TOKEN.
export async function deploy(): Promise<number> {
    const port = servicePort();
    const token = process.env.OLIMP_TOKEN?.trim();
    let res: Response;
    try {
        res = await fetch(`http://127.0.0.1:${port}/api/version/update`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: "{}",
            signal: AbortSignal.timeout(10 * 60_000),
        });
    } catch {
        console.error(`no OLIMP answers on port ${port}: \`olimp service start\``);
        return 1;
    }
    if (res.ok) {
        console.log("updated: OLIMP restarts with the new version (`olimp service logs`)");
        return 0;
    }
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    console.error(body.error ?? `HTTP ${res.status}`);
    return body.code === "version.upToDate" ? 0 : 1;
}

export async function service(command: string | undefined): Promise<number> {
    switch (command) {
        case "install":
            return install();
        case "uninstall":
            return uninstall();
        case "start":
        case "stop":
        case "restart":
            return systemctl(command, NAME);
        case "status": {
            const code = systemctl("status", NAME, "--no-pager");
            // What the unit holds OLIMP to: a unit from before them shows 0 and infinity.
            systemctl("show", NAME, ...STATUS_PROPERTIES.flatMap((name) => ["-p", name]));
            return code;
        }
        case "watchdog":
            return watchdog();
        case "logs":
            return call("journalctl", ["--user", "-u", NAME, "-f", "-n", "100"]);
        default:
            console.error(SERVICE_USAGE);
            return 2;
    }
}
