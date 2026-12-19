import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createApi } from "../src/api.ts";
import { type BusEvent, EventBus, publishing } from "../src/bus.ts";
import { loadConfig } from "../src/config.ts";
import {
    DISMISS_MS,
    MARKS_MAX,
    NOW_KEY,
    type NowItem,
    type NowList,
    prAttention,
    projectNow,
    startNowClock,
} from "../src/now.ts";
import type { RefRead, RunWait, Store, Task, TaskStatus, WorkflowRun } from "../src/store.ts";
import { parseDefinition } from "../src/workflows.ts";
import {
    itemHref,
    SWIPE_ACTIONS_PX,
    snoozeUntil,
    swipeOffset,
    swipeOpens,
} from "../web/src/lib/now.ts";
import { chain, openStore } from "./fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-now-"));
after(() => rmSync(root, { recursive: true, force: true }));

const DAY = 24 * 60 * 60_000;
const tick = () => new Promise((resolve) => setTimeout(resolve, 3));

async function setup() {
    const raw = await openStore(mkdtempSync(join(root, "home-")));
    const bus = new EventBus();
    const store = publishing(raw, bus);
    await store.addRepo("demo", "main", null, "acme/demo");
    await store.addRepo("other", "main", null, "acme/other");
    const workflow = await store.createWorkflow({
        name: "Release",
        repo: "demo",
        definition: parseDefinition(
            chain({ id: "check", type: "gate.human", name: "Sign-off", message: "Ship it?" }),
        ),
    });
    return { store, bus, workflow };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function task(
    store: Store,
    title: string,
    status: TaskStatus,
    extra: Partial<Parameters<Store["createTask"]>[0]> & { pr?: number; repo?: string } = {},
): Promise<Task> {
    const { pr, repo = "demo", ...input } = extra;
    const created = await store.createTask({ repo, title, body: "", ...input });
    await tick();
    await store.update(created.id, {
        status,
        ...(status === "failed" && { error: "agent exited 1\nmore" }),
        ...(pr && { prUrl: `https://github.com/acme/demo/pull/${pr}` }),
    });
    return (await store.task(created.id)) as Task;
}

const pull = (number: number, fields: Partial<RefRead> = {}): RefRead => ({
    github: "acme/demo",
    kind: "pr",
    number,
    url: `https://github.com/acme/demo/pull/${number}`,
    state: "open",
    title: `PR ${number}`,
    checks: "passing",
    review: "none",
    merge: "clean",
    mergedAt: null,
    ...fields,
});

async function waitingRun(s: Setup, wait: Partial<RunWait>, status = "waiting" as const) {
    const run = await s.store.createRun(s.workflow);
    await tick();
    const state = {
        outputs: {},
        loops: {},
        sessions: {},
        transitions: [],
        failedCheck: null,
        walked: 1,
        wait: {
            node: "check",
            kind: "gate",
            since: new Date().toISOString(),
            until: null,
            question: "Ship it?",
            ...wait,
        } as RunWait,
    };
    await s.store.updateRun(run.id, { status, state, currentNode: wait.node ?? "check" });
    return (await s.store.run(run.id)) as WorkflowRun;
}

const all = (list: NowList) => [...list.needs, ...list.progress, ...list.settled];
const find = (list: NowList, title: string) => all(list).filter((item) => item.job.title === title);
const where = (list: NowList, title: string) =>
    find(list, title).map((item) => [item.section, item.kind, item.pr ?? item.settled ?? null]);

test("each situation lands in its section, the waiting ones first", async () => {
    const s = await setup();
    const { store } = s;
    await task(store, "unread", "done");
    const read = await task(store, "read", "done");
    await store.markRead("", "task", read.id, true);
    const failed = await task(store, "failed", "failed");
    await store.markRead("", "task", failed.id, true);
    await task(store, "running", "running");
    await task(store, "queued", "queued");
    await task(store, "ready", "done", { pr: 5 });
    await task(store, "merged", "done", { pr: 6 });
    await task(store, "conflict", "done", { pr: 7 });
    await task(store, "red", "done", { pr: 8 });
    await task(store, "draft", "done", { pr: 9 });
    await task(store, "review", "done", { pr: 10 });
    await task(store, "pending", "done", { pr: 11 });
    const archived = await task(store, "archived", "failed");
    await store.archiveTask(archived.id, true);
    await task(store, "elsewhere", "failed", { repo: "other" });
    const parent = await task(store, "parent", "done");
    await store.markRead("", "task", parent.id, true);
    await task(store, "subtask failed", "failed", { parent: parent.id });
    await task(store, "subtask running", "running", { parent: parent.id });
    const merged = new Date(Date.now() + 1000).toISOString();
    await store.saveReferences([
        pull(5),
        pull(6, { state: "merged", merge: null, mergedAt: merged }),
        pull(7, { merge: "conflicting", checks: "pending" }),
        pull(8, { checks: "failing", merge: "blocked" }),
        pull(9, { state: "draft", checks: "failing" }),
        pull(10, { review: "changes_requested" }),
        pull(11, { checks: "pending", merge: "unknown" }),
    ]);
    await waitingRun(s, { kind: "gate" });
    await waitingRun(s, { kind: "ci", pr: 5 });

    const list = await projectNow(store, "demo", "");
    assert.deepEqual(where(list, "unread"), [["needs", "done", null]]);
    assert.deepEqual(where(list, "read"), []);
    assert.deepEqual(where(list, "failed"), [["needs", "failed", null]]);
    assert.equal(find(list, "failed")[0]?.job.error, "agent exited 1");
    assert.deepEqual(where(list, "running"), [["progress", "work", null]]);
    assert.deepEqual(where(list, "queued"), [["progress", "work", null]]);
    // A pull request that waits for a person stands for the unread answer.
    assert.deepEqual(where(list, "ready"), [["needs", "pr", "ready"]]);
    assert.deepEqual(where(list, "merged"), [["settled", "done", "merged"]]);
    assert.deepEqual(where(list, "conflict"), [["needs", "pr", "conflict"]]);
    assert.deepEqual(where(list, "red"), [["needs", "pr", "failing"]]);
    for (const title of ["draft", "review", "pending"])
        assert.deepEqual(where(list, title), [["needs", "done", null]], title);
    assert.deepEqual(where(list, "archived"), []);
    assert.deepEqual(where(list, "elsewhere"), []);
    assert.deepEqual(where(list, "subtask failed"), []);
    assert.deepEqual(where(list, "subtask running"), [["progress", "work", null]]);
    // Release: the gate needs an answer, the one waiting for CI is at work.
    assert.deepEqual(where(list, "Release"), [
        ["needs", "answer", null],
        ["progress", "work", null],
    ]);
    const gate = list.needs[0] as NowItem;
    assert.equal(gate.kind, "answer");
    assert.deepEqual(
        { kind: gate.wait?.kind, label: gate.wait?.label, question: gate.wait?.question },
        { kind: "gate", label: "Sign-off", question: "Ship it?" },
    );
    // Answers, pull requests in trouble, failures, pull requests to merge, then unread answers.
    assert.deepEqual(
        list.needs.map((item) => item.kind),
        ["answer", "pr", "pr", "failed", "pr", "done", "done", "done", "done"],
    );
    // The queue in its order after what runs.
    assert.equal(list.progress.at(-1)?.job.title, "queued");
    for (const item of all(list)) assert.match(item.key, NOW_KEY);

    // A week later the finished ones are gone; open pull requests and work stay.
    const later = await projectNow(store, "demo", "", Date.now() + 8 * DAY);
    assert.deepEqual(later.needs.map((item) => item.job.title).sort(), [
        "Release",
        "conflict",
        "ready",
        "red",
    ]);
});

test("pull request states map to what they ask for", () => {
    const ref = (fields: Record<string, unknown>) =>
        ({ ...pull(1), checkedAt: "x", changedAt: "x", ...fields }) as never;
    assert.equal(prAttention(ref({})), "ready");
    assert.equal(prAttention(ref({ checks: "none" })), "ready");
    assert.equal(prAttention(ref({ merge: "conflicting" })), "conflict");
    assert.equal(prAttention(ref({ checks: "failing" })), "failing");
    assert.equal(prAttention(ref({ merge: "blocked" })), null);
    assert.equal(prAttention(ref({ merge: "behind" })), null);
    assert.equal(prAttention(ref({ state: "draft" })), null);
    assert.equal(prAttention(ref({ state: "merged" })), null);
    assert.equal(prAttention(null), null);
});

test("an item's key holds while its state does and changes with a new one", async () => {
    const s = await setup();
    const { store } = s;
    await task(store, "fix", "done", { pr: 5 });
    await store.saveReferences([pull(5, { checks: "failing" })]);
    const first = (await projectNow(store, "demo", "")).needs[0] as NowItem;
    assert.match(first.key, /^pr:acme\/demo#5:/);
    // Read again unchanged, or with only a new title: the same item.
    await tick();
    await store.saveReferences([pull(5, { checks: "failing", title: "Renamed" })]);
    assert.equal((await projectNow(store, "demo", "")).needs[0]?.key, first.key);
    await store.markNow("", "demo", first.key, null, MARKS_MAX);
    assert.equal((await projectNow(store, "demo", "")).needs.length, 0);
    // Checks running again and red again is the same question: it stays dismissed.
    await tick();
    await store.saveReferences([pull(5, { checks: "pending" })]);
    await tick();
    await store.saveReferences([pull(5, { checks: "failing" })]);
    assert.equal((await projectNow(store, "demo", "")).needs.length, 0);
    // Ready to merge is a new question, shown again.
    await tick();
    await store.saveReferences([pull(5)]);
    const again = (await projectNow(store, "demo", "")).needs[0] as NowItem;
    assert.deepEqual([again.kind, again.pr], ["pr", "ready"]);
    assert.notEqual(again.key, first.key);
    await store.markNow("", "demo", again.key, null, MARKS_MAX);
    // What another pull request merging into main does to it, or an approval of one already
    // ready, asks nothing new: dismissed, it stays so and the count does not grow.
    for (const blink of [
        { merge: "unknown" as const },
        { merge: "behind" as const },
        { checks: "pending" as const },
        { review: "review_required" as const },
        { review: "approved" as const },
    ]) {
        await tick();
        await store.saveReferences([pull(5, blink)]);
        await tick();
        await store.saveReferences([pull(5)]);
        const page = await projectNow(store, "demo", "");
        assert.equal(page.needs.length, 0, JSON.stringify(blink));
        assert.equal((await store.reference("acme/demo", 5))?.changedAt, again.since);
    }
    // A conflict is a new question again.
    await tick();
    await store.saveReferences([pull(5, { merge: "conflicting" })]);
    const conflict = (await projectNow(store, "demo", "")).needs[0] as NowItem;
    assert.equal(conflict.pr, "conflict");
    assert.notEqual(conflict.key, again.key);

    // A continuation that fails is a new step: a new failure.
    const failed = await task(store, "broken", "failed");
    const before = (await projectNow(store, "demo", "")).needs.find(
        (item) => item.kind === "failed",
    ) as NowItem;
    await store.markNow("", "demo", before.key, null, MARKS_MAX);
    await task(store, "broken (continued)", "failed", { thread: failed.id });
    const after = (await projectNow(store, "demo", "")).needs.find(
        (item) => item.kind === "failed",
    ) as NowItem;
    assert.equal(after.job.id, failed.id, "the thread opens at its first task");
    assert.notEqual(after.key, before.key);

    // A run's new wait is a new question.
    const run = await waitingRun(s, { since: "2026-12-01T10:00:00.000Z" });
    const asked = (await projectNow(store, "demo", "")).needs.find(
        (item) => item.job.id === run.id,
    ) as NowItem;
    assert.equal(asked.key, `answer:${run.id}:2026-12-01T10:00:00.000Z`);
});

test("a dismissal is the account's own; a snooze comes back by itself", async () => {
    const s = await setup();
    const { store } = s;
    await task(store, "one", "failed");
    await task(store, "two", "failed");
    const [one, two] = (await projectNow(store, "demo", "ann")).needs as NowItem[];
    assert.ok(one && two);
    await store.markNow("ann", "demo", one.key, null, MARKS_MAX);
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    await store.markNow("ann", "demo", two.key, until, MARKS_MAX);
    const ann = await projectNow(store, "demo", "ann");
    assert.equal(ann.needs.length, 0);
    assert.equal(ann.dismissed, 1);
    assert.deepEqual(
        ann.snoozed.map((item) => [item.key, item.until]),
        [[two.key, until]],
    );
    // Another account sees both.
    assert.equal((await projectNow(store, "demo", "bob")).needs.length, 2);
    // After the hour the snooze is over, even before the clock clears it.
    const later = await projectNow(store, "demo", "ann", Date.now() + 2 * 60 * 60_000);
    assert.deepEqual(
        later.needs.map((item) => item.key),
        [two.key],
    );
    // Restoring brings the dismissed one back.
    assert.equal(await store.unmarkNow("ann", "demo", one.key), true);
    assert.equal(await store.unmarkNow("ann", "demo", one.key), false);
    assert.equal((await projectNow(store, "demo", "ann")).needs.length, 1);

    // The clock ends snoozes whose time came and dismissals that lapsed, and says where.
    await store.markNow("ann", "demo", one.key, null, MARKS_MAX);
    assert.deepEqual(
        await store.endNowMarks(new Date(Date.now() + 2 * 60 * 60_000).toISOString(), "0"),
        ["demo"],
    );
    assert.equal((await projectNow(store, "demo", "ann")).dismissed, 1);
    // A lapsed dismissal changes the page too: its project is told.
    assert.deepEqual(
        await store.endNowMarks(
            new Date().toISOString(),
            new Date(Date.now() + DISMISS_MS).toISOString(),
        ),
        ["demo"],
    );
    assert.equal((await projectNow(store, "demo", "ann")).needs.length, 2);

    // A snoozed item that is gone meanwhile stays gone; its snooze just ends.
    const unread = await task(store, "unread", "done");
    const item = (await projectNow(store, "demo", "ann")).needs.find(
        (entry) => entry.kind === "done",
    ) as NowItem;
    await store.markNow("ann", "demo", item.key, until, MARKS_MAX);
    await store.markRead("ann", "task", unread.id, true);
    const after = await projectNow(store, "demo", "ann", Date.now() + 2 * 60 * 60_000);
    assert.equal(after.snoozed.length, 0);
    assert.ok(!all(after).some((entry) => entry.key === item.key));

    // An account keeps at most MARKS_MAX: the oldest go first.
    await store.markNow("cap", "demo", "done:aaaaaaaaaaaa:2026-12-01T10:00:00.000Z", null, 2);
    await store.markNow("cap", "demo", "done:bbbbbbbbbbbb:2026-12-01T10:00:00.000Z", null, 2);
    await store.markNow("cap", "demo", "done:cccccccccccc:2026-12-01T10:00:00.000Z", null, 2);
    assert.deepEqual(
        (await store.nowMarks("cap", "demo")).map((mark) => mark.item),
        [
            "done:bbbbbbbbbbbb:2026-12-01T10:00:00.000Z",
            "done:cccccccccccc:2026-12-01T10:00:00.000Z",
        ],
    );
});

test("a pull request merged or closed after the item began settles it, before that not", async () => {
    const s = await setup();
    const { store } = s;
    await task(store, "early", "failed", { pr: 5 });
    await task(store, "late", "failed", { pr: 6 });
    await task(store, "closed", "done", { pr: 7 });
    await store.saveReferences([
        // Merged on GitHub before the step failed: the failure still counts.
        pull(5, { state: "merged", mergedAt: "2020-01-01T00:00:00.000Z" }),
        // Merged outside OLIMP after it: probably handled.
        pull(6, { state: "merged", mergedAt: new Date(Date.now() + 1000).toISOString() }),
    ]);
    await tick();
    await store.saveReferences([
        pull(7, { state: "closed", closedAt: new Date(Date.now() + 1000).toISOString() }),
    ]);
    // Closed with no time of it known (stored before OLIMP asked GitHub for it): the time it was
    // read is no time it was closed, so it is not taken as after the step.
    await task(store, "unknown", "done", { pr: 8 });
    await tick();
    await store.saveReferences([pull(8, { state: "closed" })]);
    // Closed long before the step finished: still needs a person.
    await task(store, "before", "done", { pr: 9 });
    await store.saveReferences([
        pull(9, { state: "closed", closedAt: "2020-01-01T00:00:00.000Z" }),
    ]);
    const list = await projectNow(store, "demo", "");
    assert.deepEqual(where(list, "early"), [["needs", "failed", null]]);
    assert.deepEqual(where(list, "late"), [["settled", "failed", "merged"]]);
    assert.deepEqual(where(list, "closed"), [["settled", "done", "closed"]]);
    assert.deepEqual(where(list, "unknown"), [["needs", "done", null]]);
    assert.deepEqual(where(list, "before"), [["needs", "done", null]]);
    // A merge stored without its time is no time either.
    await task(store, "untimed", "done", { pr: 10 });
    await tick();
    await store.saveReferences([pull(10, { state: "merged" })]);
    assert.deepEqual(where(await projectNow(store, "demo", ""), "untimed"), [
        ["needs", "done", null],
    ]);
});

test("a question someone else answered, or whose time ran out, is probably handled", async () => {
    const s = await setup();
    const { store } = s;
    const answered = await waitingRun(
        s,
        { answer: "approve", answeredBy: "bob" },
        "running" as never,
    );
    const own = await waitingRun(s, { answer: "approve", answeredBy: "ann" }, "running" as never);
    const timedOut = await waitingRun(s, { timedOut: true }, "running" as never);
    const cancelled = await waitingRun(s, {}, "cancelled" as never);
    const list = await projectNow(store, "demo", "ann");
    const of = (run: WorkflowRun) =>
        all(list)
            .filter((item) => item.job.id === run.id)
            .map((item) => [item.section, item.kind, item.settled ?? null]);
    assert.deepEqual(of(answered), [
        ["progress", "work", null],
        ["settled", "answer", "answered"],
    ]);
    assert.equal(list.settled.find((item) => item.job.id === answered.id)?.answeredBy, "bob");
    assert.deepEqual(of(own), [["progress", "work", null]]);
    assert.deepEqual(of(timedOut), [
        ["progress", "work", null],
        ["settled", "answer", "timedOut"],
    ]);
    assert.deepEqual(of(cancelled), []);
});

test("changes reach the bus as now events of their project, and the clock's too", async () => {
    const s = await setup();
    const { store, bus } = s;
    const events: BusEvent[] = [];
    bus.subscribe((event) => {
        if (event.type === "now") events.push(event);
    });
    const done = await task(store, "one", "done");
    assert.ok(events.some((event) => event.type === "now" && event.repo === "demo"));
    events.length = 0;
    await store.markRead("ann", "task", done.id, true);
    assert.deepEqual(events, [{ type: "now", repo: "demo", user: "ann" }]);
    events.length = 0;
    await store.markNow(
        "ann",
        "demo",
        "done:aaaaaaaaaaaa:2026-12-01T10:00:00.000Z",
        "2000-01-01T00:00:00.000Z",
        5,
    );
    assert.equal(
        await store.unmarkNow("bob", "demo", "done:aaaaaaaaaaaa:2026-12-01T10:00:00.000Z"),
        false,
    );
    assert.deepEqual(events, [{ type: "now", repo: "demo", user: "ann" }]);
    events.length = 0;
    await store.saveReferences([pull(5)]);
    assert.deepEqual(events, [{ type: "now", repo: "demo" }]);
    events.length = 0;
    // The snooze above ended long ago: the clock's first tick clears it and tells its project.
    const stop = startNowClock(store, bus);
    await tick();
    stop();
    assert.deepEqual(events, [{ type: "now", repo: "demo" }]);
    assert.deepEqual(await store.nowMarks("ann", "demo", "1999-01-01T00:00:00.000Z"), []);
});

async function api(store: Store) {
    const cfg = loadConfig({ OLIMP_HOME: mkdtempSync(join(root, "api-")) });
    const server = createApi(store, cfg);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    return async (method: string, path: string, body?: object, token?: string) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
            method,
            headers: {
                ...(method !== "GET" && { "content-type": "application/json" }),
                ...(token && { authorization: `Bearer ${token}` }),
            },
            ...(body && { body: JSON.stringify(body) }),
        });
        return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };
}

