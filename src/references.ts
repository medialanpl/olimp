import type { Config } from "./config.ts";
import {
    issueStateOf,
    mergeOf,
    type PullState,
    pullRead,
    pullState,
    reviewOf,
    rollupOf,
    stateOf,
} from "./github.ts";
import { run } from "./proc.ts";
import { refUrl, settled } from "./refs.ts";
import type { Reference, RefRead, RefReview, Store } from "./store.ts";

// How often the open pull requests and issues of tasks and runs are read again, how often a
// closed one (it may be opened again) or a number GitHub did not find, and how far the pause
// grows while GitHub limits OLIMP or a repository cannot be read.
export const REFRESH_MS = 60_000;
export const CLOSED_REFRESH_MS = 10 * 60_000;
export const REFRESH_MAX_MS = 30 * 60_000;
// Aliases in one GraphQL query; a repository with more takes several.
const BATCH = 100;

// GitHub refused for its rate limit (HTTP 403 or 429): the next cycle waits longer.
export class RateLimited extends Error {}

// The repository itself could not be read: deleted, renamed away, or closed to OLIMP's gh login.
export class RepoUnavailable extends Error {}

// A team's fields need the read:org scope, which a token may lack, and GitHub would refuse the whole
// query: a team asked counts through `totalCount` only.
const WHO = "... on User { login } ... on Bot { login }";
const PR_GQL =
    "number title url state isDraft mergeable mergeStateStatus reviewDecision mergedAt closedAt " +
    "commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } " +
    "parents(first: 1) { totalCount nodes { committedDate } } } } } " +
    "reviews(last: 1, states: CHANGES_REQUESTED) { nodes { submittedAt author { login } } } " +
    `reviewRequests(first: 20) { totalCount nodes { requestedReviewer { ${WHO} } } } ` +
    "timelineItems(last: 20, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes { " +
    `... on ReviewRequestedEvent { createdAt requestedReviewer { ${WHO} } } } }`;
// Asked as an issue or a pull request: GitHub answers `issue` for a pull request's number as not
// found, and an issue reference that is really a pull request is left out, not called missing.
const ISSUE_GQL = "__typename ... on Issue { number title url state stateReason }";

// One query for every reference of a repository, each under the alias n<number>.
export function refsQuery(refs: Pick<Reference, "kind" | "number">[]): string {
    const fields = refs.map((ref) =>
        ref.kind === "pr"
            ? `n${ref.number}: pullRequest(number: ${ref.number}) { ${PR_GQL} }`
            : `n${ref.number}: issueOrPullRequest(number: ${ref.number}) { ${ISSUE_GQL} }`,
    );
    return (
        "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { " +
        `${fields.join(" ")} } }`
    );
}

interface Who {
    login?: string;
}

interface GqlNode {
    __typename?: string;
    number?: number;
    title?: string;
    url?: string;
    state?: string;
    stateReason?: string | null;
    isDraft?: boolean;
    mergeable?: string | null;
    mergeStateStatus?: string | null;
    reviewDecision?: string | null;
    mergedAt?: string | null;
    closedAt?: string | null;
    commits?: {
        nodes?: ({
            commit?: {
                committedDate?: string | null;
                statusCheckRollup?: { state?: string } | null;
                parents?: {
                    totalCount?: number;
                    nodes?: ({ committedDate?: string | null } | null)[];
                } | null;
            };
        } | null)[];
    };
    reviews?: {
        nodes?: ({ submittedAt?: string | null; author?: Who | null } | null)[];
    } | null;
    reviewRequests?: {
        totalCount?: number;
        nodes?: ({ requestedReviewer?: Who | null } | null)[];
    } | null;
    timelineItems?: {
        nodes?: ({ createdAt?: string; requestedReviewer?: Who | null } | null)[];
    } | null;
}

// What GitHub tells about a pull request's review beyond its decision.
export interface ReviewSignals {
    decision: string | null | undefined;
    // When the newest "changes requested" review was submitted, and by whom.
    changesRequestedAt?: string | null;
    changesRequestedBy?: string | null;
    // Who is asked for a review now (people and apps by login, and how many in all, teams too),
    // and when each was asked (requests from the timeline).
    requested?: string[];
    requestedCount?: number | null;
    requests?: { who: string; at: string }[];
    // The head commit: its date, how many parents it has and its first parent's date.
    headAt?: string | null;
    headParents?: number | null;
    firstParentAt?: string | null;
}

const later = (a: string | null | undefined, b: string | null | undefined) => {
    const x = a ? Date.parse(a) : Number.NaN;
    const y = b ? Date.parse(b) : Number.NaN;
    return Number.isFinite(x) && Number.isFinite(y) && x > y;
};

