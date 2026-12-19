import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelOption } from "../src/models.ts";
import { choiceBody, levelsOf, modelGroups, withModel } from "../web/src/lib/model-choice.ts";

const models: ModelOption[] = [
    { agent: "claude", value: "", label: "Default", description: "", efforts: ["low", "high"] },
    { agent: "claude", value: "opus", label: "Opus", description: "", efforts: ["low", "max"] },
    { agent: "claude", value: "haiku", label: "Haiku", description: "", efforts: [] },
    { agent: "codex", value: "gpt-5.5", label: "GPT-5.5", description: "", efforts: ["medium"] },
    { agent: "cursor", value: "composer", label: "Composer", description: "", efforts: ["x"] },
];

test("another agent or model goes back to the default level; the same one keeps it", () => {
    const picked = { agent: "claude" as const, model: "opus", effort: "max" };
    assert.equal(withModel(picked, "claude", "opus"), picked);
    assert.deepEqual(withModel(picked, "claude", "haiku"), {
        agent: "claude",
        model: "haiku",
        effort: null,
    });
    assert.deepEqual(withModel(picked, "claude", null), {
        agent: "claude",
        model: null,
        effort: null,
    });
    assert.deepEqual(withModel(picked, "codex", "opus"), {
        agent: "codex",
        model: "opus",
        effort: null,
    });
});

test("a model's levels come from the catalog, Auto's from the CLI's default; others take none", () => {
    assert.deepEqual(levelsOf(models, "claude", "opus"), ["low", "max"]);
    assert.deepEqual(levelsOf(models, "claude", null), ["low", "high"]);
    assert.deepEqual(levelsOf(models, "claude", "haiku"), []);
    assert.deepEqual(levelsOf(models, "claude", "typed-by-hand"), []);
    assert.deepEqual(levelsOf(models, "codex", null), []);
    // Only Claude and Codex take a level, whatever a catalog says.
    assert.deepEqual(levelsOf(models, "cursor", "composer"), []);
    assert.deepEqual(levelsOf(undefined, "claude", "opus"), []);
});

test("the list groups models by agent, the project's agent first, without Auto entries", () => {
    const groups = modelGroups(models, ["claude", "codex", "cursor"], "codex");
    assert.deepEqual(
        groups.map((g) => [g.agent, g.models.map((m) => m.value)]),
        [
            ["codex", ["gpt-5.5"]],
            ["claude", ["opus", "haiku"]],
            ["cursor", ["composer"]],
        ],
    );
    // A continuation lists only its own agent.
    assert.deepEqual(
        modelGroups(models, ["claude"], "codex").map((g) => g.agent),
        ["claude"],
    );
});

test("a choice sends only what differs from the defaults", () => {
    assert.deepEqual(choiceBody({ agent: "claude", model: null, effort: null }), {});
    assert.deepEqual(choiceBody({ agent: "claude", model: "opus", effort: "max" }), {
        model: "opus",
        effort: "max",
    });
});
