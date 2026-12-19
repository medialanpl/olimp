import type { Config } from "./config.ts";
import { HttpError } from "./http.ts";
import { must, run } from "./proc.ts";
import { refKey, refOfUrl, refUrl } from "./refs.ts";
import type { RefChecks, RefMerge, RefRead, RefReview, RefState, Repo, Store } from "./store.ts";

export const PR_TYPES = ["fix", "feat", "docs", "refactor", "test", "chore", "perf"] as const;
export type PrType = (typeof PR_TYPES)[number];
// A label OLIMP makes gets GitHub's usual colors where there is one.
const LABEL_COLOR: Record<string, string> = {
    fix: "d73a4a",
    feat: "a2eeef",
    docs: "0075ca",
    refactor: "c5def5",
    test: "fbca04",
    chore: "ededed",
    perf: "5319e7",
};
export const TYPE_MARKER = "OLIMP:TYPE";
const TYPE_LINE = /\s*OLIMP:TYPE[ \t:=]+([A-Za-z]+)\s*$/;

export const typeRequest = () =>
    `\n\nWhen you finish, end your final message with \`${TYPE_MARKER} <type>\` on its own last ` +
    `line, the kind of change you made, one of: ${PR_TYPES.join(", ")}. OLIMP labels the pull ` +
    "request with it and starts its title with it.";

// A pull request title in the Conventional Commits form, `fix: …`, unless it has a type already.
export const typedTitle = (type: PrType | null, title: string) =>
    type && !/^[a-z]+(\([\w-]+\))?!?: /.test(title) ? `${type}: ${title}` : title;

// The kind of change the agent named on its last line, and its answer without that line.
export function parseType(answer: string): { type: PrType | null; text: string } {
    const m = TYPE_LINE.exec(answer);
    if (!m) return { type: null, text: answer };
    const named = (m[1] as string).toLowerCase() as PrType;
    return { type: PR_TYPES.includes(named) ? named : null, text: answer.slice(0, m.index) };
}

export const METHODS = ["squash", "merge", "rebase"] as const;
export type MergeMethod = (typeof METHODS)[number];

interface GhLabel {
    name: string;
    color?: string;
}
export interface GhCheck {
    name?: string;
    context?: string;
    conclusion?: string | null;
    state?: string | null;
    status?: string | null;
    detailsUrl?: string | null;
    targetUrl?: string | null;
}
interface GhItem {
    number: number;
    title: string;
    url: string;
    author?: { login: string } | null;
    createdAt: string;
    labels?: GhLabel[];
    comments?: { author?: { login: string } | null; body: string; createdAt: string }[];
    isDraft?: boolean;
    additions?: number;
    deletions?: number;
    headRefName?: string;
}
interface GhPr extends GhItem {
    body?: string;
    state: string;
    // An issue's: why it was closed (COMPLETED, NOT_PLANNED, REOPENED).
    stateReason?: string | null;
    mergedAt?: string | null;
    closedAt?: string | null;
    mergeable?: string | null;
    mergeStateStatus?: string | null;
    reviewDecision?: string | null;
    headRefOid: string;
    baseRefName: string;
    statusCheckRollup?: GhCheck[] | null;
}

const ITEM_FIELDS = "number,title,url,author,createdAt,labels,comments";
const PR_FIELDS = `${ITEM_FIELDS},isDraft,additions,deletions,headRefName`;
const MERGE_FIELDS =
    "state,isDraft,mergeStateStatus,reviewDecision,headRefOid,baseRefName,statusCheckRollup," +
    "mergeable,mergedAt,closedAt";
// What decides where a continuation pushes: nothing that may fail to read on its own.
const STATE_FIELDS = "number,title,url,state,isDraft,mergedAt,closedAt";

const itemOf = (i: GhItem) => ({
    number: i.number,
    title: i.title,
    url: i.url,
    author: i.author?.login ?? "",
    createdAt: i.createdAt,
    labels: (i.labels ?? []).map((l) => ({ name: l.name, color: l.color ?? "" })),
    comments: i.comments?.length ?? 0,
    draft: i.isDraft ?? false,
    additions: i.additions ?? null,
    deletions: i.deletions ?? null,
    branch: i.headRefName ?? null,
});
export type GithubItem = ReturnType<typeof itemOf>;