// The review as the person looking at the chip means it: whose move it is. GitHub keeps
// "changes requested" until a reviewer submits again, also after the author answered, so it
// counts only while nothing answered it: its reviewer not asked again after it (a request still
// standing, made later; asking someone else answers nothing), and no work committed after it (by
// the commit's date: GitHub tells no push time here, so a rebase counts as new work). A merge commit at the head (a branch
// brought up to date with its base, as a continuation does) answers nothing by itself; the
// commit below it does. Missing dates keep the request standing. An approval is final; a repository
// without a review rule still waits for a reviewer someone asked.
export function reviewOfSignals(pr: ReviewSignals): RefReview {
    const decision = reviewOf(pr.decision);
    if (decision === "approved") return "approved";
    const requested = new Set(pr.requested ?? []);
    if (decision === "changes_requested") {
        const by = pr.changesRequestedBy;
        const askedAgain =
            !!by &&
            requested.has(by) &&
            (pr.requests ?? []).some(
                (request) => request.who === by && later(request.at, pr.changesRequestedAt),
            );
        const work = (pr.headParents ?? 1) >= 2 ? pr.firstParentAt : pr.headAt;
        const pushed = later(work, pr.changesRequestedAt);
        return askedAgain || pushed ? "review_required" : "changes_requested";
    }
    if (decision === "review_required" || Math.max(pr.requestedCount ?? 0, requested.size) > 0)
        return "review_required";
    return "none";
}

const whoOf = (who: Who | null | undefined) => who?.login ?? "";

function signalsOf(node: GqlNode): ReviewSignals {
    const head = node.commits?.nodes?.[0]?.commit;
    return {
        decision: node.reviewDecision,
        changesRequestedAt: node.reviews?.nodes?.[0]?.submittedAt ?? null,
        changesRequestedBy: node.reviews?.nodes?.[0]?.author?.login ?? null,
        requested: (node.reviewRequests?.nodes ?? [])
            .map((request) => whoOf(request?.requestedReviewer))
            .filter(Boolean),
        requestedCount: node.reviewRequests?.totalCount ?? null,
        requests: (node.timelineItems?.nodes ?? []).flatMap((event) =>
            event?.createdAt && whoOf(event.requestedReviewer)
                ? [{ who: whoOf(event.requestedReviewer), at: event.createdAt }]
                : [],
        ),
        headAt: head?.committedDate ?? null,
        headParents: head?.parents?.totalCount ?? null,
        firstParentAt: head?.parents?.nodes?.[0]?.committedDate ?? null,
    };
}

// What the answer to `refsQuery` tells. A number the repository does not have (null, with GitHub's
// NOT_FOUND error beside it) is `missing`; the store keeps a pull request's known state over it.
// An answer without the repository says nothing about any of them: RepoUnavailable.
export function parseRefs(
    github: string,
    refs: Pick<Reference, "kind" | "number">[],
    answer: unknown,
): RefRead[] {
    const body = answer as {
        data?: { repository?: Record<string, GqlNode | null> | null } | null;
        errors?: { type?: string; path?: unknown[]; message?: string }[];
    } | null;
    const repository = body?.data?.repository;
    if (!repository) {
        const reason = body?.errors?.[0]?.message ?? "GitHub did not return the repository";
        throw new RepoUnavailable(reason);
    }
    const notFound = new Set(
        (body?.errors ?? [])
            .filter((error) => error.type === "NOT_FOUND")
            .map((error) => String(error.path?.at(-1) ?? "")),
    );
    return refs.flatMap((ref): RefRead[] => {
        const alias = `n${ref.number}`;
        const node = repository[alias];
        const base = {
            github,
            kind: ref.kind,
            number: ref.number,
            // Always github.com's own form, whatever the answer says: the panel links to it.
            url: refUrl(github, ref.kind, ref.number),
        };
        if (!node) return notFound.has(alias) ? [{ ...base, state: "missing", title: "" }] : [];
        if (ref.kind === "issue" && node.__typename && node.__typename !== "Issue") return [];
        const state =
            ref.kind === "issue"
                ? issueStateOf(String(node.state ?? ""), node.stateReason)
                : node.state
                  ? stateOf(node.state, node.isDraft)
                  : null;
        if (!state) return [];
        if (ref.kind === "issue") return [{ ...base, state, title: node.title ?? "" }];
        const open = state === "open" || state === "draft";
        return [
            {
                ...base,
                state,
                title: node.title ?? "",
                checks: rollupOf(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state),
                review: reviewOfSignals(signalsOf(node)),
                merge: open ? mergeOf(node.mergeStateStatus, node.mergeable) : null,
                mergedAt: node.mergedAt ?? null,
                closedAt: state === "closed" ? (node.closedAt ?? null) : null,
            },
        ];
    });
}

// GitHub's rate limits as gh reports them; only gh's own message is looked at, never the data,
// which holds titles. A 403 for anything else fails only that repository.
const LIMITED = /rate limit|abuse detection|HTTP 429/i;

