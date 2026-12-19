import assert from "node:assert/strict";
import { test } from "node:test";
import { MANAGER_AGENTS as API_AGENTS } from "../src/managers.ts";
import {
    ageParts,
    byActivity,
    cadenceParts,
    chatEntries,
    isManagerChat,
    isManagerPath,
    isUnread,
    lastCheck,
    MANAGER_AGENTS,
    managerIdOf,
    managerState,
    managersNow,
    nameFromGoal,
    type TrackedTask,
    toolCall,
    waitingIn,
} from "../web/src/lib/managers.ts";
import type {
    ManagerCard,
    ManagerMessage,
    ManagerQuestion,
    ManagerView,
} from "../web/src/lib/types.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 19, 10, minute)).toISOString();

const message = (seq: number, role: ManagerMessage["role"], minute: number): ManagerMessage => ({
    seq,
    id: `m${seq}`,
    manager: "aaaaaaaaaaaa",
    role,
    text: `text ${seq}`,
    notice: role === "notice" ? "quiet" : null,
    ref: null,
    author: null,
    status: null,
    costUsd: null,
    inputTokens: null,
    outputTokens: null,
    durationMs: null,
    tools: [],
    createdAt: at(minute),
});

const card = (id: string, minute: number, status: ManagerCard["status"]): ManagerCard => ({
    id,
    manager: "aaaaaaaaaaaa",
    kind: "merge",
    repo: "demo",
    target: `acme/demo#${id}`,
    title: "PR",
    reason: "Ready",
    number: 1,
    url: null,
    sha: "a".repeat(40),
    method: "squash",
    automation: null,
    version: null,
    status,
    closed: null,
    error: null,
    decidedBy: null,
    createdAt: at(minute),
    updatedAt: at(minute),
});

const question = (id: string, minute: number, answer: string | null): ManagerQuestion => ({
    id,
    manager: "aaaaaaaaaaaa",
    question: "Which?",
    options: [],
    answer,
    answeredBy: null,
    answeredAt: null,
    createdAt: at(minute),
});

const task = (id: string, minute: number, status: string): TrackedTask => ({
    task: id,
    goal: null,
    started: true,
    createdAt: at(minute),
    repo: "demo",
    title: id,
    status: status as TrackedTask["status"],
    prUrl: null,
    pr: null,
    updatedAt: at(minute),
});

const manager = (fields: Partial<ManagerView> = {}): ManagerView =>
    ({
        id: "aaaaaaaaaaaa",
        name: "Ops",
        queued: 0,
        pendingCards: 0,
        openQuestions: 0,
        turn: null,
        latest: null,
        updatedAt: at(0),
        ...fields,
    }) as ManagerView;

test("the mode and the manager come from the address", () => {
    assert.ok(isManagerPath("/manager"));
    assert.ok(isManagerPath("/manager/new"));
    assert.ok(isManagerPath("/manager/0123456789ab/settings"));
    assert.ok(!isManagerPath("/managers"));
    assert.ok(!isManagerPath("/tasks"));
    assert.equal(managerIdOf("/manager/0123456789ab"), "0123456789ab");
    assert.equal(managerIdOf("/manager/0123456789ab/settings"), "0123456789ab");
    assert.equal(managerIdOf("/manager/new"), null);
    assert.ok(isManagerChat("/manager/0123456789ab"));
    assert.ok(!isManagerChat("/manager/0123456789ab/settings"));
    assert.ok(!isManagerChat("/manager/approvals"));
});

test("a manager waits for the person before it works, and is quiet otherwise", () => {
    assert.equal(managerState(manager()), "quiet");
    assert.equal(managerState(manager({ queued: 1 })), "working");
    assert.equal(managerState(manager({ turn: { kind: "check", startedAt: at(0) } })), "working");
    assert.equal(
        managerState(manager({ openQuestions: 1, turn: { kind: "chat", startedAt: at(0) } })),
        "waiting",
    );
    assert.equal(managerState(manager({ pendingCards: 2 })), "waiting");
});

test("only what the manager or OLIMP wrote after the last one seen is unread", () => {
    const latest = (seq: number, role: ManagerMessage["role"]) =>
        ({ latest: { seq, role, notice: null, createdAt: at(0) } }) as ManagerView;
    assert.ok(!isUnread({ latest: null }, undefined));
    assert.ok(isUnread(latest(3, "manager"), undefined));
    assert.ok(isUnread(latest(3, "notice"), 2));
    assert.ok(!isUnread(latest(3, "manager"), 3));
    assert.ok(!isUnread(latest(4, "person"), 3));
    const sorted = byActivity([
        manager({ id: "a", updatedAt: at(5) }),
        manager({ id: "b", latest: { seq: 1, role: "manager", notice: null, createdAt: at(9) } }),
        manager({ id: "c", updatedAt: at(7) }),
    ]);
    assert.deepEqual(
        sorted.map((m) => m.id),
        ["b", "c", "a"],
    );
});

