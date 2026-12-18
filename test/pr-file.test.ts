import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePrFile } from "../src/pull-requests.ts";

test("the pull request's file gives the title from its first line and the description from the rest", () => {
    assert.deepEqual(parsePrFile("\n# feat(runner): title\n\nBody\n\n## Tests\n- ok\n"), {
        title: "feat(runner): title",
        body: "Body\n\n## Tests\n- ok",
    });
    assert.deepEqual(parsePrFile("Tytuł: Poprawka\r\nOpis\r\n"), {
        title: "Poprawka",
        body: "Opis",
    });
    assert.deepEqual(parsePrFile("title:  Fix C#\n"), { title: "Fix C#", body: "" });
    // A second-level heading is no title: the whole file is the description.
    assert.deepEqual(parsePrFile("## Summary\nText\n"), { title: null, body: "## Summary\nText" });
    assert.equal(parsePrFile(" \n\n"), null);
    const long = parsePrFile(`# ${"t".repeat(300)}\n${"b".repeat(70_000)}`);
    assert.equal(long?.title?.length, 256);
    assert.ok((long?.body.length ?? 0) < 65_536);
});
