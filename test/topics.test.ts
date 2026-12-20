import assert from "node:assert/strict";
import { test } from "node:test";
import { topicWords } from "../src/topics.ts";

test("topic words leave out filler and activity words and meet across endings", () => {
    assert.deepEqual([...topicWords("Fix the flaky checkout tests")], ["flak", "checkout"]);
    assert.deepEqual([...topicWords("strony")], [...topicWords("stronie")]);
    assert.deepEqual([...topicWords("wyszukiwania")], [...topicWords("wyszukiwaniu")]);
    assert.equal(topicWords("PR #482 at c07881ab8 and the 2.15 release").has("482"), false);
});
