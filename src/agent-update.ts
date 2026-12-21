import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { AGENT_SPECS, AGENTS, type AgentName } from "./agents.ts";
import { type Config, resolveBin } from "./config.ts";
import { runningJobs } from "./jobs.ts";
import { newerVersion, npmGlobal, registryLatest, SEMVER, versionIn } from "./npm.ts";
import { LONG_MS, run } from "./proc.ts";
import { pauseWorker, workerPaused } from "./runner.ts";

// The agents' CLIs installed from npm: npm's newest version, checked in the background with
// OLIMP's own (startUpdateCheck), and an update from the panel by an admin.

interface Latest {
    version: string | null;
    checkedAt: string;
    error: string | null;
}

const latest = new Map<AgentName, Latest>();

async function checkAgent(agent: AgentName, pkg: string): Promise<void> {
    const checkedAt = new Date().toISOString();
    const found = await registryLatest(pkg);
    const version = found.version !== null && SEMVER.test(found.version) ? found.version : null;
    latest.set(agent, {
        version,
        checkedAt,
        error: version ? null : (found.error ?? "npm registry: not a version"),
    });
}

// Asks npm for the newest version of every agent installed from npm; never throws.
export async function checkAgentVersions(): Promise<void> {
    await Promise.all(
        AGENTS.map((agent) => {
            const pkg = AGENT_SPECS[agent].npm;
            return pkg ? checkAgent(agent, pkg).catch(() => {}) : null;
        }),
    );
}

// The package's folder in npm's global folder when the binary is a file of it, else null.
function packageDir(root: string, pkg: string, bin: string): string | null {
    try {
        const dir = realpathSync(join(root, pkg));
        return realpathSync(bin).startsWith(dir + sep) ? dir : null;
    } catch {
        return null;
    }
}

const packageVersion = (dir: string): string | null => {
    try {
        const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
            version?: unknown;
        };
        return typeof version === "string" && SEMVER.test(version) ? version : null;
    } catch {
        return null;
    }
};

// npm's global folder, kept a while: the list only shows whether the button can work, and the
// update itself asks again.
const GLOBAL_MS = 10 * 60_000;
let global: { at: number; found: Promise<Awaited<ReturnType<typeof npmGlobal>>> } | null = null;
function cachedGlobal() {
    if (!global || Date.now() - global.at > GLOBAL_MS)
        global = { at: Date.now(), found: npmGlobal() };
    return global.found;
}

// What GET /api/agents says about updating an agent; null for one not installed from npm. Reads
// only what the background check found: the list never waits for the registry. `newer` is null
// while npm's version or the installed one is unknown.
export async function agentUpdateInfo(
    agent: AgentName,
    bin: string | null,
    installed: string | null,
) {
    const pkg = AGENT_SPECS[agent].npm;
    if (!pkg) return null;
    const known = latest.get(agent);
    const current = installed ? versionIn(installed) : null;
    const found = bin ? await cachedGlobal() : null;
    return {
        package: pkg,
        latest: known?.version ?? null,
        newer: known?.version && current ? newerVersion(known.version, current) : null,
        checkedAt: known?.checkedAt ?? null,
        error: known?.error ?? null,
        // The binary is a file of the package in the global folder of the npm on PATH.
        updatable: Boolean(bin && found && packageDir(found.root, pkg, bin)),
    };
}

export type AgentUpdateRefusal = "notNpm" | "notInstalled" | "busy" | "upToDate" | "registry";

export type AgentUpdate =
    | { refused: AgentUpdateRefusal; error?: string }
    | { agent: AgentName; version: string; previous: string };

let updating = false;

const answers = async (bin: string, version: string) => {
    const res = await run(bin, ["--version"], { cwd: tmpdir(), timeoutMs: 30_000 });
    return res.code === 0 && versionIn(res.stdout) === version;
};

const npmInstall = async (npm: string, spec: string): Promise<string | null> => {
    const res = await run(npm, ["install", "--global", spec], {
        cwd: tmpdir(),
        timeoutMs: LONG_MS,
    });
    if (res.code === 0) return null;
    return (res.stderr || res.stdout).trim().split("\n").at(-1) || `exit ${res.code}`;
};

// Installs npm's newest version of the agent's CLI with the npm whose global folder holds it, and
// checks that the CLI answers --version with it; otherwise installs the previous version again and
// throws. No job starts meanwhile and the worker resumes after it, whatever happened. The package
// comes only from AGENT_SPECS and the version only from the registry, checked against SEMVER.
export async function updateAgent(cfg: Config, agent: AgentName): Promise<AgentUpdate> {
    const pkg = AGENT_SPECS[agent].npm;
    if (!pkg) return { refused: "notNpm" };
    // Already paused: OLIMP updates or restarts itself, and resuming the worker would cut in.
    if (updating || workerPaused()) return { refused: "busy" };
    updating = true;
    pauseWorker(true);
    try {
        if (runningJobs() > 0) return { refused: "busy" };
        const configured = cfg[agent];
        const bin = configured ? await resolveBin(configured).catch(() => null) : null;
        if (!bin) return { refused: "notInstalled" };
        const found = await npmGlobal();
        const dir = found && packageDir(found.root, pkg, bin);
        const previous = dir && packageVersion(dir);
        if (!found || !previous) return { refused: "notNpm" };
        const checkedAt = new Date().toISOString();
        const asked = await registryLatest(pkg);
        const next = asked.version;
        if (!next || !SEMVER.test(next))
            return { refused: "registry", error: asked.error ?? "npm registry: not a version" };
        latest.set(agent, { version: next, checkedAt, error: null });
        if (!newerVersion(next, previous)) return { refused: "upToDate" };
        const failed = await npmInstall(found.npm, `${pkg}@${next}`);
        if (!failed && (await answers(bin, next))) return { agent, version: next, previous };
        const back = await npmInstall(found.npm, `${pkg}@${previous}`);
        const restored = !back && (await answers(bin, previous));
        throw new Error(
            `${failed ? `npm install ${pkg}@${next}: ${failed}` : `${bin} --version did not answer ${next}`}; ` +
                (restored
                    ? `${previous} is installed again`
                    : `installing ${previous} again failed too${back ? `: ${back}` : ""}`),
        );
    } finally {
        pauseWorker(false);
        updating = false;
    }
}
