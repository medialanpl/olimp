import { seal, unseal } from "./auth.ts";
import { PROJECT_ID } from "./clones.ts";
import type { Config } from "./config.ts";
import { HttpError } from "./http.ts";
import { variablesOf } from "./integrations.ts";
import {
    AGENT_WORKFLOWS_MAX,
    INSTRUCTIONS_MAX,
    ISSUE_LABEL_MAX,
    KEEP_WORKTREES_MAX,
    PR_LABELS_MAX,
    SCRIPT_MAX,
    SCRIPT_NAME_MAX,
    SCRIPT_TIMEOUT_MAX_S,
    SECRET_NAME_MAX,
    SECRET_VALUE_MAX,
    SECRETS_MAX,
    WORKTREE_SCRIPTS_MAX,
} from "./limits.ts";
import { run } from "./proc.ts";
import { isOlimpVariable, passedToAgents } from "./sandbox.ts";
import type { Store } from "./store.ts";

export const WORKSPACES = ["worktree", "checkout"] as const;
// Cezar's "When a task finishes": how the pull request of a finished task or workflow run opens.
export const TASK_FINISHES = ["pr", "draft-pr"] as const;
export const SCRIPT_PHASES = ["afterCreate", "beforeRemove"] as const;

// A Bash script of a worktree's lifecycle; null timeout is SCRIPT_TIMEOUT_DEFAULT_S.
export interface WorktreeScript {
    name: string;
    command: string;
    timeoutSeconds: number | null;
}
export type WorktreeScripts = Record<(typeof SCRIPT_PHASES)[number], WorktreeScript[]>;
export type Workspace = (typeof WORKSPACES)[number];
export type TaskFinish = (typeof TASK_FINISHES)[number];

// What a project sets for its own tasks.
export interface RepoSettings {
    // The project's system prompt, read after the global one; "" is none.
    instructions: string;
    // Where a task works when its request does not say; null is a worktree of its own.
    workspace: Workspace | null;
    // Finished worktrees kept on disk; 0 removes a job's worktree as soon as it ends.
    keepWorktrees: number;
    // Run in a new worktree before its agent, and in a worktree before it is removed.
    worktreeScripts: WorktreeScripts;
    // The skill the composer preselects, canonical as a task names it.
    defaultSkill: string | null;
    // Whether the composer offers the skill sources' skills, beside the project's and HOME's own.
    teamSkills: boolean;
    // What a finished task's pull request opens as: ready ("pr") or a draft ("draft-pr").
    taskFinish: TaskFinish;
    // Labels on every pull request OLIMP opens, e.g. `olimp`.
    prLabels: string[];
    // The agent names the kind of change (fix, feat…), which labels its task's pull request and
    // starts its title.
    typeLabel: boolean;
    // A fresh agent reviews each new head of the repository's open pull requests and OLIMP posts
    // the review as a comment; queued as the account that turned it on.
    prReview: boolean;
    prReviewAuthor: string | null;
    // OLIMP merges its own pull requests with this label once every check passed; null never.
    autoMergeLabel: string | null;
    // The knowledge base: agent steps get the olimp-memory tools and the memory upkeep runs. Off,
    // agents know only what the repository's own files say, such as AGENTS.md.
    memory: boolean;
    // Projects whose memory is a knowledge area of this one: its agent steps read and write it too.
    areas: string[];
    // Workflows of this project its agent steps may queue runs of (with the knowledge base on),
    // e.g. one that asks a person to approve a draft.
    agentWorkflows: string[];
}

export const noSettings = (): RepoSettings => ({
    instructions: "",
    workspace: null,
    keepWorktrees: 10,
    worktreeScripts: { afterCreate: [], beforeRemove: [] },
    defaultSkill: null,
    teamSkills: true,
    taskFinish: "pr",
    prLabels: [],
    typeLabel: false,
    prReview: false,
    prReviewAuthor: null,
    autoMergeLabel: null,
    memory: false,
    areas: [],
    agentWorkflows: [],
});

function flagOf(value: unknown, field: string): boolean {
    if (typeof value !== "boolean") throw new HttpError(400, "field.invalidBoolean", { field });
    return value;
}

// gh splits --label on commas.
function labelOf(value: unknown): string {
    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > ISSUE_LABEL_MAX ||
        value.includes(",")
    )
        throw new HttpError(400, "project.invalidLabel", { max: ISSUE_LABEL_MAX });
    return value.trim();
}