const PASSING = ["SUCCESS", "NEUTRAL", "SKIPPED"];
const FAILING = [
    "FAILURE",
    "ERROR",
    "TIMED_OUT",
    "ACTION_REQUIRED",
    "CANCELLED",
    "STARTUP_FAILURE",
    "STALE",
];

export function checkOf(c: GhCheck) {
    // A check run has a conclusion once completed; a commit status has only its state.
    const value = (c.conclusion || c.state || c.status || "").toUpperCase();
    return {
        name: c.name || c.context || "check",
        state: PASSING.includes(value)
            ? "passing"
            : FAILING.includes(value)
              ? "failing"
              : "pending",
        url: c.detailsUrl || c.targetUrl || null,
    } as const;
}

// GitHub folds branch protection, required reviews and checks and conflicts into
// mergeStateStatus: `unstable` fails only checks that are not required, so a person may still
// merge. Unattended merging wants more: at least one check ran and every one passed.
export function mergeView(pr: GhPr, methods: MergeMethod[]) {
    const checks = (pr.statusCheckRollup ?? []).map(checkOf);
    const status = (pr.mergeStateStatus || "UNKNOWN").toLowerCase();
    const open = pr.state.toUpperCase() === "OPEN" && !pr.isDraft;
    return {
        status,
        ready: open && ["clean", "has_hooks", "unstable"].includes(status),
        auto:
            open &&
            ["clean", "has_hooks"].includes(status) &&
            checks.length > 0 &&
            checks.every((c) => c.state === "passing"),
        headSha: pr.headRefOid,
        base: pr.baseRefName,
        review: pr.reviewDecision?.toLowerCase() || null,
        methods,
        checks,
    };
}
export type MergeView = ReturnType<typeof mergeView>;

// The checks of a pull request in one word: any failing fails, any still running is pending.
export function checksOf(states: string[]): RefChecks {
    if (!states.length) return "none";
    if (states.includes("failing")) return "failing";
    if (states.includes("pending")) return "pending";
    return "passing";
}

// GitHub's rollup of a commit's checks (GraphQL StatusState).
export function rollupOf(state: string | null | undefined): RefChecks {
    const value = (state ?? "").toUpperCase();
    if (!value) return "none";
    if (value === "SUCCESS") return "passing";
    if (value === "FAILURE" || value === "ERROR") return "failing";
    return "pending";
}

export function reviewOf(decision: string | null | undefined): RefReview {
    const value = (decision ?? "").toLowerCase();
    return value === "approved" || value === "changes_requested" || value === "review_required"
        ? value
        : "none";
}

// Whether the pull request can merge, from mergeStateStatus and mergeable: `unstable` and
// `has_hooks` merge, as `clean` does; a draft tells only whether it conflicts.
export function mergeOf(status: string | null | undefined, mergeable?: string | null): RefMerge {
    const value = (status ?? "").toLowerCase();
    if (value === "dirty" || (mergeable ?? "").toUpperCase() === "CONFLICTING")
        return "conflicting";
    if (value === "behind") return "behind";
    if (value === "blocked") return "blocked";
    if (["clean", "has_hooks", "unstable"].includes(value)) return "clean";
    if ((mergeable ?? "").toUpperCase() === "MERGEABLE") return "clean";
    return "unknown";
}

export function stateOf(state: string, draft: boolean | undefined): RefState | null {
    const value = state.toLowerCase();
    if (value === "open") return draft ? "draft" : "open";
    return value === "merged" || value === "closed" ? value : null;
}

// An issue's state: closed as not planned is the opposite of done, so it keeps its own word.
export function issueStateOf(state: string, reason: string | null | undefined): RefState | null {
    const value = stateOf(state, false);
    if (value === "merged") return null;
    return value === "closed" && (reason ?? "").toUpperCase() === "NOT_PLANNED"
        ? "not_planned"
        : value;
}

// The review decision as `gh pr view` and `gh pr list` give it. Only an approval or a pending
// requirement is taken as it is: "changes requested" stays so after the author answered, and no
// decision may still hide a reviewer someone asked, which only the background read can tell
// (see `reviewOfSignals` in src/references.ts), so those leave the stored review as it is.
export function plainReviewOf(decision: string | null | undefined): RefReview | undefined {
    const review = reviewOf(decision);
    return review === "approved" || review === "review_required" ? review : undefined;
}

