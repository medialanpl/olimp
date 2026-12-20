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
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LOGIN_FILES } from "../src/agents.ts";
import { createApi } from "../src/api.ts";
import { type BusEvent, EventBus, publishing } from "../src/bus.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { MIGRATIONS } from "../src/db/migrations.ts";
import {
    checkWatches,
    closeStaleCards,
    conditionsOf,
    followTask,
    QUIET_MARKER,
    setFollowupDelay,
    spaceBusy,
    spaceDir,
    startManagers,
    untellTask,
    wakeSpace,
} from "../src/managers.ts";
import { createMcpServer } from "../src/mcp.ts";
import { noSettings } from "../src/project.ts";
import { runDue } from "../src/scheduler.ts";
import { type Goal, type Space, type SpaceCard, type SpaceInput, Store } from "../src/store.ts";
import { addLogin, hashToken, userHome } from "../src/users.ts";
import { openStore, script } from "./fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-managers-"));
// Follow-ups settle down for 15 seconds in OLIMP; here they are due at once.
setFollowupDelay(0);
after(() => rmSync(root, { recursive: true, force: true }));

const servers: Server[] = [];
afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

const SHA = (c: string) => c.repeat(40);
// The settings a space made in a test leaves as they come.
const SPACE_DEFAULTS: Pick<
    SpaceInput,
    | "login"
    | "backups"
    | "failback"
    | "character"
    | "autonomy"
    | "notify"
    | "merges"
    | "followUp"
    | "cancelAny"
> = {
    login: null,
    backups: [],
    failback: "auto",
    character: "zeus",
    autonomy: "routine",
    notify: "decisions",
    merges: "card",
    followUp: true,
    cancelAny: false,
};
// The settings a goal made in a test leaves as they come.
const GOAL_DEFAULTS = { kind: "ongoing", autonomy: null, merges: null, notify: null } as const;

