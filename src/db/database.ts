import type { AgentName, RepoAgents } from "../agents.ts";
import type { CostGroup } from "../limits.ts";
import type { RepoSettings } from "../project.ts";
import type { AskOption, Definition, NodeType, Outputs, Transition } from "../workflow-graph.ts";

export type TaskStatus = "queued" | "running" | "done" | "failed" | "cancelled";
// A run also waits, holding no worker slot: for a person, for CI or for its subtasks.
export type RunStatus = TaskStatus | "waiting";

// What agent calls cost as their CLI reported it; null before an agent ran and for what the CLI
// does not report (Codex reports no cost).
export interface Usage {
    turns: number | null;
    costUsd: number | null;
    // The whole input, cache included; the cache's share is null for jobs before migration 21.
    inputTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    outputTokens: number | null;
    durationMs: number | null;
}

// `prompt` and `command` are what OLIMP sent and how it started the agent; `session` what the
// agent says it loaded, `output` a tool's result.
export type AgentEventType =
    | "text"
    | "tool"
    | "result"
    | "error"
    | "prompt"
    | "command"
    | "session"
    | "output";

// One line of an agent step's trace: a message, a tool call with a short summary of its input,
// the final result or an error. `position` orders the events of one step.
export interface AgentEventInput {
    type: AgentEventType;
    summary: string;
    // What an edit changed, as "-" and "+" lines; none for other events.
    detail?: string | null;
    position: number;
}

export interface AgentEvent extends AgentEventInput {
    seq: number;
    detail: string | null;
    task: string | null;
    run: string | null;
    node: string | null;
    createdAt: string;
}

export type EventSource = Pick<NoteSource, "task" | "run" | "node">;

export type { CostGroup };

// One group of the cost report: a UTC day, repository, agent (`workflow` for a workflow run,
// whose steps may use both), author or model. By model a job is one agent call, a task or an
// agent step of a run, and the row has its agent. `unpriced` counts jobs without a reported cost,
// but not cancelled ones.
export interface CostRow extends Usage {
    key: string | null;
    agent?: AgentName;
    // By model, the effort level the calls ran at; null is the CLI's own.
    effort?: string | null;
    jobs: number;
    done: number;
    failed: number;
    unpriced: number;
}

export interface SkillSource {
    id: string;
    defaultBranch: string;
    addedAt: string;
}

export type Role = "admin" | "member";

// An account. Repositories and everything in them are shared; an admin also manages accounts.
export interface User {
    id: string;
    name: string;
    role: Role;
    createdAt: string;
    // The sign-in of the panel; null for an account that only has API tokens.
    email: string | null;
    // The optional second factor: an authenticator app, or else codes by e-mail; never both.
    totp: boolean;
    emailCodes: boolean;
    lastLoginAt: string | null;
}

export type UserInput = Pick<User, "name" | "role"> & {
    email?: string | null;
    passwordHash?: string | null;
};

// What signs an account in; never leaves the API. The TOTP secret is stored encrypted.
export interface Credentials {
    passwordHash: string | null;
    totpSecret: string | null;
    // SHA-256 hashes of the unused backup codes.
    backupCodes: string[];
}

export type UserPatch = Partial<
    Pick<User, "name" | "email" | "role" | "lastLoginAt" | "emailCodes"> & {
        passwordHash: string;
        totpSecret: string | null;
        backupCodes: string[];
    }
>;

// A panel sign-in. Its id is the SHA-256 hash of the cookie; it works once the second factor
// passed (verifiedAt). Until then it may hold the hash of a code sent by e-mail.
export interface Session {
    id: string;
    user: string;
    createdAt: string;
    seenAt: string;
    verifiedAt: string | null;
    codeHash: string | null;
    codeExpiresAt: string | null;
    attempts: number;
    ip: string | null;
    userAgent: string | null;
}

export type SessionPatch = Partial<
    Pick<Session, "seenAt" | "verifiedAt" | "codeHash" | "codeExpiresAt" | "attempts">
>;

