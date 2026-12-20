import assert from "node:assert/strict";
import { test } from "node:test";
import {
    clearGoalMatch,
    GOAL_TITLE_SHORT,
    goalTitle,
    planOne,
    planSay,
    type SayGoal,
    saySegments,
    sayTitle,
    steersGoal,
    topicWords,
} from "../src/say.ts";

// The workspace "Delivery" of Cezar's journeys, with its open goals.
const GOALS: SayGoal[] = [
    { id: "checkout", title: "Ship the checkout redesign", purpose: "", tasks: ["Cart badge"] },
    { id: "flaky", title: "Fix the flaky checkout test", purpose: "" },
    { id: "search", title: "Make search faster", purpose: "Facets and ranking" },
    { id: "offline", title: "Design offline mode", purpose: "" },
    { id: "deps", title: "Keep dependencies current", purpose: "" },
    { id: "main", title: "Keep main green", purpose: "Nightly test runs" },
];

const kind = (text: string, goals = GOALS) => planOne(goals, text);

test("topic words leave out filler and activity words and meet across endings", () => {
    assert.deepEqual([...topicWords("Fix the flaky checkout tests")], ["flak", "checkout"]);
    assert.deepEqual([...topicWords("strony")], [...topicWords("stronie")]);
    assert.deepEqual([...topicWords("wyszukiwania")], [...topicWords("wyszukiwaniu")]);
    assert.equal(topicWords("PR #482 at c07881ab8 and the 2.15 release").has("482"), false);
});

test("a goal matches only when the text says its title or every topic word of it", () => {
    assert.ok(clearGoalMatch("Ship the checkout redesign this week", "Ship the checkout redesign"));
    assert.ok(clearGoalMatch("ship checkout redesign", "Ship the checkout redesign"));
    // A word or two in common is no match.
    assert.ok(
        !clearGoalMatch("the checkout redesign needs a coupon field", "Ship the checkout redesign"),
    );
    assert.ok(!clearGoalMatch("the coupon field on checkout", "Ship the checkout redesign"));
    assert.ok(!clearGoalMatch("search", "Make search faster"));
});

test("a request a goal clearly owns starts a task in it", () => {
    const said = "Ship the checkout redesign: the coupon field rejects lowercase codes";
    assert.deepEqual(kind(said), { kind: "add", goal: "checkout", title: said, body: said });
    assert.equal(kind("Zaktualizuj zależności w demo: keep dependencies current").kind, "add");
});

test("a note for work a goal does goes into that goal's chat", () => {
    assert.deepEqual(kind("For search, try caching the facet counts too"), {
        kind: "pass",
        goal: "search",
    });
    const pl: SayGoal[] = [{ id: "w", title: "Szybsze wyszukiwanie", purpose: "" }];
    assert.deepEqual(planOne(pl, "W wyszukiwaniu spróbuj też cache liczników"), {
        kind: "pass",
        goal: "w",
    });
});

test("small work no goal owns is a quick task, bigger work a new goal named after it", () => {
    assert.deepEqual(kind("Bump vite in storefront"), {
        kind: "task",
        title: "Bump vite in storefront",
        body: "Bump vite in storefront",
    });
    assert.equal(kind("Napraw literówkę w stopce strony").kind, "task");
    assert.deepEqual(kind("We should support invoices in several currencies for business buyers"), {
        kind: "goal",
        title: "Support invoices in several currencies for business buyers",
    });
    assert.equal(
        kind("Musimy wprowadzić faktury w kilku walutach dla klientów firmowych").kind,
        "goal",
    );
});

test("only a bigger request sharing a topic word with a goal's title asks", () => {
    assert.deepEqual(kind("We should make the product pages feel faster with search on phones"), {
        kind: "ask",
        title: "Make the product pages feel faster with search on phones",
        body: "We should make the product pages feel faster with search on phones",
        goal: "search",
    });
    // A small one stays a quick task even when it shares the word.
    assert.equal(kind("Fix the search box placeholder").kind, "task");
});

