import assert from "node:assert/strict";
import { test } from "node:test";
import { withRunImages } from "../web/src/lib/run-images.ts";

const RUN = "0123456789ab";
const at = (path: string) =>
    `/api/workflow-runs/${RUN}/image?${new URLSearchParams({ path, v: "7" })}`;
const shown = (markdown: string) => withRunImages(markdown, RUN, "7");

test("an image a question names in its run's folder is read through the API", () => {
    assert.equal(
        shown("![Board A](.demo/boards/a.png)"),
        `![Board A](${at(".demo/boards/a.png")})`,
    );
    assert.equal(
        shown("Pick one:\n\n![A](./a.webp) ![B](shots/b.JPG 'second')\n\nA or B?"),
        `Pick one:\n\n![A](${at("a.webp")}) ![B](${at("shots/b.JPG")})\n\nA or B?`,
    );
    assert.equal(shown("![](<my shots/home page.png>)"), `![](${at("my shots/home page.png")})`);
    assert.equal(shown("![](my%20shots/a.png)"), `![](${at("my shots/a.png")})`);
    assert.equal(shown("![](a%23b.png)"), `![](${at("a#b.png")})`);
    assert.equal(shown("![](100%.png)"), `![](${at("100%.png")})`);
    assert.equal(
        shown("`![a](a.png)` shows ![a](a.png)"),
        `\`![a](a.png)\` shows ![a](${at("a.png")})`,
    );
    // Nothing in the address may end the Markdown image early.
    assert.equal(
        shown("![](<a (1).png>)"),
        "![](/api/workflow-runs/0123456789ab/image?path=a+%281%29.png&v=7)",
    );
});

test("anything that is not a raster image inside the folder stays as it was written", () => {
    for (const markdown of [
        "![x](https://example.com/a.png)",
        "![x](//example.com/a.png)",
        "![x](/api/tasks/0123456789ab/attachments/a.png)",
        "![x](data:image/png;base64,AAAA)",
        "![x](../other-run/a.png)",
        "![x](shots/../../a.png)",
        "![x](shots//a.png)",
        "![x](C:\\shots\\a.png)",
        "![x](shots/a.svg)",
        "![x](notes.md)",
        "![x](shots%2F..%2Fa.png)",
        "[![x](shots/a.png)](https://example.com)",
        "Write `![x](shots/a.png)` in your answer.",
        "```md\n![x](shots/a.png)\n```",
        "~~~\n![x](shots/a.png)\n",
        "[a link](shots/a.png)",
        "no image here",
    ])
        assert.equal(shown(markdown), markdown);
});

test("the version reaches the address, so a file written again is not read from the cache", () => {
    assert.match(withRunImages("![a](a.png)", RUN, "2026-12-07T13:00:00.000Z"), /&v=2026-12-07T/);
});