// A one-time link from an e-mail: an invitation or a password reset. Its id is the link's hash.
export interface AuthLink {
    id: string;
    user: string;
    kind: "invite" | "reset";
    expiresAt: string;
}

// Only the hash of a token is stored; the token itself is shown once, when created.
export interface Token {
    id: string;
    user: string;
    createdAt: string;
}

// The account that created or changed a record; null without accounts and for older data.
export interface Authored {
    author: string | null;
}

export interface Repo extends SkillSource {
    // Open issues with this label become tasks; null when issues are not a task source.
    issueLabel: string | null;
    // Who turned issues on: the tasks of the issues run as that account.
    issueAuthor: string | null;
    // Shell commands agents may run to check their work, e.g. `pnpm typecheck`.
    commands: string[];
    // The folder the repository works in; null for one registered before folders, in OLIMP_HOME.
    path: string | null;
    // owner/name on GitHub; null for a local project, which gets no push, pull request or issues.
    github: string | null;
    agents: RepoAgents;
    settings: RepoSettings;
}

export interface TaskTemplate {
    repo: string;
    title: string;
    body: string;
    agent: AgentName;
    // Canonical `owner/repo:name`, resolved when the task or automation is created.
    skill: string | null;
    // Names of MCP integrations of the repository, checked when the task or automation is created.
    integrations: string[];
}

// What a task adds to its template: the model (null is the agent's own default) and the names of
// the files attached to it, kept beside the task in OLIMP_HOME, not in the repository.
export interface TaskExtras {
    model: string | null;
    // The effort level (null is the agent's default: the project's, the installation's, the CLI's).
    effort: string | null;
    attachments: string[];
}

// A dispatched task's agent splits it into subtasks while it works; they run after it.
export interface Dispatch {
    maxSubtasks: number;
    inFlight: number;
    // The subtasks' agent and model; null is the dispatched task's own.
    agent?: AgentName | null;
    model?: string | null;
    effort?: string | null;
    // What the user would like one subtask to cost at most: told to the agent, not enforced.
    budgetUsd?: number | null;
}

// Where a task works: a worktree of its own (the default), the project's checkout on
// the branch it has, or the checkout switched to a new branch from the base.
export type Workspace = "worktree" | "checkout" | "branch";

export type RefKind = "pr" | "issue";
// `closed` is a pull request closed without merging, or an issue closed as done; `not_planned` an
// issue closed as not planned (the opposite outcome, kept apart). `missing` is GitHub's answer
// that the repository has no such number: never stored over a pull request's known state.
export type RefState = "open" | "draft" | "merged" | "closed" | "not_planned" | "missing";
export type RefChecks = "passing" | "failing" | "pending" | "none";
export type RefReview = "approved" | "changes_requested" | "review_required" | "none";
export type RefMerge = "clean" | "conflicting" | "blocked" | "behind" | "unknown";

// What one read of GitHub told about a pull request or an issue. An issue has no checks, review
// or merge (null); a read that did not ask for them (a list of open pull requests) leaves them
// undefined, and the stored ones stay.
export interface RefRead {
    github: string;
    kind: RefKind;
    number: number;
    url: string;
    state: RefState;
    title: string;
    checks?: RefChecks | null;
    review?: RefReview | null;
    merge?: RefMerge | null;
    mergedAt?: string | null;
    // When a pull request was closed without merging; only for a closed one.
    closedAt?: string | null;
}

// The last known state of a pull request or an issue OLIMP knows of. `state` and `checkedAt` are
// null until a read succeeded once; a failed read leaves the last state and its time.
export interface Reference {
    github: string;
    kind: RefKind;
    number: number;
    url: string;
    state: RefState | null;
    title: string | null;
    checks: RefChecks | null;
    review: RefReview | null;
    merge: RefMerge | null;
    mergedAt: string | null;
    // When a pull request was closed without merging, as GitHub tells; null for any other state
    // and until a read told it.
    closedAt: string | null;
    checkedAt: string | null;
    // Since when it is as the Now page sees it: for a pull request, what it asks of a person
    // (`askOf` in src/refs.ts); for an issue, its state. Null until read once.
    changedAt: string | null;
}

