import type { Config } from "./config.ts";
import { mergeOf, type PullState, pullState, reviewOf, rollupOf, stateOf } from "./github.ts";
import { run } from "./proc.ts";
import { refUrl, settled } from "./refs.ts";
import type { Reference, RefRead, Store } from "./store.ts";

// How often the open pull requests and issues of tasks and runs are read again, how often a
// closed one (it may be opened again), and how far the pause grows while GitHub limits OLIMP.
export const REFRESH_MS = 60_000;
export const CLOSED_REFRESH_MS = 30 * 60_000;
export const REFRESH_MAX_MS = 30 * 60_000;
// Aliases in one GraphQL query; a repository with more takes several.
const BATCH = 100;

// GitHub refused for its rate limit (HTTP 403 or 429): the next cycle waits longer.
export class RateLimited extends Error {}

const PR_GQL =
    "number title url state isDraft mergeable mergeStateStatus reviewDecision mergedAt " +
    "commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";
const ISSUE_GQL = "number title url state";

// One query for every reference of a repository, each under the alias n<number>.
export function refsQuery(refs: Pick<Reference, "kind" | "number">[]): string {
    const fields = refs.map((ref) =>
        ref.kind === "pr"
            ? `n${ref.number}: pullRequest(number: ${ref.number}) { ${PR_GQL} }`
            : `n${ref.number}: issue(number: ${ref.number}) { ${ISSUE_GQL} }`,
    );
    return (
        "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { " +
        `${fields.join(" ")} } }`
    );
}

interface GqlNode {
    number?: number;
    title?: string;
    url?: string;
    state?: string;
    isDraft?: boolean;
    mergeable?: string | null;
    mergeStateStatus?: string | null;
    reviewDecision?: string | null;
    mergedAt?: string | null;
    commits?: { nodes?: { commit?: { statusCheckRollup?: { state?: string } | null } }[] };
}

// What the answer to `refsQuery` tells; a reference GitHub did not find (null) is left out, so its
// stored state stays.
export function parseRefs(
    github: string,
    refs: Pick<Reference, "kind" | "number">[],
    answer: unknown,
): RefRead[] {
    const repository = (answer as { data?: { repository?: Record<string, GqlNode | null> | null } })
        ?.data?.repository;
    if (!repository) return [];
    return refs.flatMap((ref): RefRead[] => {
        const node = repository[`n${ref.number}`];
        const state = node?.state ? stateOf(node.state, node.isDraft) : null;
        if (!node || !state) return [];
        const base = {
            github,
            kind: ref.kind,
            number: ref.number,
            // Always github.com's own form, whatever the answer says: the panel links to it.
            url: refUrl(github, ref.kind, ref.number),
            state,
            title: node.title ?? "",
        };
        if (ref.kind === "issue") return state === "merged" ? [] : [base];
        const open = state === "open" || state === "draft";
        return [
            {
                ...base,
                checks: rollupOf(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state),
                review: reviewOf(node.reviewDecision),
                merge: open ? mergeOf(node.mergeStateStatus, node.mergeable) : null,
                mergedAt: node.mergedAt ?? null,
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

// One cycle: the references of tasks not archived and of runs that are not settled, read by
// repository, each repository in one call. A repository that fails keeps its last states; a rate
// limit ends the cycle.
export async function refreshReferences(
    store: Store,
    cfg: Config,
    now = Date.now(),
): Promise<{ repos: number; changed: Reference[] }> {
    const byRepo = new Map<string, Reference[]>();
    for (const ref of await store.trackedReferences()) {
        if (settled(ref, now, CLOSED_REFRESH_MS)) continue;
        const key = ref.github.toLowerCase();
        byRepo.set(key, [...(byRepo.get(key) ?? []), ref]);
    }
    const changed: Reference[] = [];
    for (const refs of byRepo.values()) {
        const github = (refs[0] as Reference).github;
        for (let at = 0; at < refs.length; at += BATCH) {
            const batch = refs.slice(at, at + BATCH);
            try {
                const reads = await readRefs(cfg, github, batch);
                changed.push(...(await store.saveReferences(reads, new Date(now).toISOString())));
            } catch (error) {
                if (error instanceof RateLimited) throw error;
                console.error(
                    `references of ${github}: ${error instanceof Error ? error.message : error}`,
                );
            }
        }
    }
    return { repos: byRepo.size, changed };
}

export function startReferences(store: Store, cfg: Config): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let delay = REFRESH_MS;
    const tick = async () => {
        try {
            await refreshReferences(store, cfg);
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

// A pull request's state read now, as `pullState` gives it, and stored.
export async function readPull(
    store: Store,
    cfg: Config,
    url: string,
): Promise<{ state: PullState; mergedAt: string | null }> {
    const { read, ...pull } = await pullState(cfg, url);
    if (read) await store.saveReferences([read]);
    return pull;
}