function scriptsOf(value: unknown): WorktreeScripts {
    const invalid = () =>
        new HttpError(400, "worktree.invalidScripts", {
            count: WORKTREE_SCRIPTS_MAX,
            max: SCRIPT_MAX,
            name: SCRIPT_NAME_MAX,
            timeout: SCRIPT_TIMEOUT_MAX_S,
        });
    const phases = value as Record<string, unknown> | null;
    if (typeof phases !== "object" || phases === null) throw invalid();
    const entry = (item: unknown): WorktreeScript => {
        const {
            name = "",
            command,
            timeoutSeconds = null,
        } = (item ?? {}) as Record<string, unknown>;
        if (
            typeof name !== "string" ||
            name.length > SCRIPT_NAME_MAX ||
            typeof command !== "string" ||
            !command.trim() ||
            command.length > SCRIPT_MAX ||
            command.includes("\0") ||
            (timeoutSeconds !== null &&
                (!Number.isInteger(timeoutSeconds) ||
                    (timeoutSeconds as number) < 1 ||
                    (timeoutSeconds as number) > SCRIPT_TIMEOUT_MAX_S))
        )
            throw invalid();
        return { name: name.trim(), command, timeoutSeconds: timeoutSeconds as number | null };
    };
    const list = (items: unknown) => {
        if (!Array.isArray(items) || items.length > WORKTREE_SCRIPTS_MAX) throw invalid();
        return items.map(entry);
    };
    return {
        afterCreate: list(phases.afterCreate ?? []),
        beforeRemove: list(phases.beforeRemove ?? []),
    };
}

// Bash parses each script without running it (-n), so a typo fails the save, not a task.
export async function checkScripts(scripts: WorktreeScripts): Promise<void> {
    for (const phase of SCRIPT_PHASES)
        for (const [index, script] of scripts[phase].entries()) {
            const done = await run("bash", ["-n", "-c", script.command], { timeoutMs: 10_000 });
            if (done.code !== 0)
                throw new HttpError(400, "worktree.invalidScript", {
                    script: script.name || String(index + 1),
                    reason: ((done.stderr || done.stdout).trim().split("\n")[0] ?? "").replace(
                        /^bash: -c: /,
                        "",
                    ),
                });
        }
}

// Settings saved before worktree scripts had plain setup commands, valid Bash as they are, and
// before "When a task finishes" replaced the draft pull request switch.
export function settingsFrom(json: string | null): RepoSettings {
    const { setupCommands, draftPr, ...stored } = json ? JSON.parse(json) : {};
    const settings: RepoSettings = { ...noSettings(), ...stored };
    if (draftPr === true && !stored.taskFinish) settings.taskFinish = "draft-pr";
    if (Array.isArray(setupCommands) && !stored.worktreeScripts)
        settings.worktreeScripts = {
            afterCreate: setupCommands.map((command: string) => ({
                name: "",
                command,
                timeoutSeconds: null,
            })),
            beforeRemove: [],
        };
    return settings;
}

