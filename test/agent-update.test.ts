import assert from "node:assert/strict";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { checkAgentVersions } from "../src/agent-update.ts";
import { createApi } from "../src/api.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { claim } from "../src/jobs.ts";
import type { agentsInfo } from "../src/machine.ts";
import { listModels } from "../src/models.ts";
import { SEMVER, versionIn } from "../src/npm.ts";
import { run } from "../src/proc.ts";
import { pauseWorker, workerPaused } from "../src/runner.ts";
import { openStore } from "./fixtures.ts";

type AgentInfo = Awaited<ReturnType<typeof agentsInfo>>[number];

const PKG = "@anthropic-ai/claude-code";
const root = mkdtempSync(join(tmpdir(), "olimp-agent-update-"));
const servers: Server[] = [];
after(() => {
    for (const server of servers) server.close();
    rmSync(root, { recursive: true, force: true });
});

// A fake npm first on PATH: `root -g` names a global folder of its own, `install --global
// <pkg>@<version>` writes a package whose cli.js answers --version with that version (or 0.0.1
// with a file broken-<version> beside it; a file fail-<version> makes the install fail).
const fakes = join(root, "bin");
const global = join(root, "global", "lib", "node_modules");
const npmLog = join(root, "npm.log");
mkdirSync(fakes, { recursive: true });
mkdirSync(global, { recursive: true });
writeFileSync(
    join(fakes, "npm"),
    `#!/bin/sh
echo "$*" >> "${npmLog}"
case "$1" in
root) echo "${global}" ;;
install)
    spec="$3"; ver="\${spec##*@}"; pkg="\${spec%@*}"
    if [ -e "${root}/fail-$ver" ]; then echo "npm ERR! 404 $spec" >&2; exit 1; fi
    answer="$ver"; [ -e "${root}/broken-$ver" ] && answer="0.0.1"
    d="${global}/$pkg"; rm -rf "$d"; mkdir -p "$d"
    printf '{"name":"%s","version":"%s"}\\n' "$pkg" "$ver" > "$d/package.json"
    printf '#!/bin/sh\\necho "%s (Claude Code)"\\n' "$answer" > "$d/cli.js"
    chmod +x "$d/cli.js" ;;
esac
`,
);
chmodSync(join(fakes, "npm"), 0o755);
process.env.PATH = `${fakes}:${process.env.PATH}`;

// npm's link to the package's cli.js, as `npm i -g` makes it.
const claude = join(root, "global", "bin", "claude");
mkdirSync(join(root, "global", "bin"));
assert.equal((await run(join(fakes, "npm"), ["install", "--global", `${PKG}@2.1.337`])).code, 0);
symlinkSync(join(global, PKG, "cli.js"), claude);

// The registry: the version each package's `latest` has, or unreachable.
let registry: Record<string, string> | "down" = {};
const realFetch = globalThis.fetch;
mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const prefix = "https://registry.npmjs.org/";
    if (!url.startsWith(prefix)) return realFetch(input, init);
    if (registry === "down") throw new TypeError("fetch failed");
    const pkg = url.slice(prefix.length).replace(/\/latest$/, "");
    const version = registry[pkg];
    return version
        ? new Response(JSON.stringify({ name: pkg, version }), { status: 200 })
        : new Response("{}", { status: 404 });
});

interface Reply {
    status: number;
    json: Record<string, unknown>;
}

async function setup(change: Partial<Config> = {}) {
    const home = mkdtempSync(join(root, "home-"));
    const store = await openStore(home);
    await store.addRepo("demo", "main", null, "acme/demo");
    const cfg: Config = { ...loadConfig({ OLIMP_HOME: home }), claude, ...change };
    const server = createApi(store, cfg);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const call = (method: string, path: string, token?: string, body: object = {}) =>
        new Promise<Reply>((resolve, reject) => {
            const data = method === "GET" ? undefined : JSON.stringify(body);
            const req = request(
                {
                    host: "127.0.0.1",
                    port,
                    method,
                    path,
                    headers: {
                        host: `127.0.0.1:${port}`,
                        ...(data
                            ? {
                                  "content-type": "application/json",
                                  "content-length": String(Buffer.byteLength(data)),
                              }
                            : {}),
                        ...(token ? { authorization: `Bearer ${token}` } : {}),
                    },
                },
                (res) => {
                    let text = "";
                    res.on("data", (chunk) => {
                        text += chunk;
                    });
                    res.on("end", () =>
                        resolve({ status: res.statusCode ?? 0, json: JSON.parse(text || "null") }),
                    );
                },
            );
            req.on("error", reject);
            req.end(data);
        });
    return { store, cfg, call };
}

type Call = Awaited<ReturnType<typeof setup>>["call"];