// What one call of the fake claude does: optionally fail a resume as a lost session, wait, call
// OLIMP's API with the manager's token (as its MCP server would), and answer.
interface Step {
    answer?: string;
    session?: string;
    lostResume?: boolean;
    // Exits 1 with this on stderr, as the CLI does when its account stops it.
    fail?: string;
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
fs.appendFileSync(dir + "/calls.jsonl", JSON.stringify({ args, cwd: process.cwd(), config: process.env.CLAUDE_CONFIG_DIR || null }) + "\\n");
const n = fs.readFileSync(dir + "/calls.jsonl", "utf8").trim().split("\\n").length;
const plan = JSON.parse(fs.readFileSync(dir + "/plan.json", "utf8"));
const step = plan[n - 1] || plan[plan.length - 1] || {};
(async () => {
    if (step.lostResume && args.includes("--resume")) {
        process.stderr.write("No conversation found with session ID: s-1\\n");
        process.exit(1);
    }
    if (step.fail) {
        process.stderr.write(step.fail + "\\n");
        process.exit(1);
    }
    if (step.sleepMs) await new Promise((r) => setTimeout(r, step.sleepMs));
    const config = JSON.parse(args[args.indexOf("--mcp-config") + 1]);
    const env = config.mcpServers.olimp.env;
    const token = fs.readFileSync(env.OLIMP_MANAGER_TOKEN_FILE, "utf8");
    fs.appendFileSync(dir + "/tokens.txt", token + "\\n");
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
    const logged = () =>
        existsSync(join(dir, "calls.jsonl"))
            ? readFileSync(join(dir, "calls.jsonl"), "utf8")
                  .trim()
                  .split("\n")
                  .map(
                      (line) =>
                          JSON.parse(line) as {
                              args: string[];
                              cwd: string;
                              config: string | null;
                          },
                  )
            : [];
    const calls = () => logged().map((call) => call.args);
    const configs = () => logged().map((call) => call.config);
    const folders = () => logged().map((call) => call.cwd);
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
    // A space on demo (write) and other (read), with one goal.
    const create = async (input: object = {}, goal: object = {}) => {
        const made = await api("POST", "/api/spaces", {
            name: "Ops",
            projects: [
                { repo: "demo", access: "write" },
                { repo: "other", access: "read" },
            ],
            ...input,
        });
        assert.equal(made.status, 201, JSON.stringify(made.body));
        const space = made.body as unknown as Space;
        return { space, goal: await addGoal(space.id, goal) };
    };
    const addGoal = async (space: string, input: object = {}) => {
        const res = await api("POST", `/api/spaces/${space}/goals`, { title: "Ship", ...input });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return res.body as unknown as Goal;
    };
    return {
        dir,
        home,
        store,
        cfg,
        plan,
        calls,
        configs,
        folders,
        results,
        pull,
        merges,
        api,
        create,
        addGoal,
    };
}

async function until(what: string, check: () => Promise<boolean> | boolean, ms = 8000) {
    const end = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
}

const idle = (id: string) => until("the space to rest", () => !spaceBusy(id));
// A goal's chat, or the space's own (null).
const chat = async (store: Store, space: string, goal: string | null) =>
    await store.spaceMessages(space, { goal }, 100);
const nightly = (store: Store, repo = "demo") =>
    store.createAutomation({
        name: "Nightly",
        cron: "0 3 * * *",
        repo,
        title: "Nightly",
        body: "",
        agent: "claude",
        skill: null,
        integrations: [],
        workflow: null,
        enabled: false,
    });
const prompt = (args: string[]) => args[args.indexOf("-p") + 1] as string;

const turnOn = async (store: Store, id: string) => {
    const automation = await store.automation(id);
    if (!automation) throw new Error(`no automation ${id}`);
    const {
        id: _,
        lastRunAt: __,
        createdAt: ___,
        author: ____,
        builtin: _____,
        ...input
    } = automation;
    await store.updateAutomation(id, { ...input, enabled: true });
};

const send = (s: Awaited<ReturnType<typeof setup>>, goal: string, text: string) =>
    s.api("POST", `/api/goals/${goal}/messages`, { text });

test("a message in a goal's chat starts a turn; messages sent meanwhile wait and go into the next one together", async () => {
    const s = await setup();
    s.plan([{ answer: "First answer", sleepMs: 500 }, { answer: "Second answer" }]);
    const { space, goal } = await s.create();
    assert.equal((await send(s, goal.id, "A")).status, 201);
    await until("the turn", async () => (await s.store.space(space.id))?.turn?.kind === "chat");
    assert.equal((await s.store.space(space.id))?.turn?.goal, goal.id);
    await send(s, goal.id, "B");
    await send(s, goal.id, "C");
    assert.equal((await s.api("GET", `/api/goals/${goal.id}`)).body.queued, 2);
    assert.equal((await s.api("GET", "/api/spaces")).body[0 as never]?.["queued" as never], 2);
    await idle(space.id);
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
    assert.match(prompt(first as string[]), /chat of the goal "Ship"/);
    const messages = await chat(s.store, space.id, goal.id);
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
    assert.deepEqual(await chat(s.store, space.id, null), [], "the space's own chat is apart");
    assert.equal((await s.store.goal(goal.id))?.sessionId, "s-1");
    assert.equal((await s.store.space(space.id))?.sessionId, null);
    assert.equal((await s.store.space(space.id))?.turn, null);
    // The agent ran in the goal's own folder; the turn's token file went with the turn.
    assert.deepEqual(s.folders(), [
        join(spaceDir(s.cfg, space.id), "goals", goal.id),
        join(spaceDir(s.cfg, space.id), "goals", goal.id),
    ]);
    assert.ok(!existsSync(join(spaceDir(s.cfg, space.id), "token")));
    const tokens = readFileSync(join(s.dir, "tokens.txt"), "utf8").trim().split("\n");
    assert.equal(new Set(tokens).size, 2, "every turn has a token of its own");
});

test("every goal has its own chat and session, and the space's own chat another", async () => {
    const s = await setup();
    s.plan([
        { session: "a-1", answer: "On A" },
        { session: "b-1", answer: "On B" },
        { session: "w-1", answer: "On the space" },
        { session: "a-1", answer: "A again" },
    ]);
    const { space, goal: a } = await s.create();
    const b = await s.addGoal(space.id, { title: "Docs", purpose: "Keep the guide true" });
    for (const [where, text] of [
        [`/api/goals/${a.id}/messages`, "To A"],
        [`/api/goals/${b.id}/messages`, "To B"],
        [`/api/spaces/${space.id}/messages`, "To all"],
        [`/api/goals/${a.id}/messages`, "A once more"],
    ] as const) {
        assert.equal((await s.api("POST", where, { text })).status, 201);
        await idle(space.id);
    }
    const [toA, toB, toSpace, again] = s.calls() as string[][];
    assert.ok(
        ![toA, toB, toSpace].some((args) => args?.includes("--resume")),
        "each chat starts a session of its own",
    );
    assert.match(prompt(toB as string[]), /chat of the goal "Docs"[\s\S]*Keep the guide true/);
    assert.match(prompt(toSpace as string[]), /the workspace's own chat/);
    assert.match(prompt(toSpace as string[]), new RegExp(`${a.id} "Ship" \\(recurring, open\\)`));
    assert.deepEqual(again?.slice(again.indexOf("--resume"), again.indexOf("--resume") + 2), [
        "--resume",
        "a-1",
    ]);
    const folders = s.folders();
    assert.equal(new Set(folders.slice(0, 3)).size, 3);
    assert.equal(folders[3], folders[0]);
    const texts = async (goal: string | null) =>
        (await chat(s.store, space.id, goal)).map((m) => m.text);
    assert.deepEqual(await texts(a.id), ["To A", "On A", "A once more", "A again"]);
    assert.deepEqual(await texts(b.id), ["To B", "On B"]);
    assert.deepEqual(await texts(null), ["To all", "On the space"]);
    assert.equal((await s.store.goal(b.id))?.sessionId, "b-1");
    assert.equal((await s.store.space(space.id))?.sessionId, "w-1");
});

test("an answer keeps its turn's tool calls; the view names the latest the agent told", async () => {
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
    const { space, goal } = await s.create();
    assert.equal((await s.api("GET", `/api/goals/${goal.id}`)).body.latest, null);
    await send(s, goal.id, "Look");
    await idle(space.id);
    const messages = await chat(s.store, space.id, goal.id);
    assert.deepEqual(
        messages.map((m) => [m.role, m.tools.length]),
        [
            ["person", 0],
            ["manager", 2],
        ],
    );
    assert.match(messages[1]?.tools[1] ?? "", /^mcp__olimp__call: .*\/api\/repos\/demo\/now/);
    const [overview] = s.results()[0] ?? [];
    assert.equal(overview?.body.chat, goal.id);
    assert.deepEqual(overview?.body.goals, [
        { id: goal.id, title: "Ship", purpose: "", kind: "ongoing", state: "open" },
    ]);
    // An event is OLIMP's word to the agent, and the person's own answer is no news to them: the
    // latest the agent told stays its answer.
    await s.store.addSpaceMessage(space.id, goal.id, { role: "event", text: "x" });
    await s.store.addSpaceMessage(space.id, goal.id, { role: "answer", text: "Yes" });
    const view = (await s.api("GET", `/api/goals/${goal.id}`)).body as {
        latest: { seq: number; role: string } | null;
    };
    assert.deepEqual(view.latest && [view.latest.seq, view.latest.role], [
        messages[1]?.seq,
        "manager",
    ]);
});

test("Stop ends the turn at work, and a message that waited still gets its turn", async () => {
    const s = await setup();
    s.plan([{ answer: "never", sleepMs: 20_000 }, { answer: "After the stop" }]);
    const { space, goal } = await s.create();
    // OLIMP's word on a card rides with the turn; a stopped turn hands it to the next one.
    await s.store.addSpaceMessage(space.id, goal.id, {
        role: "event",
        text: "Card x was rejected.",
        queued: true,
    });
    await send(s, goal.id, "Long one");
    await until("the turn", async () => (await s.store.space(space.id))?.turn !== null);
    await until("the agent", () => s.calls().length === 1);
    await send(s, goal.id, "Next");
    const stopped = await s.api("POST", `/api/spaces/${space.id}/stop`, {});
    assert.deepEqual(stopped.body, { stopped: true });
    await idle(space.id);
    const messages = await chat(s.store, space.id, goal.id);
    assert.deepEqual(
        messages.filter((m) => m.role !== "person").map((m) => [m.role, m.notice, m.text]),
        [
            ["event", null, "Card x was rejected."],
            ["notice", "stopped", ""],
            ["manager", null, "After the stop"],
        ],
    );
    assert.deepEqual((await s.api("POST", `/api/spaces/${space.id}/stop`, {})).body, {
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

test("deleting a goal stops the turn in its chat and leaves the space and its other goals", async () => {
    const s = await setup();
    s.plan([{ answer: "never", sleepMs: 20_000 }, { answer: "On the other" }]);
    const { space, goal } = await s.create();
    const other = await s.addGoal(space.id, { title: "Docs" });
    await send(s, goal.id, "Long one");
    await until("the agent", () => s.calls().length === 1);
    await send(s, other.id, "Then this");
    const started = Date.now();
    assert.equal((await s.api("DELETE", `/api/goals/${goal.id}`)).status, 200);
    await idle(space.id);
    assert.ok(Date.now() - started < 10_000, "the turn was stopped, not waited out");
    assert.equal(await s.store.goal(goal.id), undefined);
    assert.deepEqual((await chat(s.store, space.id, goal.id)).length, 0);
    assert.deepEqual(
        (await chat(s.store, space.id, other.id)).map((m) => m.text),
        ["Then this", "On the other"],
    );
    assert.ok(await s.store.space(space.id));
});

test("Stop ends the turn of one goal's chat, and an edit during a turn drops its session", async () => {
    const s = await setup();
    s.plan([
        { session: "a-1", answer: "On A", sleepMs: 20_000 },
        { session: "b-1", answer: "On B", sleepMs: 1_000 },
        { session: "b-2", answer: "B anew" },
    ]);
    const { space, goal: a } = await s.create();
    const b = await s.addGoal(space.id, { title: "Docs" });
    await send(s, a.id, "Long one");
    await until("the agent", () => s.calls().length === 1);
    assert.equal((await s.store.space(space.id))?.turn?.goal, a.id);
    assert.deepEqual((await s.api("POST", `/api/spaces/${space.id}/stop`, {})).body, {
        stopped: true,
    });
    await idle(space.id);
    // B's purpose changes while its turn runs: the session that turn made never read it.
    await send(s, b.id, "Short one");
    await until("the agent", () => s.calls().length === 2);
    await s.api("PATCH", `/api/goals/${b.id}`, { purpose: "Keep the guide true" });
    await idle(space.id);
    assert.equal((await s.store.goal(b.id))?.sessionId, null);
    await send(s, b.id, "Again");
    await idle(space.id);
    const third = s.calls()[2] as string[];
    assert.ok(!third.includes("--resume"));
    assert.match(prompt(third), /Keep the guide true/);
    assert.equal((await s.store.goal(b.id))?.sessionId, "b-2");
});

test("a paused goal takes no answer and no automation; a deleted goal or automation leaves no link behind", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const automation = await nightly(s.store);
    const proposed = await s.store.proposeSpaceCard(space.id, goal.id, {
        kind: "automation",
        repo: "demo",
        target: `automation:${automation.id}`,
        title: "Nightly",
        reason: "Useful",
        number: null,
        url: null,
        sha: null,
        method: null,
        automation: automation.id,
        version: "x",
        state: null,
        task: null,
        toGoal: null,
    });
    const card = "card" in proposed ? proposed.card.id : "";
    const question = await s.store.addSpaceQuestion(space.id, goal.id, "Which?", [
        { label: "A", description: "" },
        { label: "B", description: "" },
    ]);
    await s.api("PATCH", `/api/goals/${goal.id}`, { state: "paused" });
    const approved = await s.api("POST", `/api/spaces/${space.id}/cards/${card}/approve`, {});
    assert.deepEqual([approved.status, approved.body.code], [409, "goal.notOpen"]);
    assert.equal((await s.store.spaceCard(card))?.status, "pending");
    assert.equal((await s.store.automation(automation.id))?.enabled, false);
    const answered = await s.api(
        "POST",
        `/api/spaces/${space.id}/questions/${question.id}/answer`,
        { answer: "A" },
    );
    assert.deepEqual([answered.status, answered.body.code], [409, "goal.notOpen"]);
    assert.equal((await s.store.spaceQuestion(question.id))?.answer, null);
    // An automation deleted takes its link along (linked while the goal is open; a paused goal
    // takes none).
    assert.equal(await s.store.linkGoalAutomation(space.id, goal.id, automation.id), false);
    await s.api("PATCH", `/api/goals/${goal.id}`, { state: "open" });
    assert.equal(await s.store.linkGoalAutomation(space.id, goal.id, automation.id), true);
    assert.equal((await s.store.goalAutomations(space.id)).length, 1);
    assert.equal((await s.api("DELETE", `/api/automations/${automation.id}`)).status, 200);
    assert.deepEqual(await s.store.goalAutomations(space.id), []);
    // A task filed under a goal that is gone, or of another space, is filed under none.
    const task = await s.store.createTask({ repo: "demo", title: "t", body: "" });
    const { space: elsewhere, goal: foreign } = await s.create({ name: "Else" });
    await s.store.trackSpaceTask(space.id, task.id, true, foreign.id);
    assert.equal((await s.store.spaceTasks(space.id))[0]?.goal, null);
    await s.api("DELETE", `/api/goals/${goal.id}`);
    await s.store.trackSpaceTask(space.id, task.id, true, goal.id);
    assert.equal((await s.store.spaceTasks(space.id))[0]?.goal, null);
    assert.ok(elsewhere);
});

test("the folders of the managers before migration 34 go at start", async () => {
    const s = await setup();
    const old = join(s.home, "managers", "abc", "work");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(s.home, "managers", "abc", "token"), "olimp_m_x");
    const stop = startManagers(s.store, s.cfg);
    stop();
    assert.equal(existsSync(join(s.home, "managers")), false);
});

test("a restart puts back OLIMP's events the interrupted turn took, not the person's messages", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const scope = { goal: goal.id };
    const before = await s.store.addSpaceMessage(space.id, goal.id, {
        role: "event",
        text: "Earlier, already told",
        queued: true,
    });
    await s.store.takeSpaceMessages(space.id, scope);
    await s.store.addSpaceMessage(space.id, goal.id, {
        role: "event",
        text: "Told now",
        queued: true,
    });
    await s.store.addSpaceMessage(space.id, goal.id, { role: "person", text: "Hi", queued: true });
    const taken = await s.store.takeSpaceMessages(space.id, scope);
    await s.store.setSpaceTurn(
        space.id,
        "chat",
        goal.id,
        taken.map((m) => m.id),
    );
    assert.deepEqual(await s.store.recoverSpaces(), [space.id]);
    assert.deepEqual(
        (await chat(s.store, space.id, goal.id)).map((m) => [m.text, m.status, m.notice]),
        [
            [before.text, "taken", null],
            ["Told now", "queued", null],
            ["Hi", "taken", null],
            ["", null, "interrupted"],
        ],
    );
    assert.equal((await s.store.space(space.id))?.turn, null);
    assert.deepEqual(await s.store.recoverSpaces(), []);
});

test("a session the CLI lost starts a new one told of its chat so far", async () => {
    const s = await setup();
    s.plan([{ lostResume: true }, { answer: "Fresh start", session: "s-2" }]);
    const { space, goal } = await s.create();
    await s.store.addSpaceMessage(space.id, goal.id, { role: "person", text: "Earlier question" });
    await s.store.addSpaceMessage(space.id, goal.id, { role: "manager", text: "Earlier answer" });
    // The space's own chat is another session's: the goal's summary leaves it out.
    await s.store.addSpaceMessage(space.id, null, { role: "person", text: "Space talk" });
    await s.store.saveGoalSession(goal.id, "s-1");
    await send(s, goal.id, "Go on");
    await idle(space.id);
    const [resumed, fresh] = s.calls();
    assert.ok(resumed?.includes("--resume"));
    assert.ok(!fresh?.includes("--resume"));
    assert.match(
        prompt(fresh as string[]),
        /new session[\s\S]*Earlier question[\s\S]*Earlier answer/,
    );
    assert.doesNotMatch(prompt(fresh as string[]), /Space talk/);
    assert.match(prompt(fresh as string[]), /Message:\nGo on/);
    assert.equal(
        prompt(fresh as string[]).split("Go on").length,
        2,
        "the message once, not in the summary too",
    );
    assert.equal((await s.store.goal(goal.id))?.sessionId, "s-2");
    assert.equal((await chat(s.store, space.id, goal.id)).at(-1)?.text, "Fresh start");
    // New settings keep the session; a new goal purpose starts a new one, which reads it.
    await s.api("PATCH", `/api/spaces/${space.id}`, { followUp: false });
    await s.api("PATCH", `/api/goals/${goal.id}`, { kind: "once", merges: "off" });
    assert.equal((await s.store.goal(goal.id))?.sessionId, "s-2");
    await s.api("PATCH", `/api/goals/${goal.id}`, { purpose: "Leave docs alone" });
    assert.equal((await s.store.goal(goal.id))?.sessionId, null);
    // New instructions of the space start new sessions in every chat.
    await s.store.saveGoalSession(goal.id, "s-3");
    await s.store.saveSpaceState(space.id, { sessionId: "s-4" });
    await s.api("PATCH", `/api/spaces/${space.id}`, { instructions: "Be brief" });
    assert.equal((await s.store.goal(goal.id))?.sessionId, null);
    assert.equal((await s.store.space(space.id))?.sessionId, null);
});

test("no clock wakes a workspace; Check now is a read-only look that marks what is new", async () => {
    const s = await setup();
    s.plan([
        {
            answer: QUIET_MARKER,
            calls: [
                { method: "POST", path: "/api/tasks", body: { repo: "demo", title: "Retry" } },
                {
                    method: "POST",
                    path: "/api/manager/questions",
                    body: { question: "Retry it?", options: [{ label: "Yes" }, { label: "No" }] },
                },
                { method: "PUT", path: "/api/manager/memory/k", body: { text: "x", shared: true } },
            ],
        },
        { answer: "Task Fix two failed: retry it?" },
    ]);
    const failed = async (title: string) => {
        const task = await s.store.createTask({ repo: "demo", title, body: "" });
        await s.store.update(task.id, { status: "failed", error: "boom" });
        return task;
    };
    await failed("Fix one");
    // A failure in a project the space does not have never reaches it.
    await s.store.createTask({ repo: "secret", title: "Hidden", body: "" });
    const { space, goal } = await s.create();
    // Woken with nothing queued, it calls no model: there are no scheduled looks.
    wakeSpace(s.store, s.cfg, space.id);
    await idle(space.id);
    assert.equal(s.calls().length, 0);
    const check = async (n: number) => {
        assert.equal((await s.api("POST", `/api/spaces/${space.id}/check`, {})).status, 202);
        await until("the look", () => s.calls().length === n);
        await idle(space.id);
    };
    await check(1);
    const first = prompt(s.calls()[0] as string[]);
    assert.match(first, /asked for by the person/);
    assert.match(first, /read-only/);
    assert.match(first, /NEW failed:[0-9a-f]{12}:[^\n]*Fix one/);
    assert.doesNotMatch(first, /Hidden/);
    assert.match(first, new RegExp(`Its goals now:\\n- ${goal.id} "Ship" \\(recurring, open\\)`));
    assert.equal(s.folders()[0], join(spaceDir(s.cfg, space.id), "work"));
    // It may ask and remember, but starts nothing.
    assert.deepEqual(
        s.results()[0]?.map((r) => [r.status, r.body.code ?? null]),
        [
            [403, "manager.lookReadOnly"],
            [201, null],
            [200, null],
        ],
    );
    assert.deepEqual(await s.store.spaceTasks(space.id), []);
    // The quiet answer posts nothing but a notice that nothing needs the person.
    assert.deepEqual(
        (await chat(s.store, space.id, null)).map((m) => [m.role, m.notice]),
        [["notice", "quiet"]],
    );
    // A look takes what OLIMP told every chat, naming the goal, and marks only what is new.
    await s.store.addSpaceMessage(space.id, goal.id, {
        role: "event",
        text: "Card z was rejected.",
        queued: true,
    });
    await failed("Fix two");
    await check(2);
    const second = prompt(s.calls()[1] as string[]);
    assert.match(second, new RegExp(`OLIMP \\(goal ${goal.id}\\): Card z was rejected\\.`));
    assert.match(second, /NEW failed:[^\n]*Fix two/);
    assert.match(second, /- failed:[^\n]*Fix one/, "a seen item is shown without NEW");
    assert.equal(
        (await chat(s.store, space.id, null)).at(-1)?.text,
        "Task Fix two failed: retry it?",
        "a look reports in the space's own chat",
    );
    assert.equal((await chat(s.store, space.id, goal.id))[0]?.status, "taken");
});

test("the token reaches only the space's projects, and only its own set of tools", async () => {
    const s = await setup();
    const automation = await nightly(s.store);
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
    // The project works in its checkout by default; the agent's task still gets its own branch.
    await s.store.setRepoSettings("demo", { ...noSettings(), workspace: "checkout" });
    const { space, goal } = await s.create();
    await send(s, goal.id, "Work");
    await idle(space.id);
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
    // The task is a plain one (no variants), filed under the turn's goal as started by the agent.
    const created = results?.[4]?.body as { id: string; variant: string | null; workspace: string };
    assert.equal(created.variant, null);
    assert.equal(created.workspace, "worktree");
    const tracked = await s.store.spaceTasks(space.id);
    assert.equal(tracked.length, 5);
    assert.ok(tracked.every((t) => t.started && t.goal === goal.id));
    assert.ok(tracked.some((t) => t.task === created.id));
    assert.equal((await s.store.automation(automation.id))?.enabled, false);
    // Outside its turn the token is refused.
    const token = readFileSync(join(s.dir, "tokens.txt"), "utf8").trim();
    const outside = await fetch(`http://127.0.0.1:${s.cfg.port}/api/manager`, {
        headers: { "x-olimp-manager": token },
    });
    assert.equal(outside.status, 401);
    // The agent's MCP server has no tool that merges or turns an automation on.
    const file = join(s.dir, "token");
    writeFileSync(file, token);
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    const mcp = createMcpServer({
        OLIMP_URL: `http://127.0.0.1:${s.cfg.port}`,
        OLIMP_MANAGER_TOKEN_FILE: file,
    });
    await mcp.connect(serverEnd);
    const client = new Client({ name: "manager-test", version: "0.0.0" });
    await client.connect(clientEnd);
    try {
        const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
        assert.deepEqual(names, [
            "olimp_ask_question",
            "olimp_cancel_task",
            "olimp_continue_task",
            "olimp_create_goal",
            "olimp_create_task",
            "olimp_forget",
            "olimp_get_pull_request",
            "olimp_get_task",
            "olimp_get_task_thread",
            "olimp_list_automations",
            "olimp_list_now",
            "olimp_list_pull_requests",
            "olimp_manager_overview",
            "olimp_move_task",
            "olimp_propose_automation",
            "olimp_propose_cleanup",
            "olimp_propose_goal_completion",
            "olimp_propose_handoff",
            "olimp_propose_merge",
            "olimp_propose_split",
            "olimp_remember",
            "olimp_track_task",
            "olimp_untrack_task",
            "olimp_watch_pull_request",
        ]);
    } finally {
        await client.close();
        await mcp.close();
    }
});

test("work is filed under the turn's goal, a goal named, or none in the space's own chat; a person moves it", async () => {
    const s = await setup();
    const task = (title: string, goal?: string) => ({
        method: "POST",
        path: "/api/tasks",
        body: { repo: "demo", title, ...(goal && { goal }) },
    });
    const { space, goal: a } = await s.create();
    const b = await s.addGoal(space.id, { title: "B" });
    const later = await s.addGoal(space.id, { title: "Later" });
    await s.api("PATCH", `/api/goals/${later.id}`, { state: "paused" });
    s.plan([
        {
            calls: [
                task("In A"),
                task("In B", b.id),
                task("Nowhere", "ffffffffffff"),
                task("Paused", later.id),
            ],
        },
        { calls: [task("Loose")] },
    ]);
    await send(s, a.id, "Go");
    await idle(space.id);
    await s.api("POST", `/api/spaces/${space.id}/messages`, { text: "And this" });
    await idle(space.id);
    const [inGoal, inSpace] = s.results();
    assert.deepEqual(
        inGoal?.map((r) => [r.status, r.body.code ?? null]),
        [
            [201, null],
            [201, null],
            [404, "goal.notFound"],
            [409, "goal.notOpen"],
        ],
    );
    assert.equal(inSpace?.[0]?.status, 201);
    const filed = async () => {
        const out: Record<string, string | null> = {};
        for (const t of await s.store.spaceTasks(space.id))
            out[(await s.store.task(t.task))?.title ?? ""] = t.goal;
        return out;
    };
    assert.deepEqual(await filed(), { "In A": a.id, "In B": b.id, Loose: null });
    // A person files the loose task under B, and cannot file one outside the space's projects.
    const loose = inSpace?.[0]?.body.id as string;
    assert.equal((await s.api("PUT", `/api/goals/${b.id}/tasks/${loose}`, {})).status, 200);
    const secret = await s.store.createTask({ repo: "secret", title: "Hidden", body: "" });
    assert.equal(
        (await s.api("PUT", `/api/goals/${b.id}/tasks/${secret.id}`, {})).body.code,
        "goal.outsideSpace",
    );
    const inB = inGoal?.[1]?.body.id as string;
    assert.equal(
        (await s.api("DELETE", `/api/goals/${a.id}/tasks/${inB}`)).body.code,
        "goal.taskNotFiled",
    );
    const detail = (await s.api("GET", `/api/goals/${b.id}`)).body as {
        tasks: { title: string }[];
    };
    assert.deepEqual(detail.tasks.map((t) => t.title).sort(), ["In B", "Loose"]);
    // Deleting a goal leaves its tasks in the space, filed under none.
    assert.equal((await s.api("DELETE", `/api/goals/${b.id}`)).status, 200);
    assert.deepEqual(await filed(), { "In A": a.id, "In B": null, Loose: null });
    assert.equal((await s.api("GET", `/api/goals/${b.id}`)).body.code, "goal.notFound");
});

test("a goal that leaves open turns its automations off and takes no messages; reopening turns them on only when asked", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const on = await nightly(s.store);
    await turnOn(s.store, on.id);
    const off = await nightly(s.store);
    const hidden = await nightly(s.store, "secret");
    const link = (id: string) => s.api("PUT", `/api/goals/${goal.id}/automations/${id}`, {});
    assert.equal((await link(on.id)).status, 200);
    assert.equal((await link(off.id)).status, 200);
    assert.equal((await link(hidden.id)).body.code, "goal.outsideSpace");
    const patch = (body: object) => s.api("PATCH", `/api/goals/${goal.id}`, body);
    const paused = await patch({ state: "paused" });
    assert.deepEqual([paused.body.state, paused.body.pausedAutomations], ["paused", [on.id]]);
    assert.equal((await s.store.automation(on.id))?.enabled, false);
    assert.deepEqual((await send(s, goal.id, "Hi")).body.code, "goal.notOpen");
    // Reopened without asking: the automation stays off.
    const reopened = await patch({ state: "open" });
    assert.deepEqual(reopened.body.pausedAutomations, [on.id]);
    assert.equal((await s.store.automation(on.id))?.enabled, false);
    // Asked: on again.
    await turnOn(s.store, on.id);
    await patch({ state: "done" });
    assert.equal((await s.store.automation(on.id))?.enabled, false);
    await patch({ state: "open", resumeAutomations: true });
    assert.equal((await s.store.automation(on.id))?.enabled, true);
    assert.equal((await s.store.automation(off.id))?.enabled, false);
    assert.equal((await patch({ state: "closed" })).body.code, "goal.invalidState");
    await patch({ state: "done" });
    const listed = (await s.api("GET", `/api/spaces/${space.id}/goals?state=open,paused`))
        .body as unknown as Goal[];
    assert.deepEqual(listed, []);
    const detail = (await s.api("GET", `/api/goals/${goal.id}`)).body as {
        state: string;
        stateChangedAt: string | null;
        automations: { automation: string; enabled: boolean }[];
    };
    assert.equal(detail.state, "done");
    assert.ok(detail.stateChangedAt);
    assert.deepEqual(
        detail.automations.map((a) => [a.automation, a.enabled]),
        [
            [on.id, false],
            [off.id, false],
        ],
    );
    assert.equal(
        (await s.api("DELETE", `/api/goals/${goal.id}/automations/${hidden.id}`)).body.code,
        "goal.automationNotLinked",
    );
});

test("a goal's memory is kept by the person and its agent, and heads every turn of the goal", async () => {
    const s = await setup();
    const memory = (key: string, method: string, body: object = {}) => ({
        method,
        path: `/api/manager/memory/${key}`,
        body,
    });
    s.plan([
        {
            answer: "Noted",
            calls: [
                memory("release-day", "PUT", { text: "Releases go out on Tuesdays" }),
                memory("Bad_Key", "PUT", { text: "x" }),
                memory("style", "DELETE"),
                memory("none", "DELETE"),
            ],
        },
        { answer: "ok" },
        { calls: [memory("loose", "PUT", { text: "Where?" })] },
    ]);
    const { space, goal } = await s.create();
    const put = (key: string, text: string) =>
        s.api("PUT", `/api/goals/${goal.id}/memory/${key}`, { text });
    const kept = await put("style", "Short answers");
    assert.deepEqual([kept.status, kept.body.byAgent], [200, false]);
    assert.equal((await put("Bad_Key", "x")).body.code, "goal.invalidKey");
    await send(s, goal.id, "Remember the release day");
    await idle(space.id);
    assert.deepEqual(
        s.results()[0]?.map((r) => [r.status, r.body.code ?? null]),
        [
            [200, null],
            [400, "goal.invalidKey"],
            [200, null],
            [404, "goal.memoryNotFound"],
        ],
    );
    assert.match(prompt(s.calls()[0] as string[]), /memory[\s\S]*- style: Short answers/);
    const entries = await s.store.goalMemory(goal.id);
    assert.deepEqual(
        entries.map((e) => [e.key, e.byAgent]),
        [["release-day", true]],
    );
    await send(s, goal.id, "Next");
    await idle(space.id);
    const second = prompt(s.calls()[1] as string[]);
    assert.match(second, /- release-day: Releases go out on Tuesdays/);
    assert.doesNotMatch(second, /Short answers/);
    // In the space's own chat there is no goal to remember for unless named.
    await s.api("POST", `/api/spaces/${space.id}/messages`, { text: "Hi" });
    await idle(space.id);
    assert.equal(s.results()[2]?.[0]?.body.code, "goal.required");
    // A goal keeps at most 40 entries; changing one is always possible.
    for (let i = 0; i < 39; i++)
        await s.store.setGoalMemory(goal.id, `k-${i}`, "x", null, false, 40);
    assert.equal((await put("one-more", "x")).body.code, "goal.memoryFull");
    assert.equal((await put("k-1", "y")).status, 200);
    assert.equal((await s.api("DELETE", `/api/goals/${goal.id}/memory/k-1`)).status, 200);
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
    const { space, goal } = await s.create();
    await send(s, goal.id, "Merge what is ready");
    await idle(space.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => r.status),
        [201, 201, 201, 403],
    );
    const card = (i: number) =>
        (results?.[i]?.body as { card: SpaceCard } | undefined)?.card as SpaceCard;
    assert.equal(card(0).sha, SHA("a"));
    assert.equal(card(0).target, "acme/demo#7");
    assert.equal(card(0).goal, goal.id, "a card is filed under the turn's goal");
    assert.equal(s.merges().length, 0, "proposing merges nothing");
    const decide = (id: string, decision: string) =>
        s.api("POST", `/api/spaces/${space.id}/cards/${id}/${decision}`, {});
    // Approved: merged at the head the card pinned, with its method.
    const approved = await decide(card(0).id, "approve");
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, "done");
    assert.deepEqual(s.merges(), [
        `api --method PUT repos/acme/demo/pulls/7/merge -f merge_method=squash -f sha=${SHA("a")}`,
    ]);
    const again = await decide(card(0).id, "approve");
    assert.deepEqual([again.status, again.body.code], [409, "manager.cardDecided"]);
    // New commits on #8: approving closes the card instead of merging.
    s.pull(8, { headRefOid: SHA("e") });
    const moved = await decide(card(1).id, "approve");
    assert.deepEqual([moved.body.status, moved.body.closed], ["dismissed", "headChanged"]);
    assert.equal(s.merges().length, 1);
    // A look closes a card whose pull request was merged meanwhile, by itself.
    s.pull(9, { headRefOid: SHA("d"), state: "MERGED" });
    await closeStaleCards(s.store, s.cfg, (await s.store.space(space.id)) as Space);
    const closed = await s.store.spaceCard(card(2).id);
    assert.deepEqual([closed?.status, closed?.closed], ["dismissed", "merged"]);
    // The agent hears of each outcome in its next turn of the goal's chat.
    const events = (await chat(s.store, space.id, goal.id)).filter((m) => m.role === "event");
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
    const automation = await nightly(s.store);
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
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: { kind: "automation", automation: automation.id, reason: "Nightly" },
                },
            ],
        },
        { answer: "Bug it is." },
    ]);
    const { space, goal } = await s.create();
    await send(s, goal.id, "Go");
    await idle(space.id);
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
            [201, null],
        ],
    );
    const cards = await s.store.spaceCards(space.id, { goal: goal.id });
    assert.deepEqual(
        cards.map((c) => [c.kind, c.method, c.status, c.closed]),
        [
            ["merge", "squash", "dismissed", "replaced"],
            ["merge", "rebase", "pending", null],
            ["automation", null, "pending", null],
        ],
    );
    const question = results?.[4]?.body as { id: string; goal: string };
    assert.equal(question.goal, goal.id);
    const answer = (value: string) =>
        s.api("POST", `/api/spaces/${space.id}/questions/${question.id}/answer`, {
            answer: value,
        });
    assert.deepEqual((await answer("Maybe")).body.code, "manager.invalidAnswer");
    const first = await answer("Bug");
    assert.deepEqual([first.status, first.body.answer], [200, "Bug"]);
    assert.deepEqual(
        [(await answer("Feature")).status, (await answer("Bug")).body.code],
        [409, "manager.questionAnswered"],
    );
    // The answer starts a turn in the goal's chat, resuming its session, that names the question.
    await until("the answer's turn", () => s.calls().length === 2);
    await idle(space.id);
    const turn = s.calls()[1] as string[];
    assert.ok(turn.includes("--resume"));
    assert.match(prompt(turn), /Answer to your question [0-9a-f]{12} \("Which first\?"\): Bug/);
    assert.equal((await chat(s.store, space.id, goal.id)).at(-1)?.text, "Bug it is.");
    // Rejecting and setting aside need a pending card.
    const pending = cards[1] as SpaceCard;
    const rejected = await s.api("POST", `/api/spaces/${space.id}/cards/${pending.id}/reject`, {});
    assert.equal(rejected.body.status, "rejected");
    const late = await s.api("POST", `/api/spaces/${space.id}/cards/${pending.id}/dismiss`, {});
    assert.equal(late.status, 409);
    // An automation turned on for a goal serves it from then on.
    const on = await s.api("POST", `/api/spaces/${space.id}/cards/${cards[2]?.id}/approve`, {});
    assert.equal(on.body.status, "done");
    assert.equal((await s.store.automation(automation.id))?.enabled, true);
    assert.deepEqual(
        (await s.store.goalAutomations(space.id, goal.id)).map((l) => l.automation),
        [automation.id],
    );
});

