import assert from "node:assert/strict";
import { test } from "node:test";
import { MANAGER_AGENTS as API_AGENTS } from "../src/managers.ts";
import { PICKER_ORDER } from "../web/src/lib/characters.ts";
import {
    ageParts,
    cardKindKey,
    chatEntries,
    isChatPage,
    isManagerPath,
    isUnread,
    jobPath,
    lastCheck,
    legacyTarget,
    MANAGER_AGENTS,
    MANAGER_APPROVALS,
    MANAGER_HOME,
    MANAGER_LIST,
    MANAGER_NOW,
    MANAGER_SETTINGS,
    managerIdOf,
    managerNameFrom,
    managerPath,
    managerSettingsPath,
    NEW_MANAGER,
    needsYouCount,
    orderManagers,
    plainLine,
    spaceAlerts,
    spacePreview,
    spaceState,
    toolCall,
    waitingHref,
    waitingIn,
    waitsOnYou,
} from "../web/src/lib/spaces.ts";
import type {
    SpaceCard,
    SpaceMessage,
    SpaceQuestion,
    SpaceView,
    TrackedTask,
} from "../web/src/lib/types.ts";

const SPACE = "aaaaaaaaaaaa";
const GOAL = "bbbbbbbbbbbb";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 19, 10, minute)).toISOString();

const message = (
    seq: number,
    role: SpaceMessage["role"],
    minute: number,
    goal: string | null = null,
): SpaceMessage => ({
    seq,
    id: `m${seq}`,
    space: SPACE,
    goal,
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
    important: false,
    headline: null,
    createdAt: at(minute),
});

const card = (
    id: string,
    minute: number,
    status: SpaceCard["status"],
    goal: string | null = null,
): SpaceCard => ({
    id,
    space: SPACE,
    goal,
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
    state: null,
    task: null,
    toGoal: null,
    newGoal: null,
    message: null,
    body: null,
    goals: [],
    mode: null,
    toSpace: null,
    status,
    closed: null,
    error: null,
    decidedBy: null,
    createdAt: at(minute),
    updatedAt: at(minute),
});

const question = (
    id: string,
    minute: number,
    answer: string | null,
    goal: string | null = null,
): SpaceQuestion => ({
    id,
    space: SPACE,
    goal,
    question: "Which?",
    options: [],
    answer,
    answeredBy: null,
    answeredAt: null,
    createdAt: at(minute),
});

const task = (
    id: string,
    minute: number,
    status: string,
    goal: string | null = null,
): TrackedTask => ({
    task: id,
    goal,
    started: true,
    told: null,
    createdAt: at(minute),
    repo: "demo",
    title: id,
    status: status as TrackedTask["status"],
    prUrl: null,
    pr: null,
    updatedAt: at(minute),
});

const space = (fields: Partial<SpaceView> = {}): SpaceView =>
    ({
        id: SPACE,
        name: "Shop",
        queued: 0,
        pendingCards: 0,
        openQuestions: 0,
        turn: null,
        latest: null,
        createdAt: at(0),
        state: "active",
        notify: "decisions",
        ...fields,
    }) as SpaceView;

const ids = (entries: ReturnType<typeof chatEntries>) =>
    entries.map((e) =>
        e.kind === "message"
            ? `m${e.message.seq}`
            : e.kind === "card"
              ? e.card.id
              : e.kind === "question"
                ? e.question.id
                : e.task.task,
    );

test("every page of Manager mode lives under /manager, and the address names the manager", () => {
    for (const path of [
        MANAGER_HOME,
        NEW_MANAGER,
        MANAGER_APPROVALS,
        MANAGER_NOW,
        MANAGER_SETTINGS,
        managerPath(SPACE),
        managerSettingsPath(SPACE),
    ])
        assert.ok(isManagerPath(path), path);
    assert.ok(!isManagerPath("/managerx"));
    assert.ok(!isManagerPath("/spaces"));
    assert.ok(!isManagerPath("/tasks"));
    assert.equal(MANAGER_LIST, "/manager?all=1");
    assert.equal(managerIdOf(managerPath(SPACE)), SPACE);
    assert.equal(managerIdOf(managerSettingsPath(SPACE)), SPACE);
    for (const path of [NEW_MANAGER, MANAGER_APPROVALS, MANAGER_NOW, MANAGER_SETTINGS])
        assert.equal(managerIdOf(path), null, path);
    // Only a manager's own chat fills the window.
    assert.ok(isChatPage(managerPath(SPACE)));
    assert.ok(!isChatPage(managerSettingsPath(SPACE)));
    assert.ok(!isChatPage(MANAGER_HOME));
    assert.ok(!isChatPage(NEW_MANAGER));
    assert.ok(!isChatPage(MANAGER_APPROVALS));
});