// A job's pull request (the one it opened, or the one a review task reviews) and its issue.
export interface JobRefs {
    pr: Reference | null;
    issue: Reference | null;
}

export interface Task extends TaskTemplate, TaskExtras, Authored, Usage {
    id: string;
    workspace: Workspace;
    // The branch a "branch" task makes; null is olimp/<the thread's first task>.
    branchName: string | null;
    dispatch: Dispatch | null;
    // A subtask's dispatched task; also on the step of the thread that merges the subtasks.
    parent: string | null;
    // The workflow run whose fork or dispatch node started it.
    parentRun: string | null;
    // The step that merges a dispatched task's subtasks, once queued.
    dispatchMerge: string | null;
    // Variants of one prompt share a group; each has a letter, A first.
    variantGroup: string | null;
    variant: string | null;
    automation: string | null;
    // The GitHub issue the task came from, unique within its repository.
    issue: number | null;
    // The pull request the task reviews, and the head the poll queued it for (unique with it);
    // a retry or continuation reviews it again with no head of its own.
    reviewPr: number | null;
    reviewSha: string | null;
    // The first task of the thread this one continues, on that task's branch; null for a first.
    thread: string | null;
    // The task this one retries.
    retryOf: string | null;
    status: TaskStatus;
    branch: string | null;
    prUrl: string | null;
    error: string | null;
    // The agent's final answer, or its raw output when it gave none.
    log: string;
    // Set while the task is archived: out of the active lists, its history kept.
    archivedAt: string | null;
    // Lines the task's own commit adds and deletes; null until it commits, or in a folder without git.
    linesAdded: number | null;
    linesDeleted: number | null;
    // The agent's session after the task's step; a continuation on Claude resumes it.
    sessionId: string | null;
    // The model the step ran on, as the CLI reported it, else the one asked for; null is the
    // agent's own default, or a task that has not run (or ran before migration 25).
    usedModel: string | null;
    // The effort level the step ran at, the one asked for or the agent's default; null is the
    // CLI's own, an agent without levels, or a task from before migration 27.
    usedEffort: string | null;
    // The last known state of its pull request and issue on GitHub.
    refs: JobRefs;
    createdAt: string;
    updatedAt: string;
}

export type TaskInput = Pick<Task, "repo" | "title" | "body"> &
    Partial<
        Pick<
            Task,
            | "agent"
            | "skill"
            | "integrations"
            | "automation"
            | "author"
            | "thread"
            | "retryOf"
            | "model"
            | "effort"
            | "attachments"
            | "variantGroup"
            | "variant"
            | "dispatch"
            | "parent"
            | "parentRun"
            | "workspace"
            | "branchName"
            | "reviewPr"
        >
    >;

export type TaskPatch = Partial<
    Pick<
        Task,
        | "status"
        | "branch"
        | "prUrl"
        | "error"
        | "log"
        | "linesAdded"
        | "linesDeleted"
        | "sessionId"
        | "usedModel"
        | "usedEffort"
        | keyof Usage
    >
>;

// An automation queues either a task from its template or a run of `workflow`, never both: in
// workflow mode the template fields are null. Its tasks and runs are queued as its author.
export interface Automation extends Authored {
    id: string;
    name: string;
    cron: string;
    enabled: boolean;
    workflow: string | null;
    repo: string | null;
    title: string | null;
    body: string | null;
    agent: AgentName | null;
    // The template's model and effort level; null is the agent's default.
    model: string | null;
    effort: string | null;
    skill: string | null;
    integrations: string[] | null;
    // A shell command run before each scheduled start; any exit code but 0 skips that start.
    condition: string | null;
    lastRunAt: string | null;
    createdAt: string;
    // The memory upkeep every project gets; OLIMP makes it, so it cannot be deleted, only turned off.
    builtin: Builtin | null;
}

export type Builtin = "weave" | "lint";