// What `gh pr view` or `gh pr list --json` told about a pull request, to store; `url` names it
// when the answer does not. A list without the merge fields leaves checks, review and merge out.
export function prReadOf(pr: Partial<GhPr>, url: string, full = true): RefRead | null {
    const named = refOfUrl(pr.url ?? url) ?? refOfUrl(url);
    const state = stateOf(String(pr.state ?? ""), pr.isDraft);
    if (!named || !state) return null;
    const read: RefRead = {
        github: named.github,
        kind: "pr",
        number: pr.number ?? named.number,
        // Always github.com's own form: the panel links to it.
        url: refUrl(named.github, "pr", pr.number ?? named.number),
        state,
        title: pr.title ?? "",
    };
    if (!full) return read;
    return {
        ...read,
        checks: checksOf((pr.statusCheckRollup ?? []).map((c) => checkOf(c).state)),
        review: plainReviewOf(pr.reviewDecision),
        merge:
            state === "merged" || state === "closed"
                ? null
                : mergeOf(pr.mergeStateStatus, pr.mergeable),
        mergedAt: pr.mergedAt || null,
        closedAt: state === "closed" ? pr.closedAt || null : null,
    };
}

export async function ghJson<T>(cfg: Config, args: string[]): Promise<T> {
    const done = await run(cfg.gh, args, { timeoutMs: 60_000 });
    if (done.code !== 0) {
        const reason =
            (done.stderr || done.stdout).trim().split("\n").at(-1) || `exit ${done.code}`;
        throw new HttpError(502, "github.unavailable", { reason });
    }
    try {
        return JSON.parse(done.stdout) as T;
    } catch {
        const reason = `gh ${args.slice(0, 2).join(" ")}: the answer is not JSON`;
        throw new HttpError(502, "github.unavailable", { reason });
    }
}

export const PULL_STATES = ["open", "merged", "closed"] as const;
export type PullState = (typeof PULL_STATES)[number];

// A pull request's state on GitHub now, by its address, from the light fields alone, and what to
// store of it (no checks, merge state or review: the stored ones stay).
export async function pullState(
    cfg: Config,
    url: string,
): Promise<{ state: PullState; mergedAt: string | null; read: RefRead | null }> {
    const pr = await ghJson<Partial<GhPr>>(cfg, ["pr", "view", url, "--json", STATE_FIELDS]);
    const state = String(pr?.state).toLowerCase() as PullState;
    if (!PULL_STATES.includes(state))
        throw new HttpError(502, "github.unavailable", {
            reason: `gh pr view ${url}: unexpected state ${String(pr?.state)}`,
        });
    const mergedAt = typeof pr.mergedAt === "string" && pr.mergedAt ? pr.mergedAt : null;
    const read = prReadOf(pr, url, false);
    return {
        state,
        mergedAt,
        read: read && {
            ...read,
            mergedAt,
            closedAt: state === "closed" ? pr.closedAt || null : null,
        },
    };
}

// Everything a pull request's chip shows, read now, to store.
export async function pullRead(cfg: Config, url: string): Promise<RefRead | null> {
    const pr = await ghJson<Partial<GhPr>>(cfg, [
        "pr",
        "view",
        url,
        "--json",
        `number,title,url,${MERGE_FIELDS}`,
    ]);
    return prReadOf(pr, url);
}

// The repository's merge methods, squash first, as GitHub's own button orders them.
async function mergeMethods(cfg: Config, github: string): Promise<MergeMethod[]> {
    const policy = await ghJson<Record<string, unknown>>(cfg, ["api", `repos/${github}`]);
    const allowed = {
        squash: policy.allow_squash_merge,
        merge: policy.allow_merge_commit,
        rebase: policy.allow_rebase_merge,
    };
    return METHODS.filter((m) => allowed[m] === true);
}

// Stores what a read of GitHub saw only of the pull requests and issues OLIMP's tasks and runs
// name: the Git page lists any of a repository's, which would only grow the table and send a
// `reference` event no view needs.
// `tracked` lets a caller that saves several times read the jobs' references once.
async function saveTracked(
    store: Store,
    reads: RefRead[],
    tracked?: () => Promise<Set<string>>,
): Promise<void> {
    if (!reads.length) return;
    const keys = await (tracked ?? trackedKeys(store))();
    await store.saveReferences(reads.filter((read) => keys.has(refKey(read.github, read.number))));
}