test("with accounts a space is its owner's alone, and goes with the account", async () => {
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
        "/api/spaces",
        { name: "Ann's", projects: [{ repo: "demo", access: "write" }] },
        ann.token,
    );
    assert.equal(made.status, 201);
    assert.equal(made.body.author, ann.id);
    const id = made.body.id as string;
    const goal = await s.api("POST", `/api/spaces/${id}/goals`, { title: "Hers" }, ann.token);
    const goalId = goal.body.id as string;
    assert.equal((await s.api("GET", "/api/spaces")).status, 401);
    assert.deepEqual((await s.api("GET", "/api/spaces", undefined, bob.token)).body, []);
    for (const [method, path, body, code] of [
        ["GET", `/api/spaces/${id}`, undefined, "space.notFound"],
        ["POST", `/api/spaces/${id}/messages`, { text: "Hi" }, "space.notFound"],
        ["PATCH", `/api/spaces/${id}`, { name: "Mine" }, "space.notFound"],
        ["POST", `/api/spaces/${id}/goals`, { title: "Mine" }, "space.notFound"],
        ["POST", `/api/spaces/${id}/stop`, {}, "space.notFound"],
        ["DELETE", `/api/spaces/${id}`, undefined, "space.notFound"],
        ["GET", `/api/goals/${goalId}`, undefined, "goal.notFound"],
        ["POST", `/api/goals/${goalId}/messages`, { text: "Hi" }, "goal.notFound"],
        ["PUT", `/api/goals/${goalId}/memory/x`, { text: "Hi" }, "goal.notFound"],
        ["DELETE", `/api/goals/${goalId}`, undefined, "goal.notFound"],
    ] as const)
        assert.equal(
            (await s.api(method, path, body, bob.token)).body.code,
            code,
            `${method} ${path}`,
        );
    // Input is checked: an agent that cannot be held to OLIMP's tools, a project not registered.
    const refused = async (input: object) =>
        (await s.api("POST", "/api/spaces", { name: "X", projects: [], ...input }, ann.token)).body
            .code;
    assert.equal(await refused({ agent: "codex" }), "manager.agentUnsupported");
    assert.equal(await refused({ projects: [{ repo: "nope" }] }), "repo.notRegistered");
    assert.equal(await refused({ followUp: "yes" }), "space.invalidSetting");
    // A stranger's token is refused.
    const forged = await fetch(`http://127.0.0.1:${s.cfg.port}/api/manager`, {
        headers: { "x-olimp-manager": "olimp_m_forged" },
    });
    assert.equal(forged.status, 401);
    // Only an admin merges: a member's agent is told not to propose merges and cannot, while
    // turning an automation on, which a member may do, stays open to it.
    const bobs = await s.api(
        "POST",
        "/api/spaces",
        { name: "Bob's", projects: [{ repo: "demo", access: "read" }] },
        bob.token,
    );
    const bobSpace = bobs.body.id as string;
    // Merging at once is an admin's, as merging is.
    const auto = await s.api("PATCH", `/api/spaces/${bobSpace}`, { merges: "auto" }, bob.token);
    assert.deepEqual([auto.status, auto.body.code], [403, "space.autoMergeNeedsAdmin"]);
    const annAuto = await s.api("PATCH", `/api/spaces/${id}`, { merges: "auto" }, ann.token);
    assert.deepEqual([annAuto.status, annAuto.body.merges], [200, "auto"]);
    s.pull(7, { headRefOid: SHA("a") });
    const automation = await nightly(s.store);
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
    await s.api("POST", `/api/spaces/${bobSpace}/messages`, { text: "Go" }, bob.token);
    await idle(bobSpace);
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
    const proposed = await s.store.proposeSpaceCard(bobSpace, null, {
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
        state: null,
        task: null,
        toGoal: null,
    });
    const cardId = "card" in proposed ? proposed.card.id : "";
    const merged = await s.api(
        "POST",
        `/api/spaces/${bobSpace}/cards/${cardId}/approve`,
        {},
        bob.token,
    );
    assert.deepEqual([merged.status, merged.body.code], [403, "auth.adminOnly"]);
    assert.equal((await s.store.spaceCard(cardId))?.status, "pending");
    assert.deepEqual(s.merges(), []);
    // One made before accounts rests; an admin sees it and may delete it.
    const old = await s.store.createSpace(
        {
            name: "Old",
            instructions: "",
            projects: [],
            agent: "claude",
            model: null,
            effort: null,
            ...SPACE_DEFAULTS,
        },
        null,
    );
    await s.store.addSpaceMessage(old.id, null, { role: "person", text: "Hi", queued: true });
    wakeSpace(s.store, s.cfg, old.id);
    await idle(old.id);
    assert.equal(s.calls().length, 1, "only Bob's agent ran");
    const annSees = (await s.api("GET", "/api/spaces", undefined, ann.token)).body as unknown as {
        id: string;
    }[];
    assert.deepEqual(annSees.map((m) => m.id).sort(), [id, old.id].sort());
    assert.equal((await s.api("GET", `/api/spaces/${old.id}`, undefined, bob.token)).status, 404);
    // Deleting the account deletes its spaces, their goals and folders.
    mkdirSync(spaceDir(s.cfg, id), { recursive: true });
    assert.equal((await s.api("DELETE", `/api/users/${ann.id}`, undefined, ann.token)).status, 409);
    const carl = await account("carl", "admin");
    assert.equal(
        (await s.api("DELETE", `/api/users/${ann.id}`, undefined, carl.token)).status,
        200,
    );
    assert.equal(await s.store.space(id), undefined);
    assert.equal(await s.store.goal(goalId), undefined);
    assert.ok(!existsSync(spaceDir(s.cfg, id)));
});

test("changes are published as space events of the goals they touch", async () => {
    const raw = await openStore(mkdtempSync(join(root, "events-")));
    const bus = new EventBus();
    const seen: BusEvent[] = [];
    bus.subscribe((event) => seen.push(event));
    const store = publishing(raw, bus);
    const space = await store.createSpace(
        {
            name: "S",
            instructions: "",
            projects: [],
            agent: "claude",
            model: null,
            effort: null,
            ...SPACE_DEFAULTS,
        },
        null,
    );
    const goal = (title: string) =>
        store.createGoal(space.id, { title, purpose: "", ...GOAL_DEFAULTS });
    const a = await goal("A");
    const b = await goal("B");
    const after = async (work: () => Promise<unknown>) => {
        seen.length = 0;
        await work();
        return seen.map((e) => (e.type === "space" ? [e.type, e.goal, e.what] : [e.type]));
    };
    const message = { role: "person" as const, text: "x" };
    assert.deepEqual(await after(() => store.addSpaceMessage(space.id, a.id, message)), [
        ["space", a.id, "messages"],
    ]);
    assert.deepEqual(await after(() => store.addSpaceMessage(space.id, null, message)), [
        ["space", null, "messages"],
    ]);
    assert.deepEqual(await after(() => store.setGoalMemory(a.id, "k", "v", null, false, 40)), [
        ["space", a.id, "memory"],
    ]);
    assert.deepEqual(await after(() => store.setSpaceMemory(space.id, "k", "v", null, false, 40)), [
        ["space", null, "memory"],
    ]);
    assert.deepEqual(await after(() => store.deleteSpaceMemory(space.id, "k")), [
        ["space", null, "memory"],
    ]);
    // Pausing leaves a notice in the space's own chat; the same state again changes nothing.
    assert.deepEqual(await after(() => store.setSpaceState(space.id, "paused", null)), [
        ["space", null, "space"],
        ["space", null, "messages"],
    ]);
    assert.deepEqual(await after(() => store.setSpaceState(space.id, "paused", null)), [
        ["space", null, "space"],
    ]);
    // A read mark is published when it moves, not when it is sent again.
    const read = await store.latestSpaceMessage(space.id, { goal: a.id }, ["person"]);
    const mark = () => store.markSpaceSeen("", space.id, a.id, read?.seq ?? 0);
    assert.deepEqual(await after(mark), [["space", a.id, "seen"]]);
    assert.deepEqual(await after(mark), []);
    assert.deepEqual(await after(() => store.deleteGoal(b.id)), [["space", b.id, "goalDeleted"]]);
    assert.deepEqual(await after(() => store.deleteSpace(space.id)), [["space", null, "deleted"]]);
});

// A database as OLIMP left it with managers (migrations 1 to 33).
function withManagers(dir: string): void {
    const db = new DatabaseSync(join(dir, "olimp.db"));
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)");
    for (const m of MIGRATIONS.filter((m) => m.version <= 33)) {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(m.version);
    }
    const manager = db.prepare(
        "INSERT INTO managers (id, name, character, goal, instructions, projects, cadence, " +
            "agent, model, effort, author, token_hash, session_id, seen_keys, turn_kind, " +
            "turn_started_at, turn_messages, created_at, updated_at) " +
            "VALUES (?, ?, 'athena', ?, ?, ?, ?, 'claude', ?, NULL, ?, ?, 's-old', ?, ?, ?, ?, ?, ?)",
    );
    const both = (first: string, second: string) =>
        JSON.stringify([
            { repo: first, access: first === "demo" ? "write" : "read" },
            { repo: second, access: second === "demo" ? "write" : "read" },
        ]);
    // Ann's two managers share their projects (in another order); Bob's and Ann's third do not.
    manager.run(
        "aaaaaaaaaaa1",
        "Ops",
        "Keep CI green",
        "Be brief",
        both("demo", "other"),
        30,
        "opus",
        "ann",
        "h1",
        '["k"]',
        "chat",
        "t1",
        '["e1"]',
        "t1",
        "t1",
    );
    manager.run(
        "aaaaaaaaaaa2",
        "Docs",
        "Keep the guide true",
        "",
        both("other", "demo"),
        15,
        null,
        "ann",
        "h2",
        "[]",
        null,
        null,
        null,
        "t2",
        "t2",
    );
    manager.run(
        "bbbbbbbbbbb1",
        "Bob's",
        "",
        "",
        both("demo", "other"),
        15,
        null,
        "bob",
        "h3",
        "[]",
        null,
        null,
        null,
        "t3",
        "t3",
    );
    manager.run(
        "aaaaaaaaaaa3",
        "Reader",
        "",
        "",
        JSON.stringify([{ repo: "demo", access: "read" }]),
        15,
        null,
        "ann",
        "h4",
        "[]",
        null,
        null,
        null,
        "t4",
        "t4",
    );
    db.exec(
        "INSERT INTO manager_messages (seq, id, manager, role, text, status, created_at) VALUES " +
            "(1, 'm1', 'aaaaaaaaaaa1', 'person', 'Hi', 'taken', 't1'), " +
            "(2, 'e1', 'aaaaaaaaaaa1', 'event', 'Card c was rejected.', 'taken', 't1'), " +
            "(3, 'm3', 'aaaaaaaaaaa2', 'manager', 'Hello', NULL, 't2');" +
            "INSERT INTO manager_cards (id, manager, kind, repo, target, title, reason, number, " +
            "sha, method, status, created_at, updated_at) VALUES " +
            "('c1', 'aaaaaaaaaaa1', 'merge', 'demo', 'acme/demo#7', 'PR 7', 'Ready', 7, 'a', " +
            "'squash', 'pending', 't1', 't1'), " +
            "('c2', 'aaaaaaaaaaa2', 'merge', 'demo', 'acme/demo#7', 'PR 7', 'Ready', 7, 'b', " +
            "'squash', 'pending', 't2', 't2'), " +
            "('c3', 'bbbbbbbbbbb1', 'merge', 'demo', 'acme/demo#7', 'PR 7', 'Ready', 7, 'a', " +
            "'squash', 'approved', 't3', 't3');" +
            "INSERT INTO manager_questions (id, manager, question, options, created_at) VALUES " +
            "('q1', 'aaaaaaaaaaa1', 'Which first?', '[]', 't1');" +
            "INSERT INTO manager_tasks (manager, task, started, created_at) VALUES " +
            "('aaaaaaaaaaa1', 'tttttttttttt', 1, 't1'), ('aaaaaaaaaaa2', 'tttttttttttt', 0, 't2'), " +
            "('aaaaaaaaaaa2', 'uuuuuuuuuuuu', 0, 't2');",
    );
    db.close();
}