const servers: Server[] = [];
after(() => {
    for (const server of servers) server.close();
});

test("the REST routes list, dismiss, snooze and restore items, each account its own", async () => {
    const s = await setup();
    await task(s.store, "one", "failed");
    const call = await api(s.store);
    const page = await call("GET", "/api/repos/demo/now");
    assert.equal(page.status, 200);
    const [item] = (page.json as unknown as NowList).needs;
    assert.ok(item);
    const dismissed = await call("POST", "/api/repos/demo/now/dismiss", { key: item.key });
    assert.equal(dismissed.status, 200);
    assert.deepEqual((dismissed.json as unknown as NowList).needs, []);
    assert.equal(dismissed.json.dismissed, 1);
    const restored = await call("POST", "/api/repos/demo/now/restore", { key: item.key });
    assert.equal((restored.json as unknown as NowList).needs.length, 1);
    // Restoring twice changes nothing.
    assert.equal(
        (await call("POST", "/api/repos/demo/now/restore", { key: item.key })).status,
        200,
    );
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    const snoozed = await call("POST", "/api/repos/demo/now/snooze", { key: item.key, until });
    assert.deepEqual(
        (snoozed.json as unknown as NowList).snoozed.map((entry) => entry.until),
        [until],
    );
    const refused = [
        ["/api/repos/demo/now/dismiss", { key: "nonsense" }, "now.invalidKey"],
        ["/api/repos/demo/now/dismiss", {}, "now.invalidKey"],
        ["/api/repos/demo/now/snooze", { key: item.key }, "now.invalidUntil"],
        [
            "/api/repos/demo/now/snooze",
            { key: item.key, until: "2001-01-01T00:00:00Z" },
            "now.invalidUntil",
        ],
        [
            "/api/repos/demo/now/snooze",
            { key: item.key, until: new Date(Date.now() + 90 * DAY).toISOString() },
            "now.invalidUntil",
        ],
    ] as const;
    for (const [path, body, code] of refused) {
        const answer = await call("POST", path, body);
        assert.equal(answer.status, 400, path);
        assert.equal(answer.json.code, code);
    }
    assert.equal((await call("GET", "/api/repos/nope/now")).json.code, "repo.notRegistered");

    // With accounts every call needs a token, and each account dismisses for itself.
    const first = await call("POST", "/api/users", { name: "ann" });
    const ann = (first.json as { token: { token: string } }).token.token;
    const made = await call("POST", "/api/users", { name: "bob", role: "member" }, ann);
    const bob = (made.json as { token: { token: string } }).token.token;
    assert.equal((await call("GET", "/api/repos/demo/now")).status, 401);
    await call("POST", "/api/repos/demo/now/dismiss", { key: item.key }, ann);
    const annSees = (await call("GET", "/api/repos/demo/now", undefined, ann))
        .json as unknown as NowList;
    const bobSees = (await call("GET", "/api/repos/demo/now", undefined, bob))
        .json as unknown as NowList;
    assert.deepEqual([annSees.needs.length, annSees.dismissed], [0, 1]);
    assert.deepEqual([bobSees.needs.length, bobSees.dismissed], [1, 0]);
});