// The author is set when the automation is created and stays when someone else changes it.
export type AutomationInput = Omit<
    Automation,
    "id" | "lastRunAt" | "createdAt" | "author" | "builtin" | "condition" | "model" | "effort"
> & { condition?: string | null; model?: string | null; effort?: string | null };

export interface Workflow extends Authored {
    id: string;
    name: string;
    description: string;
    repo: string;
    definition: Definition;
    createdAt: string;
    updatedAt: string;
}

export type WorkflowInput = Pick<Workflow, "name" | "repo" | "definition"> &
    Partial<Pick<Workflow, "description">>;

export type StepStatus = "running" | "waiting" | "done" | "failed" | "cancelled";

// One visit of a node; a loop visits a node again as a new step. An agent step also has its
// agent and usage; steps from before stage 9 have neither.
export interface Step extends Partial<Usage> {
    node: string;
    // Old runs store the types agent, condition and pr.
    type: NodeType | "condition" | "pr";
    agent?: AgentName;
    // An agent step's model and effort level, as a task's `usedModel` and `usedEffort`.
    model?: string | null;
    effort?: string | null;
    status: StepStatus;
    startedAt: string;
    finishedAt: string | null;
    log: string;
    error: string | null;
    // The port the node left by.
    port?: string | null;
    // Subtasks and runs it started.
    children?: Child[];
    answeredBy?: string | null;
}

export interface Child {
    kind: JobKind;
    id: string;
    // The fork branch it runs.
    node: string;
    review?: boolean;
}

// What a waiting run waits for, and what ended the wait once it is queued again.
export interface RunWait {
    node: string;
    kind: "gate" | "ask" | "ci" | "children";
    since: string;
    // When the timeout port fires; null waits without one.
    until: string | null;
    question?: string;
    options?: AskOption[];
    children?: Child[];
    mode?: "all" | "any";
    pr?: number;
    // The worktree's commit, whose checks count.
    sha?: string;
    pollMs?: number;
    nextPoll?: string;
    answer?: string;
    comment?: string;
    answeredBy?: string | null;
    ci?: "passing" | "failing" | "conflict";
    timedOut?: boolean;
}

// Where a graph walk is, kept between the visits of the worker.
export interface RunState {
    outputs: Outputs;
    loops: Record<string, number>;
    // The session of each agent node, for a later node that continues it.
    sessions: Record<string, { agent: AgentName; id: string }>;
    transitions: Transition[];
    wait: RunWait | null;
    // The output of a check that failed, for the next agent step.
    failedCheck: { node: string; output: string } | null;
    // What checks wrote, left out of the run's commits until something else changes it.
    checkOwned?: Record<string, string>;
    walked: number;
    // The node a resumed failed run visits again first.
    resumeAt?: string | null;
}

// A run keeps a copy of the workflow's name, repository and definition from the moment it was
// queued, so editing or deleting the workflow does not change a run. Its author started it, or
// is the author of the automation that queued it. Its usage is the sum of its agent steps.
export interface WorkflowRun extends Authored, Usage {
    id: string;
    workflow: string;
    name: string;
    repo: string;
    definition: Definition;
    automation: string | null;
    // The run this one retries.
    retryOf: string | null;
    // The first run of the thread this one continues, on that run's branch; null for a first.
    thread: string | null;
    // What the user who started the run asked; every agent step sees it.
    input: string | null;
    // The agent, model and effort level the user picked for the run: its agent steps without an
    // agent of their own run on that agent, and those on it take the model and level unless the
    // step sets its own. Null is the project's.
    agent: AgentName | null;
    model: string | null;
    effort: string | null;
    // The run of a sub-workflow node that started this one.
    parentRun: string | null;
    status: RunStatus;
    currentNode: string | null;
    steps: Step[];
    state: RunState | null;
    branch: string | null;
    prUrl: string | null;
    error: string | null;
    // The last known state of its pull request on GitHub; a run has no issue.
    refs: JobRefs;
    createdAt: string;
    updatedAt: string;
}

export type RunSummary = Omit<WorkflowRun, "definition" | "steps" | "state">;