test("migration 34 makes every manager a goal in a space of its owner for its projects", async () => {
    const dir = mkdtempSync(join(root, "migrated-"));
    withManagers(dir);
    const store = await openStore(dir);
    assert.ok((await store.migrations()).includes(34));
    const spaces = await store.spaces();
    assert.deepEqual(
        spaces.map((s) => [s.author, s.name]),
        [
            ["ann", "demo, other"],
            ["bob", "demo, other"],
            ["ann", "demo"],
        ],
    );
    const shared = spaces[0] as Space;
    // The oldest manager's settings and look state; sessions start anew.
    assert.deepEqual(
        [shared.model, shared.seenKeys, shared.sessionId, shared.turn],
        ["opus", ["k"], null, null],
    );
    // Its instructions joined the purpose in migration 40, as a goal has only one in Cezar.
    const goals = await store.goals(shared.id);
    assert.deepEqual(
        goals.map((g) => [g.id, g.title, g.purpose, g.kind, g.state]),
        [
            ["aaaaaaaaaaa1", "Ops", "Keep CI green\n\nBe brief", "ongoing", "open"],
            ["aaaaaaaaaaa2", "Docs", "Keep the guide true", "ongoing", "open"],
        ],
    );
    assert.ok(goals.every((g) => g.sessionId === null));
    // The chats move with their goals; the turn a stop cut off ends as interrupted, and the
    // event it took waits again.
    assert.deepEqual(
        (await store.spaceMessages(shared.id, { goal: "aaaaaaaaaaa1" }, 10)).map((m) => [
            m.text,
            m.status,
            m.notice,
        ]),
        [
            ["Hi", "taken", null],
            ["Card c was rejected.", "queued", null],
            ["", null, "interrupted"],
        ],
    );
    assert.deepEqual(
        (await store.spaceMessages(shared.id, { goal: "aaaaaaaaaaa2" }, 10)).map((m) => m.text),
        ["Hello"],
    );
    // One undecided card per pull request in a space: the newer stays.
    assert.deepEqual(
        (await store.spaceCards(shared.id)).map((c) => [c.id, c.goal, c.status, c.closed]),
        [
            ["c1", "aaaaaaaaaaa1", "dismissed", "replaced"],
            ["c2", "aaaaaaaaaaa2", "pending", null],
        ],
    );
    assert.equal((await store.spaceCard("c3"))?.space, spaces[1]?.id);
    assert.equal((await store.spaceQuestion("q1"))?.goal, "aaaaaaaaaaa1");
    assert.deepEqual(
        (await store.spaceTasks(shared.id)).map((t) => [t.task, t.goal, t.started]),
        [
            ["tttttttttttt", "aaaaaaaaaaa1", true],
            ["uuuuuuuuuuuu", "aaaaaaaaaaa2", false],
        ],
    );
    await store.close();
    const db = new DatabaseSync(join(dir, "olimp.db"), { readOnly: true });
    try {
        const tables = (
            db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
                name: string;
            }[]
        ).map((t) => t.name);
        assert.ok(!tables.some((name) => name.startsWith("manager")), "the old tables are gone");
    } finally {
        db.close();
    }
    // Opened again, nothing moves twice.
    const again = await Store.open(dir);
    try {
        assert.equal((await again.spaces()).length, 3);
    } finally {
        await again.close();
    }
});

test("an automation serves one goal: another space's link, card or proposal is refused", async () => {
    const s = await setup();
    const automation = await nightly(s.store);
    s.plan([
        {
            calls: [
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: { kind: "automation", automation: automation.id, reason: "Mine" },
                },
            ],
        },
    ]);
    const { goal: a } = await s.create();
    const { space: other, goal: b } = await s.create({ name: "Other" });
    const link = (goal: string) =>
        s.api("PUT", `/api/goals/${goal}/automations/${automation.id}`, {});
    assert.equal((await link(a.id)).status, 200);
    const refused = await link(b.id);
    assert.deepEqual([refused.status, refused.body.code], [409, "goal.automationElsewhere"]);
    assert.equal(await s.store.linkGoalAutomation(other.id, b.id, automation.id), false);
    // Moving it between goals of one space is fine.
    const second = await s.addGoal(a.space, { title: "Docs" });
    assert.equal((await link(second.id)).status, 200);
    assert.equal((await s.store.goalAutomation(automation.id))?.goal, second.id);
    // A card of the other space cannot turn it on, and its agent cannot propose one.
    const proposed = await s.store.proposeSpaceCard(other.id, b.id, {
        kind: "automation",
        repo: "demo",
        target: `automation:${automation.id}`,
        title: "Nightly",
        reason: "Useful",
        number: null,
        url: null,
        sha: null,
        method: null,
        automation: automation.id,
        version: "x",
        state: null,
        task: null,
        toGoal: null,
    });
    const card = "card" in proposed ? proposed.card.id : "";
    const approved = await s.api("POST", `/api/spaces/${other.id}/cards/${card}/approve`, {});
    assert.deepEqual([approved.status, approved.body.code], [409, "goal.automationElsewhere"]);
    assert.equal((await s.store.spaceCard(card))?.status, "pending");
    await send(s, b.id, "Propose the nightly");
    await idle(other.id);
    assert.deepEqual(
        s.results()[0]?.map((r) => [r.status, r.body.code]),
        [[409, "goal.automationElsewhere"]],
    );
    // Pausing the goal it serves turns it off; nothing else of the other space changes.
    await turnOn(s.store, automation.id);
    await s.api("PATCH", `/api/goals/${second.id}`, { state: "paused" });
    assert.equal((await s.store.automation(automation.id))?.enabled, false);
    assert.deepEqual(await s.store.goalAutomations(other.id), []);
});

test("a goal that leaves open ends the wait of its queued messages with a notice", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const other = await s.addGoal(space.id, { title: "Docs" });
    const queue = (goal: string, role: "person" | "answer" | "event") =>
        s.store.addSpaceMessage(space.id, goal, { role, text: role, queued: true });
    await queue(goal.id, "person");
    await queue(goal.id, "answer");
    await queue(goal.id, "event");
    await queue(other.id, "person");
    const queued = async (id: string) =>
        (await s.api("GET", `/api/goals/${id}`)).body.queued as number;
    assert.equal(await queued(goal.id), 2);
    await s.api("PATCH", `/api/goals/${goal.id}`, { state: "done" });
    assert.equal(await queued(goal.id), 0);
    const messages = await chat(s.store, space.id, goal.id);
    assert.deepEqual(
        messages.map((m) => [m.role, m.status, m.notice, m.text]),
        [
            ["person", "taken", null, "person"],
            ["answer", "taken", null, "answer"],
            // OLIMP's word on a card still reaches the agent in its next look.
            ["event", "queued", null, "event"],
            ["notice", null, "unanswered", "done"],
            // Every change of state leaves a notice in the goal's chat.
            ["notice", null, "state", "done"],
        ],
    );
    // A message that slips in after the change waits without a turn, and counts nowhere.
    await queue(goal.id, "person");
    assert.equal(await queued(goal.id), 0);
    assert.equal((await s.api("GET", `/api/spaces/${space.id}`)).body.queued, 1);
    wakeSpace(s.store, s.cfg, space.id);
    await idle(space.id);
    assert.equal(s.calls().length, 1, "only the other goal's message gets a turn");
    assert.match(prompt(s.calls()[0] as string[]), /chat of the goal "Docs"/);
    // Leaving open with nothing queued leaves only the change's notice.
    await s.api("PATCH", `/api/goals/${other.id}`, { state: "paused" });
    assert.deepEqual(
        (await chat(s.store, space.id, other.id))
            .filter((m) => m.role === "notice")
            .map((m) => [m.notice, m.text]),
        [["state", "paused"]],
    );
});

test("a goal that is not open takes no automation, linked or by a card", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const automation = await nightly(s.store);
    await s.api("PATCH", `/api/goals/${goal.id}`, { state: "paused" });
    const linked = await s.api("PUT", `/api/goals/${goal.id}/automations/${automation.id}`, {});
    assert.deepEqual([linked.status, linked.body.code], [409, "goal.notOpen"]);
    assert.deepEqual(await s.store.goalAutomations(space.id), []);
    // A card of the space's own chat cannot turn on one that serves a paused goal either.
    await s.api("PATCH", `/api/goals/${goal.id}`, { state: "open" });
    await s.api("PUT", `/api/goals/${goal.id}/automations/${automation.id}`, {});
    await s.api("PATCH", `/api/goals/${goal.id}`, { state: "paused" });
    const proposed = await s.store.proposeSpaceCard(space.id, null, {
        kind: "automation",
        repo: "demo",
        target: `automation:${automation.id}`,
        title: "Nightly",
        reason: "Useful",
        number: null,
        url: null,
        sha: null,
        method: null,
        automation: automation.id,
        version: "x",
        state: null,
        task: null,
        toGoal: null,
    });
    const card = "card" in proposed ? proposed.card.id : "";
    const approved = await s.api("POST", `/api/spaces/${space.id}/cards/${card}/approve`, {});
    assert.deepEqual([approved.status, approved.body.code], [409, "goal.notOpen"]);
    assert.equal((await s.store.automation(automation.id))?.enabled, false);
});

test("migration 35 keeps the oldest link of an automation linked in several spaces", async () => {
    const dir = mkdtempSync(join(root, "links-"));
    const db = new DatabaseSync(join(dir, "olimp.db"));
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)");
    for (const m of MIGRATIONS.filter((m) => m.version <= 34)) {
        db.exec(m.sql);
        m.run?.(db);
        db.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(m.version);
    }
    const link = db.prepare(
        "INSERT INTO goal_automations (space, automation, goal, paused_with_goal, created_at) " +
            "VALUES (?, ?, ?, ?, ?)",
    );
    link.run("s2", "auto1", "g2", 0, "2026-02-01");
    link.run("s1", "auto1", "g1", 1, "2026-01-01");
    link.run("s1", "auto2", "g1", 0, "2026-01-02");
    // auto3's oldest link is to a paused goal, yet a newer one in another space turned it on.
    link.run("s1", "auto3", "g3", 0, "2026-01-03");
    link.run("s2", "auto3", "g2", 0, "2026-02-03");
    const goal = db.prepare(
        "INSERT INTO goals (id, space, title, purpose, instructions, character, state, " +
            "created_at, updated_at) VALUES (?, ?, 'G', '', '', 'zeus', ?, 'then', 'then')",
    );
    goal.run("g1", "s1", "open");
    goal.run("g2", "s2", "open");
    goal.run("g3", "s1", "paused");
    // An automation row with what its table requires and nothing else.
    const columns = (
        db.prepare("PRAGMA table_info(automations)").all() as {
            name: string;
            notnull: number;
            dflt_value: unknown;
            type: string;
        }[]
    ).filter((c) => c.name === "id" || (c.notnull && c.dflt_value === null));
    for (const id of ["auto1", "auto2", "auto3"])
        db.prepare(
            `INSERT INTO automations (${columns.map((c) => c.name).join(", ")}) VALUES ` +
                `(${columns.map(() => "?").join(", ")})`,
        ).run(...columns.map((c) => (c.name === "id" ? id : c.type === "INTEGER" ? 0 : "x")));
    db.exec("UPDATE automations SET enabled = 1");
    db.close();
    const store = await openStore(dir);
    assert.ok((await store.migrations()).includes(35));
    assert.deepEqual(
        [await store.goalAutomation("auto1"), await store.goalAutomation("auto2")].map((l) => [
            l?.space,
            l?.goal,
            l?.pausedWithGoal,
        ]),
        [
            ["s1", "g1", true],
            ["s1", "g1", false],
        ],
    );
    assert.equal(await store.linkGoalAutomation("s2", "g2", "auto1"), false);
    const third = await store.goalAutomation("auto3");
    assert.deepEqual([third?.goal, third?.pausedWithGoal], ["g3", true]);
    assert.equal((await store.automation("auto3"))?.enabled, false);
    assert.equal((await store.automation("auto1"))?.enabled, true);
    await store.close();
});

// ---- "Say something": the workspace's own chat routes each request ----

interface RouteView {
    id: string;
    message: string;
    part: number;
    text: string;
    kind: string;
    goal: string | null;
    goalTitle: string | null;
    task: string | null;
    question: string | null;
    moved: boolean;
}
type Said = { id: string; status: string | null; routes: RouteView[] };

const say = async (s: Awaited<ReturnType<typeof setup>>, space: string, text: string) => {
    const res = await s.api("POST", `/api/spaces/${space}/messages`, { text });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body as unknown as Said;
};

test("a message in the workspace's chat goes where it belongs at once, and only the rest to its agent", async () => {
    const s = await setup();
    s.plan([{ answer: "Answered" }]);
    const { space } = await s.create();
    const checkout = await s.addGoal(space.id, { title: "Ship the checkout redesign" });
    const search = await s.addGoal(space.id, { title: "Make search faster" });
    // Three requests in one message: a task in the goal it names, a quick task, a question.
    const first = await say(
        s,
        space.id,
        "Ship the checkout redesign: the coupon field rejects lowercase codes. " +
            "Bump vite in storefront. What is blocking search?",
    );
    assert.deepEqual(
        first.routes.map((r) => [r.part, r.kind, r.goal]),
        [
            [0, "added", checkout.id],
            [1, "task", null],
            // The agent answers it; the route names the goal it seems to be about.
            [2, "answer", search.id],
        ],
    );
    assert.equal(first.routes[0]?.goalTitle, "Ship the checkout redesign");
    // Something stays with the agent, so the message waits for its turn.
    assert.equal(first.status, "queued");
    const [added, quick] = first.routes;
    const task = await s.store.task(added?.task as string);
    assert.equal(task?.repo, "demo");
    assert.equal(
        task?.title,
        "Ship the checkout redesign: the coupon field rejects lowercase codes",
    );
    assert.equal(task?.workspace, "worktree");
    assert.equal((await s.store.task(quick?.task as string))?.title, "Bump vite in storefront");
    const filed = new Map((await s.store.spaceTasks(space.id)).map((t) => [t.task, t]));
    assert.equal(filed.get(added?.task as string)?.goal, checkout.id);
    assert.equal(filed.get(added?.task as string)?.started, true);
    assert.equal(filed.get(quick?.task as string)?.goal, null);
    // The goal's agent learns of the task with its next turn there.
    const told = (await chat(s.store, space.id, checkout.id)).find((m) => m.role === "event");
    assert.match(told?.text ?? "", new RegExp(`started task ${added?.task}`));
    // A note for search goes into its chat; bigger work no goal owns starts a goal of its own.
    const note = await say(s, space.id, "For search, try caching the facet counts too");
    assert.deepEqual(
        note.routes.map((r) => [r.kind, r.goal, r.task]),
        [["passed", search.id, null]],
    );
    assert.equal(note.status, null);
    const big = await say(
        s,
        space.id,
        "We should support invoices in several currencies for business buyers",
    );
    assert.equal(big.routes[0]?.kind, "goal");
    const made = await s.store.goal(big.routes[0]?.goal as string);
    assert.equal(made?.title, "Support invoices in several currencies for business buyers");
    assert.equal(made?.state, "open");
    assert.equal(
        made?.purpose,
        "We should support invoices in several currencies for business buyers",
    );
    await until("three turns", () => s.calls().length >= 3);
    await idle(space.id);
    const prompts = s.calls().map(prompt);
    // The workspace's agent hears what OLIMP did with the rest of the message.
    const own = prompts.find((p) => p.includes("What is blocking search?")) ?? "";
    assert.match(own, /OLIMP already sent parts of this message/);
    assert.match(own, new RegExp(`started task ${added?.task} in goal ${checkout.id}`));
    assert.match(own, /"What is blocking search\?": yours to answer/);
    // The goals' agents read the requests passed to them, in their own chats.
    const passed = (await chat(s.store, space.id, search.id)).find((m) => m.role === "person");
    assert.equal(passed?.text, "For search, try caching the facet counts too");
    assert.equal(passed?.ref, note.id);
    assert.ok(prompts.some((p) => p.includes("passed on to this goal from another chat")));
    const folders = s.folders();
    assert.ok(folders.some((f) => f.endsWith(join("goals", search.id))));
    assert.ok(folders.some((f) => f.endsWith(join("goals", made?.id as string))));
    assert.equal(s.calls().length, 3);
    // The chat's page carries what became of each request.
    const page = (await s.api("GET", `/api/spaces/${space.id}/messages`)).body as {
        routes: RouteView[];
    };
    assert.deepEqual(
        page.routes.map((r) => r.kind),
        ["added", "task", "answer", "passed", "goal"],
    );
    // route false sends it all to the agent.
    const plain = await s.api("POST", `/api/spaces/${space.id}/messages`, {
        text: "Bump react in storefront",
        route: false,
    });
    assert.equal(plain.body.status, "queued");
    assert.equal(plain.body.routes, undefined);
    assert.equal(
        (await s.api("POST", `/api/spaces/${space.id}/messages`, { text: "x", route: "no" })).body
            .code,
        "space.invalidRoute",
    );
    await idle(space.id);
});