// The keys of the references OLIMP's jobs name, read once when first asked for.
function trackedKeys(store: Store): () => Promise<Set<string>> {
    let keys: Promise<Set<string>> | undefined;
    return () => {
        keys ??= store
            .trackedReferences()
            .then((refs) => new Set(refs.map((ref) => refKey(ref.github, ref.number))));
        return keys;
    };
}

// The open issues or pull requests of a repository; with `store`, the state of those OLIMP's jobs
// name is stored too.
export async function listItems(
    cfg: Config,
    github: string,
    kind: "issues" | "prs",
    store?: Store,
) {
    const items = await ghJson<GhItem[]>(cfg, [
        kind === "prs" ? "pr" : "issue",
        "list",
        "--repo",
        github,
        "--state",
        "open",
        "--limit",
        "100",
        "--json",
        kind === "prs" ? PR_FIELDS : ITEM_FIELDS,
    ]);
    if (store)
        await saveTracked(
            store,
            items.flatMap((item) => {
                const read =
                    kind === "prs"
                        ? prReadOf({ ...item, state: "OPEN" }, item.url, false)
                        : issueReadOf({ ...item, state: "OPEN" }, item.url);
                return read ? [read] : [];
            }),
        );
    return items.map(itemOf);
}

export function issueReadOf(
    issue: {
        number?: number;
        title?: string;
        url?: string;
        state?: string;
        stateReason?: string | null;
    },
    url: string,
): RefRead | null {
    // `gh issue view` also shows a pull request by its number: that one is not an issue.
    if (refOfUrl(issue.url ?? url)?.kind === "pr") return null;
    const named = refOfUrl(issue.url ?? url) ?? refOfUrl(url);
    const state = issueStateOf(String(issue.state ?? ""), issue.stateReason);
    if (!named || !state) return null;
    return {
        github: named.github,
        kind: "issue",
        number: issue.number ?? named.number,
        url: refUrl(named.github, "issue", issue.number ?? named.number),
        state,
        title: issue.title ?? "",
    };
}

// One issue or pull request; with `store`, its state is stored too when OLIMP's jobs name it.
export async function detailOf(
    cfg: Config,
    github: string,
    kind: "issues" | "prs",
    number: number,
    store?: Store,
) {
    const fields = `${kind === "prs" ? PR_FIELDS : `${ITEM_FIELDS},stateReason`},body,state`;
    const args = [kind === "prs" ? "pr" : "issue", "view", String(number), "--repo", github];
    const item = await ghJson<GhPr>(cfg, [
        ...args,
        "--json",
        kind === "prs" ? `${fields},${MERGE_FIELDS}` : fields,
    ]);
    const url = refUrl(github, kind === "prs" ? "pr" : "issue", number);
    const read = kind === "prs" ? prReadOf(item, url) : issueReadOf(item, url);
    if (store && read) await saveTracked(store, [read]);
    return {
        ...itemOf(item),
        body: item.body ?? "",
        state: item.state.toLowerCase(),
        conversation: (item.comments ?? []).map((c) => ({
            author: c.author?.login ?? "",
            body: c.body,
            createdAt: c.createdAt,
        })),
        merge: kind === "prs" ? mergeView(item, await mergeMethods(cfg, github)) : null,
    };
}
export type GithubDetail = Awaited<ReturnType<typeof detailOf>>;

// The head is pinned: a commit pushed after the caller looked makes GitHub refuse the merge.
export async function mergePr(
    cfg: Config,
    github: string,
    number: number,
    method: MergeMethod,
    sha: string,
): Promise<void> {
    const done = await run(
        cfg.gh,
        [
            "api",
            "--method",
            "PUT",
            `repos/${github}/pulls/${number}/merge`,
            "-f",
            `merge_method=${method}`,
            "-f",
            `sha=${sha}`,
        ],
        { timeoutMs: 60_000 },
    );
    if (done.code !== 0) {
        const reason =
            (done.stderr || done.stdout).trim().split("\n").at(-1) || `exit ${done.code}`;
        throw new HttpError(409, "github.mergeRefused", { reason });
    }
}

// The repository and number of a pull request on GitHub, by its address.
export function pullOf(url: string | null): { github: string; number: number } | null {
    const m = url ? /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url) : null;
    return m ? { github: m[1] as string, number: Number(m[2]) } : null;
}