// The agent, model and effort level picked when a run is started or continued.
export type RunPick = Pick<WorkflowRun, "agent" | "model" | "effort">;

export type RunPatch = Partial<
    Pick<
        WorkflowRun,
        "status" | "currentNode" | "steps" | "state" | "branch" | "prUrl" | "error" | keyof Usage
    >
>;

export type Job = { kind: "task"; task: Task } | { kind: "run"; run: WorkflowRun };
export type JobKind = Job["kind"];

export interface Reads {
    tasks: string[];
    runs: string[];
}

// An item of the Now page an account dismissed (`until` null) or snoozed until a moment.
export interface NowMark {
    item: string;
    repo: string;
    until: string | null;
    createdAt: string;
}

// What a run copies from its workflow when queued.
export type RunTemplate = Pick<Workflow, "id" | "name" | "repo" | "definition">;

// Where a note came from: a task, a workflow run's agent step, or neither (added through the API),
// and on whose behalf.
export interface NoteSource {
    task: string | null;
    run: string | null;
    node: string | null;
    author?: string | null;
}

export interface Note extends Required<NoteSource> {
    id: string;
    repo: string;
    text: string;
    createdAt: string;
}

export type MemoryKind = "page" | "hub";

// A section of a repository memory page. Its source is the last change: a task, a workflow run's
// agent step, or neither (a change through the API).
export interface MemorySection extends Required<NoteSource> {
    heading: string;
    body: string;
    // Ids of the notes the section rests on, in the order cited.
    sources: string[];
    version: number;
    updatedAt: string;
}

// `version` counts changes of the title, description and kind; every section has its own.
export interface MemoryPage extends Required<NoteSource> {
    repo: string;
    slug: string;
    title: string;
    description: string;
    kind: MemoryKind;
    version: number;
    createdAt: string;
    updatedAt: string;
    sections: MemorySection[];
}

export type MemoryPageInput = Pick<MemoryPage, "slug" | "title" | "description" | "kind">;

export type MemorySectionInput = Pick<MemorySection, "heading" | "body" | "sources">;

// Managers: an account's workspaces, each with one agent that looks after its projects, and the
// goals it works towards inside it. A goal has its own chat, session, memory, tasks and
// automations; the workspace's own chat (no goal) is where its looks report.
export type SpaceAccess = "write" | "read";

export interface SpaceProject {
    repo: string;
    // `read` lets the agent look and propose; `write` also start and continue tasks.
    access: SpaceAccess;
}

// `active`: its agent works; `paused`: running tasks finish, nothing new starts and what is said
// waits.
export type SpaceState = "active" | "paused";

// How much its agent does alone, as in Cezar: `ask` proposes and waits for a yes before it starts
// work, `routine` starts tasks on its own and asks before big changes, `all` also pauses, finishes
// and closes goals and moves tasks itself. Merges and automations always ask (see `merges`).
export type SpaceAutonomy = "ask" | "routine" | "all";

// What the panel notifies of: the cards and questions only, every answer too, or nothing.
export type SpaceNotify = "decisions" | "everything" | "off";

// What happens to a ready pull request: no proposal, a card the person approves, or a merge at
// once (only in an admin's workspace).
export type SpaceMerges = "off" | "card" | "auto";

// Back to the first agent once it works again (`auto`), or only when the person switches.
export type SpaceFailback = "auto" | "manual";

// An agent the workspace falls back on when the one before it is out of its limits or credits.
export interface SpaceAgentSlot {
    agent: AgentName;
    model: string | null;
    effort: string | null;
    // The agent's login of the owner (null: their default one).
    login: string | null;
}