test("an unclear request asks the person, and OLIMP carries out the pick without a turn", async () => {
    const s = await setup();
    const { space } = await s.create();
    const search = await s.addGoal(space.id, { title: "Make search faster" });
    const asked = await say(
        s,
        space.id,
        "We should make the product pages feel faster with search on phones",
    );
    const [route] = asked.routes;
    assert.equal(route?.kind, "asked");
    assert.equal(route?.goal, search.id);
    assert.equal(asked.status, null);
    const question = await s.store.spaceQuestion(route?.question as string);
    assert.equal(question?.goal, null);
    assert.equal(
        question?.question,
        "Where should “Make the product pages feel faster with search on phones” go?",
    );
    assert.deepEqual(
        question?.options.map((o) => o.label),
        ["New goal", "Add to “Make search faster”", "Quick task"],
    );
    // A request in Polish is read the same way.
    const pl = await s.api("POST", `/api/spaces/${space.id}/messages`, {
        text: "Chcę żeby strony produktów działały szybciej z search na telefonach",
    });
    const plRoute = (pl.body as unknown as Said).routes[0];
    assert.equal(plRoute?.kind, "asked");
    // The person picks the goal it shares a word with: a task starts there.
    const answered = await s.api(
        "POST",
        `/api/spaces/${space.id}/questions/${route?.question}/answer`,
        { answer: "Add to “Make search faster”" },
    );
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    const now = await s.store.spaceRoute(route?.id as string);
    assert.equal(now?.kind, "added");
    assert.equal(now?.goal, search.id);
    const filed = (await s.store.spaceTasks(space.id)).find((t) => t.task === now?.task);
    assert.equal(filed?.goal, search.id);
    assert.equal(
        (
            await s.api("POST", `/api/spaces/${space.id}/questions/${route?.question}/answer`, {
                answer: "New goal",
            })
        ).body.code,
        "manager.questionAnswered",
    );
    // A new goal, picked for the other request.
    await s.api("POST", `/api/spaces/${space.id}/questions/${plRoute?.question}/answer`, {
        answer: (await s.store.spaceQuestion(plRoute?.question as string))?.options[0]?.label,
    });
    const other = await s.store.spaceRoute(plRoute?.id as string);
    assert.equal(other?.kind, "goal");
    assert.equal(
        (await s.store.goal(other?.goal as string))?.title,
        "Strony produktów działały szybciej z search na telefonach",
    );
    // OLIMP's answers wake no turn of the workspace's own chat; only the new goal's chat has one.
    await idle(space.id);
    const answers = (await chat(s.store, space.id, null)).filter((m) => m.role === "answer");
    assert.equal(answers.length, 2);
    assert.ok(answers.every((m) => m.status === null));
    assert.deepEqual(
        s.folders().map((f) => f.split("/").slice(-2).join("/")),
        [`goals/${other?.goal}`],
    );
});

test("the person moves the task a request started; the route follows it", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const checkout = await s.addGoal(space.id, { title: "Ship the checkout redesign" });
    const later = await s.addGoal(space.id, { title: "Later" });
    await s.api("PATCH", `/api/goals/${later.id}`, { state: "paused" });
    const said = await say(s, space.id, "Bump vite in storefront");
    const route = said.routes[0] as RouteView;
    assert.equal(route.kind, "task");
    const move = (body: object, id = route.id) =>
        s.api("POST", `/api/spaces/${space.id}/routes/${id}/move`, body);
    const filedIn = async () =>
        (await s.store.spaceTasks(space.id)).find((t) => t.task === route.task)?.goal;
    const toGoal = await move({ goal: checkout.id });
    assert.equal(toGoal.status, 200, JSON.stringify(toGoal.body));
    assert.deepEqual(
        [toGoal.body.kind, toGoal.body.goal, toGoal.body.goalTitle, toGoal.body.moved],
        ["added", checkout.id, "Ship the checkout redesign", true],
    );
    assert.equal(await filedIn(), checkout.id);
    // The goal's agent learns it with its next turn there.
    assert.match(
        (await chat(s.store, space.id, checkout.id)).at(-1)?.text ?? "",
        /The person moved task .* here from under no goal/,
    );
    const waiting = (goal: string | null) =>
        s.store.queuedSpaceMessages(space.id, { goal }, ["person", "answer", "event"]);
    // A turn there took the note; when it fails after the task left, the note does not return.
    const taken = await s.store.takeSpaceMessages(space.id, { goal: checkout.id }, ["event"]);
    assert.equal(taken.length, 1);
    assert.equal((await move({ goal: null })).body.kind, "task");
    assert.equal(await filedIn(), null);
    await s.store.requeueSpaceMessages(taken.map((m) => m.id));
    assert.equal(await waiting(checkout.id), 0);
    const fresh = await move({ newGoal: true });
    assert.equal(fresh.body.kind, "goal");
    assert.equal(fresh.body.goalTitle, "Bump vite in storefront");
    assert.equal(await filedIn(), fresh.body.goal);
    // The new goal's chat gets the request in OLIMP's note with the task that already does it,
    // not as the person's message: that would wake its agent to start the same work again.
    const freshChat = await chat(s.store, space.id, fresh.body.goal as string);
    assert.deepEqual(
        freshChat.map((m) => [m.role, m.ref, m.status]),
        [["event", route.task, "queued"]],
    );
    assert.match(freshChat[0]?.text ?? "", new RegExp(`moved task ${route.task} `));
    assert.match(freshChat[0]?.text ?? "", /do not start another task/);
    assert.match(freshChat[0]?.text ?? "", /The request: "Bump vite in storefront"/);
    // Moved into a new goal again, it leaves nothing waiting in the one before.
    const again = await move({ newGoal: true });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.notEqual(again.body.goal, fresh.body.goal);
    assert.equal(await filedIn(), again.body.goal);
    assert.equal(await waiting(fresh.body.goal as string), 0);
    assert.equal(await waiting(checkout.id), 0);
    assert.equal(await waiting(again.body.goal as string), 1);
    await idle(space.id);
    assert.equal((await s.store.spaceTasks(space.id)).length, 1);
    assert.equal((await move({ goal: later.id })).body.code, "goal.notOpen");
    assert.equal((await move({ goal: "ffffffffffff" })).body.code, "goal.notFound");
    assert.equal((await move({ goal: goal.id, newGoal: true })).body.code, "space.invalidMove");
    assert.equal((await move({})).body.code, "space.invalidMove");
    // Only a request that started a task moves, and only in its own workspace.
    const note = await say(s, space.id, "For checkout, also try a bigger pay button");
    assert.equal(note.routes[0]?.kind, "passed");
    assert.equal(
        (await move({ goal: null }, note.routes[0]?.id)).body.code,
        "space.routeNotMovable",
    );
    const { space: other } = await s.create({ name: "Other" });
    const elsewhere = await s.api("POST", `/api/spaces/${other.id}/routes/${route.id}/move`, {
        goal: null,
    });
    assert.equal(elsewhere.body.code, "space.routeNotFound");
    // A goal deleted keeps the route, without its goal.
    await s.api("DELETE", `/api/goals/${again.body.goal}`);
    assert.equal((await s.store.spaceRoute(route.id))?.goal, null);
});

test("Say something without a workspace makes one for the project and routes the message there", async () => {
    const s = await setup();
    const first = await s.api("POST", "/api/spaces/say", {
        text: "Bump vite in storefront",
        repo: "demo",
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const made = first.body as {
        space: Space;
        created: boolean;
        message: Said;
    };
    assert.equal(made.created, true);
    assert.equal(made.space.name, "demo");
    assert.deepEqual(made.space.projects, [{ repo: "demo", access: "write" }]);
    assert.equal(made.message.routes[0]?.kind, "task");
    // The next one goes to the same workspace.
    const again = await s.api("POST", "/api/spaces/say", {
        text: "What is going on?",
        repo: "demo",
    });
    assert.equal(again.status, 200);
    assert.equal((again.body.space as Space).id, made.space.id);
    assert.equal(again.body.created, false);
    assert.equal((await s.store.spaces()).length, 1);
    await idle(made.space.id);
    const bad = await s.api("POST", "/api/spaces/say", { text: "Hi", repo: "nope" });
    assert.equal(bad.body.code, "repo.notRegistered");
    const read = await s.api("POST", "/api/spaces/say", {
        text: "Hi",
        repo: "other",
        access: "admin",
    });
    assert.equal(read.body.code, "space.invalidAccess");
});

test("the agent creates goals with a brief at once, and asks the person to finish a goal and move work", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const b = await s.addGoal(space.id, { title: "B" });
    const c = await s.addGoal(space.id, { title: "C" });
    const d = await s.addGoal(space.id, { title: "D" });
    // B rests: the person paused it.
    await s.api("PATCH", `/api/goals/${b.id}`, { state: "paused" });
    const { goal: foreign } = await s.create({ name: "Foreign" });
    // A task a request of the workspace's chat started: its route follows the move.
    const said = await say(s, space.id, "Bump vite in storefront");
    await idle(space.id);
    const mine = (await s.store.task(said.routes[0]?.task as string)) as { id: string };
    await s.store.trackSpaceTask(space.id, mine.id, true, goal.id);
    const loose = await s.store.createTask({ repo: "demo", title: "Loose", body: "" });
    const secret = await s.store.createTask({ repo: "secret", title: "Hidden", body: "" });
    await s.store.trackSpaceTask(space.id, secret.id, false, null);
    // A quick task the workspace follows under no goal: filing it under one is a move too.
    const quick = await s.store.createTask({ repo: "demo", title: "Quick", body: "" });
    await s.store.trackSpaceTask(space.id, quick.id, true, null);
    const goalCall = (title: string, more: object = {}) => ({
        method: "POST",
        path: "/api/manager/goals",
        body: { title, purpose: `Reach ${title}`, ...more },
    });
    const completion = (id: string) => ({
        method: "POST",
        path: `/api/manager/goals/${id}/completion`,
        body: { evidence: "It shipped in acme/demo#7" },
    });
    const moveCall = (task: string, to: string | null | undefined) => ({
        method: "POST",
        path: `/api/manager/tasks/${task}/move`,
        body: to === undefined ? {} : { goal: to, reason: "Belongs there" },
    });
    const track = (task: string, to: string) => ({
        method: "PUT",
        path: `/api/manager/tasks/${task}`,
        body: { goal: to },
    });
    s.plan([
        {
            answer: "Tidied up.",
            calls: [
                goalCall("One", {
                    kind: "once",
                    steps: ["Find the slow query", "Fix it"],
                    asks: ["Review the fix"],
                    done: ["Search answers in under 200 ms"],
                }),
                goalCall("Two"),
                goalCall("Three", { steps: Array.from({ length: 9 }, () => "x") }),
                goalCall("Three"),
                goalCall("Four"),
                completion(d.id),
                completion(b.id),
                completion(foreign.id),
                { method: "PATCH", path: `/api/manager/goals/${d.id}`, body: { state: "done" } },
                moveCall(mine.id, null),
                moveCall(mine.id, b.id),
                moveCall(mine.id, goal.id),
                moveCall(loose.id, goal.id),
                moveCall(secret.id, goal.id),
                moveCall(mine.id, undefined),
                completion(goal.id),
                track(loose.id, c.id),
                track(quick.id, c.id),
                { method: "DELETE", path: `/api/manager/tasks/${loose.id}` },
            ],
        },
    ]);
    await send(s, goal.id, "Tidy the goals up");
    await idle(space.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [201, null],
            [201, null],
            [400, "goal.invalidBrief"],
            [201, null],
            [429, "manager.turnGoalsLimit"],
            [201, null],
            [409, "goal.notOpen"],
            [404, "goal.notFound"],
            [403, "manager.toolForbidden"],
            [201, null],
            [409, "goal.notOpen"],
            [409, "manager.taskThere"],
            [404, "manager.taskNotFollowed"],
            [403, "manager.projectForbidden"],
            [400, "goal.required"],
            [201, null],
            [200, null],
            [201, null],
            [201, null],
        ],
    );
    // A goal the agent creates opens with the request that led to it and a brief of its plan.
    const one = results?.[0]?.body as unknown as Goal;
    assert.deepEqual([one.kind, one.state], ["once", "open"]);
    const opened = await chat(s.store, space.id, one.id);
    assert.deepEqual(
        opened.map((m) => [m.role, m.notice]),
        [
            ["person", null],
            ["notice", "brief"],
        ],
    );
    assert.equal(opened[0]?.text, "Tidy the goals up");
    assert.deepEqual(JSON.parse(opened[1]?.text ?? "{}"), {
        purpose: "Reach One",
        steps: ["Find the slow query", "Fix it"],
        asks: ["Review the fix"],
        done: ["Search answers in under 200 ms"],
    });
    // Finishing and moving wait for the person, as in Cezar.
    const goals = await s.store.goals(space.id);
    assert.deepEqual(
        goals.map((g) => [g.title, g.state]),
        [
            ["Ship", "open"],
            ["B", "paused"],
            ["C", "open"],
            ["D", "open"],
            ["One", "open"],
            ["Two", "open"],
            ["Three", "open"],
        ],
    );
    assert.equal(
        (await s.store.spaceTasks(space.id)).find((t) => t.task === mine.id)?.goal,
        goal.id,
    );
    const cards = await s.store.spaceCards(space.id, {}, ["pending"]);
    const move = cards.find((card) => card.kind === "move" && card.task === mine.id);
    // A task followed for the first time is filed at once; one followed under none waits.
    const tasks = await s.store.spaceTasks(space.id);
    assert.deepEqual(
        [
            tasks.find((t) => t.task === loose.id)?.goal,
            tasks.find((t) => t.task === quick.id)?.goal,
        ],
        [c.id, null],
    );
    const refile = cards.find((card) => card.kind === "move" && card.task === quick.id);
    assert.deepEqual([refile?.goal, refile?.toGoal], [goal.id, c.id]);
    // Untracking a task filed under a goal only proposes to take it out.
    const unfile = cards.find((card) => card.kind === "move" && card.task === loose.id);
    assert.deepEqual([unfile?.toGoal, tasks.some((t) => t.task === loose.id)], [null, true]);
    const done = cards.find((card) => card.kind === "goal" && card.goal === goal.id);
    const finish = cards.find((card) => card.kind === "goal" && card.goal === d.id);
    assert.deepEqual(
        [finish?.target, finish?.state, finish?.reason],
        [`goal:${d.id}`, "done", "It shipped in acme/demo#7"],
    );
    assert.deepEqual(
        [move?.goal, move?.task, move?.toGoal, move?.target, move?.reason],
        [goal.id, mine.id, null, `task:${mine.id}`, "Belongs there"],
    );
    assert.deepEqual([done?.goal, done?.target, done?.title], [goal.id, `goal:${goal.id}`, "Ship"]);
    // The person approves: the task moves, its route follows, the goal is done with a notice.
    const decide = (card: string, decision: string) =>
        s.api("POST", `/api/spaces/${space.id}/cards/${card}/${decision}`);
    assert.equal((await decide(move?.id as string, "approve")).body.status, "done");
    assert.equal((await s.store.spaceTasks(space.id)).find((t) => t.task === mine.id)?.goal, null);
    assert.deepEqual([(await s.store.spaceRoute(said.routes[0]?.id as string))?.kind], ["task"]);
    assert.equal((await decide(done?.id as string, "approve")).body.status, "done");
    assert.equal((await s.store.goal(goal.id))?.state, "done");
    const notice = (await chat(s.store, space.id, goal.id)).find((m) => m.notice === "state");
    assert.deepEqual([notice?.text, notice?.ref], ["done", done?.id]);
    // A card on a goal the person finished meanwhile closes without effect.
    await s.api("PATCH", `/api/goals/${d.id}`, { state: "done" });
    const stale = await decide(finish?.id as string, "approve");
    assert.deepEqual([stale.body.status, stale.body.closed], ["dismissed", "settled"]);
    await idle(space.id);
});

test("finishing or pausing a goal leaves its tasks at work; a goal has no closed state", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const queued = await s.store.createTask({ repo: "demo", title: "Queued", body: "" });
    await s.store.trackSpaceTask(space.id, queued.id, true, goal.id);
    const closed = await s.api("PATCH", `/api/goals/${goal.id}`, { state: "closed" });
    assert.equal(closed.body.code, "goal.invalidState");
    for (const state of ["paused", "done"]) {
        const changed = await s.api("PATCH", `/api/goals/${goal.id}`, { state });
        assert.equal(changed.status, 200, JSON.stringify(changed.body));
        assert.equal((await s.store.task(queued.id))?.status, "queued");
    }
});