test("questions, rules, chatter and what concerns a goal as a whole stay with the agent", () => {
    for (const text of [
        "What's going on with checkout?",
        "Where is the dependency work",
        "Always run the tests before you propose a merge",
        "Check on main every morning",
        "Thanks!",
        "Tak, zrób to",
        "Co z checkoutem?",
        "Move the cart tasks to the checkout goal",
        "Drop the offline thing, the mobile team postponed it",
        "The checkout redesign shipped yesterday, we're done with it",
        "Wstrzymaj offline, wrócimy do tego w styczniu",
        "And this",
        "Go",
    ])
        assert.equal(kind(text).kind, "talk", text);
    assert.deepEqual(kind("Drop the offline thing, the mobile team postponed it"), {
        kind: "talk",
        goal: "offline",
    });
});

test("a goal's bare name and a sentence about errors start nothing by themselves", () => {
    assert.deepEqual(kind("Keep main green"), { kind: "talk", goal: "main" });
    assert.deepEqual(planOne([{ id: "s", title: "Search", purpose: "" }], "Search"), {
        kind: "talk",
        goal: "s",
    });
    assert.equal(
        kind("Exception messages in the parser should include the file name").kind,
        "goal",
    );
    assert.equal(kind("TypeError: cannot read properties of undefined in cart.ts").kind, "task");
});

test("a word that steers a goal never starts a task in it: the agent of the workspace hears it", () => {
    const goals: SayGoal[] = [
        { id: "redesign", title: "Checkout redesign", purpose: "" },
        { id: "ship", title: "Ship the checkout redesign", purpose: "" },
        { id: "koszyk", title: "Przebudowa koszyka", purpose: "" },
    ];
    const cases: [string, string][] = [
        ["Close the checkout redesign", "redesign"],
        ["Finish the checkout redesign", "redesign"],
        ["Stop the checkout redesign", "redesign"],
        ["Archive the checkout redesign", "redesign"],
        ["Delete the checkout redesign", "redesign"],
        ["Remove the checkout redesign goal", "redesign"],
        ["Resume the checkout redesign", "redesign"],
        ["Reopen the checkout redesign", "redesign"],
        ["Please close the checkout redesign goal", "redesign"],
        ["Closing checkout redesign", "redesign"],
        ["Close Ship the checkout redesign", "ship"],
        ["Zakończ przebudowę koszyka", "koszyk"],
        ["Zakończmy przebudowę koszyka", "koszyk"],
        ["Zatrzymaj przebudowę koszyka", "koszyk"],
        ["Wznów przebudowę koszyka", "koszyk"],
        ["Usuń cel przebudowa koszyka", "koszyk"],
        ["Zamknij przebudowę koszyka", "koszyk"],
        ["Zarchiwizuj przebudowę koszyka", "koszyk"],
        ["Open the checkout redesign again", "redesign"],
    ];
    for (const [text, goal] of cases) {
        assert.deepEqual(planOne(goals, text), { kind: "talk", goal }, text);
        // The goal the words name, not the first one listed whose title holds them.
        assert.deepEqual(planOne([...goals].reverse(), text), { kind: "talk", goal }, text);
    }
    // A steering verb leading a longer request is the agent's too.
    assert.equal(planOne(goals, "Let's stop the checkout redesign for now").kind, "talk");
    assert.equal(planOne(goals, "Zatrzymajmy przebudowę koszyka do stycznia").kind, "talk");
    // Without the whole name of a goal no goal is steered.
    assert.equal(steersGoal("Please stop it now", "Checkout redesign"), false);
    assert.equal(steersGoal("Close the checkout", "Checkout redesign"), false);
    // Work in the goal beside such a verb stays work.
    for (const work of [
        "Remove the old banner from the checkout redesign",
        "Checkout redesign: make the payment modal close on Escape",
        "Checkout redesign: the spinner never stops after a reload",
    ]) {
        assert.equal(steersGoal(work, "Checkout redesign"), false, work);
        assert.deepEqual(
            planOne(goals, work),
            { kind: "add", goal: "redesign", title: sayTitle(work), body: work },
            work,
        );
    }
});

test("a pasted failure goes to the goal working on it, else to a quick task", () => {
    const log = "FAIL tests/cart.spec.ts › cart badge shows 0 after reload\n  at cart.ts:12";
    const owned = kind(log, [{ id: "cart", title: "Cart badge reload bugs", purpose: "" }]);
    assert.equal(owned.kind, "add");
    assert.equal(owned.kind === "add" && owned.goal, "cart");
    const loose = kind(log, []);
    assert.equal(loose.kind, "task");
    assert.match(loose.kind === "task" ? loose.title : "", /^Investigate: cart badge/);
    assert.match(loose.kind === "task" ? loose.body : "", /cart\.spec\.ts/);
});