export interface Space extends Authored {
    id: string;
    name: string;
    // How its agent works in every goal, set by its owner.
    instructions: string;
    projects: SpaceProject[];
    agent: AgentName;
    model: string | null;
    effort: string | null;
    // The login the first agent runs on (null: the owner's default one).
    login: string | null;
    // The agents after the first, in the order they take over.
    backups: SpaceAgentSlot[];
    failback: SpaceFailback;
    // Which agent answers now: 0 the first, 1 the first backup, …
    agentSlot: number;
    // A character of the panel (web/src/lib/characters.ts); an unknown one shows the default.
    character: string;
    state: SpaceState;
    stateChangedAt: string | null;
    // Since when it was closed, before a workspace no longer closed (migration 41): "Say
    // something" passes it by; resuming it clears this.
    closedAt: string | null;
    autonomy: SpaceAutonomy;
    notify: SpaceNotify;
    merges: SpaceMerges;
    // Reply on its own when a task it started or follows ends or a pull request it watches
    // changes.
    followUp: boolean;
    // May cancel tasks it did not start, in its write projects.
    cancelAny: boolean;
    // The session of the workspace's own chat and looks; every goal has its own.
    sessionId: string | null;
    // The keys of the Now items its last look saw, which the next one marks as new against.
    seenKeys: string[];
    // Failed looks in a row.
    failures: number;
    checkedAt: string | null;
    // While a turn runs: since when, what it does and in whose chat (`goal`, null for the
    // workspace's own).
    turn: { kind: SpaceTurnKind; goal: string | null; startedAt: string } | null;
    createdAt: string;
    updatedAt: string;
}

// `chat`: a person's message or answer; `check`: a look at the projects the person asked for;
// `followup`: tasks it follows settled, or pull requests it watches met a condition.
export type SpaceTurnKind = "chat" | "check" | "followup";

export type SpaceInput = Pick<
    Space,
    | "name"
    | "instructions"
    | "projects"
    | "agent"
    | "model"
    | "effort"
    | "login"
    | "backups"
    | "failback"
    | "character"
    | "autonomy"
    | "notify"
    | "merges"
    | "followUp"
    | "cancelAny"
>;

// `open`: the agent works on it; `paused`: it waits, its automations are off; `done`: reached,
// as paused. Only an open goal takes messages and new work.
export type GoalState = "open" | "paused" | "done";

// A one-off goal is reached once; a recurring one keeps going (its routines serve it).
export type GoalKind = "once" | "ongoing";

