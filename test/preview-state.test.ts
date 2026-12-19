import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { installCommand, projectCommands } from "../src/project-commands.ts";
import {
    OWNERS_MAX,
    PICKS_MAX,
    pickId,
    readPicks,
    rememberCommand,
    rememberedCommand,
    startCommand,
    writePicks,
} from "../web/src/lib/preview-state.ts";
import { DEFAULTS, recordable } from "../web/src/lib/shortcuts.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-preview-state-"));
after(() => rmSync(root, { recursive: true, force: true }));

function memory() {
    const data = new Map<string, string>();
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
    };
}

const pick = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    selector: `#${id}`,
    text: "",
    html: "",
    url: "http://localhost:3000/",
    page: "/",
    components: [],
    box: null,
    styles: {},
    note: "",
    ...extra,
});

test("unsent picks outlive a reload of the panel, checked again on the way back", () => {
    const storage = memory();
    writePicks(storage, "/api/tasks/a", [pick("a-1", { note: "Make it red" })]);
    assert.deepEqual(readPicks(storage, "/api/tasks/a"), [pick("a-1", { note: "Make it red" })]);
    assert.deepEqual(readPicks(storage, "/api/tasks/b"), []);

    // What the storage holds came from a page: cut and checked like a fresh report.
    storage.setItem(
        "olimp.previewPicks",
        JSON.stringify([
            [
                "/api/tasks/a",
                [
                    pick("x", { selector: "s".repeat(10_000), note: "n".repeat(10_000) }),
                    pick("x"),
                    { id: "y" },
                    pick("", {}),
                    "garbage",
                ],
            ],
        ]),
    );
    const back = readPicks(storage, "/api/tasks/a");
    assert.equal(back.length, 1);
    assert.equal(back[0]?.selector.length, 500);
    assert.equal(back[0]?.note.length, 2000);

    writePicks(
        storage,
        "/api/tasks/a",
        Array.from({ length: 50 }, (_, i) => pick(`p${i}`)),
    );
    assert.equal(readPicks(storage, "/api/tasks/a").length, PICKS_MAX);
    writePicks(storage, "/api/tasks/a", []);
    assert.equal(storage.getItem("olimp.previewPicks"), "[]");
    for (let i = 0; i <= OWNERS_MAX; i++) writePicks(storage, `/api/tasks/${i}`, [pick("p")]);
    assert.deepEqual(readPicks(storage, "/api/tasks/0"), []);
    storage.setItem("olimp.previewPicks", "{broken");
    assert.deepEqual(readPicks(storage, "/api/tasks/1"), []);
});

test("a pick keeps the page's id only when it is new", () => {
    const taken = [{ id: "doc-1" }];
    assert.equal(pickId("doc-2", taken, "p9"), "doc-2");
    assert.equal(pickId("doc-1", taken, "p9"), "p9");
    assert.equal(pickId(42, taken, "p9"), "p9");
    assert.equal(pickId("x".repeat(100), taken, "p9").length, 40);
});

test("the empty Preview offers the command last used, then a start script or target", () => {
    const commands = [
        { command: "pnpm run build", source: "package.json" },
        { command: "make serve", source: "Makefile" },
        { command: "pnpm run preview", source: "package.json" },
    ];
    assert.equal(startCommand(commands, null), "make serve");
    assert.equal(startCommand(commands.slice(2), null), "pnpm run preview");
    assert.equal(startCommand(commands.slice(0, 1), null), "pnpm run build");
    assert.equal(startCommand([], null), null);
    const storage = memory();
    assert.equal(rememberedCommand(storage, "shop"), null);
    rememberCommand(storage, "shop", "docker compose up");
    assert.equal(rememberedCommand(storage, "shop"), "docker compose up");
    assert.equal(startCommand(commands, rememberedCommand(storage, "shop")), "docker compose up");
    assert.equal(rememberedCommand(storage, "other"), null);
});

test("Design Mode has a shortcut of its own that a text field does not swallow", () => {
    assert.equal(DEFAULTS.design, "Alt+KeyD");
    assert.ok(recordable(DEFAULTS.design));
});

test("a worktree offers only scripts a shell runs as named, and installs as locked", () => {
    const dir = join(root, "shop");
    mkdirSync(dir);
    const scripts: Record<string, string> = { dev: "vite", "dev; rm -rf ~": "x", "lint:fix": "b" };
    for (let i = 0; i < 60; i++) scripts[`s${i}`] = "x";
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts }));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    writeFileSync(join(dir, "GNUmakefile"), "up:\n\tdocker compose up\n");
    const found = projectCommands(dir, false);
    const names = found.commands.map((c) => c.command);
    assert.ok(names.includes("npm run dev"));
    assert.ok(names.includes("npm run lint:fix"));
    assert.ok(!names.some((c) => c.includes("rm -rf")));
    assert.equal(names.filter((c) => c.startsWith("npm")).length, 40);
    assert.ok(names.includes("make up"));
    assert.equal(found.install, "npm ci");
    // A manager's own state is not an install.
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", ".modules.yaml"), "");
    assert.equal(projectCommands(dir, false).install, "npm ci");
    mkdirSync(join(dir, "node_modules", "vite"));
    assert.equal(projectCommands(dir, false).install, null);

    const bare = join(root, "bare");
    mkdirSync(bare);
    assert.equal(installCommand(bare, "pnpm"), "pnpm install");
    writeFileSync(join(bare, "pnpm-lock.yaml"), "");
    assert.equal(installCommand(bare, "pnpm"), "pnpm install --frozen-lockfile");
});