test("a message of several requests is split, each routed on its own", () => {
    assert.deepEqual(
        saySegments(
            "Bump vite in storefront, and the release notes for 2.15 need the new payment SDK.",
        ),
        ["Bump vite in storefront", "The release notes for 2.15 need the new payment SDK."],
    );
    assert.deepEqual(saySegments("Podbij vite w sklepie i napraw literówkę w stopce. Dzięki!"), [
        "Podbij vite w sklepie",
        "Napraw literówkę w stopce. Dzięki!",
    ]);
    const parts = planSay(
        GOALS,
        "Bump vite in storefront. What is blocking the checkout redesign?",
    );
    assert.deepEqual(
        parts.map((p) => p.plan.kind),
        ["task", "talk"],
    );
    // "and the" without a comma, and a stop before a small letter, keep one request.
    assert.equal(saySegments("Update the header and the footer colors in storefront").length, 1);
    assert.equal(saySegments("Rename e.g. the helper in utils").length, 1);
    // "Give it to…" stays with its sentence; lines stay one request.
    assert.equal(
        saySegments("The pay button sits under the footer. Give it to checkout.").length,
        1,
    );
    assert.equal(saySegments("Fix the footer.\nAnd the header.").length, 1);
    // One message never starts two goals: it stays whole.
    const two = planSay(
        [],
        "We need invoices in several currencies for business buyers. " +
            "We also need a loyalty program with points for returning customers.",
    );
    assert.equal(two.length, 1);
});

test("a title is the request without its politeness and handoff", () => {
    assert.equal(sayTitle("please fix the footer. "), "Fix the footer");
    assert.equal(
        sayTitle("The pay button sits under the footer, give it to checkout"),
        "The pay button sits under the footer",
    );
    assert.equal(sayTitle("Proszę dodaj eksport do CSV"), "Dodaj eksport do CSV");
    assert.equal(sayTitle("Chcę, żeby faktury miały kod QR"), "Faktury miały kod QR");
    assert.equal(sayTitle("x".repeat(300)).length, 100);
});

test("a new goal gets a short name, as Cezar's: the first sentence, cut at a word", () => {
    const said =
        "Od tygodnia wypuszczenia portalu żaden użytkownik nie dodał ogłoszenia. Mimo kampanii " +
        "reklamowej na Facebooku i Google Ads ruch jest, ale nikt nie przechodzi przez formularz.";
    assert.equal(
        goalTitle(said),
        "Od tygodnia wypuszczenia portalu żaden użytkownik nie dodał ogłoszenia",
    );
    assert.equal(
        goalTitle("please support invoices in several currencies."),
        "Support invoices in several currencies",
    );
    // An abbreviation is no end of a sentence.
    assert.equal(
        goalTitle("Add invoices in EUR, e.g. EUR and USD. Then a report."),
        "Add invoices in EUR, e.g. EUR and USD",
    );
    assert.equal(
        goalTitle("Zrób migrację, np. Allegro i OLX. Potem raport."),
        "Zrób migrację, np. Allegro i OLX",
    );
    const long = goalTitle(`Przebuduj koszyk ${"razem z kuponami rabatowymi ".repeat(8)}`);
    assert.ok(long.length <= GOAL_TITLE_SHORT && long.endsWith("…"), long);
    assert.ok(
        !/\s…$/.test(long) &&
            "Przebuduj koszyk razem z kuponami rabatowymi".startsWith(long.slice(0, 20)),
    );
    for (const word of long.slice(0, -1).split(" "))
        assert.ok(
            ["Przebuduj", "koszyk", "razem", "z", "kuponami", "rabatowymi"].includes(word),
            long,
        );
    // A new goal from Say something is named so, its whole request in purpose and chat.
    const plan = planSay([], said);
    assert.equal(plan[0]?.plan.kind, "goal");
    assert.equal((plan[0]?.plan as { title: string } | undefined)?.title, goalTitle(said));
});
