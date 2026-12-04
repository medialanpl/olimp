import assert from "node:assert/strict";
import { test } from "node:test";
import { type Definition, ownWords } from "../src/workflow-graph.ts";

const def = {
    nodes: [
        { id: "draft", type: "agent", prompt: "Write it" },
        { id: "tests", type: "check", command: "pnpm test" },
        { id: "approval", type: "gate.human", message: "" },
    ],
    edges: [],
} as unknown as Definition;
const outputs = {
    draft: { summary: "Dear client,\n\nhere is the offer.", verdict: "ready" },
    tests: { output: "ok 1", exitCode: 0 },
};

test("a gate that only repeats an agent's answer asks nothing more", () => {
    assert.equal(ownWords(def, outputs, "Dear client,\n\nhere is the offer."), "");
});

test("a gate keeps its own words and values the thread does not show", () => {
    assert.equal(
        ownWords(def, outputs, "Verdict: ready.\n\nDear client,\n\nhere is the offer.\n\nSend it?"),
        "Verdict: ready.\n\n\n\nSend it?",
    );
    assert.equal(ownWords(def, outputs, "Tests said: ok 1. Merge?"), "Tests said: ok 1. Merge?");
});