// The settings with the given fields changed; a field that is not valid is refused.
export function settingsPatch(current: RepoSettings, body: Record<string, unknown>): RepoSettings {
    const next = { ...current };
    if (body.instructions !== undefined) {
        if (typeof body.instructions !== "string" || body.instructions.length > INSTRUCTIONS_MAX)
            throw new HttpError(400, "instructions.invalid", { max: INSTRUCTIONS_MAX });
        next.instructions = body.instructions.trim();
    }
    if (body.workspace !== undefined) {
        if (body.workspace !== null && !(WORKSPACES as readonly unknown[]).includes(body.workspace))
            throw new HttpError(400, "project.invalidWorkspace", { values: WORKSPACES.join(", ") });
        next.workspace = body.workspace as Workspace | null;
    }
    if (body.keepWorktrees !== undefined) {
        const keep = body.keepWorktrees;
        if (
            !Number.isInteger(keep) ||
            (keep as number) < 0 ||
            (keep as number) > KEEP_WORKTREES_MAX
        )
            throw new HttpError(400, "project.invalidKeep", { max: KEEP_WORKTREES_MAX });
        next.keepWorktrees = keep as number;
    }
    if (body.worktreeScripts !== undefined) next.worktreeScripts = scriptsOf(body.worktreeScripts);
    // The caller resolved it to the canonical reference first.
    if (body.defaultSkill !== undefined) next.defaultSkill = body.defaultSkill as string | null;
    if (body.teamSkills !== undefined) next.teamSkills = flagOf(body.teamSkills, "teamSkills");
    if (body.taskFinish !== undefined) {
        if (!(TASK_FINISHES as readonly unknown[]).includes(body.taskFinish))
            throw new HttpError(400, "project.invalidTaskFinish", {
                values: TASK_FINISHES.join(", "),
            });
        next.taskFinish = body.taskFinish as TaskFinish;
    }
    if (body.prLabels !== undefined) {
        if (!Array.isArray(body.prLabels) || body.prLabels.length > PR_LABELS_MAX)
            throw new HttpError(400, "project.invalidLabels", { count: PR_LABELS_MAX });
        next.prLabels = [...new Set(body.prLabels.map(labelOf))];
    }
    if (body.typeLabel !== undefined) next.typeLabel = flagOf(body.typeLabel, "typeLabel");
    if (body.prReview !== undefined) next.prReview = flagOf(body.prReview, "prReview");
    if (body.autoMergeLabel !== undefined)
        next.autoMergeLabel = body.autoMergeLabel === null ? null : labelOf(body.autoMergeLabel);
    if (body.memory !== undefined) next.memory = flagOf(body.memory, "memory");
    // The caller checks that each is another registered project.
    if (body.areas !== undefined) {
        if (
            !Array.isArray(body.areas) ||
            !body.areas.every((a) => typeof a === "string" && PROJECT_ID.test(a))
        )
            throw new HttpError(400, "project.invalidAreas");
        next.areas = [...new Set(body.areas as string[])];
    }
    // The caller checks that each is a workflow of this project.
    if (body.agentWorkflows !== undefined) {
        if (
            !Array.isArray(body.agentWorkflows) ||
            body.agentWorkflows.length > AGENT_WORKFLOWS_MAX ||
            !body.agentWorkflows.every((w) => typeof w === "string" && /^[0-9a-f]{12}$/.test(w))
        )
            throw new HttpError(400, "project.invalidAgentWorkflows", { max: AGENT_WORKFLOWS_MAX });
        next.agentWorkflows = [...new Set(body.agentWorkflows as string[])];
    }
    return next;
}

// A value sealed with OLIMP_HOME/auth.key, as the TOTP secret; only its name leaves the API.
export interface StoredSecret {
    value: string;
    updatedAt: string;
}

const SECRET_NAME = new RegExp(`^[A-Za-z_]\\w{0,${SECRET_NAME_MAX - 1}}$`);

export function secretName(value: string): string {
    // A name agents get anyway (PATH, ANTHROPIC_API_KEY) would reach them without an integration.
    if (!SECRET_NAME.test(value) || isOlimpVariable(value) || passedToAgents(value))
        throw new HttpError(400, "secret.invalidName", { max: SECRET_NAME_MAX });
    return value;
}

