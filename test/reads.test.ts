import assert from "node:assert/strict";
import { test } from "node:test";
import { unread as unreadRef } from "../src/refs.ts";
import { needsYou, refText, threadsOf, unreadOf } from "../web/src/lib/reads.ts";

test("a thread is one task: the first's id and title, the newest step's state, the whole cost, its PR", () => {
    const task = (
        id: string,
        thread: string | null,
        minute: number,
        status: string,
        costUsd: number | null,
        prUrl: string | null = null,
    ) => ({
        id,
        title: `title ${id}`,
        thread,
        retryOf: null,
        issue: null,
        automation: null,
        author: null,
        variantGroup: null,
        variant: null,
        archivedAt: null,
        createdAt: `2026-11-02T10:0${minute}:00Z`,
        costUsd,
        prUrl,
        refs: {
            pr: prUrl ? unreadRef("o/r", "pr", Number(prUrl.split("/").pop())) : null,
            issue: null,
        },
        status,
    });
    const threads = threadsOf([
        task("a2", "a", 5, "done", 0.25),
        task("a3", "a", 8, "failed", null),
        task("a", null, 0, "failed", 0.5, "https://github.com/o/r/pull/5"),
        task("b", null, 1, "running", null),
        task("c3", "c", 7, "queued", null),
        task("c2", "c", 6, "done", 1),
    ]);
    const view = threads.map((t) => [
        t.id,
        t.title,
        t.status,
        t.costUsd,
        t.last,
        t.createdAt,
        t.prUrl,
        t.refs.pr?.number ?? null,
    ]);
    assert.deepEqual(view, [
        [
            "a",
            "title a",
            "failed",
            0.75,
            "a3",
            "2026-11-02T10:00:00Z",
            "https://github.com/o/r/pull/5",
            5,
        ],
        ["b", "title b", "running", null, "b", "2026-11-02T10:01:00Z", null, null],
        ["c2", "title c2", "queued", 1, "c3", "2026-11-02T10:06:00Z", null, null],
    ]);
});

test("a thread with several pull requests shows the newest and lists the others once, oldest first", () => {
    const step = (id: string, minute: number, pr: number | null) => ({
        id,
        title: id,
        thread: id === "a" ? null : "a",
        retryOf: null,
        issue: null,
        automation: null,
        author: null,
        variantGroup: null,
        variant: null,
        archivedAt: null,
        createdAt: `2026-11-02T10:0${minute}:00Z`,
        costUsd: null,
        prUrl: pr ? `https://github.com/o/r/pull/${pr}` : null,
        refs: { pr: pr ? unreadRef("o/r", "pr", pr) : null, issue: null },
        status: "done",
    });
    const numbers = (steps: ReturnType<typeof step>[]) => {
        const [thread] = threadsOf(steps);
        return [thread?.refs.pr?.number ?? null, thread?.earlierPrs.map((pr) => pr.number)];
    };
    assert.deepEqual(numbers([step("a", 0, 5)]), [5, []]);
    // A step back on an earlier pull request: the one between is the other one.
    assert.deepEqual(numbers([step("a", 0, 5), step("a2", 1, 6), step("a3", 2, 5)]), [5, [6]]);
    // The newest step has none of its own (it failed): the thread's newest stays shown.
    assert.deepEqual(
        numbers([step("a", 0, 5), step("a2", 1, 6), step("a3", 2, 7), step("a4", 3, null)]),
        [7, [5, 6]],
    );
});

test("a finished job not read yet is unread, and nothing is before the reads load", () => {
    const unread = unreadOf({ tasks: ["seen"], runs: ["seen-run"] });
    assert.equal(unread({ id: "seen", status: "done" }), false);
    assert.equal(unread({ id: "seen-run", status: "failed" }), false);
    assert.equal(unread({ id: "new", status: "cancelled" }), true);
    assert.equal(unread({ id: "new", status: "running" }), false);
    assert.equal(unreadOf(undefined)({ id: "new", status: "done" }), false);
});

test("a job needs you when it is unread or waits for an answer", () => {
    assert.ok(needsYou({ status: "done", unread: true }));
    assert.ok(needsYou({ status: "waiting", unread: false }));
    assert.ok(!needsYou({ status: "done", unread: false }));
    assert.ok(!needsYou({ status: "running", unread: false }));
});

test("a search finds a job by its pull request's number or address, also one not on github.com", () => {
    const pr = unreadRef("o/r", "pr", 7);
    const issue = unreadRef("o/r", "issue", 3);
    const text = refText({
        prUrl: pr.url,
        refs: { pr, issue },
        earlierPrs: [unreadRef("o/r", "pr", 5)],
    });
    for (const word of ["#7", "#3", "#5", "https://github.com/o/r/pull/7", "o/r/issues/3"])
        assert.ok(text.includes(word), word);
    assert.ok(text.startsWith("#7"));
    // An address with no chip is still found.
    const other = "https://git.example.com/o/r/pulls/12";
    assert.equal(refText({ prUrl: other, refs: { pr: null, issue: null } }), other);
    assert.equal(refText({ prUrl: null, refs: { pr: null, issue: null } }), "");
});
