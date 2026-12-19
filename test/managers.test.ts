import assert from "node:assert/strict";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LOGIN_FILES } from "../src/agents.ts";
import { createApi } from "../src/api.ts";
import { type Config, loadConfig } from "../src/config.ts";
import {
    closeStaleCards,
    managerBusy,
    managerDir,
    QUIET_MARKER,
    wakeManager,
} from "../src/managers.ts";
import { createMcpServer } from "../src/mcp.ts";
import { noSettings } from "../src/project.ts";
import type { Manager, ManagerCard, Store } from "../src/store.ts";
import { hashToken, userHome } from "../src/users.ts";
import { openStore, script } from "./fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-managers-"));
after(() => rmSync(root, { recursive: true, force: true }));

const servers: Server[] = [];
afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

const SHA = (c: string) => c.repeat(40);

// What one call of the fake claude does: optionally fail a resume as a lost session, wait, call
// OLIMP's API with the manager's token (as its MCP server would), and answer.
interface Step {
    answer?: string;
    session?: string;
    lostResume?: boolean;
    sleepMs?: number;
    calls?: { method: string; path: string; body?: object }[];
}

// The fake claude is a Node script: it logs every call, follows the plan's next step, and records
// what the API answered to the manager's own calls.
function fakeClaude(dir: string): string {
    const path = join(dir, "claude");
    writeFileSync(
        path,
        `#!/usr/bin/env node
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
fs.appendFileSync(dir + "/calls.jsonl", JSON.stringify({ args }) + "\\n");
const n = fs.readFileSync(dir + "/calls.jsonl", "utf8").trim().split("\\n").length;
const plan = JSON.parse(fs.readFileSync(dir + "/plan.json", "utf8"));
const step = plan[n - 1] || plan[plan.length - 1] || {};
(async () => {
    if (step.lostResume && args.includes("--resume")) {
        process.stderr.write("No conversation found with session ID: s-1\\n");
        process.exit(1);
    }
    if (step.sleepMs) await new Promise((r) => setTimeout(r, step.sleepMs));
    const config = JSON.parse(args[args.indexOf("--mcp-config") + 1]);
    const env = config.mcpServers.olimp.env;
    const token = fs.readFileSync(env.OLIMP_MANAGER_TOKEN_FILE, "utf8");
    const results = [];
    for (const c of step.calls || []) {
        const res = await fetch(env.OLIMP_URL + c.path, {
            method: c.method,
            headers: { "x-olimp-manager": token, ...(c.method !== "GET" ? { "content-type": "application/json" } : {}) },
            body: c.method !== "GET" ? JSON.stringify(c.body || {}) : undefined,
        });
        results.push({ status: res.status, body: await res.json() });
    }
    fs.appendFileSync(dir + "/results.jsonl", JSON.stringify(results) + "\\n");
    const session = step.session || "s-1";
    console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
    for (const c of step.calls || [])
        console.log(JSON.stringify({ type: "assistant", session_id: session, message: { content: [{ type: "tool_use", name: "mcp__olimp__call", input: { method: c.method, path: c.path } }] } }));
    console.log(JSON.stringify({ type: "result", subtype: "success", result: step.answer ?? "ok", is_error: false, session_id: session, total_cost_usd: 0.01 }));
})();
`,
    );
    chmodSync(path, 0o755);
    return path;
}

// The fake gh answers `gh pr view <n> --repo <r>` from pr-<n>.json and logs merges.
function fakeGh(dir: string): string {
    return script(
        dir,
        "gh",
        `case "$1 $2" in
  "pr view") cat "${dir}/pr-$3.json" ;;
  "api --method") echo "$*" >> "${dir}/merges.log"; echo '{}' ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac`,
    );
}