const claudeInfo = async (call: Call, token?: string) =>
    ((await call("GET", "/api/agents", token)).json as unknown as AgentInfo[]).find(
        (a) => a.agent === "claude",
    );

const installed = () =>
    (JSON.parse(readFileSync(join(global, PKG, "package.json"), "utf8")) as { version: string })
        .version;

const answered = async () => (await run(claude, ["--version"])).stdout.trim();

const update = (call: Call, token?: string) => call("POST", "/api/agents/claude/update", token);

test("versions are read strictly: nothing but a version number reaches npm", () => {
    assert.equal(versionIn("2.1.354 (Claude Code)"), "2.1.354");
    assert.equal(versionIn("codex-cli 0.98.0"), "0.98.0");
    assert.equal(versionIn("v1.2.3-beta.1\n"), "1.2.3-beta.1");
    assert.equal(versionIn("no version"), null);
    for (const ok of ["2.1.354", "0.0.1", "1.0.0-rc.1"]) assert.ok(SEMVER.test(ok), ok);
    for (const bad of ["1.0.0; rm -rf /", "--global", "1.0", "01.0.0", "1.0.0 ", "latest"])
        assert.equal(SEMVER.test(bad), false, bad);
});

test("the list says npm's newer version, the same one, or unknown when the registry fails", async () => {
    const { call } = await setup();
    const before = await claudeInfo(call);
    assert.equal(before?.update?.newer, null, "not checked yet: unknown");
    assert.equal(before?.update?.updatable, true);
    assert.equal(before?.update?.package, PKG);
    registry = { [PKG]: "2.1.354" };
    await checkAgentVersions();
    const newer = await claudeInfo(call);
    assert.equal(newer?.version, "2.1.337 (Claude Code)");
    assert.deepEqual([newer?.update?.latest, newer?.update?.newer], ["2.1.354", true]);
    registry = { [PKG]: "2.1.337" };
    await checkAgentVersions();
    assert.equal((await claudeInfo(call))?.update?.newer, false);
    registry = "down";
    await checkAgentVersions();
    const unknown = await claudeInfo(call);
    assert.deepEqual([unknown?.update?.latest, unknown?.update?.newer], [null, null]);
    assert.match(unknown?.update?.error ?? "", /unreachable/);
    // Junie and Cursor are not installed from npm.
    const all = (await call("GET", "/api/agents")).json as unknown as AgentInfo[];
    assert.equal(all.find((a) => a.agent === "junie")?.update, null);
});

test("only an admin updates an agent; a member is refused and nothing is installed", async () => {
    const { call } = await setup();
    const first = await call("POST", "/api/users", undefined, { name: "ada" });
    const admin = (first.json.token as { token: string }).token;
    const made = await call("POST", "/api/users", admin, { name: "bob", role: "member" });
    const member = (made.json.token as { token: string }).token;
    registry = { [PKG]: "2.1.354" };
    rmSync(npmLog, { force: true });
    const refused = await update(call, member);
    assert.deepEqual([refused.status, refused.json.code], [403, "auth.adminOnly"]);
    assert.equal(existsSync(npmLog), false);
    assert.equal(workerPaused(), false);
    assert.equal(installed(), "2.1.337");
});

test("an update is refused while a job runs, and the worker runs again", async () => {
    const { call, store } = await setup();
    registry = { [PKG]: "2.1.354" };
    const task = await call("POST", "/api/tasks", undefined, { repo: "demo", title: "Do" });
    const job = await claim(store, "task", task.json.id as string, null);
    assert.ok(job);
    try {
        const busy = await update(call);
        assert.deepEqual([busy.status, busy.json.code], [409, "agentUpdate.busy"]);
        assert.match(busy.json.error as string, /Agents are working now/);
        assert.equal(workerPaused(), false);
        assert.equal(installed(), "2.1.337");
    } finally {
        job.done();
    }
    // While OLIMP updates or restarts itself the worker stays paused.
    pauseWorker(true);
    try {
        assert.equal((await update(call)).json.code, "agentUpdate.busy");
        assert.equal(workerPaused(), true);
    } finally {
        pauseWorker(false);
    }
});

test("an update is refused for a binary outside npm's global folder", async () => {
    const elsewhere = join(root, "elsewhere", "claude");
    mkdirSync(join(root, "elsewhere"));
    writeFileSync(elsewhere, '#!/bin/sh\necho "2.1.337 (Claude Code)"\n');
    chmodSync(elsewhere, 0o755);
    const { call } = await setup({ claude: elsewhere });
    registry = { [PKG]: "2.1.354" };
    await checkAgentVersions();
    const info = await claudeInfo(call);
    assert.deepEqual([info?.update?.newer, info?.update?.updatable], [true, false]);
    const refused = await update(call);
    assert.deepEqual([refused.status, refused.json.code], [409, "agentUpdate.notNpm"]);
    assert.match(refused.json.error as string, /npm i -g @anthropic-ai\/claude-code/);
    assert.equal(workerPaused(), false);
    const missing = await setup({ claude: join(root, "nowhere", "claude") });
    const none = await update(missing.call);
    assert.equal(none.json.code, "agentUpdate.notNpm");
    assert.equal(installed(), "2.1.337");
});

