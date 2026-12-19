import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHARACTERS, characterOf, DEFAULT_CHARACTER } from "../web/src/lib/characters.ts";

const root = join(import.meta.dirname, "..");

test("every character is a self-contained 96×96 SVG in docs/brand/characters", () => {
    assert.equal(new Set(CHARACTERS.map((c) => c.id)).size, CHARACTERS.length);
    for (const { id, src } of CHARACTERS) {
        const file = fileURLToPath(src);
        assert.equal(dirname(file), join(root, "docs", "brand", "characters"), id);
        assert.equal(basename(file), `${id}.svg`, id);
        const svg = readFileSync(file, "utf8");
        assert.match(
            svg,
            /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 96 96">/,
            id,
        );
        assert.doesNotMatch(svg, /<(image|use|foreignObject|script|style|text)\b/, id);
        assert.doesNotMatch(svg, /href=/, id);
        for (const [, ref] of svg.matchAll(/url\(([^)]*)\)/g))
            assert.match(ref, /^#[\w-]+$/, `${id}: ${ref}`);
    }
});

test("the folder holds only the registered characters and the preview sheet", () => {
    const files = readdirSync(join(root, "docs", "brand", "characters")).sort();
    assert.deepEqual(files, [...CHARACTERS.map((c) => `${c.id}.svg`), "index.html"].sort());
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