test("the chat is one line in time, without events and answers, waiting items always in it", () => {
    const messages = [
        message(10, "person", 10),
        message(11, "event", 11),
        message(12, "manager", 12),
        message(13, "answer", 13),
        message(14, "notice", 14),
    ];
    const cards = [
        card("old", 1, "done"),
        card("waits", 2, "pending"),
        card("new", 12, "rejected"),
    ];
    const questions = [question("q1", 11, "Yes"), question("q0", 3, null)];
    const tasks = [task("t-old", 4, "done"), task("t-new", 12, "running")];
    const entries = chatEntries({ messages, cards, questions, tasks, complete: false });
    const ids = entries.map((e) =>
        e.kind === "message"
            ? `m${e.message.seq}`
            : e.kind === "card"
              ? e.card.id
              : e.kind === "question"
                ? e.question.id
                : e.task.task,
    );
    // Older than the loaded messages: only what waits (a pending card, an open question) shows.
    assert.deepEqual(ids, ["waits", "q0", "m10", "q1", "m12", "t-new", "new", "m14"]);
    const all = chatEntries({ messages, cards, questions, tasks, complete: true });
    assert.equal(all.length, 10);
    assert.deepEqual(waitingIn(entries), { cards: 1, questions: 1, first: "card-waits" });
    assert.deepEqual(waitingIn(entries.filter((e) => e.kind !== "card")), {
        cards: 0,
        questions: 1,
        first: "question-q0",
    });
});

test("a tool call reads as its name and its input", () => {
    assert.deepEqual(toolCall('mcp__olimp__olimp_create_task: {"repo":"demo"}'), {
        name: "create task",
        input: '{"repo":"demo"}',
    });
    assert.deepEqual(toolCall("mcp__my_server__look: x"), { name: "look", input: "x" });
    assert.deepEqual(toolCall("Bash"), { name: "Bash", input: "" });
});

test("a name from the goal is its first line, cut at a word", () => {
    assert.equal(nameFromGoal("\n  Watch the repositories.\nAnd more"), "Watch the repositories");
    const long = nameFromGoal(
        "Keep every pull request of the shop moving until it is merged or closed",
    );
    assert.ok(long.length <= 40, long);
    assert.equal(long, "Keep every pull request of the shop…");
    assert.equal(nameFromGoal(""), "");
});

test("a cadence is said in minutes, hours or days", () => {
    assert.deepEqual(cadenceParts(15), { unit: "minutes", count: 15 });
    assert.deepEqual(cadenceParts(90), { unit: "minutes", count: 90 });
    assert.deepEqual(cadenceParts(240), { unit: "hours", count: 4 });
    assert.deepEqual(cadenceParts(1440), { unit: "days", count: 1 });
});

test("the managers' Now: what waits, oldest first, and their tasks at work, filtered to one", () => {
    const a = manager({ id: "a" });
    const b = manager({ id: "b" });
    const all = [
        {
            manager: a,
            cards: [card("c1", 5, "pending"), card("c2", 1, "done")],
            questions: [question("q1", 2, null)],
            tasks: [task("t1", 3, "running"), task("t2", 4, "done")],
        },
        {
            manager: b,
            cards: [card("c3", 1, "pending")],
            questions: [question("q2", 9, "No")],
            tasks: [task("t3", 8, "queued")],
        },
    ];
    const now = managersNow(all);
    assert.deepEqual(
        now.needs.map((e) => `${e.manager.id}:${e.kind === "card" ? e.card.id : e.kind}`),
        ["b:c3", "a:question", "a:c1"],
    );
    assert.deepEqual(
        now.running.map((e) => (e.kind === "task" ? e.task.task : "")),
        ["t3", "t1"],
    );
    const one = managersNow(all, "a");
    assert.equal(one.needs.length, 2);
    assert.deepEqual(
        one.running.map((e) => (e.kind === "task" ? e.task.task : "")),
        ["t1"],
    );
});

test("an age beside a name is short", () => {
    const now = Date.parse(at(0)) + 3 * 24 * 3600_000;
    assert.deepEqual(ageParts(new Date(now - 20_000).toISOString(), now), {
        unit: "now",
        count: 0,
    });
    assert.deepEqual(ageParts(new Date(now - 5 * 60_000).toISOString(), now), {
        unit: "minutes",
        count: 5,
    });
    assert.deepEqual(ageParts(new Date(now - 3 * 3600_000).toISOString(), now), {
        unit: "hours",
        count: 3,
    });
    assert.deepEqual(ageParts(at(0), now), { unit: "days", count: 3 });
    // A clock a little behind the server's is not in the future.
    assert.deepEqual(ageParts(new Date(now + 5000).toISOString(), now), { unit: "now", count: 0 });
});

test("the last look: at work, never yet, failed, told something, or quiet", () => {
    const check = (fields: Partial<ManagerView>) =>
        lastCheck({ checkedAt: null, failures: 0, turn: null, latest: null, ...fields });
    assert.equal(check({ turn: { kind: "check", startedAt: at(1) } }), "running");
    assert.equal(check({}), "never");
    assert.equal(check({ checkedAt: at(1), failures: 2 }), "failed");
    const said = { seq: 3, role: "manager" as const, notice: null, createdAt: at(2) };
    assert.equal(check({ checkedAt: at(1), latest: said }), "reported");
    assert.equal(check({ checkedAt: at(3), latest: said }), "quiet");
});

test("the panel offers the agents the API takes for a manager", () => {
    assert.deepEqual(MANAGER_AGENTS, API_AGENTS);
});
