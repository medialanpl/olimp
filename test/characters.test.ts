import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHARACTERS, characterOf, DEFAULT_CHARACTER } from "../web/src/lib/characters.ts";

const root = join(import.meta.dirname, "..");

// Lossy WebP ("VP8 " chunk): the frame's 14-bit width and height follow its start code.
function webpSize(file: Buffer): { width: number; height: number } {
    assert.equal(file.toString("ascii", 0, 4), "RIFF");
    assert.equal(file.toString("ascii", 8, 16), "WEBPVP8 ");
    assert.deepEqual([...file.subarray(23, 26)], [0x9d, 0x01, 0x2a]);
    return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
}

test("every character is a small 256×256 WebP in docs/brand/characters", () => {
    assert.equal(new Set(CHARACTERS.map((c) => c.id)).size, CHARACTERS.length);
    for (const { id, src } of CHARACTERS) {
        const file = fileURLToPath(src);
        assert.equal(dirname(file), join(root, "docs", "brand", "characters"), id);
        assert.equal(basename(file), `${id}.webp`, id);
        const bytes = readFileSync(file);
        assert.deepEqual(webpSize(bytes), { width: 256, height: 256 }, id);
        assert.ok(bytes.length < 20 * 1024, `${id}: ${bytes.length} bytes`);
    }
});

test("the folder holds only the registered characters and the preview sheet", () => {
    const files = readdirSync(join(root, "docs", "brand", "characters")).sort();
    assert.deepEqual(files, [...CHARACTERS.map((c) => `${c.id}.webp`), "index.html"].sort());
});

test("every character has its name and role in every catalog", () => {
    for (const locale of ["en", "pl"]) {
        const file = join(root, "messages", `${locale}.json`);
        const { characters } = JSON.parse(readFileSync(file, "utf8")).web;
        assert.deepEqual(Object.keys(characters).sort(), CHARACTERS.map((c) => c.id).sort());
        for (const { id } of CHARACTERS) {
            assert.ok(characters[id].name, `${locale}: ${id}.name`);
            assert.ok(characters[id].role, `${locale}: ${id}.role`);
        }
    }
});

test("an unknown character falls back to the default", () => {
    assert.equal(DEFAULT_CHARACTER, "zeus");
    assert.equal(characterOf("athena").id, "athena");
    assert.equal(characterOf("nobody").id, DEFAULT_CHARACTER);
    assert.equal(characterOf(undefined).id, DEFAULT_CHARACTER);
});
