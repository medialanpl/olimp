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
import { issueReadOf, prReadOf } from "../src/github.ts";
import { createMcpServer } from "../src/mcp.ts";
import {
    CLOSED_REFRESH_MS,
    parseRefs,
    RateLimited,
    REFRESH_MAX_MS,
    RepoUnavailable,
    refreshReferences,
    refsQuery,
    reviewOfSignals,
} from "../src/references.ts";
import { settled } from "../src/refs.ts";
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
    assert.match(query, /n3: issueOrPullRequest\(number: 3\) \{ __typename \.\.\. on Issue/);
    // A team's fields would need a scope a token may lack.
    assert.doesNotMatch(query, /on Team/);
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
            closedAt: null,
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
            closedAt: null,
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
            closedAt: null,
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
    // No repository in the answer: deleted, renamed or out of reach, told apart from a number.
    assert.throws(() => parseRefs("acme/demo", [...refs], { errors: [] }), RepoUnavailable);
    assert.throws(() => parseRefs("acme/demo", [...refs], null), RepoUnavailable);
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
    __typename: "Issue",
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
        n9: pr({
            number: 9,
            url: "https://github.com/acme/demo/pull/9",
            state: "MERGED",
            mergedAt: "2026-12-18T10:00:00Z",
        }),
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
        n7: pr({ state: "MERGED", mergedAt: "2026-12-19T10:00:00Z" }),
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

test("the review tells whose move it is, not only GitHub's decision", () => {
    const asked = "2026-12-19T09:00:00Z";
    const reviewed = "2026-12-19T10:00:00Z";
    const after = "2026-12-19T11:00:00Z";
    const changes = {
        decision: "CHANGES_REQUESTED",
        changesRequestedAt: reviewed,
        changesRequestedBy: "ana",
    };
    // Nothing answered the review: still the author's move.
    assert.equal(
        reviewOfSignals({ ...changes, headAt: asked, headParents: 1 }),
        "changes_requested",
    );
    // Work pushed after it, or the reviewer asked again after it: the reviewer's move.
    assert.equal(reviewOfSignals({ ...changes, headAt: after, headParents: 1 }), "review_required");
    assert.equal(
        reviewOfSignals({
            ...changes,
            requested: ["ana"],
            requests: [{ who: "ana", at: after }],
        }),
        "review_required",
    );
    // A request made before the review, for someone no longer asked, or for another reviewer
    // answers nothing.
    assert.equal(
        reviewOfSignals({ ...changes, requested: ["ana"], requests: [{ who: "ana", at: asked }] }),
        "changes_requested",
    );
    assert.equal(
        reviewOfSignals({ ...changes, requested: [], requests: [{ who: "ana", at: after }] }),
        "changes_requested",
    );
    assert.equal(
        reviewOfSignals({ ...changes, requested: ["bob"], requests: [{ who: "bob", at: after }] }),
        "changes_requested",
    );
    // A head that only merged the base in: the commit below it decides.
    assert.equal(
        reviewOfSignals({ ...changes, headAt: after, headParents: 2, firstParentAt: asked }),
        "changes_requested",
    );
    assert.equal(
        reviewOfSignals({ ...changes, headAt: after, headParents: 2, firstParentAt: after }),
        "review_required",
    );
    // Missing dates keep the request standing.
    assert.equal(
        reviewOfSignals({ decision: "CHANGES_REQUESTED", headAt: after }),
        "changes_requested",
    );
    // An approval is final; with no review rule a requested reviewer is still awaited.
    assert.equal(
        reviewOfSignals({ decision: "APPROVED", requested: ["ana"], headAt: after }),
        "approved",
    );
    assert.equal(reviewOfSignals({ decision: null, requestedCount: 1 }), "review_required");
    assert.equal(reviewOfSignals({ decision: null }), "none");
});

test("a number GitHub does not know is missing, an issue closed as not planned keeps its reason", () => {
    const refs = [
        { kind: "pr", number: 7 },
        { kind: "issue", number: 3 },
        { kind: "issue", number: 4 },
        { kind: "issue", number: 5 },
        { kind: "pr", number: 8 },
        { kind: "issue", number: 6 },
    ] as const;
    const reads = parseRefs("acme/demo", [...refs], {
        data: {
            repository: {
                n7: pr({
                    reviewDecision: "CHANGES_REQUESTED",
                    reviews: {
                        nodes: [{ submittedAt: "2026-12-19T10:00:00Z", author: { login: "ana" } }],
                    },
                    reviewRequests: {
                        totalCount: 1,
                        nodes: [{ requestedReviewer: { login: "ana" } }],
                    },
                    timelineItems: {
                        nodes: [
                            {
                                createdAt: "2026-12-19T11:00:00Z",
                                requestedReviewer: { login: "ana" },
                            },
                        ],
                    },
                }),
                // A team asked, in a repository without a review rule: counted, not named.
                n8: pr({
                    number: 8,
                    url: "https://github.com/acme/demo/pull/8",
                    reviewRequests: { totalCount: 1, nodes: [{ requestedReviewer: {} }] },
                }),
                // An issue reference whose number is a pull request: left out, not missing.
                n6: { __typename: "PullRequest" },
                n3: { ...issue(3, "CLOSED"), stateReason: "NOT_PLANNED" },
                n4: null,
                n5: null,
            },
        },
        // Only a NOT_FOUND answer says the number is not there; another error says nothing.
        errors: [
            { type: "NOT_FOUND", path: ["repository", "n4"], message: "Could not resolve" },
            { type: "FORBIDDEN", path: ["repository", "n5"], message: "No access" },
        ],
    });
    assert.deepEqual(
        reads.map((read) => [read.number, read.state, read.review ?? null]),
        [
            [7, "open", "review_required"],
            [3, "not_planned", null],
            [4, "missing", null],
            [8, "open", "review_required"],
        ],
    );
    // The same reason through gh: closed as completed stays closed.
    assert.equal(
        issueReadOf({ ...issue(3, "CLOSED"), stateReason: "NOT_PLANNED" }, issue(3).url)?.state,
        "not_planned",
    );
    assert.equal(
        issueReadOf({ ...issue(3, "CLOSED"), stateReason: "COMPLETED" }, issue(3).url)?.state,
        "closed",
    );
    // gh tells only GitHub's decision: an approval is taken, "changes requested" left to the
    // background read, which knows whether the author answered.
    const url = "https://github.com/acme/demo/pull/7";
    assert.equal(prReadOf({ state: "OPEN", reviewDecision: "APPROVED" }, url)?.review, "approved");
    assert.equal(
        prReadOf({ state: "OPEN", reviewDecision: "CHANGES_REQUESTED" }, url)?.review,
        undefined,
    );
    // Missing and not planned are settled like closed: read again now and then, not every minute.
    const now = Date.parse("2026-12-19T12:00:00Z");
    const ref = (state: string) =>
        ({ state, checkedAt: "2026-12-19T11:59:00Z" }) as unknown as Parameters<typeof settled>[0];
    assert.equal(settled(ref("not_planned"), now, CLOSED_REFRESH_MS), true);
    assert.equal(settled(ref("missing"), now, CLOSED_REFRESH_MS), true);
    assert.equal(settled(ref("open"), now, CLOSED_REFRESH_MS), false);
    assert.equal(settled(ref("missing"), now + CLOSED_REFRESH_MS, CLOSED_REFRESH_MS), false);
});

test("a repository GitHub does not answer for waits longer each time, and a known pull request never turns missing", async () => {
    const { store, cfg, answer, calls, dir } = await setup();
    let clock = Date.parse("2026-12-19T10:00:00.000Z");
    const opened = await store.createTask({ repo: "demo", title: "Fix", body: "" });
    await store.update(opened.id, { prUrl: "https://github.com/acme/demo/pull/7" });
    const fromIssue = await store.createIssueTask({
        repo: "demo",
        title: "Bug",
        body: "",
        issue: 3,
    });
    assert.ok(fromIssue);
    answer("acme/demo", { n7: pr(), n3: issue(3) });
    await refreshReferences(store, cfg, clock);
    calls();

    // Deleted, renamed or out of reach: no repository in the answer.
    const gone = JSON.stringify({
        data: { repository: null },
        errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve" }],
    });
    writeFileSync(join(dir, "answer-acme_demo.json"), gone);
    const pauses = new Map();
    clock += 60_000;
    const failedAt = clock;
    const failed = await refreshReferences(store, cfg, failedAt, pauses);
    assert.deepEqual(failed.changed, []);
    assert.deepEqual(calls(), ["acme_demo n7 n3"]);
    assert.equal(((await store.task(opened.id)) as Task).refs.pr?.state, "open");
    // The next minute it is not asked; after its pause it is, and a second failure waits longer.
    const first = pauses.get("acme/demo")?.until as number;
    clock += 60_000;
    await refreshReferences(store, cfg, clock, pauses);
    assert.deepEqual(calls(), []);
    clock = first;
    await refreshReferences(store, cfg, clock, pauses);
    assert.deepEqual(calls(), ["acme_demo n7 n3"]);
    assert.ok((pauses.get("acme/demo")?.until as number) - clock > first - failedAt);
    // Back again: read at once after the pause, and the pause is forgotten.
    clock += REFRESH_MAX_MS;
    answer("acme/demo", { n7: pr({ title: "Fix it" }), n3: issue(3) });
    await refreshReferences(store, cfg, clock, pauses);
    assert.equal(((await store.task(opened.id)) as Task).refs.pr?.title, "Fix it");
    assert.equal(pauses.size, 0);
    calls();

    // GitHub no longer knows the numbers: an issue says so, a pull request keeps its state.
    writeFileSync(
        join(dir, "answer-acme_demo.json"),
        JSON.stringify({
            data: { repository: { n7: null, n3: null } },
            errors: [
                { type: "NOT_FOUND", path: ["repository", "n7"] },
                { type: "NOT_FOUND", path: ["repository", "n3"] },
            ],
        }),
    );
    clock += 60_000;
    const lost = await refreshReferences(store, cfg, clock, pauses);
    assert.deepEqual(
        lost.changed.map((ref) => [ref.number, ref.state]),
        [[3, "missing"]],
    );
    assert.equal(((await store.task(opened.id)) as Task).refs.pr?.state, "open");
    assert.equal(((await store.task(fromIssue.id)) as Task).refs.issue?.state, "missing");
});

test("a merge stored without its time is read again for it, a close keeps GitHub's time", async () => {
    const { store, cfg, answer, calls } = await setup();
    const clock = Date.parse("2026-12-19T10:00:00.000Z");
    for (const n of [7, 8]) {
        const job = await store.createTask({ repo: "demo", title: `PR ${n}`, body: "" });
        await store.update(job.id, { prUrl: `https://github.com/acme/demo/pull/${n}` });
    }
    // Stored as merged by a read that did not tell when.
    await store.saveReferences([
        {
            github: "acme/demo",
            kind: "pr",
            number: 7,
            url: "https://github.com/acme/demo/pull/7",
            state: "merged",
            title: "Fix",
        },
    ]);
    answer("acme/demo", {
        n7: pr({ state: "MERGED", mergedAt: "2026-12-19T09:00:00Z" }),
        n8: pr({
            number: 8,
            url: "https://github.com/acme/demo/pull/8",
            state: "CLOSED",
            closedAt: "2026-12-19T09:30:00Z",
        }),
    });
    await refreshReferences(store, cfg, clock);
    assert.deepEqual(calls(), ["acme_demo n7 n8"]);
    assert.equal((await store.reference("acme/demo", 7))?.mergedAt, "2026-12-19T09:00:00Z");
    const closed = await store.reference("acme/demo", 8);
    assert.deepEqual([closed?.closedAt, closed?.merge], ["2026-12-19T09:30:00Z", null]);
    // Now settled: not asked again.
    await refreshReferences(store, cfg, clock + 60_000);
    assert.deepEqual(calls(), []);
    // Opened again: no close time any more.
    answer("acme/demo", { n8: pr({ number: 8, url: "https://github.com/acme/demo/pull/8" }) });
    await refreshReferences(store, cfg, clock + CLOSED_REFRESH_MS + 60_000);
    assert.equal((await store.reference("acme/demo", 8))?.closedAt, null);
});