// Reads the references of one repository in one `gh api graphql` call. gh exits with an error
// when one of them is missing, but still prints what it found. `mergeStateStatus` is still behind
// GitHub's merge info preview, so its media type is asked for, as `gh pr view` does.
export async function readRefs(
    cfg: Config,
    github: string,
    refs: Pick<Reference, "kind" | "number">[],
): Promise<RefRead[]> {
    const [owner = "", name = ""] = github.split("/");
    const done = await run(
        cfg.gh,
        [
            "api",
            "graphql",
            "-f",
            `query=${refsQuery(refs)}`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
            "-H",
            "Accept: application/vnd.github.merge-info-preview+json",
        ],
        { timeoutMs: 60_000 },
    );
    const said = done.stderr.trim();
    if (done.code !== 0 && LIMITED.test(said))
        throw new RateLimited(said.split("\n").at(-1) ?? "rate limited");
    let answer: unknown;
    try {
        answer = JSON.parse(done.stdout);
    } catch {
        const reason = said.split("\n").at(-1) || `exit ${done.code}`;
        throw new Error(`gh api graphql for ${github}: ${reason}`);
    }
    const errors = (answer as { errors?: { type?: string; message?: string }[] })?.errors ?? [];
    const limited = errors.find((error) => error.type === "RATE_LIMITED");
    if (limited) throw new RateLimited(limited.message ?? "rate limited");
    return parseRefs(github, refs, answer);
}

// A repository that failed waits before it is asked again, longer after each failure in a row,
// so a deleted repository or one closed to OLIMP is not asked every minute. Kept by the loop.
export type RepoPauses = Map<string, { until: number; failures: number }>;

// One cycle: the references of tasks not archived and of runs that are not settled, read by
// repository, each repository in one call. A repository that fails keeps its last states and
// pauses; a rate limit ends the cycle.
export async function refreshReferences(
    store: Store,
    cfg: Config,
    now = Date.now(),
    pauses: RepoPauses = new Map(),
): Promise<{ repos: number; changed: Reference[] }> {
    const byRepo = new Map<string, Reference[]>();
    for (const ref of await store.trackedReferences()) {
        if (settled(ref, now, CLOSED_REFRESH_MS)) continue;
        const key = ref.github.toLowerCase();
        if ((pauses.get(key)?.until ?? 0) > now) continue;
        byRepo.set(key, [...(byRepo.get(key) ?? []), ref]);
    }
    const changed: Reference[] = [];
    for (const [key, refs] of byRepo) {
        const github = (refs[0] as Reference).github;
        try {
            for (let at = 0; at < refs.length; at += BATCH) {
                const reads = await readRefs(cfg, github, refs.slice(at, at + BATCH));
                changed.push(...(await store.saveReferences(reads, new Date(now).toISOString())));
            }
            if (pauses.has(key)) console.log(`references of ${github}: readable again`);
            pauses.delete(key);
        } catch (error) {
            if (error instanceof RateLimited) throw error;
            const failures = (pauses.get(key)?.failures ?? 0) + 1;
            const wait = Math.min(REFRESH_MS * 2 ** failures, REFRESH_MAX_MS);
            pauses.set(key, { until: now + wait, failures });
            // Said once, not every cycle the repository stays unreadable.
            if (failures === 1)
                console.error(
                    `references of ${github}: ${error instanceof Error ? error.message : error}`,
                );
        }
    }
    return { repos: byRepo.size, changed };
}

export function startReferences(store: Store, cfg: Config): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let delay = REFRESH_MS;
    const pauses: RepoPauses = new Map();
    const tick = async () => {
        try {
            await refreshReferences(store, cfg, Date.now(), pauses);
            delay = REFRESH_MS;
        } catch (error) {
            if (error instanceof RateLimited) {
                delay = Math.min(delay * 2, REFRESH_MAX_MS);
                console.error(
                    `references: GitHub limits requests (${error.message}), next in ${delay / 1000} s`,
                );
            } else console.error(`references: ${error}`);
        }
        if (!stopped) timer = setTimeout(tick, delay);
    };
    void tick();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}

// A pull request's state read now, as `pullState` gives it, and stored. What a caller decides
// on comes from the light read alone; an open one is read again in full (checks, merge state,
// review) to store, and when that fails the light read is stored. With `wait: false` the full
// read is not waited for: a continuation needs only the state to start.
export async function readPull(
    store: Store,
    cfg: Config,
    url: string,
    { wait = true }: { wait?: boolean } = {},
): Promise<{ state: PullState; mergedAt: string | null }> {
    const { read, ...pull } = await pullState(cfg, url);
    if (pull.state !== "open") {
        if (read) await store.saveReferences([read]);
        return pull;
    }
    const stored = pullRead(cfg, url)
        .catch(() => null)
        .then((full) => ((full ?? read) ? store.saveReferences([(full ?? read) as RefRead]) : []));
    if (wait) await stored;
    else stored.catch((error) => console.error(`pull request ${url}: ${error}`));
    return pull;
}