test("an address of the workspaces view leads to the matching page of Manager mode", () => {
    assert.equal(legacyTarget(`/spaces/${SPACE}`), managerPath(SPACE));
    assert.equal(legacyTarget(`/spaces/${SPACE}/goals/${GOAL}`), managerPath(SPACE));
    assert.equal(legacyTarget(`/spaces/${SPACE}/goals/${GOAL}/settings`), managerPath(SPACE));
    assert.equal(legacyTarget(`/spaces/${SPACE}/finished`), managerPath(SPACE));
    assert.equal(legacyTarget(`/spaces/${SPACE}/routines`), managerPath(SPACE));
    assert.equal(legacyTarget(`/spaces/${SPACE}/settings`), managerSettingsPath(SPACE));
    assert.equal(legacyTarget(`/spaces/${SPACE}/settings/`), managerSettingsPath(SPACE));
    assert.equal(legacyTarget("/spaces/new"), NEW_MANAGER);
    assert.equal(legacyTarget("/spaces/for-you/"), MANAGER_NOW);
    assert.equal(legacyTarget("/spaces"), MANAGER_HOME);
    assert.equal(legacyTarget("/spaces/not-an-id"), MANAGER_HOME);
});

test("a workspace waits for the person before it works, and is quiet otherwise", () => {
    assert.equal(spaceState(space()), "quiet");
    assert.equal(spaceState(space({ queued: 1 })), "working");
    const turn = { kind: "check" as const, goal: null, startedAt: at(0) };
    assert.equal(spaceState(space({ turn })), "working");
    assert.equal(spaceState(space({ openQuestions: 1, turn })), "waiting");
    assert.equal(spaceState(space({ pendingCards: 2 })), "waiting");
});

test("only what the agent or OLIMP wrote after the last one seen is unread", () => {
    const latest = (seq: number, role: SpaceMessage["role"], seen: number) =>
        ({ latest: { seq, role, notice: null, createdAt: at(0) }, seen }) as SpaceView;
    assert.ok(!isUnread({ latest: null, seen: 0 }));
    assert.ok(isUnread(latest(3, "manager", 0)));
    assert.ok(isUnread(latest(3, "notice", 2)));
    assert.ok(!isUnread(latest(3, "manager", 3)));
    assert.ok(!isUnread(latest(4, "person", 3)));
});

test("a chat is one line in time, of its own goal, without events and answers", () => {
    const messages = [
        message(10, "person", 10),
        message(11, "event", 11),
        message(12, "manager", 12),
        message(13, "answer", 13),
        message(14, "notice", 14),
        message(15, "person", 15, GOAL),
    ];
    const cards = [
        card("old", 1, "done"),
        card("waits", 2, "pending"),
        card("new", 12, "rejected"),
        card("goal-card", 12, "pending", GOAL),
    ];
    const questions = [
        question("q1", 11, "Yes"),
        question("q0", 3, null),
        question("qg", 15, null, GOAL),
    ];
    const tasks = [
        task("t-old", 4, "done"),
        task("t-new", 12, "running"),
        task("t-goal", 15, "running", GOAL),
    ];
    const own = chatEntries({ goal: null, messages, cards, questions, tasks, complete: false });
    // Older than the loaded messages: only what waits (a pending card, an open question) shows.
    assert.deepEqual(ids(own), ["waits", "q0", "m10", "q1", "m12", "t-new", "new", "m14"]);
    const all = chatEntries({ goal: null, messages, cards, questions, tasks, complete: true });
    assert.equal(all.length, 10);
    assert.deepEqual(waitingIn(own), { cards: 1, questions: 1, first: "card-waits" });
    assert.deepEqual(waitingIn(own.filter((e) => e.kind !== "card")), {
        cards: 0,
        questions: 1,
        first: "question-q0",
    });
    // A goal's chat holds only what is of that goal.
    const ofGoal = chatEntries({ goal: GOAL, messages, cards, questions, tasks, complete: true });
    assert.deepEqual(ids(ofGoal), ["goal-card", "m15", "t-goal", "qg"]);
});

test("a card's kind names a goal card by the state it asks for, a split by its target", () => {
    assert.equal(cardKindKey({ kind: "merge", state: null, target: "acme/shop#1" }), "merge");
    assert.equal(cardKindKey({ kind: "move", state: null, target: "task:t1" }), "move");
    assert.equal(cardKindKey({ kind: "move", state: null, target: `split:${GOAL}` }), "split");
    assert.equal(cardKindKey({ kind: "goal", state: "done", target: `goal:${GOAL}` }), "goal.done");
    assert.equal(cardKindKey({ kind: "cleanup", state: null, target: "cleanup:x" }), "cleanup");
    assert.equal(cardKindKey({ kind: "handoff", state: null, target: "handoff:x" }), "handoff");
});