test("the panel's snoozes end in an hour or in the morning, and a card slides only left", () => {
    const evening = new Date(2026, 11, 19, 22, 30);
    assert.equal(snoozeUntil("hour", evening).getTime(), evening.getTime() + 60 * 60_000);
    assert.deepEqual(snoozeUntil("tomorrow", evening), new Date(2026, 11, 20, 9, 0));
    // After midnight the coming morning is the next one.
    assert.deepEqual(
        snoozeUntil("tomorrow", new Date(2026, 11, 20, 0, 30)),
        new Date(2026, 11, 20, 9, 0),
    );
    assert.deepEqual(snoozeUntil("week", evening), new Date(2026, 11, 26, 9, 0));
    // Picked before the morning, it is that morning a week later, not six days on.
    assert.deepEqual(
        snoozeUntil("week", new Date(2026, 11, 20, 0, 30)),
        new Date(2026, 11, 27, 9, 0),
    );
    assert.deepEqual(
        snoozeUntil("week", new Date(2026, 11, 21, 8, 59)),
        new Date(2026, 11, 28, 9, 0),
    );
    // Over the end of a month and a year.
    assert.deepEqual(
        snoozeUntil("week", new Date(2026, 11, 28, 10, 0)),
        new Date(2027, 0, 4, 9, 0),
    );
    assert.equal(swipeOffset(40, false), 0);
    assert.equal(swipeOffset(-40, false), -40);
    assert.ok(!swipeOpens(-40));
    assert.ok(swipeOpens(swipeOffset(-80, false)));
    // Past its actions it gives only a little; an open card slides back closed.
    assert.equal(swipeOffset(-SWIPE_ACTIONS_PX - 40, false), -SWIPE_ACTIONS_PX - 10);
    assert.equal(swipeOffset(SWIPE_ACTIONS_PX, true), 0);
    assert.equal(
        itemHref({ job: { id: "aaaaaaaaaaaa" } as NowItem["job"] }),
        "/tasks/aaaaaaaaaaaa",
    );
});

test("two projects on one GitHub repository keep their own dismissals of its pull requests", async () => {
    const s = await setup();
    const { store } = s;
    await store.addRepo("twin", "main", null, "acme/demo");
    await task(store, "here", "done", { pr: 7 });
    await task(store, "there", "done", { pr: 7, repo: "twin" });
    await store.saveReferences([pull(7)]);
    const [item] = (await projectNow(store, "demo", "ann")).needs;
    assert.ok(item);
    assert.equal((await projectNow(store, "twin", "ann")).needs[0]?.key, item.key);
    await store.markNow("ann", "demo", item.key, null, MARKS_MAX);
    await store.markNow("ann", "twin", item.key, null, MARKS_MAX);
    assert.equal((await projectNow(store, "demo", "ann")).dismissed, 1);
    assert.equal((await projectNow(store, "twin", "ann")).dismissed, 1);
    await store.unmarkNow("ann", "twin", item.key);
    assert.equal((await projectNow(store, "demo", "ann")).dismissed, 1);
    assert.equal((await projectNow(store, "twin", "ann")).needs.length, 1);
});