test("what the person read and when they last opened a workspace is kept on the server", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const { goal: foreign } = await s.create({ name: "Foreign" });
    const own = await s.store.addSpaceMessage(space.id, null, { role: "manager", text: "Hi" });
    const said = await s.store.addSpaceMessage(space.id, goal.id, { role: "manager", text: "Yo" });
    const view = async () => (await s.api("GET", `/api/spaces/${space.id}`)).body;
    assert.deepEqual([(await view()).seen, (await view()).visitedAt], [0, null]);
    const seen = (body: object) => s.api("POST", `/api/spaces/${space.id}/seen`, body);
    assert.deepEqual((await seen({ seq: own.seq })).body, { goal: null, seq: own.seq });
    // The mark only moves forward, and never past the chat's newest message.
    assert.deepEqual((await seen({ goal: null, seq: 1 })).body.seq, own.seq);
    assert.deepEqual((await seen({ goal: null, seq: 1e12 })).body.seq, own.seq);
    assert.equal((await seen({ goal: goal.id, seq: said.seq })).status, 200);
    assert.equal((await seen({ goal: foreign.id, seq: 1 })).status, 404);
    assert.equal((await seen({ seq: -1 })).body.code, "space.invalidSeen");
    assert.equal((await seen({ goal: 5, seq: 1 })).body.code, "space.invalidSeen");
    const detail = await view();
    assert.equal(detail.seen, own.seq);
    assert.deepEqual(
        (detail.goals as { id: string; seen: number }[]).map((g) => [g.id, g.seen]),
        [[goal.id, said.seq]],
    );
    // A visit tells when the one before was.
    const first = await s.api("POST", `/api/spaces/${space.id}/visit`);
    assert.deepEqual(first.body, { previous: null });
    const second = await s.api("POST", `/api/spaces/${space.id}/visit`);
    assert.match(String(second.body.previous), /^\d{4}-\d\d-\d\dT/);
    assert.equal((await view()).visitedAt !== null, true);
    // For you lists the chats with something unread, and none read up to their latest.
    const unread = async () =>
        (
            (await s.api("GET", "/api/spaces/waiting")).body.unread as {
                space: { id: string };
                goal: { id: string } | null;
            }[]
        ).map((u) => [u.space.id, u.goal?.id ?? null]);
    assert.deepEqual(await unread(), []);
    await s.store.addSpaceMessage(space.id, goal.id, { role: "manager", text: "News" });
    await s.store.addSpaceMessage(foreign.space, null, {
        role: "notice",
        text: "",
        notice: "failed",
    });
    assert.deepEqual(await unread(), [
        [foreign.space, null],
        [space.id, goal.id],
    ]);
    // Deleting a goal or the workspace takes their marks with them.
    await s.api("DELETE", `/api/goals/${goal.id}`);
    assert.deepEqual(
        (await s.store.spaceSeen("", space.id)).map((row) => row.goal),
        [null],
    );
    await s.api("DELETE", `/api/spaces/${space.id}`);
    assert.deepEqual(await s.store.spaceSeen("", space.id), []);
});

test("routines list a workspace's automations by goal, with the latest run and the week's cost", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const { goal: foreign } = await s.create({ name: "Foreign" });
    const served = await nightly(s.store);
    const loose = await nightly(s.store, "other");
    const outside = await nightly(s.store, "secret");
    const elsewhere = await nightly(s.store);
    assert.equal(
        (await s.api("PUT", `/api/goals/${goal.id}/automations/${served.id}`)).status,
        200,
    );
    assert.equal(
        (await s.api("PUT", `/api/goals/${foreign.id}/automations/${elsewhere.id}`)).status,
        200,
    );
    await turnOn(s.store, served.id);
    const job = (await s.store.runAutomation(served.id)) as { id: string };
    await s.store.update(job.id, { status: "failed", error: "boom", costUsd: 0.25 });
    const routines = (await s.api("GET", `/api/spaces/${space.id}/routines`)).body as unknown as {
        id: string;
        goal: string | null;
        enabled: boolean;
        nextRunAt: string | null;
        last: { kind: string; id: string; status: string; costUsd: number } | null;
        week: { runs: number; failed: number; costUsd: number };
    }[];
    assert.deepEqual(
        routines.map((r) => [r.id, r.goal]).sort(),
        [
            [loose.id, null],
            [served.id, goal.id],
        ].sort(),
    );
    assert.equal(
        routines.some((r) => r.id === outside.id || r.id === elsewhere.id),
        false,
    );
    const mine = routines.find((r) => r.id === served.id);
    assert.deepEqual(
        [mine?.enabled, !!mine?.nextRunAt, mine?.last?.kind, mine?.last?.id, mine?.last?.status],
        [true, true, "task", job.id, "failed"],
    );
    assert.deepEqual(mine?.week, { runs: 1, failed: 1, costUsd: 0.25 });
    assert.deepEqual(routines.find((r) => r.id === loose.id)?.last, null);
    // For you names the routine that is on and failed last.
    const waiting = (await s.api("GET", "/api/spaces/waiting")).body as {
        failing: {
            space: { id: string };
            goal: { id: string } | null;
            automation: { id: string };
        }[];
    };
    assert.deepEqual(
        waiting.failing.map((f) => [f.space.id, f.goal?.id, f.automation.id]),
        [[space.id, goal.id, served.id]],
    );
});

test("For you lists every workspace's cards and questions, the oldest first", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const { space: second } = await s.create({ name: "Second" });
    await s.store.addSpaceQuestion(space.id, goal.id, "Which?", [
        { label: "A", description: "" },
        { label: "B", description: "" },
    ]);
    // Apart in time, so the oldest first is one order.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await s.store.proposeSpaceCard(second.id, null, {
        kind: "goal",
        repo: "",
        target: `goal:${goal.id}`,
        title: "Ship",
        reason: "",
        number: null,
        url: null,
        sha: null,
        method: null,
        automation: null,
        version: null,
        state: "done",
        task: null,
        toGoal: null,
    });
    const { items } = (await s.api("GET", "/api/spaces/waiting")).body as {
        items: { kind: string; space: { id: string; name: string }; goal: { id: string } | null }[];
    };
    assert.deepEqual(
        items.map((i) => [i.kind, i.space.name, i.goal?.id ?? null]),
        [
            ["question", "Ops", goal.id],
            ["card", "Second", null],
        ],
    );
});

test("migration 38 starts each owner with every chat read, as the browser kept it before", async () => {
    const home = mkdtempSync(join(root, "seen-"));
    const store = await Store.open(home);
    const space = await store.createSpace(
        {
            name: "S",
            instructions: "",
            projects: [],
            agent: "claude",
            model: null,
            effort: null,
            ...SPACE_DEFAULTS,
        },
        "u1",
    );
    const goal = await store.createGoal(space.id, { title: "G", purpose: "", ...GOAL_DEFAULTS });
    await store.addSpaceMessage(space.id, null, { role: "manager", text: "a" });
    const own = await store.addSpaceMessage(space.id, null, { role: "notice", text: "b" });
    const said = await store.addSpaceMessage(space.id, goal.id, { role: "manager", text: "c" });
    await store.close();
    // Back to before migration 38, then open again.
    const db = new DatabaseSync(join(home, "olimp.db"));
    db.exec(
        "DROP TABLE space_seen; DROP INDEX tasks_automation; DROP INDEX workflow_runs_automation; " +
            "DELETE FROM schema_migrations WHERE version = 38;",
    );
    db.close();
    const again = await Store.open(home);
    assert.deepEqual(
        (await again.spaceSeen("u1", space.id)).map((row) => [row.goal, row.seq]),
        [
            [null, own.seq],
            [goal.id, said.seq],
        ],
    );
    await again.close();
});

