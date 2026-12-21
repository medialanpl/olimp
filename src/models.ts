import { spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { AGENTS, type AgentName, isEffort } from "./agents.ts";
import { type Config, resolveBin } from "./config.ts";
import { run } from "./proc.ts";
import { agentEnv } from "./sandbox.ts";

export interface ModelOption {
    agent: AgentName;
    // What the agent's model flag (or Junie's model option) takes; "" is Auto, no model at all,
    // so the CLI takes its own default (listed only when the CLI says what that default takes).
    value: string;
    label: string;
    description: string;
    // The effort levels the model takes, as its CLI lists them; empty when it takes none.
    efforts: string[];
}

const LEVELS_MAX = 16;

// A model's effort levels, read leniently: a malformed entry is skipped and never hides the model.
// Codex lists them as strings or as `{ reasoningEffort }`.
export function effortLevels(listed: unknown, supported?: unknown): string[] {
    if (supported === false || !Array.isArray(listed)) return [];
    const levels: string[] = [];
    for (const raw of listed) {
        const level =
            typeof raw === "string"
                ? raw.trim()
                : typeof raw?.reasoningEffort === "string"
                  ? raw.reasoningEffort.trim()
                  : "";
        if (isEffort(level) && !levels.includes(level) && levels.length < LEVELS_MAX)
            levels.push(level);
    }
    return levels;
}

// An alias (`opus`, `sonnet`, `opus[1m]`) follows the newest version, so it comes before the
// pinned ones; otherwise the CLI's order stays.
const isAlias = (value: string) => /^[a-z]+(\[[^\]]*\])?$/i.test(value);
export const aliasesFirst = (models: ModelOption[]): ModelOption[] => [
    ...models.filter((m) => m.value === ""),
    ...models.filter((m) => m.value !== "" && isAlias(m.value)),
    ...models.filter((m) => m.value !== "" && !isAlias(m.value)),
];

// The Claude CLI's answer to list_models: its `default` entry becomes Auto (value "").
export function claudeModels(answer: unknown): ModelOption[] {
    const listed = (answer as { models?: unknown } | null)?.models;
    if (!Array.isArray(listed)) throw new Error("the CLI does not list its models");
    const models: ModelOption[] = [];
    for (const m of listed as Record<string, unknown>[]) {
        const value = typeof m?.value === "string" ? m.value.trim() : "";
        if (!value || models.length >= 50) continue;
        const auto = value === "default";
        const efforts = effortLevels(m.supportedEffortLevels, m.supportsEffort);
        // Auto is listed only for its levels: the panel and the API name it themselves.
        if (auto && !efforts.length) continue;
        if (models.some((known) => known.value === (auto ? "" : value))) continue;
        models.push({
            agent: "claude",
            value: auto ? "" : value,
            label: (typeof m.displayName === "string" && m.displayName.trim()) || value,
            description: typeof m.description === "string" ? m.description : "",
            efforts,
        });
    }
    return aliasesFirst(models);
}

const DISCOVERY_TIMEOUT_MS = 20_000;
const CACHE_MS = 60 * 60 * 1000;

// The Claude CLI answers requests on its stream-json control channel (`list_models`, `get_usage`)
// without a turn, so they cost nothing; --safe-mode keeps the user's hooks, MCP servers and plugins out.
const CONTROL_ARGS = [
    "--print",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--safe-mode",
    "--no-session-persistence",
];

// The CLI's answer to one control request; rejects when it answers with an error or not at all.
export function claudeControl(
    bin: string,
    env: Record<string, string>,
    request: { subtype: string } & Record<string, unknown>,
): Promise<unknown> {
    const id = `olimp-${request.subtype.replaceAll("_", "-")}`;
    return new Promise((resolve, reject) => {
        const child = spawn(bin, CONTROL_ARGS, {
            cwd: tmpdir(),
            env,
            stdio: ["pipe", "pipe", "ignore"],
        });
        const timer = setTimeout(
            () => finish(new Error(`${request.subtype} timed out`)),
            DISCOVERY_TIMEOUT_MS,
        );
        const finish = (error: Error | null, answer?: unknown) => {
            clearTimeout(timer);
            child.stdin.end();
            child.kill();
            if (error) reject(error);
            else resolve(answer);
        };
        child.on("error", (error) => finish(error));
        child.on("exit", () =>
            finish(new Error(`the CLI ended without answering ${request.subtype}`)),
        );
        child.stdin.on("error", () => {});
        createInterface({ input: child.stdout }).on("line", (line) => {
            let message: { type?: string; response?: Record<string, unknown> };
            try {
                message = JSON.parse(line);
            } catch {
                return;
            }
            const response = message.response;
            if (message.type !== "control_response" || response?.request_id !== id) return;
            if (response.subtype !== "success")
                return finish(new Error(`the CLI does not answer ${request.subtype}`));
            finish(null, response.response);
        });
        child.stdin.write(
            `${JSON.stringify({ type: "control_request", request_id: id, request })}\n`,
        );
    });
}

