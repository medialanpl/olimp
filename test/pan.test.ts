import assert from "node:assert/strict";
import { test } from "node:test";
import { startsPan } from "../web/src/lib/pan.ts";

type Fake = { inside: boolean; matches: boolean; closest(selector: string): unknown };
const el = (inside: boolean, matches = false): Fake => ({
    inside,
    matches,
    closest: () => (matches ? {} : null),
});
const canvas = { contains: (node: Fake) => node.inside };

test("a pointer down on the canvas surface starts a pan", () => {
    assert.equal(startsPan(canvas, el(true)), true);
});

test("controls and side panels on the canvas keep the pointer", () => {
    assert.equal(startsPan(canvas, el(true, true)), false);
});

test("an event bubbling from a portal, such as a select option, never starts a pan", () => {
    assert.equal(startsPan(canvas, el(false)), false);
});
