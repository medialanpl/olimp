import type { JobRefs, Reference, RefKind } from "./db/database.ts";

// What a pull request asks of a person: to merge it, to fix its checks or its conflict, or
// nothing (a draft, changes requested, blocked, or no longer open).
export type RefAsk = "ready" | "failing" | "conflict" | "none";

// Null while the answer is in passing: GitHub still works the merge state out (`unknown`), the
// base moved on (`behind`, which another pull request merging causes) or checks run. Such a pass
// keeps what was asked before it.
export function askOf(
    ref: Pick<Reference, "kind" | "state" | "checks" | "review" | "merge">,
): RefAsk | null {
    if (ref.kind !== "pr" || ref.state !== "open") return "none";
    if (ref.merge === "conflicting") return "conflict";
    if (ref.checks === "failing") return "failing";
    if (ref.merge === "unknown" || ref.merge === "behind" || ref.checks === "pending") return null;
    return ref.merge === "clean" && ref.review !== "changes_requested" ? "ready" : "none";
}

// Where a pull request or an issue is stored: `owner/name#number` in lower case, since GitHub
// ignores the case of names and issues and pull requests share the numbers.
export const refKey = (github: string, number: number) => `${github.toLowerCase()}#${number}`;

export const refUrl = (github: string, kind: RefKind, number: number) =>
    `https://github.com/${github}/${kind === "pr" ? "pull" : "issues"}/${number}`;

// A pull request or an issue by its address on GitHub; null for any other address.
export function refOfUrl(
    url: string | null,
): { github: string; kind: RefKind; number: number } | null {
    const m = url ? /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/.exec(url) : null;
    if (!m) return null;
    return {
        github: m[1] as string,
        kind: m[2] === "pull" ? "pr" : "issue",
        number: Number(m[3]),
    };
}

// A reference OLIMP has not read yet.
export const unread = (github: string, kind: RefKind, number: number): Reference => ({
    github,
    kind,
    number,
    url: refUrl(github, kind, number),
    state: null,
    title: null,
    checks: null,
    review: null,
    merge: null,
    mergedAt: null,
    closedAt: null,
    checkedAt: null,
    changedAt: null,
});

export const NO_REFS: JobRefs = { pr: null, issue: null };

// A reference read again without a change is still published once in this window, so a view's
// "checked" time stays near the truth.
export const REF_FRESH_MS = 10 * 60_000;

// Merged is final once its time is known (a merge stored without it is read again for it). A
// closed pull request or issue may be opened again and a number GitHub did not find may yet appear
// (or was mistyped), so those are read again only after `rarelyMs`.
export function settled(
    ref: Pick<Reference, "state" | "checkedAt" | "mergedAt">,
    now: number,
    rarelyMs: number,
) {
    if (ref.state === "merged" && ref.mergedAt) return true;
    if (ref.state === "merged") return false;
    if (!ref.state || ref.state === "open" || ref.state === "draft" || !ref.checkedAt) return false;
    return now - Date.parse(ref.checkedAt) < rarelyMs;
}
