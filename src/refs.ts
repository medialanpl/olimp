import type { JobRefs, Reference, RefKind } from "./db/database.ts";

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
    checkedAt: null,
    changedAt: null,
});

export const NO_REFS: JobRefs = { pr: null, issue: null };

// A reference read again without a change is still published once in this window, so a view's
// "checked" time stays near the truth.
export const REF_FRESH_MS = 10 * 60_000;

// Merged is final. A closed pull request or issue may be opened again and a number GitHub did not
// find may yet appear (or was mistyped), so those are read again only after `rarelyMs`.
export function settled(
    ref: Pick<Reference, "state" | "checkedAt">,
    now: number,
    rarelyMs: number,
) {
    if (ref.state === "merged") return true;
    if (!ref.state || ref.state === "open" || ref.state === "draft" || !ref.checkedAt) return false;
    return now - Date.parse(ref.checkedAt) < rarelyMs;
}