// With the integrations that refer to each secret.
export async function secretsView(store: Store, repo: string) {
    const integrations = await store.integrations(repo);
    return Object.entries(await store.secrets(repo))
        .map(([name, { updatedAt }]) => ({
            name,
            updatedAt,
            usedBy: integrations.filter((i) => variablesOf(i).includes(name)).map((i) => i.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

// The references of an integration that neither a project secret nor the OLIMP process fills.
export async function unresolved(store: Store, repo: string, env = process.env) {
    const secrets = await store.secrets(repo);
    return (integration: Parameters<typeof variablesOf>[0]) =>
        variablesOf(integration).filter((name) => !(name in secrets) && env[name] === undefined);
}

export type SecretView = Awaited<ReturnType<typeof secretsView>>[number];

// shortcut: read-modify-write of one JSON column, so two admins saving at once may lose one
// change; a table of its own once several people edit one project's secrets.
export async function setSecret(
    store: Store,
    cfg: Config,
    repo: string,
    name: string,
    value: unknown,
) {
    if (typeof value !== "string" || !value || value.length > SECRET_VALUE_MAX)
        throw new HttpError(400, "secret.invalidValue", { max: SECRET_VALUE_MAX });
    const secrets = await store.secrets(repo);
    if (!(name in secrets) && Object.keys(secrets).length >= SECRETS_MAX)
        throw new HttpError(400, "secret.tooMany", { max: SECRETS_MAX });
    secrets[name] = { value: seal(cfg.home, value), updatedAt: new Date().toISOString() };
    await store.setSecrets(repo, secrets);
}

export async function deleteSecret(store: Store, repo: string, name: string): Promise<boolean> {
    const secrets = await store.secrets(repo);
    if (!(name in secrets)) return false;
    delete secrets[name];
    await store.setSecrets(repo, secrets);
    return true;
}

// The environment an agent step of the project resolves `${NAME}` references in: its secrets win
// over the OLIMP process's variables. A secret that no longer unseals (auth.key replaced) is left
// out, so the reference reports it missing.
export async function projectEnv(
    store: Store,
    cfg: Config,
    repo: string,
    env: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
    return { ...env, ...(await projectSecrets(store, cfg, repo)) };
}

// The project's secrets by name, unsealed.
export async function projectSecrets(
    store: Store,
    cfg: Pick<Config, "home">,
    repo: string,
): Promise<Record<string, string>> {
    const values: Record<string, string> = {};
    for (const [name, secret] of Object.entries(await store.secrets(repo)))
        try {
            values[name] = unseal(cfg.home, secret.value);
        } catch {
            console.warn(`secret ${name} of ${repo}: no longer unseals, left out`);
        }
    return values;
}

// A secret value, or a part of one, shorter than this is left in the text: masking every `1`,
// `#` or `}` of an output would hide it, and change what a workflow's conditions read from it,
// without hiding anything secret.
const MASKED_LINE_MIN = 4;

// A `KEY=VALUE` line of an .env file, or a `KEY: VALUE` one (YAML, a header), which only dotenv
// reads as a variable; its sign, then its value still raw.
const ENV_LINE = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*(?:\s*(=)|(:)\s)\s*(.*)$/;
// A value an .env holds as a setting, not a secret: masking it would hide every `true` or `3000`
// of an output and change what a workflow's `if` on it decides. Only short numbers (a port, a
// limit, a timeout): a longer one may be a PIN or an account number.
const PLAIN_WORD = /^(?:true|false|null|yes|no|on|off)$/i;
const PLAIN_NUMBER = /^[+-]?\d+(?:\.\d+)?$/;
const PLAIN_DIGITS_MAX = 5;

const isPlain = (value: string) =>
    PLAIN_WORD.test(value) ||
    (PLAIN_NUMBER.test(value) && value.replace(/\D/g, "").length <= PLAIN_DIGITS_MAX);

const QUOTES = `"'\``;
const expandNewlines = (value: string) => value.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
const firstLine = (rest: string) => rest.split(/\r?\n/, 1)[0] ?? "";

// Each parser below gets `rest`: the secret from just after a line's `=` to its end, so a quoted
// value runs on over the next lines to its closing quote, as when the file is loaded.

// `node --env-file`: a quoted value ends at the first same quote, on this line or a later one;
// never closed, the line is the value, its quote too. `\n` turns into a new line between double
// quotes. An unquoted value ends at the line's end or its first `#`.
function nodeValue(rest: string): string {
    const quote = rest[0] ?? "";
    if (!QUOTES.includes(quote)) return firstLine(rest).split("#", 1)[0] ?? "";
    const end = rest.indexOf(quote, 1);
    if (end === -1) return firstLine(rest);
    const value = rest.slice(1, end);
    return quote === '"' ? expandNewlines(value) : value;
}

// dotenv from npm (16), its own expression for a line and its steps after it: a quoted value runs
// on over lines to the first same quote not after a `\` (the `\` stays) and counts only when the
// line ends there or with a comment; anything else, an unclosed quote too, is the line up to its
// first `#`. Its outer quotes go, and between double quotes `\n` and `\r` turn into new lines;
// it reads the file's CRLF as LF.
const DOTENV_LINE =
    /^\s*(?:export\s+)?[\w.-]+(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/m;

function dotenvValue(rest: string): string {
    const line = `K=${rest.replace(/\r\n?/g, "\n")}`;
    const value = (DOTENV_LINE.exec(line)?.[1] ?? "").trim();
    const unquoted = value.replace(/^(['"`])([\s\S]*)\1$/gm, "$2");
    return value[0] === '"' ? expandNewlines(unquoted) : unquoted;
}

const SHELL_PARAMETER = /^\$(?:\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/;

// The shell (`set -a; . ./.env`): one word up to an unquoted blank or line end, its quotes
// removed; single quotes and double quotes run on over lines; `\` escapes the next character
// outside quotes and `"`, `\`, `$` and a backtick inside double ones, and before a line end joins
// the lines. Twice: with `$NAME`, `${…}` and `$1` as written, and expanded to nothing, as they
// are when the variable is unset. A backtick or `$(` runs a command, whose output no one can
// know: the expanded reading gives nothing then.
function shellValues(rest: string): string[] {
    let literal = "";
    let expanded: string | null = "";
    let quote = "";
    const put = (text: string) => {
        literal += text;
        if (expanded !== null) expanded += text;
    };
    for (let i = 0; i < rest.length; i++) {
        const c = rest[i] as string;
        if (quote === "'") {
            if (c === "'") quote = "";
            else put(c);
            continue;
        }
        if (c === "`" || (c === "$" && rest[i + 1] === "(")) {
            expanded = null;
            put(c);
            continue;
        }
        const parameter = c === "$" ? SHELL_PARAMETER.exec(rest.slice(i))?.[0] : undefined;
        if (parameter) {
            literal += parameter;
            i += parameter.length - 1;
        } else if (c === "\\" && rest[i + 1] === "\n") i++;
        else if (c === "\\" && rest[i + 1] === "\r" && rest[i + 2] === "\n") i += 2;
        else if (quote === '"') {
            if (c === '"') quote = "";
            else if (c === "\\" && '"\\$`'.includes(rest[i + 1] ?? "x")) put(rest[++i] as string);
            else put(c);
        } else if (c === " " || c === "\t" || c === "\n" || c === "\r") break;
        else if (c === "'" || c === '"') quote = c;
        else if (c === "\\") put(rest[++i] ?? "");
        else put(c);
    }
    return expanded === null ? [literal] : [literal, expanded];
}

// What the programs that load an .env (the shell, dotenv and `node --env-file`) may make of the
// value of each `KEY=VALUE` line of a secret, read as a whole file so a quoted value spans lines;
// each whole and line by line: a program that loaded the file prints only that, and a secret's
// value is masked however it was read.
function envValues(secret: string): string[] {
    const values = new Set<string>();
    const lines = secret.split("\n");
    lines.forEach((line, index) => {
        const found = ENV_LINE.exec(line.trim());
        const value = found?.[3];
        if (value === undefined) return;
        const rest = [value.trimStart(), ...lines.slice(index + 1)].join("\n");
        if (!rest.trim()) return;
        // The shell and node read no `KEY: VALUE` line: their words of one (`Bearer`, `default`)
        // are no secret.
        const reads = found?.[1]
            ? [nodeValue(rest), dotenvValue(rest), ...shellValues(rest)]
            : [dotenvValue(rest)];
        for (const read of reads) {
            values.add(read.trim());
            for (const part of read.split(/\r?\n/)) values.add(part.trim());
        }
    });
    return [...values].filter((value) => value && !isPlain(value));
}

// `text` with every secret value replaced by ***: each whole value, each line of a multi-line one
// (an output may print a single line of a whole .env file) and the value of each `KEY=VALUE`
// line (a program that loaded the file prints only that).
export function maskSecrets(text: string, values: Iterable<string>): string {
    const parts = new Set<string>();
    const add = (part: string | null | undefined) => {
        if (part && part.length >= MASKED_LINE_MIN) parts.add(part);
    };
    for (const value of values) {
        add(value);
        const lines = value.split(/\r?\n/);
        if (lines.length > 1) for (const line of lines) add(line.trim());
        for (const part of envValues(value)) add(part);
    }
    // Every place a part matches, overlapping or touching ones merged into one ***: masking one
    // part first would leave the rest of a part that overlaps it (`abcdef` and `defghi` in
    // `abcdefghi`).
    const found: [number, number][] = [];
    for (const part of parts)
        for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1))
            found.push([at, at + part.length]);
    found.sort((a, b) => a[0] - b[0]);
    let masked = "";
    let shown = 0;
    for (let i = 0; i < found.length; ) {
        let [start, end] = found[i] as [number, number];
        for (i++; i < found.length && (found[i] as [number, number])[0] <= end; i++)
            end = Math.max(end, (found[i] as [number, number])[1]);
        masked += `${text.slice(shown, start)}***`;
        shown = end;
    }
    return masked + text.slice(shown);
}
