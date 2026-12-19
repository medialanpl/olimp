import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createApi } from "../src/api.ts";
import { type BusEvent, EventBus, publishing } from "../src/bus.ts";
import { loadConfig } from "../src/config.ts";
import { createMcpServer } from "../src/mcp.ts";
import {
    CLOSED_REFRESH_MS,
    parseRefs,
    RateLimited,
    refreshReferences,
    refsQuery,
} from "../src/references.ts";
import type { RefRead, Task, WorkflowRun } from "../src/store.ts";
import { parseDefinition } from "../src/workflows.ts";
import { chain, openStore, script, step } from "./fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-references-"));
const servers: Server[] = [];
after(() => {
    for (const server of servers) server.close();
    rmSync(root, { recursive: true, force: true });
});

const pr = (extra: Record<string, unknown> = {}) => ({
    number: 7,
    title: "Fix the login",
    url: "https://github.com/acme/demo/pull/7",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: null,
    mergedAt: null,
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    ...extra,
});

test("GitHub's answer becomes the state of each pull request and issue it found", () => {
    const refs = [
        { kind: "pr", number: 7 },
        { kind: "pr", number: 8 },
        { kind: "pr", number: 9 },
        { kind: "issue", number: 3 },
        { kind: "pr", number: 404 },
    ] as const;
    const query = refsQuery([...refs]);
    assert.match(query, /n7: pullRequest\(number: 7\)/);
    assert.match(query, /n3: issue\(number: 3\)/);
    assert.match(query, /repository\(owner: \$owner, name: \$name\)/);
    const answer = {
        data: {
            repository: {
                n7: pr(),
                n8: pr({
                    number: 8,
                    url: "https://github.com/acme/demo/pull/8",
                    isDraft: true,
                    mergeable: "CONFLICTING",
                    mergeStateStatus: "DIRTY",
                    reviewDecision: "CHANGES_REQUESTED",
                    commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] },
                }),
                n9: pr({
                    number: 9,
                    url: "https://github.com/acme/demo/pull/9",
                    state: "MERGED",
                    reviewDecision: "APPROVED",
                    mergedAt: "2026-12-18T10:00:00Z",
                    commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
                }),
                n3: {
                    number: 3,
                    title: "Login fails",
                    url: "https://github.com/acme/demo/issues/3",
                    state: "CLOSED",
                },
                n404: null,
            },
        },
        errors: [{ message: "Could not resolve to a PullRequest with the number of 404." }],
    };
    const reads = parseRefs("acme/demo", [...refs], answer);
    assert.deepEqual(reads, [
        {
            github: "acme/demo",
            kind: "pr",
            number: 7,
            url: "https://github.com/acme/demo/pull/7",
            state: "open",
            title: "Fix the login",
            checks: "passing",
            review: "none",
            merge: "clean",
            mergedAt: null,
        },
        {
            github: "acme/demo",
            kind: "pr",
            number: 8,
            url: "https://github.com/acme/demo/pull/8",
            state: "draft",
            title: "Fix the login",
            checks: "pending",
            review: "changes_requested",
            merge: "conflicting",
            mergedAt: null,
        },
        {
            github: "acme/demo",
            kind: "pr",
            number: 9,
            url: "https://github.com/acme/demo/pull/9",
            state: "merged",
            title: "Fix the login",
            checks: "none",
            review: "approved",
            merge: null,
            mergedAt: "2026-12-18T10:00:00Z",
        },
        {
            github: "acme/demo",
            kind: "issue",
            number: 3,
            url: "https://github.com/acme/demo/issues/3",
            state: "closed",
            title: "Login fails",
        },
    ]);
    assert.deepEqual(parseRefs("acme/demo", [...refs], { errors: [] }), []);
    assert.deepEqual(parseRefs("acme/demo", [...refs], null), []);
});