test("a tool call reads as its name and its input", () => {
    assert.deepEqual(toolCall('mcp__olimp__olimp_create_task: {"repo":"demo"}'), {
        name: "create task",
        input: '{"repo":"demo"}',
    });
    assert.deepEqual(toolCall("mcp__my_server__look: x"), { name: "look", input: "x" });
    assert.deepEqual(toolCall("Bash"), { name: "Bash", input: "" });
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
    const check = (fields: Partial<SpaceView>) =>
        lastCheck({ checkedAt: null, failures: 0, turn: null, latest: null, ...fields });
    assert.equal(check({ turn: { kind: "check", goal: null, startedAt: at(1) } }), "running");
    assert.equal(check({}), "never");
    assert.equal(check({ checkedAt: at(1), failures: 2 }), "failed");
    const said = { seq: 3, role: "manager" as const, notice: null, createdAt: at(2) };
    assert.equal(check({ checkedAt: at(1), latest: said }), "reported");
    assert.equal(check({ checkedAt: at(3), latest: said }), "quiet");
});

test("the panel offers the agents the API takes for a workspace", () => {
    assert.deepEqual(MANAGER_AGENTS, API_AGENTS);
});

test("a goal card asking to pause names its own kind", () => {
    assert.equal(
        cardKindKey({ kind: "goal", state: "paused", target: `goal:${GOAL}` }),
        "goal.paused",
    );
});

test("a manager is named by its preset, else the first line of its instructions, cut at a word", () => {
    const preset = { prompt: "Watch my PRs.\nMerge the green ones.", name: "PR watcher" };
    assert.equal(managerNameFrom("  Watch my PRs.\nMerge the green ones. ", preset), "PR watcher");
    // Instructions changed after the chip was picked name the manager by themselves.
    assert.equal(managerNameFrom("Watch my PRs and issues", preset), "Watch my PRs and issues");
    assert.equal(managerNameFrom("Keep CI green.\nAnd tell me."), "Keep CI green");
    assert.equal(managerNameFrom(""), "");
    const long = managerNameFrom(`Przeglądaj ${"zgłoszenia ".repeat(10)}`);
    assert.ok(long.length <= 41 && long.endsWith("…") && !long.includes(" …"), long);
    assert.ok(
        long
            .slice(0, -1)
            .split(" ")
            .every((w) => w === "Przeglądaj" || w === "zgłoszenia"),
        long,
    );
});

test("the new manager's characters are Cezar's nine, in his order", () => {
    assert.deepEqual(PICKER_ORDER, [
        "zeus",
        "hephaestus",
        "apollo",
        "ares",
        "hermes",
        "themis",
        "chronos",
        "athena",
        "artemis",
    ]);
});

test("Now counts the cards, questions and failing routines; an unread chat is no count", () => {
    assert.equal(needsYouCount(undefined), 0);
    assert.equal(
        needsYouCount({
            items: [{}, {}] as never,
            failing: [{}] as never,
        }),
        3,
    );
    assert.ok(waitsOnYou({ pendingCards: 0, openQuestions: 1 }));
    assert.ok(!waitsOnYou({ pendingCards: 0, openQuestions: 0 }));
});

test("an item of Now opens its card in the manager's chat; one of a hidden goal, the chat itself", () => {
    assert.equal(waitingHref(SPACE, null), managerPath(SPACE));
    assert.equal(waitingHref(SPACE, null, "question-q1"), `${managerPath(SPACE)}#question-q1`);
    assert.equal(waitingHref(SPACE, GOAL, "card-c1"), managerPath(SPACE));
    assert.equal(jobPath({ id: "t1" }), "/tasks/t1");
});

test("the sidebar keeps active managers first, then the inactive ones, the latest at work first", () => {
    const said = (minute: number) => ({
        latest: { seq: 1, role: "manager" as const, notice: null, createdAt: at(minute) },
    });
    const ordered = orderManagers([
        space({ id: "c", createdAt: at(3), state: "paused" }),
        space({ id: "b", createdAt: at(2), ...said(9) }),
        space({ id: "a", createdAt: at(1), state: "paused", ...said(8) }),
        space({ id: "d", createdAt: at(4) }),
    ]);
    assert.deepEqual(
        ordered.map((s) => s.id),
        ["b", "d", "a", "c"],
    );
});