test("an update refuses a registry answer that is not a version", async () => {
    const { call } = await setup();
    rmSync(npmLog, { force: true });
    for (const version of ["2.1.999; touch /tmp/pwned", "--global"]) {
        registry = { [PKG]: version };
        const refused = await update(call);
        assert.deepEqual([refused.status, refused.json.code], [502, "agentUpdate.registry"]);
    }
    registry = "down";
    assert.equal((await update(call)).json.code, "agentUpdate.registry");
    assert.doesNotMatch(readFileSync(npmLog, "utf8"), /install/);
    assert.equal(workerPaused(), false);
});

test("an admin updates the agent to npm's exact version, then it is up to date", async () => {
    const { call } = await setup();
    const first = await call("POST", "/api/users", undefined, { name: "ada" });
    const admin = (first.json.token as { token: string }).token;
    registry = { [PKG]: "2.1.354" };
    rmSync(npmLog, { force: true });
    const done = await update(call, admin);
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.deepEqual(done.json, { agent: "claude", version: "2.1.354", previous: "2.1.337" });
    assert.match(
        readFileSync(npmLog, "utf8"),
        /^install --global @anthropic-ai\/claude-code@2\.1\.354$/m,
    );
    assert.equal(await answered(), "2.1.354 (Claude Code)");
    assert.equal(workerPaused(), false);
    const info = await claudeInfo(call, admin);
    assert.deepEqual([info?.version, info?.update?.newer], ["2.1.354 (Claude Code)", false]);
    const again = await update(call, admin);
    assert.deepEqual([again.status, again.json.code], [409, "agentUpdate.upToDate"]);
});

test("an update whose CLI does not answer with the new version installs the previous one again", async () => {
    const { call } = await setup();
    registry = { [PKG]: "2.1.400" };
    writeFileSync(join(root, "broken-2.1.400"), "");
    rmSync(npmLog, { force: true });
    const failed = await update(call);
    assert.deepEqual([failed.status, failed.json.code], [500, "agentUpdate.failed"]);
    assert.match(
        failed.json.error as string,
        /did not answer 2\.1\.400.*2\.1\.354 is installed again/,
    );
    assert.deepEqual(readFileSync(npmLog, "utf8").trim().split("\n").slice(-2), [
        `install --global ${PKG}@2.1.400`,
        `install --global ${PKG}@2.1.354`,
    ]);
    assert.equal(installed(), "2.1.354");
    assert.equal(await answered(), "2.1.354 (Claude Code)");
    assert.equal(workerPaused(), false);
    // An install npm itself fails is rolled back the same way.
    registry = { [PKG]: "2.1.401" };
    writeFileSync(join(root, "fail-2.1.401"), "");
    const npmFailed = await update(call);
    assert.equal(npmFailed.json.code, "agentUpdate.failed");
    assert.match(npmFailed.json.error as string, /npm ERR! 404/);
    assert.equal(await answered(), "2.1.354 (Claude Code)");
    assert.equal(workerPaused(), false);
});

test("the model list is asked again once the CLI changes, not before", async () => {
    const dir = mkdtempSync(join(root, "models-"));
    const bin = join(dir, "claude");
    const asked = join(dir, "asked");
    const fake = (label: string) => {
        const next = join(dir, "claude.new");
        writeFileSync(
            next,
            `#!/bin/sh
echo asked >> "${asked}"
read line
echo '{"type":"control_response","response":{"subtype":"success","request_id":"olimp-list-models","response":{"models":[{"value":"opus","displayName":"${label}"}]}}}'
# Like the CLI, it waits for its input to end.
read rest
`,
        );
        chmodSync(next, 0o755);
        // npm writes a new file: a new inode, whatever its mtime.
        renameSync(next, bin);
    };
    fake("Opus 5.5");
    const none = join(root, "none", "x");
    const cfg: Config = {
        ...loadConfig({ OLIMP_HOME: dir }),
        claude: bin,
        codex: none,
        opencode: none,
        cursor: none,
    };
    const labels = async () => (await listModels(cfg, dir)).map((m) => m.label);
    const times = () => readFileSync(asked, "utf8").trim().split("\n").length;
    assert.deepEqual(await labels(), ["Opus 5.5"]);
    assert.deepEqual(await labels(), ["Opus 5.5"]);
    assert.equal(times(), 1, "kept while the CLI is the same");
    fake("Opus 5.6");
    assert.deepEqual(await labels(), ["Opus 5.6"]);
    assert.equal(times(), 2);
});