// A gh that answers `api graphql` for each repository from a file, logs which repository and
// aliases each call asked for, and fails as a file tells it.
function fakeGraphql() {
    const dir = mkdtempSync(join(root, "gh-"));
    const gh = script(
        dir,
        "gh",
        `[ "$1 $2" = "api graphql" ] || { echo "unexpected gh $*" >&2; exit 1; }
repo="\${6#owner=}_\${8#name=}"
echo "$repo $(echo "$4" | grep -o 'n[0-9]*:' | tr -d ':' | tr '\\n' ' ')" >> "${dir}/calls.log"
[ -f "${dir}/limit" ] && { echo "gh: API rate limit exceeded (HTTP 403)" >&2; exit 1; }
[ -f "${dir}/fail-$repo" ] && { echo "gh: Could not resolve host" >&2; exit 1; }
cat "${dir}/answer-$repo.json"
# One alias GitHub did not find: gh prints the answer and exits with an error.
[ -f "${dir}/partial-$repo" ] && { echo "gh: Could not resolve to an Issue with the number of 5." >&2; exit 1; }
exit 0`,
    );
    const answer = (github: string, repository: Record<string, unknown>) =>
        writeFileSync(
            join(dir, `answer-${github.replace("/", "_")}.json`),
            JSON.stringify({ data: { repository } }),
        );
    const calls = () => {
        const log = join(dir, "calls.log");
        const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
        rmSync(log, { force: true });
        return lines.map((line) => line.trim());
    };
    return { dir, gh, answer, calls };
}

async function setup() {
    const fake = fakeGraphql();
    const home = mkdtempSync(join(root, "home-"));
    const raw = await openStore(home);
    const bus = new EventBus();
    const store = publishing(raw, bus);
    await store.addRepo("demo", "main", null, "acme/demo");
    await store.addRepo("other", "main", null, "acme/other");
    await store.addRepo("local", "main", join(home, "local"), null);
    const cfg = {
        ...loadConfig({ OLIMP_HOME: home, HOME: join(home, "agent-home") }),
        gh: fake.gh,
    };
    return { ...fake, store, bus, cfg, home };
}

const issue = (number: number, state = "OPEN") => ({
    number,
    title: `Issue ${number}`,
    url: `https://github.com/acme/demo/issues/${number}`,
    state,
});