test("what became of a card of a goal that rests is told in the workspace's chat, where a turn reads it", async () => {
    const s = await setup();
    s.plan([{ answer: "Noted." }]);
    const { space, goal } = await s.create();
    const kept = await s.addGoal(space.id, { title: "Kept" });
    const resting = await s.addGoal(space.id, { title: "Resting" });
    const automation = await nightly(s.store);
    const goalCard = (of: string, state: string) =>
        s.store.proposeSpaceCard(space.id, of, {
            kind: "goal",
            repo: "",
            target: `goal:${of}`,
            title: "Pause",
            reason: "Nothing to do",
            number: null,
            url: null,
            sha: null,
            method: null,
            automation: null,
            version: null,
            state: state as never,
            task: null,
            toGoal: null,
        });
    const decide = async (made: Awaited<ReturnType<typeof goalCard>>, decision: string) => {
        const card = (made as { card: SpaceCard }).card;
        const res = await s.api("POST", `/api/spaces/${space.id}/cards/${card.id}/${decision}`);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        return card;
    };
    const told = async (card: string) =>
        (await s.store.spaceMessages(space.id, {}, 100))
            .filter((m) => m.role === "event" && m.ref === card)
            .map((m) => m.goal);
    // Approved: the goal it paused takes no turn, so the workspace's chat hears of it.
    const paused = await decide(await goalCard(goal.id, "paused"), "approve");
    assert.equal((await s.store.goal(goal.id))?.state, "paused");
    assert.deepEqual(await told(paused.id), [null]);
    // A card left in a goal that rests by now: the same.
    const automationCard = await s.store.proposeSpaceCard(space.id, resting.id, {
        kind: "automation",
        repo: "demo",
        target: `automation:${automation.id}`,
        title: "Nightly",
        reason: "Keep it green",
        number: null,
        url: null,
        sha: null,
        method: null,
        automation: automation.id,
        version: "v",
        state: null,
        task: null,
        toGoal: null,
    });
    await s.api("PATCH", `/api/goals/${resting.id}`, { state: "paused" });
    const rejected = await decide(automationCard, "reject");
    assert.deepEqual(await told(rejected.id), [null]);
    // Rejected in a goal that stays open: its own chat, as before.
    const stays = await decide(await goalCard(kept.id, "done"), "reject");
    assert.deepEqual(await told(stays.id), [kept.id]);
    // The next turn of the workspace's chat reads both.
    const res = await s.api("POST", `/api/spaces/${space.id}/messages`, {
        text: "How do things stand?",
        route: false,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await idle(space.id);
    const turn = prompt(s.calls().at(-1) as string[]);
    assert.match(turn, new RegExp(`The person approved .*${paused.id}.*the goal is paused now`));
    assert.match(turn, new RegExp(`The person rejected .*${rejected.id}`));
    assert.doesNotMatch(turn, new RegExp(stays.id));
});

test("a workspace's settings: autonomy, notifications, merges, follow-ups, logins and backups are checked and kept", async () => {
    const s = await setup();
    const { space } = await s.create({
        character: "athena",
        autonomy: "all",
        notify: "everything",
        merges: "off",
        cancelAny: true,
    });
    assert.deepEqual(
        [
            space.character,
            space.autonomy,
            space.notify,
            space.merges,
            space.followUp,
            space.cancelAny,
            space.state,
        ],
        ["athena", "all", "everything", "off", true, true, "active"],
    );
    const patch = (body: object) => s.api("PATCH", `/api/spaces/${space.id}`, body);
    for (const [body, code] of [
        [{ autonomy: "sometimes" }, "space.invalidSetting"],
        [{ notify: "loud" }, "space.invalidSetting"],
        [{ merges: "always" }, "space.invalidSetting"],
        [{ failback: "never" }, "space.invalidSetting"],
        [{ state: "gone" }, "space.invalidSetting"],
        [{ state: "closed" }, "space.invalidSetting"],
        [{ followUp: 1 }, "space.invalidSetting"],
        [{ character: "Zeus!" }, "manager.invalidCharacter"],
        [{ login: "work" }, "space.unknownLogin"],
        [{ backups: [{ agent: "codex" }] }, "manager.agentUnsupported"],
        [{ backups: Array(4).fill({ agent: "claude" }) }, "space.invalidBackups"],
        [{ agentSlot: 1 }, "space.invalidSlot"],
    ] as const)
        assert.equal((await patch(body)).body.code, code, JSON.stringify(body));
    const work = await addLogin(s.cfg, null, "claude", "work");
    assert.ok(work);
    const saved = await patch({
        login: "default",
        backups: [{ agent: "claude", model: "sonnet", login: "work" }],
        failback: "manual",
        followUp: false,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(
        [saved.body.login, saved.body.backups, saved.body.failback, saved.body.followUp],
        [
            null,
            [{ agent: "claude", model: "sonnet", effort: null, login: "work" }],
            "manual",
            false,
        ],
    );
    assert.equal((await patch({ agentSlot: 1 })).body.agentSlot, 1);
    // Fewer backups than the one answering puts the first one back.
    assert.equal((await patch({ backups: [] })).body.agentSlot, 0);
    // A goal follows the workspace unless it says otherwise.
    const goal = await s.addGoal(space.id, { kind: "once", notify: "off" });
    assert.deepEqual(
        [goal.kind, goal.autonomy, goal.merges, goal.notify],
        ["once", null, null, "off"],
    );
    const goalPatch = (body: object) => s.api("PATCH", `/api/goals/${goal.id}`, body);
    assert.equal((await goalPatch({ kind: "forever" })).body.code, "space.invalidSetting");
    assert.equal((await goalPatch({ autonomy: "never" })).body.code, "space.invalidSetting");
    const changed = await goalPatch({ autonomy: "ask", notify: null });
    assert.deepEqual([changed.body.autonomy, changed.body.notify], ["ask", null]);
});

test("a workspace's shared memory is the person's and the agent's, and every chat's turn shows it", async () => {
    const s = await setup();
    s.plan([
        {
            calls: [
                {
                    method: "PUT",
                    path: "/api/manager/memory/release-day",
                    body: { text: "Fridays", shared: true },
                },
            ],
        },
        { answer: "Noted" },
    ]);
    const { space, goal } = await s.create();
    const put = await s.api("PUT", `/api/spaces/${space.id}/memory/tone`, { text: "Be brief" });
    assert.deepEqual([put.status, put.body.text, put.body.byAgent], [200, "Be brief", false]);
    assert.equal(
        (await s.api("PUT", `/api/spaces/${space.id}/memory/Bad Key`, { text: "x" })).body.code,
        "goal.invalidKey",
    );
    await send(s, goal.id, "Remember the release day");
    await idle(space.id);
    assert.equal(s.results()[0]?.[0]?.status, 200);
    const memory = (await s.api("GET", `/api/spaces/${space.id}/memory`)).body as unknown as {
        key: string;
        byAgent: boolean;
    }[];
    assert.deepEqual(
        memory.map((m) => [m.key, m.byAgent]),
        [
            ["tone", false],
            ["release-day", true],
        ],
    );
    assert.deepEqual(await s.store.goalMemory(goal.id), [], "a goal's own memory stays apart");
    // The first turn showed the person's entry; the space's own chat sees both.
    assert.match(prompt(s.calls()[0] as string[]), /shared memory[\s\S]*- tone: Be brief/);
    await s.api("POST", `/api/spaces/${space.id}/messages`, { text: "Status?", route: false });
    await idle(space.id);
    assert.match(prompt(s.calls()[1] as string[]), /- release-day: Fridays/);
    assert.equal((await s.api("GET", "/api/spaces")).body[0 as never]?.["memory" as never], 2);
    const dropped = await s.api("DELETE", `/api/spaces/${space.id}/memory/tone`);
    assert.equal(dropped.status, 200);
    assert.equal(
        (await s.api("DELETE", `/api/spaces/${space.id}/memory/tone`)).body.code,
        "space.memoryNotFound",
    );
});

test("a paused workspace starts nothing and takes no messages until it is resumed", async () => {
    const s = await setup();
    s.plan([{ answer: "On it" }, { answer: "Back at it" }]);
    const { space, goal } = await s.create();
    const state = (value: string) => s.api("PATCH", `/api/spaces/${space.id}`, { state: value });
    const paused = await state("paused");
    assert.deepEqual([paused.status, paused.body.state], [200, "paused"]);
    assert.ok(paused.body.stateChangedAt);
    const refused = await send(s, goal.id, "Anyone?");
    assert.deepEqual([refused.status, refused.body.code], [409, "space.notActive"]);
    const own = await s.api("POST", `/api/spaces/${space.id}/messages`, { text: "Hi" });
    assert.equal(own.body.code, "space.notActive");
    // A look asked for does not run while it rests.
    wakeSpace(s.store, s.cfg, space.id, true);
    await idle(space.id);
    assert.equal(s.calls().length, 0);
    // "Say something" with no workspace picked does not double a paused one: as in Cezar, it
    // holds the message, unrouted and without a turn, until it is resumed.
    const toPaused = await s.api("POST", "/api/spaces/say", { text: "Fix it", repo: "demo" });
    const held = toPaused.body.message as { held?: boolean; status: string; routes?: unknown };
    assert.deepEqual(
        [toPaused.status, toPaused.body.created, held.held, held.status, held.routes],
        [200, false, true, "queued", undefined],
    );
    assert.equal((await s.store.spaces()).length, 1);
    await idle(space.id);
    assert.equal(s.calls().length, 0);
    // An automation serving one of its goals waits too, and runs again once it is resumed.
    const automation = await nightly(s.store);
    await turnOn(s.store, automation.id);
    assert.ok(await s.store.linkGoalAutomation(space.id, goal.id, automation.id));
    const night = new Date(2026, 11, 21, 3, 0);
    assert.deepEqual(await runDue(s.store, night), []);
    const resumed = await state("active");
    assert.equal(resumed.body.state, "active");
    assert.deepEqual(
        (await chat(s.store, space.id, null))
            .filter((m) => m.notice === "spaceState")
            .map((m) => m.text),
        ["paused", "active"],
    );
    assert.equal((await runDue(s.store, night)).length, 1);
    // The held message is the agent's now, in the workspace's own chat.
    await idle(space.id);
    assert.equal(s.calls().length, 1);
    assert.match(prompt(s.calls()[0] as string[]), /Fix it/);
    assert.equal((await chat(s.store, space.id, null)).at(-1)?.text, "On it");
    assert.equal((await send(s, goal.id, "Go on")).status, 201);
    await idle(space.id);
    assert.equal((await chat(s.store, space.id, goal.id)).at(-1)?.text, "Back at it");
});

test("pausing ends the turn at work, and a turn that outlives the pause starts nothing", async () => {
    const s = await setup();
    const startTask = {
        method: "POST",
        path: "/api/tasks",
        body: { repo: "demo", title: "Fix it", body: "Fix it" },
    };
    s.plan([
        { calls: [startTask], sleepMs: 600 },
        { answer: "never", sleepMs: 20_000 },
    ]);
    const { space, goal } = await s.create();
    await send(s, goal.id, "Fix it");
    await until("the turn to start", () => spaceBusy(space.id));
    // Paused behind the turn's back: its calls that change anything are refused.
    await s.store.setSpaceState(space.id, "paused", null);
    await idle(space.id);
    assert.deepEqual(
        s.results()[0]?.map((r) => [r.status, r.body.code]),
        [[409, "manager.spaceResting"]],
    );
    assert.equal((await s.store.tasks()).length, 0);
    // Paused by the person: the turn at work is stopped.
    await s.api("PATCH", `/api/spaces/${space.id}`, { state: "active" });
    await send(s, goal.id, "Again");
    await until("the turn to start", () => spaceBusy(space.id));
    const started = Date.now();
    await s.api("PATCH", `/api/spaces/${space.id}`, { state: "paused" });
    await idle(space.id);
    assert.ok(Date.now() - started < 10_000);
    assert.ok((await chat(s.store, space.id, goal.id)).some((m) => m.notice === "stopped"));
});

test("how much the agent does alone: the prompt says it, all moves tasks at once, a goal may differ", async () => {
    const s = await setup();
    s.plan([{}]);
    const { space, goal } = await s.create({ autonomy: "ask" });
    const other = await s.addGoal(space.id, { title: "Docs" });
    const task = await s.store.createTask({ repo: "demo", title: "Docs fix", body: "" });
    await s.store.trackSpaceTask(space.id, task.id, true, goal.id);
    await send(s, goal.id, "Hi");
    await idle(space.id);
    assert.match(
        prompt(s.calls()[0] as string[]),
        /Ask and wait for the person who runs OLIMP's approval/,
    );
    // The goal handles everything though its workspace asks: the move happens at once.
    await s.api("PATCH", `/api/goals/${goal.id}`, { autonomy: "all" });
    s.plan([
        {},
        {
            calls: [
                {
                    method: "POST",
                    path: `/api/manager/tasks/${task.id}/move`,
                    body: { goal: other.id, reason: "Docs work" },
                },
            ],
        },
    ]);
    await send(s, goal.id, "Move the docs fix");
    await idle(space.id);
    assert.equal(s.results()[1]?.[0]?.status, 200);
    assert.equal((await s.store.spaceTasks(space.id))[0]?.goal, other.id);
    assert.deepEqual(await s.store.spaceCards(space.id, {}, ["pending"]), []);
    assert.match(prompt(s.calls()[1] as string[]), /on your own as far as/);
});

test("merges: off refuses a proposal, auto merges the checked head at once", async () => {
    const s = await setup();
    s.pull(7, { headRefOid: SHA("a") });
    const propose = {
        method: "POST",
        path: "/api/manager/proposals",
        body: { kind: "merge", repo: "demo", number: 7, sha: SHA("a"), reason: "Green" },
    };
    s.plan([{ calls: [propose] }, {}, { calls: [propose] }]);
    const { space, goal } = await s.create({ merges: "off" });
    await send(s, goal.id, "Merge it");
    await idle(space.id);
    assert.deepEqual(
        s.results()[0]?.map((r) => [r.status, r.body.code]),
        [[403, "manager.mergesOff"]],
    );
    assert.match(prompt(s.calls()[0] as string[]), /Merges are off here: do not propose them/);
    await s.api("PATCH", `/api/spaces/${space.id}`, { merges: "auto" });
    await send(s, goal.id, "Now");
    await idle(space.id);
    await send(s, goal.id, "Merge it now");
    await idle(space.id);
    const [result] = s.results()[2] ?? [];
    assert.ok(result);
    assert.equal(result.status, 201);
    assert.equal((result.body.card as SpaceCard).status, "done");
    assert.deepEqual(s.merges(), [
        `api --method PUT repos/acme/demo/pulls/7/merge -f merge_method=squash -f sha=${SHA("a")}`,
    ]);
    // A project it may only read merges nothing by itself: the card waits for the person.
    s.pull(8, { headRefOid: SHA("b") });
    s.plan([{ calls: [{ ...propose, body: { ...propose.body, number: 8, sha: SHA("b") } }] }]);
    rmSync(join(s.dir, "calls.jsonl"));
    rmSync(join(s.dir, "results.jsonl"));
    await s.api("PATCH", `/api/spaces/${space.id}`, {
        projects: [{ repo: "demo", access: "read" }],
    });
    await send(s, goal.id, "Merge 8");
    await idle(space.id);
    const [readOnly] = s.results()[0] ?? [];
    assert.equal((readOnly?.body.card as SpaceCard | undefined)?.status, "pending");
    assert.equal(s.merges().length, 1);
});

test("an agent out of its limits hands the turn to the next one, and back as failback says", async () => {
    const s = await setup();
    const work = await addLogin(s.cfg, null, "claude", "work");
    writeFileSync(join(work?.dir as string, ".credentials.json"), "{}");
    const limit = "Claude AI usage limit reached|1760000000";
    s.plan([{ fail: limit }, { answer: "From the backup" }, { answer: "From the first" }]);
    const { space, goal } = await s.create({ backups: [{ agent: "claude", login: "work" }] });
    await send(s, goal.id, "Hi");
    await idle(space.id);
    assert.equal(s.configs()[0], null);
    assert.equal(s.configs()[1], work?.dir);
    assert.equal((await s.store.space(space.id))?.agentSlot, 1);
    const own = await chat(s.store, space.id, null);
    assert.deepEqual(
        own.filter((m) => m.notice === "switched").map((m) => m.text),
        ["1 claude work"],
    );
    assert.equal((await chat(s.store, space.id, goal.id)).at(-1)?.text, "From the backup");
    // failback auto: the next turn tries the first one again, which works now.
    await send(s, goal.id, "Again");
    await idle(space.id);
    assert.equal(s.configs()[2], null);
    assert.equal((await s.store.space(space.id))?.agentSlot, 0);
    // manual: it stays on the backup until the person switches back.
    s.plan([{ fail: limit }, { answer: "Backup" }, { answer: "Still backup" }]);
    rmSync(join(s.dir, "calls.jsonl"));
    await s.api("PATCH", `/api/spaces/${space.id}`, { failback: "manual" });
    await send(s, goal.id, "One");
    await idle(space.id);
    await send(s, goal.id, "Two");
    await idle(space.id);
    assert.deepEqual(s.configs(), [null, work?.dir, work?.dir]);
    // A new name keeps the backup in use; changing that backup hands the turn back to the first.
    const patch = (body: object) =>
        s.api("PATCH", `/api/spaces/${space.id}`, body).then((r) => r.body.agentSlot);
    assert.equal(await patch({ name: "Renamed" }), 1);
    assert.equal(await patch({ backups: [{ agent: "claude", login: "work", effort: "high" }] }), 0);
    await s.store.saveSpaceState(space.id, { agentSlot: 1 });
    assert.equal(await patch({ backups: [] }), 0);
    await patch({ backups: [{ agent: "claude", login: "work" }] });
    assert.equal(await patch({ agentSlot: 0 }), 0);
    // A failure that is not the account's stays with the agent that had it.
    s.plan([{ fail: "Error: something broke" }]);
    rmSync(join(s.dir, "calls.jsonl"));
    await send(s, goal.id, "Three");
    await idle(space.id);
    assert.equal(s.calls().length, 1);
});

test("a task the workspace follows posts a status card at once, then wakes one follow-up turn", async () => {
    const s = await setup();
    s.plan([{ answer: "OLIMP:IMPORTANT Fix it failed\nIt failed on the build; I will retry." }]);
    const { space, goal } = await s.create();
    const task = await s.store.createTask({ repo: "demo", title: "Fix it", body: "" });
    await s.store.trackSpaceTask(space.id, task.id, true, goal.id);
    await s.store.update(task.id, { status: "failed", error: "npm run build: exit 1" });
    await followTask(s.store, s.cfg, task.id);
    await idle(space.id);
    // Told once per state: again, nothing new.
    await followTask(s.store, s.cfg, task.id);
    await idle(space.id);
    assert.equal(s.calls().length, 1);
    const said = prompt(s.calls()[0] as string[]);
    assert.match(said, /Tasks filed under this goal settled/);
    assert.match(said, new RegExp(`Task ${task.id} "Fix it" in demo failed`));
    assert.match(said, /npm run build: exit 1/);
    const messages = await chat(s.store, space.id, goal.id);
    assert.deepEqual(
        messages.map((m) => [m.role, m.notice, m.text, m.important, m.headline]),
        [
            ["notice", "task", "failed", true, null],
            ["followup", null, messages[1]?.text, false, null],
            ["manager", null, "It failed on the build; I will retry.", true, "Fix it failed"],
        ],
    );
    assert.equal(messages[0]?.ref, task.id);
    assert.equal(messages[1]?.status, "taken");
    // A cancelled task gets its card but no turn, as does any task with follow-ups off.
    const cancelled = await s.store.createTask({ repo: "demo", title: "Dropped", body: "" });
    await s.store.trackSpaceTask(space.id, cancelled.id, true, null);
    await s.store.update(cancelled.id, { status: "cancelled" });
    await followTask(s.store, s.cfg, cancelled.id);
    await s.api("PATCH", `/api/spaces/${space.id}`, { followUp: false });
    const quiet = await s.store.createTask({ repo: "demo", title: "Quiet", body: "" });
    await s.store.trackSpaceTask(space.id, quiet.id, true, null);
    await s.store.update(quiet.id, { status: "done" });
    await followTask(s.store, s.cfg, quiet.id);
    await idle(space.id);
    assert.equal(s.calls().length, 1);
    // The agent still hears of both in its next turn there: an event, which wakes nothing.
    assert.deepEqual(
        (await chat(s.store, space.id, null)).map((m) => [m.role, m.notice, m.status, m.ref]),
        [
            ["notice", "task", null, cancelled.id],
            ["event", null, "queued", cancelled.id],
            ["notice", "task", null, quiet.id],
            ["event", null, "queued", quiet.id],
        ],
    );
    // A task that settled before it was followed is not told of.
    const old = await s.store.createTask({ repo: "demo", title: "Old", body: "" });
    await s.store.update(old.id, { status: "done" });
    await s.store.trackSpaceTask(space.id, old.id, false, null);
    await followTask(s.store, s.cfg, old.id);
    assert.equal((await chat(s.store, space.id, null)).length, 4);
});

test("a follow-up is told again when its task ends again; a failed one waits, and asks where told to", async () => {
    const s = await setup();
    s.plan([{ answer: "Noted." }]);
    const { space, goal } = await s.create();
    await send(s, goal.id, "An old request");
    await idle(space.id);
    rmSync(join(s.dir, "calls.jsonl"));
    const task = await s.store.createTask({ repo: "demo", title: "Fix it", body: "" });
    await s.store.trackSpaceTask(space.id, task.id, true, goal.id);
    const end = async (status: "running" | "failed") => {
        await s.store.update(task.id, { status });
        if (status === "running") await untellTask(s.store, task.id);
        else await followTask(s.store, s.cfg, task.id);
        await idle(space.id);
    };
    const makeGoal = {
        method: "POST",
        path: "/api/manager/goals",
        body: { title: "Next step", autonomy: "all", merges: "auto" },
    };
    s.plan([
        { answer: "It failed; the rest is a goal of its own.", calls: [makeGoal] },
        { fail: "the agent fell over" },
        {
            answer: "OLIMP:IMPORTANT\nThe build fails again: shall I retry?",
            calls: [
                { method: "POST", path: "/api/tasks", body: { repo: "demo", title: "Retry" } },
                makeGoal,
                { method: "POST", path: `/api/manager/tasks/${task.id}/cancel` },
            ],
        },
    ]);
    await end("failed");
    // A goal made in a follow-up takes none of the settings the agent sent, and no old request
    // of the person's: the turn answers none.
    const made = s.results()[1]?.[0]?.body as unknown as Goal;
    assert.deepEqual([made.autonomy, made.merges, made.notify], [null, null, null]);
    assert.deepEqual(
        (await chat(s.store, space.id, made.id)).map((m) => [m.role, m.notice]),
        [["notice", "brief"]],
    );
    // Continued, it fails again in the same state: told again. This turn fails, and what it was
    // told waits as an event instead of running the turn again at once.
    await end("running");
    await end("failed");
    assert.equal(s.calls().length, 2);
    const waiting = (await chat(s.store, space.id, goal.id)).filter((m) => m.role === "event");
    assert.deepEqual(
        waiting.map((m) => [m.status, m.ref]),
        [["queued", task.id]],
    );
    // With `ask` on the goal, a follow-up turn starts, makes and cancels nothing.
    await s.api("PATCH", `/api/goals/${goal.id}`, { autonomy: "ask" });
    await end("running");
    await end("failed");
    assert.equal(s.calls().length, 3);
    assert.deepEqual(
        s
            .results()
            .at(-1)
            ?.map((r) => [r.status, r.body.code ?? null]),
        [
            [403, "manager.autonomyAsk"],
            [403, "manager.autonomyAsk"],
            [403, "manager.autonomyAsk"],
        ],
    );
    // A bare important marker takes the answer's first line as its headline.
    const answer = (await chat(s.store, space.id, goal.id)).filter((m) => m.role === "manager");
    assert.deepEqual(
        [answer.at(-1)?.important, answer.at(-1)?.headline],
        [true, "The build fails again: shall I retry?"],
    );
});

test("a merge follows the stricter of the chat's goal and the goal it names", async () => {
    const s = await setup();
    s.pull(7, { headRefOid: SHA("a") });
    const { space, goal } = await s.create();
    const auto = await s.api("POST", `/api/spaces/${space.id}/goals`, {
        title: "Ship fast",
        merges: "auto",
    });
    const autoId = (auto.body as unknown as Goal).id;
    s.plan([
        {
            calls: [
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: {
                        kind: "merge",
                        repo: "demo",
                        number: 7,
                        sha: SHA("a"),
                        reason: "Green",
                        goal: autoId,
                    },
                },
            ],
        },
    ]);
    await send(s, goal.id, "Merge 7");
    await idle(space.id);
    const [result] = s.results()[0] ?? [];
    assert.equal(result?.status, 201);
    assert.equal((result?.body.card as SpaceCard | undefined)?.status, "pending");
    assert.deepEqual(s.merges(), []);
});

test("a follow-up asks first where the goal it names or its task's goal asks, whatever its chat", async () => {
    const s = await setup();
    s.pull(7, { headRefOid: SHA("a") });
    const { space, goal } = await s.create();
    // The workspace does routine work alone; the goal asks first and would merge on its own.
    await s.api("PATCH", `/api/goals/${goal.id}`, { autonomy: "ask", merges: "auto" });
    const failed = await s.store.createTask({ repo: "demo", title: "Build", body: "" });
    await s.store.trackSpaceTask(space.id, failed.id, true, null);
    const filed = await s.store.createTask({ repo: "demo", title: "Fix it", body: "" });
    await s.store.update(filed.id, { status: "running" });
    await s.store.trackSpaceTask(space.id, filed.id, true, goal.id);
    s.plan([
        {
            answer: "The build failed.",
            calls: [
                {
                    method: "POST",
                    path: "/api/tasks",
                    body: { repo: "demo", title: "Retry", goal: goal.id },
                },
                { method: "POST", path: `/api/tasks/${filed.id}/continue`, body: { body: "Go" } },
                { method: "POST", path: `/api/manager/tasks/${filed.id}/cancel` },
                {
                    method: "POST",
                    path: "/api/manager/proposals",
                    body: {
                        kind: "merge",
                        repo: "demo",
                        number: 7,
                        sha: SHA("a"),
                        reason: "Green",
                        goal: goal.id,
                    },
                },
                { method: "POST", path: "/api/manager/goals", body: { title: "Next" } },
            ],
        },
    ]);
    await s.store.update(failed.id, { status: "failed" });
    await followTask(s.store, s.cfg, failed.id);
    await idle(space.id);
    // The follow-up ran in the workspace's own chat, which does routine work alone.
    assert.equal((await chat(s.store, space.id, null)).at(-1)?.text, "The build failed.");
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [403, "manager.autonomyAsk"],
            [403, "manager.autonomyAsk"],
            [403, "manager.autonomyAsk"],
            [201, null],
            [201, null],
        ],
    );
    // The merge card waits for the person even though the goal merges on its own.
    assert.equal((results?.[3]?.body.card as SpaceCard | undefined)?.status, "pending");
    assert.deepEqual(s.merges(), []);
    assert.equal((await s.store.task(filed.id))?.status, "running");
    assert.equal((await s.store.spaceTasks(space.id)).length, 2);
});

test("a project taken out of a workspace ends its watches and is no longer told of", async () => {
    const s = await setup();
    s.pull(7, { headRefOid: SHA("a"), statusCheckRollup: [{ conclusion: "FAILURE" }] });
    const { space } = await s.create();
    await s.store.watchPull(space.id, null, "demo", 7, ["ci-failed"]);
    const task = await s.store.createTask({ repo: "demo", title: "Fix it", body: "" });
    await s.store.trackSpaceTask(space.id, task.id, true, null);
    await s.api("PATCH", `/api/spaces/${space.id}`, {
        projects: [{ repo: "secret", access: "read" }],
    });
    await checkWatches(s.store, s.cfg);
    await s.store.update(task.id, { status: "failed" });
    await followTask(s.store, s.cfg, task.id);
    await idle(space.id);
    assert.deepEqual(await s.store.spaceWatches(space.id), []);
    assert.deepEqual(await chat(s.store, space.id, null), []);
    assert.equal(s.calls().length, 0);
});

test("a watched pull request wakes the agent once per head for each condition that starts to hold", async () => {
    const s = await setup();
    s.pull(7, {
        headRefOid: SHA("a"),
        statusCheckRollup: [{ conclusion: "SUCCESS" }],
        mergeable: "MERGEABLE",
    });
    const watch = (body: object) => ({ method: "PUT", path: "/api/manager/watches", body });
    s.plan([
        {
            answer: "I will propose the merge once it is green.",
            calls: [
                watch({
                    repo: "demo",
                    number: 7,
                    on: ["ci-green", "ci-failed", "merged-or-closed"],
                }),
                watch({ repo: "demo", number: 7, on: ["green"] }),
                watch({ repo: "secret", number: 7, on: ["ci-green"] }),
            ],
        },
        { answer: "Checks failed on acme/demo#7: I continue the task." },
    ]);
    const { space, goal } = await s.create();
    await send(s, goal.id, "Merge 7 when green");
    await idle(space.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [200, null],
            [400, "space.invalidSetting"],
            [403, "manager.projectForbidden"],
        ],
    );
    // What holds already is said at once and does not fire for this head.
    assert.deepEqual(results?.[0]?.body.holdsNow, ["ci-green"]);
    const [watched] = await s.store.spaceWatches(space.id);
    assert.deepEqual([watched?.goal, watched?.fired], [goal.id, { "ci-green": SHA("a") }]);
    await checkWatches(s.store, s.cfg);
    await idle(space.id);
    assert.equal(s.calls().length, 1, "nothing new for the same head");
    // A new head whose checks fail: a card and one follow-up turn.
    s.pull(7, { headRefOid: SHA("b"), statusCheckRollup: [{ conclusion: "FAILURE" }] });
    await s.store.saveSpaceWatch(watched?.id as string, watched?.fired as Record<string, string>);
    const db = new DatabaseSync(join(s.home, "olimp.db"));
    const rewind = () => db.prepare("UPDATE space_watches SET checked_at = NULL").run();
    rewind();
    await checkWatches(s.store, s.cfg);
    await idle(space.id);
    assert.equal(s.calls().length, 2);
    assert.match(prompt(s.calls()[1] as string[]), /acme\/demo#7|demo#7/);
    assert.match(prompt(s.calls()[1] as string[]), /ci-failed now holds/);
    const cards = (await chat(s.store, space.id, goal.id)).filter((m) => m.notice === "watch");
    assert.deepEqual(
        cards.map((m) => [m.text, m.important]),
        [["ci-failed demo 7", true]],
    );
    // Merged: the watch says so once and ends.
    s.pull(7, { headRefOid: SHA("b"), state: "MERGED" });
    rewind();
    s.plan([{ answer: "Merged." }]);
    rmSync(join(s.dir, "calls.jsonl"));
    await checkWatches(s.store, s.cfg);
    await idle(space.id);
    db.close();
    assert.deepEqual(await s.store.spaceWatches(space.id), []);
    assert.equal(s.calls().length, 1);
    // At most 30 a workspace.
    for (let n = 100; n < 130; n++)
        await s.store.watchPull(space.id, null, "demo", n, ["ci-green"]);
    s.plan([{ calls: [watch({ repo: "demo", number: 7, on: ["ci-green"] })] }]);
    rmSync(join(s.dir, "results.jsonl"));
    await send(s, goal.id, "Watch 7 again");
    await idle(space.id);
    assert.equal(s.results()[0]?.[0]?.body.code, "manager.watchesLimit");
});

test("the agent names a goal shortly, as Cezar's: the rest of the request goes into its purpose", async () => {
    const s = await setup();
    const goals = (title: string) => ({
        method: "POST",
        path: "/api/manager/goals",
        body: { title, purpose: "The whole request, word for word." },
    });
    s.plan([
        {
            calls: [
                goals("x".repeat(161)),
                goals("x".repeat(250)),
                goals("Fix the add listing form"),
            ],
        },
    ]);
    const { space, goal } = await s.create();
    await send(s, goal.id, "Nobody adds a listing since the launch: find out why and fix it");
    await idle(space.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [400, "goal.titleLong"],
            [400, "goal.titleLong"],
            [201, null],
        ],
    );
    assert.equal(
        (results?.[2]?.body as unknown as Goal | undefined)?.purpose,
        "The whole request, word for word.",
    );
});

