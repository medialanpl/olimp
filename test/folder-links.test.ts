import assert from "node:assert/strict";
import { test } from "node:test";
import { folderPathOf, folderUrl, withFolderFiles } from "../web/src/lib/folder-links.ts";

const BASE = "/api/workflow-runs/0123456789ab";
const at = (path: string) => `${BASE}/folder/${path}?v=7`;
const shown = (markdown: string) => withFolderFiles(markdown, BASE, "7");

test("an image an answer names in its job's folder is read through the API", () => {
    assert.equal(
        shown("![Board A](.demo/boards/a.png)"),
        `![Board A](${at(".demo/boards/a.png")})`,
    );
    assert.equal(
        shown("Pick one:\n\n![A](./a.webp) ![B](shots/b.JPG 'second')\n\nA or B?"),
        `Pick one:\n\n![A](${at("a.webp")}) ![B](${at("shots/b.JPG")})\n\nA or B?`,
    );
    assert.equal(
        shown("![](<my shots/home page.png>)"),
        `![](${at("my%20shots/home%20page.png")})`,
    );
    assert.equal(shown("![](my%20shots/a.png)"), `![](${at("my%20shots/a.png")})`);
    assert.equal(shown("![](a%23b.png)"), `![](${at("a%23b.png")})`);
    assert.equal(shown("![](100%.png)"), `![](${at("100%25.png")})`);
    assert.equal(shown("![](.zrzuty/logo.svg)"), `![](${at(".zrzuty/logo.svg")})`);
    assert.equal(
        shown("`![a](a.png)` shows ![a](a.png)"),
        `\`![a](a.png)\` shows ![a](${at("a.png")})`,
    );
    // Nothing in the address may end the Markdown image early.
    assert.equal(shown("![](<a (1).png>)"), `![](${at("a%20%281%29.png")})`);
});

test("a link to a file of the folder points at the API, without a version", () => {
    assert.equal(
        shown("See [the report](raport.md)."),
        `See [the report](${BASE}/folder/raport.md).`,
    );
    assert.equal(
        shown('[Demo](<.demo/index.html> "open") and [PDF](./docs/spec.pdf)'),
        `[Demo](${BASE}/folder/.demo/index.html) and [PDF](${BASE}/folder/docs/spec.pdf)`,
    );
    assert.equal(shown("[![x](a.png)](raport.md)"), "[![x](a.png)](raport.md)");
});

test("anything that is not a file inside the folder stays as it was written", () => {
    for (const markdown of [
        "![x](https://example.com/a.png)",
        "![x](//example.com/a.png)",
        "![x](/api/tasks/0123456789ab/attachments/a.png)",
        "![x](data:image/png;base64,AAAA)",
        "![x](../other-run/a.png)",
        "![x](shots/../../a.png)",
        "![x](shots//a.png)",
        "![x](C:\\shots\\a.png)",
        "![x](notes.md)",
        "![x](shots/%2E%2E/%2E%2E/a.png)",
        "Write `![x](shots/a.png)` in your answer.",
        "```md\n![x](shots/a.png)\n[r](r.md)\n```",
        "~~~\n![x](shots/a.png)\n",
        "[a link](https://example.com/a.md)",
        "[mail](mailto:ann@example.com)",
        "[top](#top)",
        "[up](../a.md)",
        "[folder](docs/)",
        "\\[not a link](a.md)",
        "no image here",
    ])
        assert.equal(shown(markdown), markdown);
});

test("a path is read from the folder of the file that names it, never above the folder", () => {
    const inDocs = (markdown: string) => withFolderFiles(markdown, BASE, "7", "docs/guide/");
    assert.equal(inDocs("![a](shots/a.png)"), `![a](${at("docs/guide/shots/a.png")})`);
    assert.equal(inDocs("[up](../raport.md)"), `[up](${BASE}/folder/docs/raport.md)`);
    assert.equal(inDocs("![a](../../a.png)"), `![a](${at("a.png")})`);
    assert.equal(inDocs("![a](../../../a.png)"), "![a](../../../a.png)");
    assert.equal(shown("![a](shots/./b/../a.png)"), `![a](${at("shots/a.png")})`);
});

test("the version reaches an image's address, so a file written again is read again", () => {
    assert.match(
        withFolderFiles("![a](a.png)", BASE, "2026-12-07T13:00:00.000Z"),
        /\?v=2026-12-07T13%3A00/,
    );
});

test("a folder address gives back its path, and nothing else does", () => {
    const url = folderUrl(BASE, "my shots/a (1).png", "3");
    assert.equal(folderPathOf(BASE, url), "my shots/a (1).png");
    assert.equal(folderPathOf(BASE, `${BASE}/folder/raport.md`), "raport.md");
    assert.equal(folderPathOf(BASE, "/api/tasks/0123456789ab/folder/a.md"), null);
    assert.equal(folderPathOf(BASE, "https://example.com"), null);
    assert.equal(folderPathOf(BASE, `${BASE}/folder/%E0%A4%A`), null);
});