test("a workspace's preview says its rest, then what waits, its work, or the manager's last line", () => {
    const latest = (role: SpaceMessage["role"], text?: string) => ({
        seq: 1,
        role,
        notice: null,
        createdAt: at(0),
        text,
    });
    assert.deepEqual(spacePreview(space({ state: "paused", openQuestions: 1 })), { key: "paused" });
    assert.deepEqual(spacePreview(space({ openQuestions: 2, pendingCards: 1 })), {
        key: "questions",
        count: 2,
    });
    assert.deepEqual(spacePreview(space({ pendingCards: 1 })), { key: "cards", count: 1 });
    const turn = { kind: "check" as const, goal: null, startedAt: at(0) };
    assert.deepEqual(spacePreview(space({ turn })), { key: "working" });
    assert.deepEqual(spacePreview(space()), { key: "empty" });
    assert.deepEqual(spacePreview(space({ latest: latest("notice", "Paused") })), {
        key: "notice",
    });
    assert.deepEqual(spacePreview(space({ latest: latest("manager", "## Done\n\nMore") })), {
        text: "Done",
    });
    assert.deepEqual(spacePreview(space({ latest: latest("manager", "```\ncode\n```") })), {
        key: "notice",
    });
});

test("a preview line is the first line of Markdown without its marks", () => {
    assert.equal(
        plainLine("\n\n- **Merged** [#12](https://x/12) into `main`\nrest"),
        "Merged #12 into main",
    );
    assert.equal(plainLine("> 1. ~~old~~ _new_"), "1. old new");
    assert.equal(plainLine("```js\nlet a\n```\nAfter"), "After");
    assert.equal(plainLine(""), "");
});

test("a workspace notifies by its setting: decisions, also messages for everything, nothing when off", () => {
    const message = (seq: number, role: SpaceMessage["role"] = "manager") => ({
        latest: { seq, role, notice: null, createdAt: at(0), text: `**Line ${seq}**` },
    });
    const list = [
        space({ id: "d", name: "D", ...message(1) }),
        space({ id: "e", name: "E", notify: "everything", ...message(1) }),
        space({ id: "o", name: "O", notify: "off", ...message(1) }),
    ];
    // The first look only remembers.
    const first = spaceAlerts(null, list);
    assert.deepEqual(first.alerts, []);
    const next = spaceAlerts(first.snapshot, [
        space({ id: "d", name: "D", pendingCards: 1, ...message(2) }),
        space({ id: "e", name: "E", notify: "everything", ...message(2) }),
        space({ id: "o", name: "O", notify: "off", openQuestions: 3, ...message(2) }),
        space({ id: "n", name: "N", pendingCards: 1 }),
    ]);
    assert.deepEqual(next.alerts, [
        { space: "d", name: "D", kind: "decisions", count: 1 },
        { space: "e", name: "E", kind: "message", text: "Line 2" },
    ]);
    // Nothing new, an answered question or a person's own message tells of nothing.
    const after = spaceAlerts(next.snapshot, [
        space({ id: "d", name: "D", ...message(2) }),
        space({ id: "e", name: "E", notify: "everything", ...message(3, "person") }),
    ]);
    assert.deepEqual(after.alerts, []);
});

test("an answer marked important tells of itself even when the workspace is off, once", () => {
    const important = (seq: number, goal: string | null = GOAL) => ({
        important: { seq, goal, headline: `Headline ${seq}`, notice: null },
        latest: { seq, role: "manager" as const, notice: null, createdAt: at(0), text: "Long" },
    });
    const first = spaceAlerts(null, [
        space({ id: "o", name: "O", notify: "off", ...important(1) }),
        space({ id: "e", name: "E", notify: "everything", ...important(1, null) }),
    ]);
    const next = spaceAlerts(first.snapshot, [
        space({ id: "o", name: "O", notify: "off", ...important(2) }),
        space({ id: "e", name: "E", notify: "everything", ...important(2, null) }),
    ]);
    // The important answer of "everything" is not told twice, as a message too.
    assert.deepEqual(next.alerts, [
        { space: "o", name: "O", kind: "important", goal: GOAL, text: "Headline 2", notice: null },
        { space: "e", name: "E", kind: "important", goal: null, text: "Headline 2", notice: null },
    ]);
    // A status card OLIMP marked (a failed task) is worded by the panel from its notice.
    const failed = {
        seq: 3,
        goal: null,
        headline: null,
        notice: { kind: "task" as const, text: "failed" },
    };
    assert.deepEqual(
        spaceAlerts(next.snapshot, [space({ id: "o", name: "O", important: failed })]).alerts,
        [
            {
                space: "o",
                name: "O",
                kind: "important",
                goal: null,
                text: null,
                notice: failed.notice,
            },
        ],
    );
    assert.deepEqual(spaceAlerts(next.snapshot, [space({ id: "o", ...important(2) })]).alerts, []);
});

test("a follow-up the manager was handed is no line of the chat", () => {
    const entries = chatEntries({
        goal: null,
        messages: [message(1, "person", 1), message(2, "followup", 2), message(3, "manager", 3)],
        cards: [],
        questions: [],
        tasks: [],
        complete: true,
    });
    assert.deepEqual(ids(entries), ["m1", "m3"]);
});