// Adds the labels to a pull request, making the ones the repository lacks. OLIMP changes a pull
// request through the REST API and never with `gh pr edit`: older gh, such as 2.46, asks GraphQL
// there for the classic project cards, which GitHub refuses since Projects (classic) was retired,
// so every edit fails. A failure throws, with the reason, for the caller to note where a person
// sees it.
export async function labelPr(cfg: Config, repo: Repo, prUrl: string, labels: string[]) {
    if (!repo.github || !labels.length) return;
    const pull = pullOf(prUrl);
    if (!pull) throw new Error(`${prUrl} is not a pull request's address`);
    try {
        const have = new Set(
            (
                await ghJson<GhLabel[]>(cfg, [
                    "label",
                    "list",
                    "--repo",
                    repo.github,
                    "--limit",
                    "500",
                    "--json",
                    "name",
                ])
            ).map((l) => l.name.toLowerCase()),
        );
        for (const name of labels.filter((l) => !have.has(l.toLowerCase())))
            await must(cfg.gh, [
                "label",
                "create",
                name,
                "--repo",
                repo.github,
                "--color",
                LABEL_COLOR[name] ?? "ededed",
            ]);
        await must(cfg.gh, [
            "api",
            "--method",
            "POST",
            `repos/${pull.github}/issues/${pull.number}/labels`,
            ...labels.flatMap((l) => ["-f", `labels[]=${l}`]),
        ]);
    } catch (error) {
        const reason =
            error instanceof HttpError
                ? String(error.params?.reason)
                : error instanceof Error
                  ? error.message
                  : String(error);
        console.error(`labels of ${prUrl}: ${reason}`);
        throw new Error(reason);
    }
}

export const AUTO_MERGE_POLL_MS = 2 * 60_000;

// OLIMP's own open pull requests (on an olimp/ branch, or one a task or run of OLIMP opened) that
// carry the project's auto-merge label, merged once every check passed. A failing project is
// logged and skipped.
export async function autoMerge(store: Store, cfg: Config): Promise<string[]> {
    const merged: string[] = [];
    let known: Set<string> | undefined;
    const tracked = trackedKeys(store);
    for (const repo of await store.repos()) {
        const label = repo.settings.autoMergeLabel;
        if (!label || !repo.github) continue;
        try {
            const prs = await ghJson<GhPr[]>(cfg, [
                "pr",
                "list",
                "--repo",
                repo.github,
                "--state",
                "open",
                "--label",
                label,
                "--limit",
                "50",
                "--json",
                `number,title,url,${MERGE_FIELDS},headRefName`,
            ]);
            await saveTracked(
                store,
                prs.flatMap((pr) => {
                    const read = prReadOf(pr, pr.url);
                    return read ? [read] : [];
                }),
                tracked,
            );
            let methods: MergeMethod[] | undefined;
            for (const pr of prs) {
                if (!pr.headRefName?.startsWith("olimp/")) {
                    known ??= new Set(
                        [...(await store.tasks(500)), ...(await store.runs(500))]
                            .map((job) => job.prUrl)
                            .filter((url): url is string => !!url),
                    );
                    if (!known.has(pr.url)) continue;
                }
                if (!mergeView(pr, []).auto) continue;
                methods ??= await mergeMethods(cfg, repo.github);
                const method = methods[0];
                if (!method) break;
                await mergePr(cfg, repo.github, pr.number, method, pr.headRefOid);
                // GitHub's own time of the merge, read back; without it the merge is stored with
                // no time, which the background read fills in (a merge is settled only with it).
                const after = await pullState(cfg, pr.url).catch(() => null);
                const read = after?.state === "merged" ? after.read : prReadOf(pr, pr.url, false);
                if (read) await saveTracked(store, [{ ...read, state: "merged" }], tracked);
                console.log(`auto-merge ${repo.id}#${pr.number} by ${method} (label ${label})`);
                merged.push(pr.url);
            }
        } catch (error) {
            const reason = error instanceof HttpError ? error.params?.reason : error;
            console.error(`auto-merge of ${repo.id}: ${reason}`);
        }
    }
    return merged;
}

export function startAutoMerge(store: Store, cfg: Config): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const tick = async () => {
        try {
            await autoMerge(store, cfg);
        } catch (error) {
            console.error(`auto-merge: ${error}`);
        }
        if (!stopped) timer = setTimeout(tick, AUTO_MERGE_POLL_MS);
    };
    void tick();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