test("a review fires by when it came in, not by the head it came at", () => {
    const review = (at: string) => ({
        author: { login: "ann" },
        state: "APPROVED",
        submittedAt: at,
    });
    const one = { headRefOid: SHA("a"), latestReviews: [review("2026-12-20T10:00:00Z")] };
    const pushed = { ...one, headRefOid: SHA("b") };
    const again = { ...pushed, latestReviews: [review("2026-12-20T11:00:00Z")] };
    assert.equal(conditionsOf(one)["review-submitted"], "2026-12-20T10:00:00Z");
    assert.equal(conditionsOf(pushed)["review-submitted"], "2026-12-20T10:00:00Z");
    assert.equal(conditionsOf(again)["review-submitted"], "2026-12-20T11:00:00Z");
    assert.equal(
        conditionsOf({ headRefOid: SHA("a"), latestReviews: [] })["review-submitted"],
        undefined,
    );
});

test("a status card OLIMP marked important notifies like an answer, unless notifications are off", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const important = async () =>
        (await s.api("GET", "/api/spaces")).body[0 as never]?.["important" as never] as unknown;
    assert.equal(await important(), null);
    const card = await s.store.addSpaceMessage(space.id, goal.id, {
        role: "notice",
        notice: "task",
        text: "failed",
        ref: "t1",
        important: true,
    });
    assert.deepEqual(await important(), {
        seq: card.seq,
        goal: goal.id,
        headline: null,
        notice: { kind: "task", text: "failed" },
    });
    await s.api("PATCH", `/api/goals/${goal.id}`, { notify: "off" });
    assert.equal(await important(), null);
});

test("a split moves the person's request out of a goal once they approve it", async () => {
    const s = await setup();
    const split = (body: object) => ({ method: "POST", path: "/api/manager/splits", body });
    s.plan([
        {
            answer: "That sounds like its own goal.",
            calls: [split({ title: "Fix the login page", reason: "Not part of shipping" })],
        },
        { calls: [split({ title: "Elsewhere", reason: "x" })] },
        { answer: "On the login page." },
    ]);
    const { space, goal } = await s.create();
    await send(s, goal.id, "Also the login page rejects long passwords");
    await idle(space.id);
    const [results] = s.results();
    const card = results?.[0]?.body.card as SpaceCard;
    assert.equal(results?.[0]?.status, 201, JSON.stringify(results?.[0]?.body));
    const asked = (await chat(s.store, space.id, goal.id)).find((m) => m.role === "person");
    assert.deepEqual(
        [card.kind, card.target, card.newGoal, card.message, card.body, card.goal],
        [
            "move",
            `split:${goal.id}`,
            "Fix the login page",
            asked?.id,
            "Also the login page rejects long passwords",
            goal.id,
        ],
    );
    // Only in a goal's chat.
    await s.api("POST", `/api/spaces/${space.id}/messages`, { text: "Split it", route: false });
    await idle(space.id);
    assert.equal(s.results()[1]?.[0]?.body.code, "manager.splitNeedsGoal");
    // Approved: a one-off goal of its own, whose chat starts with the request.
    const approved = await s.api("POST", `/api/spaces/${space.id}/cards/${card.id}/approve`);
    assert.equal(approved.body.status, "done", JSON.stringify(approved.body));
    await idle(space.id);
    const made = (await s.store.goals(space.id)).find((g) => g.title === "Fix the login page");
    assert.equal(made?.kind, "once");
    assert.deepEqual(
        (await chat(s.store, space.id, made?.id as string)).map((m) => [m.role, m.text]),
        [
            ["person", "Also the login page rejects long passwords"],
            ["manager", "On the login page."],
        ],
    );
});

test("a clean-up merges goals into another or deletes empty ones once the person approves", async () => {
    const s = await setup();
    const { space, goal: kept } = await s.create();
    const dup = await s.addGoal(space.id, { title: "Ship again" });
    const empty = await s.addGoal(space.id, { title: "Nothing" });
    const task = await s.store.createTask({ repo: "demo", title: "In the duplicate", body: "" });
    await s.store.trackSpaceTask(space.id, task.id, true, dup.id);
    const cleanup = (body: object) => ({ method: "POST", path: "/api/manager/cleanups", body });
    s.plan([
        {
            calls: [
                cleanup({ mode: "delete", goals: [dup.id] }),
                cleanup({ mode: "merge", goals: [dup.id] }),
                cleanup({ mode: "merge", goals: [dup.id], into: kept.id, reason: "Same work" }),
                cleanup({ mode: "delete", goals: [empty.id] }),
            ],
        },
    ]);
    await send(s, kept.id, "Tidy the duplicates");
    await idle(space.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [409, "manager.goalNotEmpty"],
            [400, "goal.required"],
            [201, null],
            [201, null],
        ],
    );
    const merge = results?.[2]?.body.card as SpaceCard;
    const drop = results?.[3]?.body.card as SpaceCard;
    assert.deepEqual(
        [merge.kind, merge.mode, merge.goals, merge.toGoal],
        ["cleanup", "merge", [dup.id], kept.id],
    );
    const approve = (card: string) =>
        s.api("POST", `/api/spaces/${space.id}/cards/${card}/approve`);
    assert.equal((await approve(merge.id)).body.status, "done");
    assert.equal((await s.store.goal(dup.id))?.state, "done");
    assert.equal((await s.store.spaceTasks(space.id))[0]?.goal, kept.id);
    assert.equal((await approve(drop.id)).body.status, "done");
    assert.equal(await s.store.goal(empty.id), undefined);
});

test("a hand-off gives work in a read-only project to a workspace that can write there", async () => {
    const s = await setup();
    const handoff = (body: object) => ({ method: "POST", path: "/api/manager/handoffs", body });
    s.plan([
        {
            calls: [
                handoff({ repo: "demo", title: "Fix", body: "x", reason: "y" }),
                handoff({
                    repo: "other",
                    title: "Fix the typo",
                    body: "README says teh",
                    reason: "Read-only here",
                }),
            ],
        },
        { answer: "Fixing the typo." },
    ]);
    const { space, goal } = await s.create();
    const writer = await s.api("POST", "/api/spaces", {
        name: "Writer",
        projects: [{ repo: "other", access: "write" }],
    });
    await send(s, goal.id, "The README of other has a typo");
    await idle(space.id);
    const [results] = s.results();
    assert.deepEqual(
        results?.map((r) => [r.status, r.body.code ?? null]),
        [
            [409, "manager.handoffCanWrite"],
            [201, null],
        ],
    );
    const card = results?.[1]?.body.card as SpaceCard;
    assert.deepEqual([card.kind, card.toSpace, card.repo], ["handoff", writer.body.id, "other"]);
    assert.equal(
        (await s.api("POST", `/api/spaces/${space.id}/cards/${card.id}/approve`)).body.status,
        "done",
    );
    await idle(writer.body.id as string);
    const [made] = await s.store.goals(writer.body.id as string);
    assert.equal(made?.title, "Fix the typo");
    assert.deepEqual(
        (await chat(s.store, writer.body.id as string, made?.id as string)).map((m) => m.text),
        ["README says teh", "Fixing the typo."],
    );
});

test("the agent cancels only the tasks it started, unless the person lets it cancel any", async () => {
    const s = await setup();
    const { space, goal } = await s.create();
    const own = await s.store.createTask({ repo: "demo", title: "Mine", body: "" });
    const theirs = await s.store.createTask({ repo: "demo", title: "Theirs", body: "" });
    await s.store.trackSpaceTask(space.id, own.id, true, goal.id);
    await s.store.trackSpaceTask(space.id, theirs.id, false, goal.id);
    const cancel = (task: string) => ({
        method: "POST",
        path: `/api/manager/tasks/${task}/cancel`,
    });
    s.plan([{ calls: [cancel(own.id), cancel(theirs.id)] }, { calls: [cancel(theirs.id)] }]);
    await send(s, goal.id, "Drop them");
    await idle(space.id);
    assert.deepEqual(
        s.results()[0]?.map((r) => [r.status, r.body.code ?? null]),
        [
            [200, null],
            [403, "manager.cancelOwnOnly"],
        ],
    );
    assert.equal((await s.store.task(own.id))?.status, "cancelled");
    await s.api("PATCH", `/api/spaces/${space.id}`, { cancelAny: true });
    await send(s, goal.id, "Drop theirs too");
    await idle(space.id);
    assert.equal(s.results()[1]?.[0]?.status, 200);
    assert.equal((await s.store.task(theirs.id))?.status, "cancelled");
});

test("Say something passes by a workspace closed before migration 41 and makes a new one", async () => {
    const s = await setup();
    s.plan([{ answer: "Hello" }]);
    const { space } = await s.create({ projects: [{ repo: "demo", access: "write" }] });
    const db = new DatabaseSync(join(s.home, "olimp.db"));
    db.prepare("UPDATE spaces SET state = 'paused', closed_at = '2026-11-01' WHERE id = ?").run(
        space.id,
    );
    db.close();
    const said = await s.api("POST", "/api/spaces/say", { text: "Fix it", repo: "demo" });
    const made = said.body.space as Space;
    assert.deepEqual([said.status, said.body.created], [201, true]);
    assert.notEqual(made.id, space.id);
    assert.deepEqual([made.state, made.closedAt], ["active", null]);
    await idle(made.id);
    assert.equal(s.calls().length, 1);
    assert.deepEqual(await chat(s.store, space.id, null), []);
    // Resumed, it is an ordinary workspace again.
    await s.api("PATCH", `/api/spaces/${space.id}`, { state: "active" });
    assert.equal((await s.store.space(space.id))?.closedAt, null);
});

test("migrations 40 and 41 fold goal instructions into the purpose and drop the closed states", async () => {
    const home = mkdtempSync(join(root, "m40-"));
    const store = await Store.open(home);
    const space = await store.createSpace(
        {
            name: "S",
            instructions: "",
            projects: [],
            agent: "claude",
            model: null,
            effort: null,
            ...SPACE_DEFAULTS,
        },
        null,
    );
    const goal = await store.createGoal(space.id, {
        title: "G",
        purpose: "Ship",
        ...GOAL_DEFAULTS,
    });
    await store.addRepo("demo", "main", null, "acme/demo");
    const task = await store.createTask({ repo: "demo", title: "t", body: "" });
    await store.update(task.id, { status: "done" });
    await store.close();
    const db = new DatabaseSync(join(home, "olimp.db"));
    // Back to before migration 40.
    for (const sql of [
        "DROP TABLE space_watches",
        "ALTER TABLE space_messages DROP COLUMN important",
        "ALTER TABLE space_messages DROP COLUMN headline",
        "ALTER TABLE spaces DROP COLUMN follow_up",
        "ALTER TABLE spaces DROP COLUMN cancel_any",
        "ALTER TABLE goals DROP COLUMN kind",
        "ALTER TABLE goals DROP COLUMN autonomy",
        "ALTER TABLE goals DROP COLUMN merges",
        "ALTER TABLE goals DROP COLUMN notify",
        "ALTER TABLE space_cards DROP COLUMN body",
        "ALTER TABLE space_cards DROP COLUMN message",
        "ALTER TABLE space_cards DROP COLUMN new_goal",
        "ALTER TABLE space_cards DROP COLUMN goals",
        "ALTER TABLE space_cards DROP COLUMN mode",
        "ALTER TABLE space_cards DROP COLUMN to_space",
        "ALTER TABLE space_tasks DROP COLUMN told",
        "ALTER TABLE spaces DROP COLUMN closed_at",
        "DELETE FROM schema_migrations WHERE version IN (40, 41)",
    ])
        db.exec(sql);
    db.prepare(
        "UPDATE goals SET instructions = 'Be brief', state = 'closed', session_id = 's'",
    ).run();
    db.prepare("UPDATE spaces SET state = 'closed', state_changed_at = '2026-11-01'").run();
    db.prepare(
        "INSERT INTO space_tasks (space, task, goal, started, created_at) VALUES (?, ?, NULL, 1, 'then')",
    ).run(space.id, task.id);
    db.close();
    const again = await Store.open(home);
    const migrated = await again.goal(goal.id);
    assert.deepEqual(
        [migrated?.purpose, migrated?.kind, migrated?.state, migrated?.sessionId],
        ["Ship\n\nBe brief", "ongoing", "done", null],
    );
    // A closed workspace is paused (migration 41), marked since when it was closed.
    const paused = await again.space(space.id);
    assert.deepEqual(
        [paused?.state, paused?.followUp, paused?.closedAt],
        ["paused", true, "2026-11-01"],
    );
    // Resumed, it is an ordinary workspace again; paused again, it stays one.
    await again.setSpaceState(space.id, "active", null);
    await again.setSpaceState(space.id, "paused", null);
    assert.equal((await again.space(space.id))?.closedAt, null);
    // A task that settled before is not told of again.
    assert.equal((await again.spaceTasks(space.id))[0]?.told, "done");
    await again.close();
});
