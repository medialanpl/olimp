import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberColumns } from "../web/src/lib/columns.ts";

test("only the columns the person switched are remembered", () => {
    const defaults = { search: false, project: false, branch: false };
    assert.deepEqual(rememberColumns({}, defaults, { ...defaults, branch: true }), {
        branch: true,
    });
    assert.deepEqual(rememberColumns({ branch: true }, { cost: false }, {}), {
        branch: true,
        cost: true,
    });
    assert.deepEqual(rememberColumns({ cost: true }, {}, { cost: false }), { cost: false });
});
