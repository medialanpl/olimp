import assert from "node:assert/strict";
import { test } from "node:test";
import {
    readDraft,
    saveDraft,
    startedDraft,
    switchedDraft,
} from "../web/src/lib/new-task-draft.ts";

const memory = () => {
    const items = new Map<string, string>();
    return {
        items,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
        removeItem: (key: string) => void items.delete(key),
    };
};

test("the new task's draft is kept per project, and an empty one is not kept at all", () => {
    const storage = memory();
    const draft = {
        text: "Fix the login",
        skill: "./tidy",
        choice: { agent: "codex" as const, model: "gpt-5.5", effort: null },
        variants: 2,
        worktree: false,
        integrations: ["sentry"],
    };
    saveDraft("site", draft, storage);
    assert.deepEqual(readDraft("site", storage), draft);
    assert.equal(readDraft("api", storage), null);
    assert.equal(readDraft(null, storage), null);
    saveDraft("site", { text: "  ", variants: 1, worktree: null, integrations: [] }, storage);
    assert.equal(storage.items.size, 0);
    // What another version left, or a broken entry, reads as no draft.
    storage.setItem("olimp.newTaskDraft:site", "{");
    assert.equal(readDraft("site", storage), null);
    storage.setItem("olimp.newTaskDraft:site", '{"text":3}');
    assert.equal(readDraft("site", storage), null);
});

test("a started task clears the text and skill and keeps the options; a project switch moves the text", () => {
    const draft = { text: "Fix", skill: null, variants: 3, integrations: ["sentry"] };
    assert.deepEqual(startedDraft(draft), {
        text: "",
        skill: undefined,
        variants: 3,
        integrations: ["sentry"],
    });
    assert.deepEqual(switchedDraft("Typed", null), { text: "Typed" });
    assert.deepEqual(switchedDraft("Typed", { text: "", variants: 2 }), {
        text: "Typed",
        variants: 2,
    });
    // The other project's unsent text stays its own.
    assert.deepEqual(switchedDraft("Typed", { text: "Its own" }), { text: "Its own" });
});
