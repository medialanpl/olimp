import assert from "node:assert/strict";
import { test } from "node:test";
import { choiceLetter, parseChoice, pickedOption, splitChoices } from "../web/src/lib/choice.ts";

const block = (json: string, fence = "```") => `${fence}olimp-choice\n${json}\n${fence}`;
const HERO = JSON.stringify({
    question: "Which hero do we keep?",
    options: [
        { label: "Light", description: "Matches the logo.", recommended: true },
        { label: "Dark", description: "The photo stands out." },
        "Both",
    ],
});

test("a choice block at the end of an answer becomes cards after its text", () => {
    const parts = splitChoices(`Done: three variants in .zrzuty/.\n\n${block(HERO)}\n`);
    assert.deepEqual(parts, [
        { kind: "text", text: "Done: three variants in .zrzuty/.\n\n" },
        {
            kind: "choice",
            choice: {
                question: "Which hero do we keep?",
                options: [
                    { label: "Light", description: "Matches the logo.", recommended: true },
                    { label: "Dark", description: "The photo stands out." },
                    { label: "Both" },
                ],
            },
        },
    ]);
    // Tildes, a longer fence and text after the block too.
    const more = splitChoices(`${block(HERO, "~~~~")}\n\nAfter.`);
    assert.deepEqual(
        more.map((p) => p.kind),
        ["choice", "text"],
    );
});

test("a block that holds no valid choice stays in the text as code", () => {
    for (const json of [
        "{not json",
        "[]",
        JSON.stringify({ question: "?", options: ["Only one"] }),
        JSON.stringify({ question: "?", options: ["A", "A"] }),
        JSON.stringify({ question: "?", options: ["1", "2", "3", "4", "5", "6", "7"] }),
        JSON.stringify({ question: "?", options: [{ label: "" }, "B"] }),
        JSON.stringify({ question: "?", options: [{ name: "A" }, "B"] }),
        JSON.stringify({ question: 3, options: "A" }),
    ]) {
        const markdown = `Text\n\n${block(json)}`;
        assert.deepEqual(splitChoices(markdown), [{ kind: "text", text: markdown }], json);
    }
    // A block of another language, or the name only inside a line, is not a choice.
    for (const markdown of [`\`\`\`json\n${HERO}\n\`\`\``, "Write olimp-choice blocks."])
        assert.deepEqual(splitChoices(markdown), [{ kind: "text", text: markdown }]);
    assert.deepEqual(splitChoices(""), [{ kind: "text", text: "" }]);
});

test("at most one option is recommended, and descriptions stay one sentence long", () => {
    const choice = parseChoice(
        JSON.stringify({
            options: [
                { label: "A", recommended: true },
                { label: "B", recommended: true, description: "x".repeat(400) },
            ],
        }),
    );
    assert.equal(choice?.question, "");
    assert.deepEqual(
        choice?.options.map((o) => o.recommended ?? false),
        [true, false],
    );
    assert.equal(choice?.options[1]?.description?.length, 300);
});

test("the option an answer picked is found by its label or its letter", () => {
    const choice = parseChoice(HERO);
    assert.ok(choice);
    assert.equal(pickedOption(choice, "Dark"), 1);
    assert.equal(pickedOption(choice, " dark "), 1);
    assert.equal(pickedOption(choice, "C"), 2);
    assert.equal(pickedOption(choice, "b)"), 1);
    assert.equal(pickedOption(choice, "A bit more contrast, please"), -1);
    assert.equal(pickedOption(choice, "F"), -1);
    assert.equal(pickedOption(choice, ""), -1);
    assert.equal(pickedOption(choice, null), -1);
    assert.deepEqual([0, 1, 5].map(choiceLetter), ["A", "B", "F"]);
});