export async function discoverClaudeModels(
    bin: string,
    env: Record<string, string>,
): Promise<ModelOption[]> {
    return claudeModels(await claudeControl(bin, env, { subtype: "list_models" }));
}

// One page of Codex's model/list; its default model's levels are Auto's too.
export function codexModels(data: unknown, into: ModelOption[]): void {
    if (!Array.isArray(data)) return;
    for (const m of data as Record<string, unknown>[]) {
        if (typeof m?.model !== "string" || m.hidden || into.length >= 100) continue;
        const efforts = effortLevels(m.supportedReasoningEfforts);
        if (m.isDefault === true && efforts.length && !into.some((known) => known.value === ""))
            into.unshift({
                agent: "codex",
                value: "",
                label: "Auto",
                description: typeof m.displayName === "string" ? m.displayName : m.model,
                efforts,
            });
        into.push({
            agent: "codex",
            value: m.model,
            label: (typeof m.displayName === "string" && m.displayName) || m.model,
            description: typeof m.description === "string" ? m.description : "",
            efforts,
        });
    }
}

// `codex app-server` lists the models the login offers over JSON-RPC (`model/list`,
// a page at a time) without a turn.
export function discoverCodexModels(
    bin: string,
    env: Record<string, string>,
): Promise<ModelOption[]> {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, ["app-server"], {
            cwd: tmpdir(),
            env,
            stdio: ["pipe", "pipe", "ignore"],
        });
        const models: ModelOption[] = [];
        let page = 0;
        const timer = setTimeout(
            () => finish(new Error("model discovery timed out")),
            DISCOVERY_TIMEOUT_MS,
        );
        const finish = (error: Error | null) => {
            clearTimeout(timer);
            child.stdin.end();
            child.kill();
            if (error) reject(error);
            else resolve(models);
        };
        const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
        const list = (cursor: string | null) =>
            send({
                id: ++page + 1,
                method: "model/list",
                params: { cursor, includeHidden: false },
            });
        child.on("error", (error) => finish(error));
        child.on("exit", () => finish(new Error("the CLI ended without a model list")));
        child.stdin.on("error", () => {});
        createInterface({ input: child.stdout }).on("line", (line) => {
            let message: { id?: unknown; result?: Record<string, unknown>; error?: unknown };
            try {
                message = JSON.parse(line);
            } catch {
                return;
            }
            if (message.error) return finish(new Error("the CLI does not list its models"));
            if (message.id === 1) {
                send({ method: "initialized", params: {} });
                return list(null);
            }
            if (typeof message.id !== "number" || !message.result) return;
            codexModels(message.result.data, models);
            const next = message.result.nextCursor;
            if (typeof next === "string" && next && page < MAX_PAGES) list(next);
            else finish(null);
        });
        send({
            id: 1,
            method: "initialize",
            params: {
                clientInfo: { name: "olimp", title: "OLIMP", version: "1" },
                capabilities: {},
            },
        });
    });
}

const MAX_PAGES = 10;

// CLIs that print their models one per line, and how to read a line.
type Listed = Omit<ModelOption, "agent" | "efforts">;
const LISTED: Partial<Record<AgentName, (line: string) => Listed | null>> = {
    // provider/model
    opencode: (line) => {
        const [provider, ...rest] = line.split("/");
        return /^[\w.-]+\/\S+$/.test(line)
            ? { value: line, label: rest.join("/"), description: `via ${provider}` }
            : null;
    },
    // "composer-2.5 - Composer 2.5"; no model at all is auto.
    cursor: (line) => {
        const found = /^([\w.:-]+)\s+-\s+(.+)$/.exec(line);
        return found?.[1] && found[1] !== "auto"
            ? { value: found[1], label: found[2] ?? found[1], description: "" }
            : null;
    },
};