export interface Goal {
    id: string;
    space: string;
    title: string;
    // What it should achieve and how to tell it is reached.
    purpose: string;
    kind: GoalKind;
    // What it does differently from its workspace; null follows the workspace.
    autonomy: SpaceAutonomy | null;
    merges: SpaceMerges | null;
    notify: SpaceNotify | null;
    state: GoalState;
    // The session of the goal's chat; null starts a new one.
    sessionId: string | null;
    stateChangedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

export type GoalInput = Pick<Goal, "title" | "purpose" | "kind" | "autonomy" | "merges" | "notify">;

// What the goal's agent keeps in mind in every turn of the goal: a few short entries by key,
// written by the person or the agent.
export interface GoalMemoryEntry {
    key: string;
    text: string;
    // The account that wrote it; null for the agent and for the installation without accounts.
    author: string | null;
    byAgent: boolean;
    updatedAt: string;
}

// `person`: the owner wrote it; `manager`: the agent's answer; `answer`: the owner answered one
// of its questions; `event`: OLIMP tells the agent what happened to a card; `notice`: OLIMP tells
// the owner about a turn (it failed, stopped, was interrupted, or a look found nothing) or that
// the goal left `open` before a turn took the messages above (`unanswered`, its text the state),
// or that the goal's state changed (`state` by a person, its author, `ref` the card approved;
// `agentState` by the agent; the text is the new state), in the workspace's own chat that the
// workspace was paused or resumed (`spaceState`, its author, the text the new state) or
// that another of its agents answers now (`switched`, the text "<slot> <agent>[ <login>]"), a
// task it follows settled (`task`, `ref` the task, the text its state: done, failed or
// cancelled) or a pull request it watches met a condition (`watch`, the
// text "<condition> <repo> <number>").
// `followup`: OLIMP tells the agent that a task it follows settled or a pull request it watches
// met a condition; these wake a follow-up turn once they settle down.
export type ManagerRole = "person" | "manager" | "answer" | "event" | "notice" | "followup";
export type ManagerNotice =
    | "failed"
    | "stopped"
    | "interrupted"
    | "quiet"
    | "unanswered"
    | "state"
    | "agentState"
    | "spaceState"
    | "switched"
    | "task"
    | "watch"
    | "brief";

export interface SpaceMessage {
    seq: number;
    id: string;
    space: string;
    // The goal whose chat it is in; null for the workspace's own chat.
    goal: string | null;
    role: ManagerRole;
    text: string;
    notice: ManagerNotice | null;
    // The question an answer answers, or the card or task an event is about.
    ref: string | null;
    author: string | null;
    // `queued` until a turn takes it; null for what the agent and OLIMP write.
    status: "queued" | "taken" | null;
    // The turn's usage, on the agent's answer.
    costUsd: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    durationMs: number | null;
    // On the agent's answer, the tool calls of its turn ("tool: input"), in order.
    tools: string[];
    // An answer the agent marked to interrupt the person, with its one-line headline.
    important: boolean;
    headline: string | null;
    createdAt: string;
}

export type SpaceMessageInput = Pick<SpaceMessage, "role" | "text"> &
    Partial<
        Pick<
            SpaceMessage,
            | "notice"
            | "ref"
            | "author"
            | "costUsd"
            | "inputTokens"
            | "outputTokens"
            | "durationMs"
            | "tools"
            | "important"
            | "headline"
        >
    > & { queued?: boolean };

// Which chat of a workspace: everything (`goal` left out), the workspace's own (`goal: null`) or
// a goal's, with the workspace's own beside it when `shared`.
export interface ChatScope {
    goal?: string | null;
    shared?: boolean;
}

// `goal`: the agent asks to pause a goal or mark it done (its completion, with the evidence in
// `reason`); `move`: a move or a split, which takes a task it follows (`task`) or the person's
// message (`message`, its text in `body`) out of the card's goal into the workspace's own chat,
// or into another workspace's (`toSpace`); older cards may still name `toGoal` or `newGoal`,
// which OLIMP no longer sets; `cleanup`: merging duplicate goals into `toGoal` and deleting empty
// ones (`goals`, `mode`); `handoff`: a fix (`body`) in a project this workspace cannot write,
// given to another workspace (`toSpace`) in its own chat. Only a person's approval carries any
// of them out.
export type CardKind = "merge" | "automation" | "goal" | "move" | "cleanup" | "handoff";
export type CleanupMode = "merge" | "merge-and-delete" | "delete";
// `approved` while OLIMP carries the decision out, then `done` or `failed`; `dismissed` when the
// owner set it aside without a decision or it went stale by itself (`closed` says why).
export type CardStatus = "pending" | "approved" | "rejected" | "dismissed" | "done" | "failed";
// `settled`: the goal is in that state already, or the task under that goal.
export type CardClosed =
    | "merged"
    | "closed"
    | "headChanged"
    | "changed"
    | "gone"
    | "replaced"
    | "settled";

export interface SpaceCard {
    id: string;
    space: string;
    // The goal it serves, or null for the workspace's own.
    goal: string | null;
    kind: CardKind;
    // The project; "" for a goal's state.
    repo: string;
    // What the card is about: a pull request's reference (owner/name#n), automation:<id>,
    // goal:<id> or task:<id>; a workspace has at most one undecided card per target.
    target: string;
    title: string;
    reason: string;
    // A merge: the pull request, the head it was proposed for and the method.
    number: number | null;
    url: string | null;
    sha: string | null;
    method: MergeMethodName | null;
    // Turning an automation on: which one, and its fingerprint when proposed.
    automation: string | null;
    version: string | null;
    // A goal's state: the goal (in `goal`) and the state asked for, `paused`, `done` or `closed`.
    state: GoalState | null;
    // A move: the task, and the goal it would go to (null: under none).
    task: string | null;
    toGoal: string | null;
    // See CardKind.
    newGoal: string | null;
    message: string | null;
    body: string | null;
    goals: string[];
    mode: CleanupMode | null;
    toSpace: string | null;
    status: CardStatus;
    closed: CardClosed | null;
    error: string | null;
    decidedBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export type MergeMethodName = "squash" | "merge" | "rebase";

export type SpaceCardInput = Pick<
    SpaceCard,
    | "kind"
    | "repo"
    | "target"
    | "title"
    | "reason"
    | "number"
    | "url"
    | "sha"
    | "method"
    | "automation"
    | "version"
    | "state"
    | "task"
    | "toGoal"
> &
    Partial<Pick<SpaceCard, "newGoal" | "message" | "body" | "goals" | "mode" | "toSpace">>;

export interface SpaceQuestion {
    id: string;
    space: string;
    goal: string | null;
    question: string;
    options: { label: string; description: string }[];
    answer: string | null;
    answeredBy: string | null;
    answeredAt: string | null;
    createdAt: string;
}

// A task the workspace's agent started or follows, filed under a goal (null: not filed yet).
// `told`: the state the workspace last posted a status card for ("done", "failed" or
// "cancelled"; null once it runs again), so each end is told once.
export interface SpaceTask {
    task: string;
    goal: string | null;
    started: boolean;
    told: string | null;
    createdAt: string;
}

// A pull request the workspace watches for a goal (null: its own chat): each condition that
// starts to hold wakes it once per head (`fired`: condition to the head it fired at). It ends
// when the pull request is merged or closed.
export type WatchCondition =
    | "ci-green"
    | "ci-failed"
    | "mergeable"
    | "conflicting"
    | "review-submitted"
    | "merged-or-closed";

export interface SpaceWatch {
    id: string;
    space: string;
    goal: string | null;
    repo: string;
    number: number;
    conditions: WatchCondition[];
    fired: Record<string, string>;
    checkedAt: string | null;
    createdAt: string;
}

// What became of one request of a person's message in the workspace's own chat while OLIMP filed
// requests into goals ("Say something" before Manager mode): `answer` left to the workspace's agent (`goal`: the one it seems to be
// about), `added` a task started in an open goal, `task` a task under no goal, `goal` a new goal
// it started (with its task when one was moved there), `passed` into a goal's chat, `asked`
// waiting for the person's pick of `choices` in `question`. `moved` once the person moved its
// task elsewhere.
export type SpaceRouteKind = "answer" | "added" | "task" | "goal" | "passed" | "asked";
export type SpaceRouteChoice = "goal" | "add" | "task";

export interface SpaceRoute {
    id: string;
    space: string;
    // The person's message in the workspace's own chat, and which of its requests (from 0).
    message: string;
    part: number;
    text: string;
    kind: SpaceRouteKind;
    goal: string | null;
    task: string | null;
    question: string | null;
    // An `asked` request's options, in the order of the question's.
    choices: SpaceRouteChoice[];
    moved: boolean;
    createdAt: string;
    updatedAt: string;
}

export type SpaceRouteInput = Pick<
    SpaceRoute,
    "message" | "part" | "text" | "kind" | "goal" | "task" | "question" | "choices"
>;

// An automation that serves a goal, of one space; `pausedWithGoal` when the goal's pause turned
// it off. An automation serves one goal at most.
export interface GoalAutomation {
    automation: string;
    space: string;
    goal: string;
    pausedWithGoal: boolean;
    createdAt: string;
}

// What one account saw of a workspace's chat (`goal` null for the workspace's own): the latest
// message it read there and, for the workspace's own, when it last opened the workspace.
export interface SpaceSeen {
    goal: string | null;
    seq: number;
    visitedAt: string | null;
}

// A task or workflow run an automation queued, as the routines show it.
export interface AutomationJob {
    kind: "task" | "run";
    id: string;
    status: RunStatus;
    costUsd: number | null;
    error: string | null;
    createdAt: string;
    updatedAt: string;
}

// What an automation did: its latest job, and since a moment how many it queued, how many
// failed and what they cost.
export interface AutomationActivity {
    last: AutomationJob | null;
    runs: number;
    failed: number;
    costUsd: number;
}