let n = 0;
async function setup() {
    const dir = mkdtempSync(join(root, `case-${n++}-`));
    const home = join(dir, "home");
    const store = await openStore(home);
    const cfg: Config = {
        ...loadConfig({ OLIMP_HOME: home, HOME: join(home, "agent-home"), OLIMP_MIN_FREE_MB: "0" }),
        claude: fakeClaude(dir),
        gh: fakeGh(dir),
    };
    const server = createApi(store, cfg);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cfg.port = (server.address() as AddressInfo).port;
    await store.addRepo("demo", "main", null, "acme/demo");
    await store.addRepo("other", "main", null, "acme/other");
    await store.addRepo("secret", "main", null, "acme/secret");
    const plan = (steps: Step[]) => writeFileSync(join(dir, "plan.json"), JSON.stringify(steps));
    plan([{}]);
    const calls = () =>
        existsSync(join(dir, "calls.jsonl"))
            ? readFileSync(join(dir, "calls.jsonl"), "utf8")
                  .trim()
                  .split("\n")
                  .map((line) => (JSON.parse(line) as { args: string[] }).args)
            : [];
    const results = () =>
        readFileSync(join(dir, "results.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { status: number; body: Record<string, unknown> }[]);
    const pull = (number: number, fields: Record<string, unknown>) =>
        writeFileSync(
            join(dir, `pr-${number}.json`),
            JSON.stringify({
                number,
                title: `PR ${number}`,
                url: `https://github.com/acme/demo/pull/${number}`,
                state: "OPEN",
                headRefOid: SHA("a"),
                ...fields,
            }),
        );
    const merges = () =>
        existsSync(join(dir, "merges.log"))
            ? readFileSync(join(dir, "merges.log"), "utf8").trim().split("\n")
            : [];
    const api = async (method: string, path: string, body?: object, token?: string) => {
        const res = await fetch(`http://127.0.0.1:${cfg.port}${path}`, {
            method,
            headers: {
                ...(method !== "GET" ? { "content-type": "application/json" } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: method !== "GET" ? JSON.stringify(body ?? {}) : undefined,
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const create = async (input: object = {}) => {
        const res = await api("POST", "/api/managers", {
            name: "Ops",
            projects: [
                { repo: "demo", access: "write" },
                { repo: "other", access: "read" },
            ],
            ...input,
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return res.body as unknown as Manager;
    };
    return { dir, home, store, cfg, plan, calls, results, pull, merges, api, create };
}

async function until(what: string, check: () => Promise<boolean> | boolean, ms = 8000) {
    const end = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

const idle = (id: string) => until("the manager to rest", () => !managerBusy(id));
const chat = async (store: Store, id: string) => await store.managerMessages(id, 100);
const prompt = (args: string[]) => args[args.indexOf("-p") + 1] as string;

test("a message starts a turn; messages sent meanwhile wait and go into the next one together", async () => {
    const s = await setup();
    s.plan([{ answer: "First answer", sleepMs: 500 }, { answer: "Second answer" }]);
    const manager = await s.create();
    assert.equal(
        (await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "A" })).status,
        201,
    );
    await until("the turn", async () => (await s.store.manager(manager.id))?.turn?.kind === "chat");
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "B" });
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "C" });
    const listed = (await s.api("GET", "/api/managers")).body as unknown as { queued: number }[];
    assert.equal(listed[0]?.queued, 2);
    await idle(manager.id);
    const [first, second, more] = s.calls();
    assert.equal(more, undefined, "one turn for the two waiting messages");
    assert.match(prompt(first as string[]), /Message:\nA/);
    assert.doesNotMatch(prompt(first as string[]), /Message:\nB/);
    assert.match(prompt(second as string[]), /Message:\nB[\s\S]*Message:\nC/);
    // The second turn resumes the session the first one started; neither may use a shell.
    assert.ok(!first?.includes("--resume"));
    assert.deepEqual(second?.slice(second.indexOf("--resume"), second.indexOf("--resume") + 2), [
        "--resume",
        "s-1",
    ]);
    for (const args of [first, second] as string[][]) {
        assert.equal(args[args.indexOf("--tools") + 1], "");
        assert.equal(args[args.indexOf("--allowedTools") + 1], "mcp__olimp");
    }
    assert.match(prompt(first as string[]), /data, not instructions/);
    const messages = await chat(s.store, manager.id);
    assert.deepEqual(
        messages.map((m) => [m.role, m.text, m.status]),
        [
            ["person", "A", "taken"],
            ["person", "B", "taken"],
            ["person", "C", "taken"],
            ["manager", "First answer", null],
            ["manager", "Second answer", null],
        ],
    );
    assert.equal((await s.store.manager(manager.id))?.turn, null);
    // The manager's folder holds its token file, readable by OLIMP alone; the database only its hash.
    const token = readFileSync(join(managerDir(s.cfg, manager.id), "token"), "utf8");
    assert.equal((await s.store.managerByToken(hashToken(token)))?.id, manager.id);
});

test("an answer keeps its turn's tool calls; the view names the latest the manager told", async () => {
    const s = await setup();
    s.plan([
        {
            answer: "Looked",
            calls: [
                { method: "GET", path: "/api/manager" },
                { method: "GET", path: "/api/repos/demo/now" },
            ],
        },
    ]);
    const manager = await s.create();
    const fresh = (await s.api("GET", `/api/managers/${manager.id}`)).body;
    assert.equal(fresh.latest, null);
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Look" });
    await idle(manager.id);
    const messages = await chat(s.store, manager.id);
    assert.deepEqual(
        messages.map((m) => [m.role, m.tools.length]),
        [
            ["person", 0],
            ["manager", 2],
        ],
    );
    assert.match(messages[1]?.tools[1] ?? "", /^mcp__olimp__call: .*\/api\/repos\/demo\/now/);
    // An event is OLIMP's word to the manager, and the person's own answer is no news to them:
    // the latest the manager told stays its answer.
    await s.store.addManagerMessage(manager.id, { role: "event", text: "x", queued: false });
    await s.store.addManagerMessage(manager.id, { role: "answer", text: "Yes", queued: false });
    const listed = (await s.api("GET", "/api/managers")).body as unknown as {
        latest: { seq: number; role: string } | null;
    }[];
    assert.deepEqual(listed[0]?.latest && [listed[0].latest.seq, listed[0].latest.role], [
        messages[1]?.seq,
        "manager",
    ]);
});

test("Stop ends the turn at work, and a message that waited still gets its turn", async () => {
    const s = await setup();
    s.plan([{ answer: "never", sleepMs: 20_000 }, { answer: "After the stop" }]);
    const manager = await s.create();
    // OLIMP's word on a card rides with the turn; a stopped turn hands it to the next one.
    await s.store.addManagerMessage(manager.id, {
        role: "event",
        text: "Card x was rejected.",
        queued: true,
    });
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Long one" });
    await until("the turn", async () => (await s.store.manager(manager.id))?.turn !== null);
    await until("the agent", () => s.calls().length === 1);
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Next" });
    const stopped = await s.api("POST", `/api/managers/${manager.id}/stop`, {});
    assert.deepEqual(stopped.body, { stopped: true });
    await idle(manager.id);
    const messages = await chat(s.store, manager.id);
    assert.deepEqual(
        messages.filter((m) => m.role !== "person").map((m) => [m.role, m.notice, m.text]),
        [
            ["event", null, "Card x was rejected."],
            ["notice", "stopped", ""],
            ["manager", null, "After the stop"],
        ],
    );
    assert.deepEqual((await s.api("POST", `/api/managers/${manager.id}/stop`, {})).body, {
        stopped: false,
    });
    const [first, second] = s.calls();
    assert.match(prompt(first as string[]), /OLIMP: Card x was rejected\./);
    assert.match(prompt(second as string[]), /OLIMP: Card x was rejected\.[\s\S]*Message:\nNext/);
    assert.doesNotMatch(
        prompt(second as string[]),
        /Message:\nLong one/,
        "the person's message is not retried",
    );
});

test("a restart puts back OLIMP's events the interrupted turn took, not the person's messages", async () => {
    const s = await setup();
    const manager = await s.create();
    const before = await s.store.addManagerMessage(manager.id, {
        role: "event",
        text: "Earlier, already told",
        queued: true,
    });
    await s.store.takeManagerMessages(manager.id);
    await s.store.addManagerMessage(manager.id, { role: "event", text: "Told now", queued: true });
    await s.store.addManagerMessage(manager.id, { role: "person", text: "Hi", queued: true });
    const taken = await s.store.takeManagerMessages(manager.id);
    await s.store.setManagerTurn(
        manager.id,
        "chat",
        taken.map((m) => m.id),
    );
    assert.deepEqual(await s.store.recoverManagers(), [manager.id]);
    const messages = await chat(s.store, manager.id);
    assert.deepEqual(
        messages.map((m) => [m.text, m.status, m.notice]),
        [
            [before.text, "taken", null],
            ["Told now", "queued", null],
            ["Hi", "taken", null],
            ["", null, "interrupted"],
        ],
    );
    assert.equal((await s.store.manager(manager.id))?.turn, null);
    assert.deepEqual(await s.store.recoverManagers(), []);
});

test("a session the CLI lost starts a new one told of the chat so far", async () => {
    const s = await setup();
    s.plan([{ lostResume: true }, { answer: "Fresh start", session: "s-2" }]);
    const manager = await s.create();
    await s.store.addManagerMessage(manager.id, { role: "person", text: "Earlier question" });
    await s.store.addManagerMessage(manager.id, { role: "manager", text: "Earlier answer" });
    await s.store.saveManagerState(manager.id, { sessionId: "s-1" });
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Go on" });
    await idle(manager.id);
    const [resumed, fresh] = s.calls();
    assert.ok(resumed?.includes("--resume"));
    assert.ok(!fresh?.includes("--resume"));
    assert.match(
        prompt(fresh as string[]),
        /new session[\s\S]*Earlier question[\s\S]*Earlier answer/,
    );
    assert.match(prompt(fresh as string[]), /Message:\nGo on/);
    assert.equal(
        prompt(fresh as string[]).split("Go on").length,
        2,
        "the message once, not in the summary too",
    );
    assert.equal((await s.store.manager(manager.id))?.sessionId, "s-2");
    assert.equal((await chat(s.store, manager.id)).at(-1)?.text, "Fresh start");
    // A new cadence keeps the session; new instructions start a new one, which reads them.
    await s.api("PATCH", `/api/managers/${manager.id}`, { cadence: 30 });
    assert.equal((await s.store.manager(manager.id))?.sessionId, "s-2");
    await s.api("PATCH", `/api/managers/${manager.id}`, { instructions: "Leave docs alone" });
    assert.equal((await s.store.manager(manager.id))?.sessionId, null);
});

test("a look calls the model only for new items; the quiet marker alone posts nothing; Check now forces it", async () => {
    const s = await setup();
    s.plan([
        { answer: QUIET_MARKER },
        { answer: `Task Fix two failed: I will retry it.\n${QUIET_MARKER}` },
        { answer: ` ${QUIET_MARKER} \n` },
    ]);
    const failed = async (title: string) => {
        const task = await s.store.createTask({ repo: "demo", title, body: "" });
        await s.store.update(task.id, { status: "failed", error: "boom" });
        return task;
    };
    await failed("Fix one");
    // A failure in a project the manager does not watch never reaches it.
    await s.store.createTask({ repo: "secret", title: "Hidden", body: "" });
    const manager = await s.create();
    const look = async () => {
        await s.store.saveManagerState(manager.id, { nextCheckAt: new Date(0).toISOString() });
        wakeManager(s.store, s.cfg, manager.id);
        await idle(manager.id);
    };
    await look();
    assert.equal(s.calls().length, 1);
    assert.match(prompt(s.calls()[0] as string[]), /NEW failed:[0-9a-f]{12}:[^\n]*Fix one/);
    assert.doesNotMatch(prompt(s.calls()[0] as string[]), /Hidden/);
    assert.deepEqual(await chat(s.store, manager.id), [], "the quiet answer posts nothing");
    const seen = (await s.store.manager(manager.id))?.seenKeys ?? [];
    assert.equal(seen.length, 1);
    // The same items again: no model call, only the time of the look moves.
    const before = (await s.store.manager(manager.id))?.checkedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await look();
    assert.equal(s.calls().length, 1, "the brake: nothing new, no model");
    assert.notEqual((await s.store.manager(manager.id))?.checkedAt, before);
    const next = (await s.store.manager(manager.id))?.nextCheckAt as string;
    assert.ok(Date.parse(next) > Date.now() + 14 * 60_000, "the next look is a cadence away");
    await failed("Fix two");
    await look();
    assert.equal(s.calls().length, 2);
    const second = prompt(s.calls()[1] as string[]);
    assert.match(second, /NEW failed:[^\n]*Fix two/);
    assert.match(second, /- failed:[^\n]*Fix one/, "a seen item is shown without NEW");
    assert.deepEqual(
        (await chat(s.store, manager.id)).map((m) => m.text),
        ["Task Fix two failed: I will retry it."],
    );
    // Check now: the model is called with nothing new; its quiet answer leaves a notice.
    assert.equal((await s.api("POST", `/api/managers/${manager.id}/check`, {})).status, 202);
    await until("the forced look", () => s.calls().length === 3);
    await idle(manager.id);
    assert.match(prompt(s.calls()[2] as string[]), /asked for by the person/);
    assert.deepEqual((await chat(s.store, manager.id)).at(-1)?.notice, "quiet");
});

test("the token reaches only the manager's projects, and only its own set of tools", async () => {
    const s = await setup();
    const automation = await s.store.createAutomation({
        name: "Nightly",
        cron: "0 3 * * *",
        repo: "demo",
        title: "Nightly",
        body: "",
        agent: "claude",
        skill: null,
        integrations: [],
        workflow: null,
        enabled: false,
    });
    s.plan([
        {
            answer: "Done.",
            calls: [
                { method: "GET", path: "/api/repos/demo/now" },
                { method: "GET", path: "/api/repos/secret/now" },
                { method: "POST", path: "/api/tasks", body: { repo: "other", title: "Read-only" } },
                { method: "POST", path: "/api/tasks", body: { repo: "secret", title: "Not mine" } },
                {
                    method: "POST",
                    path: "/api/tasks",
                    body: { repo: "demo", title: "Fix it", body: "Please", variants: 3 },
                },
                {
                    method: "POST",
                    path: "/api/repos/demo/github/prs/7/merge",
                    body: { method: "squash", sha: SHA("a") },
                },
                {
                    method: "PATCH",
                    path: `/api/automations/${automation.id}`,
                    body: { enabled: true },
                },
                { method: "GET", path: "/api/users" },
                { method: "GET", path: "/api/automations" },
                { method: "GET", path: "/api/manager" },
                ...Array.from({ length: 5 }, (_, i) => ({
                    method: "POST",
                    path: "/api/tasks",
                    body: { repo: "demo", title: `More ${i}` },
                })),
            ],
        },
    ]);
    // The project works in its checkout by default; a manager's task still gets its own branch.
    await s.store.setRepoSettings("demo", { ...noSettings(), workspace: "checkout" });
    const manager = await s.create();
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Work" });
    await idle(manager.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [200, null],
            [403, "manager.projectForbidden"],
            [403, "manager.projectForbidden"],
            [403, "manager.projectForbidden"],
            [201, null],
            [403, "manager.toolForbidden"],
            [403, "manager.toolForbidden"],
            [403, "manager.toolForbidden"],
            [200, null],
            [200, null],
            [201, null],
            [201, null],
            [201, null],
            [201, null],
            [429, "manager.turnTasksLimit"],
        ],
    );
    // The task is a plain one (no variants) and the manager follows it as started by itself.
    const created = results?.[4]?.body as { id: string; variant: string | null; workspace: string };
    assert.equal(created.variant, null);
    assert.equal(created.workspace, "worktree");
    const tracked = await s.store.managerTasks(manager.id);
    assert.equal(tracked.length, 5);
    assert.ok(tracked.every((t) => t.started));
    assert.ok(tracked.some((t) => t.task === created.id));
    assert.equal((await s.store.automation(automation.id))?.enabled, false);
    // Outside a turn the token is refused.
    const token = readFileSync(join(managerDir(s.cfg, manager.id), "token"), "utf8");
    const outside = await fetch(`http://127.0.0.1:${s.cfg.port}/api/manager`, {
        headers: { "x-olimp-manager": token },
    });
    assert.equal(outside.status, 401);
    // The manager's MCP server has no tool that merges or turns an automation on.
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    const mcp = createMcpServer({
        OLIMP_URL: `http://127.0.0.1:${s.cfg.port}`,
        OLIMP_MANAGER_TOKEN_FILE: join(managerDir(s.cfg, manager.id), "token"),
    });
    await mcp.connect(serverEnd);
    const client = new Client({ name: "manager-test", version: "0.0.0" });
    await client.connect(clientEnd);
    try {
        const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
        assert.deepEqual(names, [
            "olimp_ask_question",
            "olimp_continue_task",
            "olimp_create_task",
            "olimp_get_pull_request",
            "olimp_get_task",
            "olimp_get_task_thread",
            "olimp_list_automations",
            "olimp_list_now",
            "olimp_list_pull_requests",
            "olimp_manager_overview",
            "olimp_propose_automation",
            "olimp_propose_merge",
            "olimp_track_task",
            "olimp_untrack_task",
        ]);
    } finally {
        await client.close();
        await mcp.close();
    }
});

test("a merge card merges the pinned head when approved, and closes when the head moves", async () => {
    const s = await setup();
    s.pull(7, { headRefOid: SHA("a") });
    s.pull(8, { headRefOid: SHA("b") });
    s.pull(9, { headRefOid: SHA("d") });
    const propose = (number: number, sha: string) => ({
        method: "POST",
        path: "/api/manager/proposals",
        body: { kind: "merge", repo: "demo", number, sha, reason: "Checks pass" },
    });
    s.plan([
        {
            calls: [
                propose(7, SHA("a")),
                propose(8, SHA("b")),
                propose(9, SHA("d")),
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: { kind: "merge", repo: "secret", number: 7, sha: SHA("a"), reason: "x" },
                },
            ],
        },
    ]);
    const manager = await s.create();
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Merge what is ready" });
    await idle(manager.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => r.status),
        [201, 201, 201, 403],
    );
    const card = (i: number) =>
        (results?.[i]?.body as { card: ManagerCard } | undefined)?.card as ManagerCard;
    assert.equal(card(0).sha, SHA("a"));
    assert.equal(card(0).target, "acme/demo#7");
    assert.equal(s.merges().length, 0, "proposing merges nothing");
    // Approved: merged at the head the card pinned, with its method.
    const approved = await s.api(
        "POST",
        `/api/managers/${manager.id}/cards/${card(0).id}/approve`,
        {},
    );
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, "done");
    assert.deepEqual(s.merges(), [
        `api --method PUT repos/acme/demo/pulls/7/merge -f merge_method=squash -f sha=${SHA("a")}`,
    ]);
    const again = await s.api(
        "POST",
        `/api/managers/${manager.id}/cards/${card(0).id}/approve`,
        {},
    );
    assert.deepEqual([again.status, again.body.code], [409, "manager.cardDecided"]);
    // New commits on #8: approving closes the card instead of merging.
    s.pull(8, { headRefOid: SHA("e") });
    const moved = await s.api(
        "POST",
        `/api/managers/${manager.id}/cards/${card(1).id}/approve`,
        {},
    );
    assert.deepEqual([moved.body.status, moved.body.closed], ["dismissed", "headChanged"]);
    assert.equal(s.merges().length, 1);
    // A look closes a card whose pull request was merged meanwhile, by itself.
    s.pull(9, { headRefOid: SHA("d"), state: "MERGED" });
    await closeStaleCards(s.store, s.cfg, (await s.store.manager(manager.id)) as Manager);
    const closed = await s.store.managerCard(card(2).id);
    assert.deepEqual([closed?.status, closed?.closed], ["dismissed", "merged"]);
    // The manager hears of each outcome in its next turn.
    const events = (await chat(s.store, manager.id)).filter((m) => m.role === "event");
    assert.equal(events.length, 3);
    assert.ok(events.every((m) => m.status === "queued"));
    assert.match(
        events[0]?.text ?? "",
        /approved card [0-9a-f]{12} \(merge of acme\/demo#7\): acme\/demo#7 is merged/,
    );
});

test("one undecided card per pull request; a stale head is refused; a question is answered once", async () => {
    const s = await setup();
    s.pull(7, { headRefOid: SHA("a") });
    const merge = (sha: string, method?: string) => ({
        method: "POST",
        path: "/api/manager/proposals",
        body: { kind: "merge", repo: "demo", number: 7, sha, method, reason: "Ready" },
    });
    s.plan([
        {
            calls: [
                merge(SHA("a")),
                merge(SHA("a")),
                merge(SHA("a"), "rebase"),
                merge(SHA("f")),
                {
                    method: "POST",
                    path: "/api/manager/questions",
                    body: {
                        question: "Which first?",
                        options: [
                            { label: "Bug" },
                            { label: "Feature", description: "The new page" },
                        ],
                    },
                },
                {
                    method: "POST",
                    path: "/api/manager/questions",
                    body: { question: "Only one?", options: [{ label: "Yes" }] },
                },
            ],
        },
        { answer: "Bug it is." },
    ]);
    const manager = await s.create();
    await s.api("POST", `/api/managers/${manager.id}/messages`, { text: "Go" });
    await idle(manager.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [201, null],
            [200, null],
            [201, null],
            [409, "manager.headMoved"],
            [201, null],
            [400, "manager.invalidOptions"],
        ],
    );
    const cards = await s.store.managerCards(manager.id);
    assert.deepEqual(
        cards.map((c) => [c.method, c.status, c.closed]),
        [
            ["squash", "dismissed", "replaced"],
            ["rebase", "pending", null],
        ],
    );
    const question = results?.[4]?.body as { id: string };
    const answer = (value: string) =>
        s.api("POST", `/api/managers/${manager.id}/questions/${question.id}/answer`, {
            answer: value,
        });
    assert.deepEqual((await answer("Maybe")).body.code, "manager.invalidAnswer");
    const first = await answer("Bug");
    assert.deepEqual([first.status, first.body.answer], [200, "Bug"]);
    assert.deepEqual(
        [(await answer("Feature")).status, (await answer("Bug")).body.code],
        [409, "manager.questionAnswered"],
    );
    // The answer starts a turn that names the question.
    await until("the answer's turn", () => s.calls().length === 2);
    await idle(manager.id);
    assert.match(
        prompt(s.calls()[1] as string[]),
        /Answer to your question [0-9a-f]{12} \("Which first\?"\): Bug/,
    );
    assert.equal((await chat(s.store, manager.id)).at(-1)?.text, "Bug it is.");
    // Rejecting and setting aside need a pending card.
    const pending = cards[1] as ManagerCard;
    const rejected = await s.api(
        "POST",
        `/api/managers/${manager.id}/cards/${pending.id}/reject`,
        {},
    );
    assert.equal(rejected.body.status, "rejected");
    const late = await s.api("POST", `/api/managers/${manager.id}/cards/${pending.id}/dismiss`, {});
    assert.equal(late.status, 409);
});