test("the background read asks each repository once, skips settled ones and keeps the last state on a failure", async () => {
    const { store, cfg, answer, calls, dir } = await setup();
    // A clock a minute a cycle, from the start of a window, so nothing is published for its time.
    let clock = Date.parse("2026-12-19T10:00:00.000Z");
    const tick = () => {
        clock += 60_000;
        return clock;
    };
    const opened = await store.createTask({ repo: "demo", title: "Fix", body: "" });
    await store.update(opened.id, { prUrl: "https://github.com/acme/demo/pull/7" });
    const fromIssue = await store.createIssueTask({
        repo: "demo",
        title: "Login fails",
        body: "",
        issue: 3,
    });
    assert.ok(fromIssue);
    const review = await store.createTask({ repo: "demo", title: "Review", body: "", reviewPr: 9 });
    const archived = await store.createTask({ repo: "demo", title: "Old", body: "" });
    await store.update(archived.id, { prUrl: "https://github.com/acme/demo/pull/11" });
    await store.archiveTask(archived.id, true);
    const workflow = await store.createWorkflow({
        name: "Fix",
        repo: "other",
        definition: parseDefinition(chain(step("fix", "Fix"))),
    });
    const run = await store.createRun(workflow);
    await store.updateRun(run.id, { prUrl: "https://github.com/acme/other/pull/2" });
    await store.createTask({ repo: "local", title: "Local", body: "" });

    // Before any read the jobs name their references, with no state yet.
    const before = (await store.task(review.id)) as Task;
    assert.equal(before.refs.pr?.number, 9);
    assert.equal(before.refs.pr?.state, null);
    assert.equal(before.refs.pr?.checkedAt, null);
    assert.equal(((await store.task(fromIssue.id)) as Task).refs.issue?.url, issue(3).url);

    answer("acme/demo", {
        n7: pr(),
        n3: issue(3),
        n9: pr({ number: 9, url: "https://github.com/acme/demo/pull/9", state: "MERGED" }),
    });
    answer("acme/other", {
        n2: pr({ number: 2, url: "https://github.com/acme/other/pull/2", state: "CLOSED" }),
    });
    const first = await refreshReferences(store, cfg, tick());
    assert.equal(first.repos, 2);
    assert.deepEqual(calls().sort(), ["acme_demo n7 n3 n9", "acme_other n2"]);
    assert.equal(first.changed.length, 4);
    const task = (await store.task(opened.id)) as Task;
    assert.equal(task.refs.pr?.state, "open");
    assert.equal(task.refs.pr?.checks, "passing");
    assert.equal(task.refs.pr?.title, "Fix the login");
    assert.equal(((await store.task(fromIssue.id)) as Task).refs.issue?.state, "open");
    assert.equal(((await store.task(review.id)) as Task).refs.pr?.state, "merged");
    assert.equal(((await store.run(run.id)) as WorkflowRun).refs.pr?.state, "closed");
    // An archived task is not read; it still shows what was known (nothing here).
    assert.equal(((await store.task(archived.id)) as Task).refs.pr?.state, null);

    // Merged is final and closed waits: only the open ones of acme/demo are read again.
    const second = await refreshReferences(store, cfg, tick());
    assert.deepEqual(calls(), ["acme_demo n7 n3"]);
    assert.deepEqual(second.changed, []);
    clock += CLOSED_REFRESH_MS;
    await refreshReferences(store, cfg, clock);
    assert.deepEqual(calls().sort(), ["acme_demo n7 n3", "acme_other n2"]);

    // A failed read leaves the state and the time it was read.
    const known = ((await store.task(opened.id)) as Task).refs.pr;
    writeFileSync(join(dir, "fail-acme_demo"), "");
    const failed = await refreshReferences(store, cfg, tick());
    assert.deepEqual(failed.changed, []);
    assert.deepEqual(((await store.task(opened.id)) as Task).refs.pr, known);
    rmSync(join(dir, "fail-acme_demo"));

    // A rate limit ends the cycle, for the next one to wait longer.
    writeFileSync(join(dir, "limit"), "");
    await assert.rejects(refreshReferences(store, cfg, tick()), RateLimited);
    assert.deepEqual(((await store.task(opened.id)) as Task).refs.pr, known);
    rmSync(join(dir, "limit"));
    calls();
    // GitHub's own word for it, in the answer, is a rate limit too.
    writeFileSync(
        join(dir, "answer-acme_demo.json"),
        JSON.stringify({
            data: null,
            errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
        }),
    );
    await assert.rejects(refreshReferences(store, cfg, tick()), RateLimited);
    // A title that speaks of rate limits, in an answer with a missing alias, is only data.
    answer("acme/demo", {
        n7: pr({ title: "Handle the GitHub rate limit (HTTP 403)" }),
        n3: issue(3),
    });
    writeFileSync(join(dir, "partial-acme_demo"), "");
    const partial = await refreshReferences(store, cfg, tick());
    assert.deepEqual(
        partial.changed.map((ref) => ref.title),
        ["Handle the GitHub rate limit (HTTP 403)"],
    );
    rmSync(join(dir, "partial-acme_demo"));
    calls();

    // Once everything is settled, GitHub is not asked at all.
    answer("acme/demo", {
        n7: pr({ state: "MERGED" }),
        n3: issue(3, "CLOSED"),
    });
    await refreshReferences(store, cfg, tick());
    calls();
    await refreshReferences(store, cfg, tick());
    assert.deepEqual(calls(), []);
});

