import assert from "node:assert/strict";
import { test } from "node:test";
import { MANAGER_AGENTS as API_AGENTS } from "../src/managers.ts";
import {
    activeGoals,
    ageParts,
    byCreation,
    cardKindKey,
    changesSince,
    chatEntries,
    FOR_YOU,
    finishedGoals,
    forYouCount,
    goalIdOf,
    goalPath,
    goalTitleFrom,
    groupRoutines,
    isChatPage,
    isSpacesPath,
    isUnread,
    jobPath,
    lastCheck,
    legacyTarget,
    MANAGER_AGENTS,
    movable,
    NEW_SPACE,
    orderSpaces,
    phoneTab,
    plainLine,
    routesByMessage,
    routineState,
    routinesPath,
    routinesWeek,
    SPACES_HOME,
    spaceAlerts,
    spaceChatPath,
    spaceIdOf,
    spaceNameFor,
    spacePreview,
    spaceState,
    toolCall,
    waitingHref,
    waitingIn,
    waitingItems,
} from "../web/src/lib/spaces.ts";
import type {
    GoalState,
    GoalView,
    RouteView,
    RoutineView,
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

const goal = (id: string, state: GoalState, created: number, changed: number | null = null) =>
    ({
        id,
        space: SPACE,
        title: id,
        state,
        createdAt: at(created),
        stateChangedAt: changed === null ? null : at(changed),
        updatedAt: at(changed ?? created),
    }) as GoalView;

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

const route = (fields: Partial<RouteView>): RouteView => ({
    id: "r",
    space: SPACE,
    message: "m1",
    part: 0,
    text: "Fix it",
    kind: "task",
    goal: null,
    task: null,
    question: null,
    choices: [],
    moved: false,
    createdAt: at(0),
    updatedAt: at(0),
    goalTitle: null,
    goalState: null,
    ...fields,
});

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

test("the view, the workspace and the goal come from the address", () => {
    assert.ok(isSpacesPath("/spaces"));
    assert.ok(isSpacesPath(NEW_SPACE));
    assert.ok(isSpacesPath(`/spaces/${SPACE}/settings`));
    assert.ok(!isSpacesPath("/spacesx"));
    assert.ok(!isSpacesPath("/manager"));
    assert.equal(spaceIdOf(`/spaces/${SPACE}`), SPACE);
    assert.equal(spaceIdOf(`/spaces/${SPACE}/goals/${GOAL}/settings`), SPACE);
    assert.equal(spaceIdOf(NEW_SPACE), null);
    assert.equal(goalIdOf(goalPath(SPACE, GOAL)), GOAL);
    assert.equal(goalIdOf(`/spaces/${SPACE}/finished`), null);
    assert.ok(isChatPage(`/spaces/${SPACE}`));
    assert.ok(isChatPage(goalPath(SPACE, GOAL)));
    assert.ok(!isChatPage(`/spaces/${SPACE}/settings`));
    assert.ok(!isChatPage(`${goalPath(SPACE, GOAL)}/settings`));
    assert.ok(!isChatPage(SPACES_HOME));
});

test("an address of the old Manager mode leads to its goal, a new workspace or the list", () => {
    assert.deepEqual(legacyTarget(`/manager/${GOAL}`), { goal: GOAL, settings: false });
    assert.deepEqual(legacyTarget(`/manager/${GOAL}/settings`), { goal: GOAL, settings: true });
    assert.equal(legacyTarget("/manager/new"), NEW_SPACE);
    assert.equal(legacyTarget("/manager"), SPACES_HOME);
    assert.equal(legacyTarget("/manager/approvals"), FOR_YOU);
    assert.equal(legacyTarget("/manager/now/"), FOR_YOU);
    assert.equal(legacyTarget(`/manager/${GOAL}/other`), SPACES_HOME);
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
    const sorted = byCreation([
        space({ id: "b", createdAt: at(5) }),
        space({ id: "a", createdAt: at(1) }),
    ]);
    assert.deepEqual(
        sorted.map((s) => s.id),
        ["a", "b"],
    );
});

test("goals at work keep their place, open first; finished ones go apart, the latest first", () => {
    const goals = [
        goal("paused", "paused", 1),
        goal("open-late", "open", 5),
        goal("open-early", "open", 2),
        goal("done", "done", 0, 9),
        goal("done-late", "done", 3, 12),
    ];
    assert.deepEqual(
        activeGoals(goals).map((g) => g.id),
        ["open-early", "open-late", "paused"],
    );
    assert.deepEqual(
        finishedGoals(goals).map((g) => g.id),
        ["done-late", "done"],
    );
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

test("what waits in a workspace is every pending card and open question, oldest first", () => {
    const items = waitingItems(
        [card("c1", 5, "pending", GOAL), card("c2", 1, "done"), card("c3", 1, "pending")],
        [question("q1", 2, null), question("q2", 0, "No")],
    );
    assert.deepEqual(
        items.map((i) => (i.kind === "card" ? i.card.id : i.question.id)),
        ["c3", "q1", "c1"],
    );
});

test("the routes of a message keep the order of its requests; only a filed task moves", () => {
    const routes = [
        route({ id: "b", message: "m1", part: 1 }),
        route({ id: "c", message: "m2", part: 0 }),
        route({ id: "a", message: "m1", part: 0 }),
    ];
    const by = routesByMessage(routes);
    assert.deepEqual(
        by.get("m1")?.map((r) => r.id),
        ["a", "b"],
    );
    assert.deepEqual(
        by.get("m2")?.map((r) => r.id),
        ["c"],
    );
    const filed = [{ task: "t1" }];
    assert.ok(movable(route({ kind: "task", task: "t1" }), filed));
    assert.ok(movable(route({ kind: "goal", task: "t1" }), filed));
    assert.ok(!movable(route({ kind: "task", task: "t2" }), filed));
    assert.ok(!movable(route({ kind: "task", task: null }), filed));
    assert.ok(!movable(route({ kind: "answer", task: "t1" }), filed));
    assert.ok(!movable(route({ kind: "asked", task: "t1" }), filed));
});

test("what changed since the last visit: new goals, states and finished tasks, latest first", () => {
    const detail = {
        goals: [
            goal("before", "open", 0),
            goal("new", "open", 20),
            goal("paused", "paused", 1, 15),
            goal("paused-before", "paused", 1, 5),
        ],
        tasks: [
            task("ran", 30, "running"),
            task("finished", 25, "done"),
            task("failed", 12, "failed"),
            task("finished-before", 5, "done"),
        ],
    };
    assert.deepEqual(changesSince(detail, null), []);
    const changes = changesSince(detail, at(10));
    assert.deepEqual(
        changes.map((c) => `${c.kind}:${c.kind === "task" ? c.task.task : c.goal.id}`),
        ["task:finished", "goal:new", "state:paused", "task:failed"],
    );
    assert.equal(changesSince(detail, at(10), 2).length, 2);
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

test("the For you, routines and phone addresses, and the tab of the phone's bar they belong to", () => {
    assert.ok(isSpacesPath(FOR_YOU));
    assert.equal(spaceIdOf(FOR_YOU), null);
    assert.ok(!isChatPage(FOR_YOU));
    assert.equal(routinesPath(SPACE), `/spaces/${SPACE}/routines`);
    assert.equal(spaceIdOf(routinesPath(SPACE)), SPACE);
    assert.ok(!isChatPage(routinesPath(SPACE)));
    assert.equal(spaceChatPath(SPACE), `/spaces/${SPACE}?chat=1`);
    assert.equal(phoneTab(FOR_YOU), "forYou");
    assert.equal(phoneTab(routinesPath(SPACE)), "routines");
    assert.equal(phoneTab(`/spaces/${SPACE}`), "spaces");
    assert.equal(phoneTab(goalPath(SPACE, GOAL)), "spaces");
    assert.equal(phoneTab(SPACES_HOME), "spaces");
    assert.equal(phoneTab(`/spaces/routines/routines`), "spaces");
    assert.equal(waitingHref(SPACE, null), `/spaces/${SPACE}?chat=1`);
    assert.equal(waitingHref(SPACE, null, "question-q1"), `/spaces/${SPACE}?chat=1#question-q1`);
    assert.equal(waitingHref(SPACE, GOAL, "card-c1"), `${goalPath(SPACE, GOAL)}#card-c1`);
    assert.equal(jobPath({ id: "t1" }), "/tasks/t1");
});

test("a goal card asking to pause names its own kind", () => {
    assert.equal(
        cardKindKey({ kind: "goal", state: "paused", target: `goal:${GOAL}` }),
        "goal.paused",
    );
});

test("a new workspace is named by its repository, the owner most share, or the first one", () => {
    const p = (id: string, github: string | null = null) => ({ id, github });
    assert.deepEqual(spaceNameFor([]), { name: "", why: null });
    assert.deepEqual(spaceNameFor([p("shop", "acme/shop")]), { name: "shop", why: "repository" });
    assert.deepEqual(spaceNameFor([p("shop", "acme/shop"), p("api", "acme/api")]), {
        name: "acme",
        why: "owner",
    });
    assert.deepEqual(
        spaceNameFor([p("shop", "acme/shop"), p("api", "acme/api"), p("blog", "me/blog")]),
        { name: "acme", why: "ownerOfMost" },
    );
    assert.deepEqual(spaceNameFor([p("shop", "acme/shop"), p("blog", "me/blog"), p("local")]), {
        name: "shop",
        why: "first",
    });
});

test("a first goal's title is short: the first sentence of what the person wrote, cut at a word", () => {
    assert.equal(
        goalTitleFrom("  Ship the checkout.\nWith tests and a review."),
        "Ship the checkout",
    );
    assert.equal(goalTitleFrom("Fix it!!"), "Fix it");
    assert.equal(goalTitleFrom("..."), "...");
    assert.equal(goalTitleFrom("…"), "…");
    // Typed in the panel, the title is the person's own words: no "it to" is taken out of it.
    assert.equal(
        goalTitleFrom("Dodaj to do panelu wykres sprzedaży"),
        "Dodaj to do panelu wykres sprzedaży",
    );
    assert.equal(
        goalTitleFrom(
            "Od tygodnia wypuszczenia portalu żaden użytkownik nie dodał ogłoszenia. Mimo " +
                "kampanii reklamowej ruch jest, ale nikt nie przechodzi przez formularz.",
        ),
        "Od tygodnia wypuszczenia portalu żaden użytkownik nie dodał ogłoszenia",
    );
    const long = goalTitleFrom(`Przebuduj ${"koszyk ".repeat(40)}`);
    assert.ok(long.length <= 70 && long.endsWith("…") && !long.includes(" …"), long);
    assert.ok(
        long
            .slice(0, -1)
            .split(" ")
            .every((w) => w === "Przebuduj" || w === "koszyk"),
        long,
    );
    assert.equal(
        goalTitleFrom("Add invoices in EUR, e.g. EUR and USD."),
        "Add invoices in EUR, e.g. EUR and USD",
    );
});

const routine = (
    id: string,
    name: string,
    goal: string | null,
    fields: Partial<RoutineView> = {},
): RoutineView =>
    ({
        id,
        name,
        goal,
        enabled: true,
        last: null,
        week: { runs: 0, failed: 0, costUsd: 0 },
        ...fields,
    }) as RoutineView;

const job = (status: string) =>
    ({
        kind: "task",
        id: "t",
        status,
        costUsd: null,
        error: null,
        createdAt: at(0),
        updatedAt: at(0),
    }) as RoutineView["last"];

test("routines go by the goals they serve, open goals first, those under none last", () => {
    const goals = [
        goal("done1", "done", 0, 9),
        goal("paused1", "paused", 1),
        goal("open1", "open", 2),
    ];
    const groups = groupRoutines(
        [
            routine("a", "Zeta", "open1"),
            routine("b", "Alpha", "open1"),
            routine("c", "Nightly", "paused1"),
            routine("d", "Old", "done1"),
            routine("e", "Loose", null),
            routine("f", "Gone", "deleted0000"),
        ],
        goals,
    );
    assert.deepEqual(
        groups.map((g) => [g.goal?.id ?? null, g.routines.map((r) => r.id)]),
        [
            ["open1", ["b", "a"]],
            ["paused1", ["c"]],
            ["done1", ["d"]],
            [null, ["f", "e"]],
        ],
    );
    assert.deepEqual(groupRoutines([], goals), []);
});

test("a routine is off, never ran, at work, or as its latest run ended; the week adds up", () => {
    assert.equal(routineState(routine("a", "A", null)), "never");
    assert.equal(routineState(routine("a", "A", null, { enabled: false })), "off");
    assert.equal(
        routineState(routine("a", "A", null, { enabled: false, last: job("running") })),
        "running",
    );
    assert.equal(routineState(routine("a", "A", null, { last: job("waiting") })), "running");
    assert.equal(routineState(routine("a", "A", null, { last: job("queued") })), "running");
    assert.equal(routineState(routine("a", "A", null, { last: job("failed") })), "failed");
    assert.equal(routineState(routine("a", "A", null, { last: job("done") })), "done");
    assert.deepEqual(
        routinesWeek([
            routine("a", "A", null, { week: { runs: 3, failed: 1, costUsd: 0.5 } }),
            routine("b", "B", null, { week: { runs: 2, failed: 0, costUsd: 0.25 } }),
        ]),
        { runs: 5, failed: 1, costUsd: 0.75 },
    );
});

test("For you counts the cards, questions and failing routines; an unread chat is no count", () => {
    assert.equal(forYouCount(undefined), 0);
    assert.equal(
        forYouCount({
            items: [{}, {}] as never,
            failing: [{}] as never,
        }),
        3,
    );
});

test("the sidebar keeps workspaces at work first, then the paused ones, by creation", () => {
    const ordered = orderSpaces([
        space({ id: "c", createdAt: at(3), state: "paused" }),
        space({ id: "b", createdAt: at(2) }),
        space({ id: "a", createdAt: at(1), state: "paused" }),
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