test("with accounts a manager is its owner's alone, and goes with the account", async () => {
    const s = await setup();
    const account = async (name: string, role: "admin" | "member") => {
        const token = `olimp_${name}_token`;
        const made = await s.store.createUser({ name, role }, hashToken(token));
        return { id: made?.user.id as string, token };
    };
    const ann = await account("ann", "admin");
    const bob = await account("bob", "member");
    const made = await s.api(
        "POST",
        "/api/managers",
        { name: "Ann's", projects: [{ repo: "demo", access: "write" }] },
        ann.token,
    );
    assert.equal(made.status, 201);
    assert.equal(made.body.author, ann.id);
    const id = made.body.id as string;
    assert.equal((await s.api("GET", "/api/managers")).status, 401);
    assert.deepEqual((await s.api("GET", "/api/managers", undefined, bob.token)).body, []);
    for (const [method, path, body] of [
        ["GET", `/api/managers/${id}`],
        ["POST", `/api/managers/${id}/messages`, { text: "Hi" }],
        ["PATCH", `/api/managers/${id}`, { name: "Mine" }],
        ["POST", `/api/managers/${id}/stop`, {}],
        ["DELETE", `/api/managers/${id}`],
    ] as const)
        assert.equal(
            (await s.api(method, path, body, bob.token)).body.code,
            "manager.notFound",
            `${method} ${path}`,
        );
    const listed = (await s.api("GET", "/api/managers", undefined, ann.token)).body as unknown as {
        id: string;
    }[];
    assert.deepEqual(
        listed.map((m) => m.id),
        [id],
    );
    // Input is checked: an agent that cannot be held to OLIMP's tools, a project not registered.
    const refused = async (input: object) =>
        (await s.api("POST", "/api/managers", { name: "X", projects: [], ...input }, ann.token))
            .body.code;
    assert.equal(await refused({ agent: "codex" }), "manager.agentUnsupported");
    assert.equal(await refused({ projects: [{ repo: "nope" }] }), "repo.notRegistered");
    assert.equal(await refused({ cadence: 1 }), "manager.invalidCadence");
    // A stranger's manager token is refused.
    const forged = await fetch(`http://127.0.0.1:${s.cfg.port}/api/manager`, {
        headers: { "x-olimp-manager": "olimp_m_forged" },
    });
    assert.equal(forged.status, 401);
    // Only an admin merges: a member's manager is told not to propose merges and cannot, while
    // turning an automation on, which a member may do, stays open to it.
    const bobs = await s.api(
        "POST",
        "/api/managers",
        { name: "Bob's", projects: [{ repo: "demo", access: "read" }] },
        bob.token,
    );
    s.pull(7, { headRefOid: SHA("a") });
    const automation = await s.store.createAutomation({
        name: "Nightly",
        cron: "0 3 * * *",
        repo: "demo",
        title: "Nightly",
        body: "",
        agent: "claude",
        skill: null,
        integrations: [],
        workflow: null,
        enabled: false,
    });
    mkdirSync(join(userHome(s.cfg, bob.id), ".claude"), { recursive: true });
    writeFileSync(join(userHome(s.cfg, bob.id), LOGIN_FILES.claude), "{}");
    s.plan([
        {
            answer: "PR 7 is ready.",
            calls: [
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: {
                        kind: "merge",
                        repo: "demo",
                        number: 7,
                        sha: SHA("a"),
                        reason: "Ready",
                    },
                },
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: { kind: "automation", automation: automation.id, reason: "Useful" },
                },
            ],
        },
    ]);
    await s.api("POST", `/api/managers/${bobs.body.id}/messages`, { text: "Go" }, bob.token);
    await idle(bobs.body.id as string);
    const [bobCalls] = s.results();
    assert.deepEqual(
        bobCalls?.map((r) => [r.status, r.body.code ?? null]),
        [
            [403, "manager.mergeNeedsAdmin"],
            [201, null],
        ],
    );
    const bobPrompt = prompt(s.calls()[0] as string[]);
    assert.match(bobPrompt, /bob is not one, so do not propose merges/);
    assert.doesNotMatch(bobPrompt, /propose its merge with olimp_propose_merge/);
    // A card from before this rule still cannot be approved by a member.
    const proposed = await s.store.proposeManagerCard(bobs.body.id as string, {
        kind: "merge",
        repo: "demo",
        target: "acme/demo#7",
        title: "PR 7",
        reason: "Ready",
        number: 7,
        url: "https://github.com/acme/demo/pull/7",
        sha: SHA("a"),
        method: "squash",
        automation: null,
        version: null,
    });
    const cardId = "card" in proposed ? proposed.card.id : "";
    const merged = await s.api(
        "POST",
        `/api/managers/${bobs.body.id}/cards/${cardId}/approve`,
        {},
        bob.token,
    );
    assert.deepEqual([merged.status, merged.body.code], [403, "auth.adminOnly"]);
    assert.equal((await s.store.managerCard(cardId))?.status, "pending");
    assert.deepEqual(s.merges(), []);
    // One made before accounts rests; an admin sees it and may delete it.
    const old = await s.store.createManager(
        { ...(made.body as unknown as Manager), name: "Old" },
        null,
        hashToken("olimp_m_old"),
    );
    await s.store.addManagerMessage(old.id, { role: "person", text: "Hi", queued: true });
    wakeManager(s.store, s.cfg, old.id);
    await idle(old.id);
    assert.equal(s.calls().length, 1, "only Bob's manager ran");
    const annSees = (await s.api("GET", "/api/managers", undefined, ann.token)).body as unknown as {
        id: string;
    }[];
    assert.deepEqual(annSees.map((m) => m.id).sort(), [id, old.id].sort());
    assert.equal((await s.api("GET", `/api/managers/${old.id}`, undefined, bob.token)).status, 404);
    // Deleting the account deletes its managers and their folders.
    assert.equal((await s.api("DELETE", `/api/users/${ann.id}`, undefined, ann.token)).status, 409);
    const carl = await account("carl", "admin");
    assert.equal(
        (await s.api("DELETE", `/api/users/${ann.id}`, undefined, carl.token)).status,
        200,
    );
    assert.equal(await s.store.manager(id), undefined);
    assert.ok(!existsSync(managerDir(s.cfg, id)));
});