test("a stored state changes only with what the read told, and each change is published once", async () => {
    const { store, bus } = await setup();
    const events: BusEvent[] = [];
    // The Now page's own events are tested in test/now.test.ts.
    bus.subscribe((event) => event.type !== "now" && events.push(event));
    const read: RefRead = {
        github: "acme/demo",
        kind: "pr",
        number: 7,
        url: "https://github.com/acme/demo/pull/7",
        state: "open",
        title: "Fix the login",
        checks: "failing",
        review: "review_required",
        merge: "blocked",
        mergedAt: null,
    };
    await store.saveReferences([read], "2026-12-19T10:00:00.000Z");
    await store.saveReferences([read], "2026-12-19T10:01:00.000Z");
    assert.deepEqual(
        events.map((event) => event.type),
        ["reference"],
    );
    // Unchanged, it is still published once in a new window, with the time it was checked.
    const again = await store.saveReferences([read], "2026-12-19T10:10:00.000Z");
    assert.deepEqual(
        again.map((ref) => ref.checkedAt),
        ["2026-12-19T10:10:00.000Z"],
    );
    await store.saveReferences([read], "2026-12-19T10:11:00.000Z");
    assert.equal(events.length, 2);
    events.length = 1;
    // A list of open pull requests tells no checks: the stored ones stay.
    const { checks: _, review: __, merge: ___, ...listed } = read;
    const changed = await store.saveReferences(
        [{ ...listed, state: "draft" }],
        "2026-12-19T10:12:00.000Z",
    );
    assert.equal(changed[0]?.state, "draft");
    assert.equal(changed[0]?.checks, "failing");
    assert.equal(changed[0]?.review, "review_required");
    const last = events.at(-1);
    assert.equal(last?.type, "reference");
    if (last?.type === "reference") {
        assert.equal(last.reference.state, "draft");
        assert.equal(last.reference.merge, "blocked");
    }
    assert.equal(events.length, 2);
    // The same pull request in another case of the name is the same one: nothing changed.
    const same = await store.saveReferences(
        [{ ...read, github: "Acme/Demo", state: "draft" }],
        "2026-12-19T10:13:00.000Z",
    );
    assert.deepEqual(same, []);
    assert.equal((await store.reference("ACME/demo", 7))?.state, "draft");
});

test("tasks and runs carry their references through the API and MCP, and the event stream brings changes", async () => {
    const { store, bus, cfg } = await setup();
    const server = createApi(store, cfg, bus);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const task = await store.createTask({ repo: "demo", title: "Fix", body: "" });
    await store.update(task.id, { prUrl: "https://github.com/acme/demo/pull/7" });
    const workflow = await store.createWorkflow({
        name: "Fix",
        repo: "demo",
        definition: parseDefinition(chain(step("fix", "Fix"))),
    });
    const run = await store.createRun(workflow);
    await store.updateRun(run.id, { prUrl: "https://github.com/acme/demo/pull/8" });
    const read = (number: number, state: RefRead["state"]): RefRead => ({
        github: "acme/demo",
        kind: "pr",
        number,
        url: `https://github.com/acme/demo/pull/${number}`,
        state,
        title: `PR ${number}`,
        checks: "pending",
        review: "none",
        merge: "clean",
    });
    await store.saveReferences([read(7, "open"), read(8, "draft")]);

    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    const mcp = createMcpServer({ OLIMP_URL: url });
    await mcp.connect(serverEnd);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientEnd);
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const [content] = result.content as { text: string }[];
        return JSON.parse(content?.text ?? "null");
    };
    try {
        const tasks = (await tool("olimp_list_tasks")) as Task[];
        const listed = tasks.find((one) => one.id === task.id);
        assert.equal(listed?.refs.pr?.state, "open");
        assert.equal(listed?.refs.pr?.checks, "pending");
        assert.equal(((await tool("olimp_get_task", { id: task.id })) as Task).refs.pr?.number, 7);
        const runs = (await tool("olimp_list_workflow_runs")) as WorkflowRun[];
        assert.equal(runs.find((one) => one.id === run.id)?.refs.pr?.state, "draft");
        const one = (await tool("olimp_get_workflow_run", { id: run.id })) as WorkflowRun;
        assert.equal(one.refs.pr?.title, "PR 8");

        const watching = tool("olimp_watch_events", { seconds: 5, max: 1 });
        // The stream opens before the change is stored.
        for (let i = 0; i < 50 && !bus.size; i++) await new Promise((r) => setTimeout(r, 20));
        await store.saveReferences([read(7, "merged")]);
        const events = (await watching) as BusEvent[];
        assert.equal(events[0]?.type, "reference");
        if (events[0]?.type === "reference") {
            assert.equal(events[0].reference.number, 7);
            assert.equal(events[0].reference.state, "merged");
        }
    } finally {
        await client.close();
        await mcp.close();
    }
});