async function listed(
    bin: string,
    agent: AgentName,
    env: Record<string, string>,
): Promise<ModelOption[]> {
    const read = LISTED[agent];
    if (!read) return [];
    const res = await run(bin, ["models"], { cwd: tmpdir(), timeoutMs: DISCOVERY_TIMEOUT_MS, env });
    if (res.code !== 0) throw new Error(`${agent} models exited with code ${res.code}`);
    return res.stdout
        .replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "")
        .split("\n")
        .map((line) => read(line.trim()))
        .filter((m): m is Listed => m !== null)
        .slice(0, 100)
        .map((m) => ({ agent, ...m, efforts: [] }));
}

const DISCOVER: Partial<
    Record<AgentName, (bin: string, env: Record<string, string>) => Promise<ModelOption[]>>
> = {
    claude: discoverClaudeModels,
    codex: discoverCodexModels,
    opencode: (bin, env) => listed(bin, "opencode", env),
    cursor: (bin, env) => listed(bin, "cursor", env),
};

// The file a binary name runs, found on PATH in this process as `command -v` would.
function onPath(name: string): string | null {
    if (name.includes("/")) return name;
    for (const dir of (process.env.PATH ?? "").split(delimiter)) {
        if (!dir) continue;
        const path = join(dir, name);
        try {
            accessSync(path, constants.X_OK);
            if (statSync(path).isFile()) return path;
        } catch {}
    }
    return null;
}

// What changes when the CLI does (an npm update, a new release in another folder): the real file the
// name runs, with its inode and change time, which an install sets anew even when npm keeps the
// package's own mtime. Found without a new process but for mise's shims, which all lead to mise.
export async function binStamp(name: string): Promise<string> {
    let path = onPath(name);
    if (path?.includes("/mise/shims/")) path = await resolveBin(name).catch(() => path);
    if (!path) return "missing";
    try {
        const real = realpathSync(path);
        const { ino, ctimeMs, mtimeMs, size } = statSync(real);
        return `${real}:${ino}:${ctimeMs}:${mtimeMs}:${size}`;
    } catch {
        return "missing";
    }
}

// A failure is kept a few minutes for the checks of effort levels, so steps do not each wait for
// a CLI that cannot answer; the panel's list asks again at once.
const FAILURE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; stamp: string; models: ModelOption[] | null }>();
const asking = new Map<string, Promise<ModelOption[] | null>>();

// What one agent's CLI lists for the caller's login; null when it is not installed or cannot
// answer. An answer is kept an hour per agent and HOME while the CLI stays the same (binStamp), so
// a new version's models show at once; calls at once share one question.
async function agentModels(
    cfg: Config,
    home: string,
    agent: AgentName,
    retry = false,
): Promise<ModelOption[] | null> {
    const bin = cfg[agent];
    const discover = DISCOVER[agent];
    if (!bin || !discover) return null;
    const key = `${agent}:${bin}:${home}`;
    const stamp = await binStamp(bin);
    const cached = cache.get(key);
    const hit = cached?.stamp === stamp ? cached : undefined;
    const age = hit ? Date.now() - hit.at : Number.POSITIVE_INFINITY;
    if (hit?.models && age < CACHE_MS) return hit.models;
    if (hit && !hit.models && !retry && age < FAILURE_MS) return null;
    const running = asking.get(key);
    if (running) return running;
    const ask = (async () => {
        try {
            const models = await discover(
                bin,
                agentEnv(agent, {}, cfg.agentEnv, process.env, home),
            );
            cache.set(key, { at: Date.now(), stamp, models });
            return models;
        } catch (error) {
            console.warn(`${agent} models: ${error instanceof Error ? error.message : error}`);
            cache.set(key, { at: Date.now(), stamp, models: null });
            return null;
        } finally {
            asking.delete(key);
        }
    })();
    asking.set(key, ask);
    return ask;
}

// Only what the installed CLIs list for the caller's login: no list of OLIMP's own,
// so an agent that is not installed or cannot answer offers none (its CLI's default still runs).
export async function listModels(cfg: Config, home: string): Promise<ModelOption[]> {
    const lists = await Promise.all(
        AGENTS.map(async (agent) => (await agentModels(cfg, home, agent, true)) ?? []),
    );
    return lists.flat();
}

// The levels the CLI lists for a model of the agent (null for Auto); null when its catalog does
// not know the model, so a level for it cannot be checked.
export async function modelEfforts(
    cfg: Config,
    home: string,
    agent: AgentName,
    model: string | null,
): Promise<string[] | null> {
    const models = await agentModels(cfg, home, agent);
    return models?.find((m) => m.value === (model ?? ""))?.efforts ?? null;
}
