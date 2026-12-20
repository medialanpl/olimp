import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export const automationsTable = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cron TEXT NOT NULL,
    workflow TEXT,
    repo TEXT REFERENCES repos (id),
    title TEXT,
    body TEXT,
    agent TEXT,
    skill TEXT,
    integrations TEXT,
    enabled INTEGER NOT NULL,
    last_run_at TEXT,
    last_slot TEXT,
    created_at TEXT NOT NULL
);`;

// The stage 5 schema. IF NOT EXISTS lets it complete a database from before numbered migrations
// after the SQLite store's `adoptLegacy` has brought its existing tables up to date.
const V1 = `
CREATE TABLE IF NOT EXISTS repos (
    id TEXT PRIMARY KEY,
    default_branch TEXT NOT NULL,
    added_at TEXT NOT NULL,
    issue_label TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL REFERENCES repos (id),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    agent TEXT NOT NULL DEFAULT 'claude',
    skill TEXT,
    integrations TEXT NOT NULL DEFAULT '[]',
    automation TEXT,
    issue INTEGER,
    status TEXT NOT NULL,
    branch TEXT,
    pr_url TEXT,
    error TEXT,
    log TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks (status, created_at);
CREATE TABLE IF NOT EXISTS skill_sources (
    id TEXT PRIMARY KEY,
    default_branch TEXT NOT NULL,
    added_at TEXT NOT NULL
);
${automationsTable("automations")}
CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    repo TEXT NOT NULL REFERENCES repos (id),
    definition TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_runs (
    id TEXT PRIMARY KEY,
    workflow TEXT NOT NULL,
    name TEXT NOT NULL,
    repo TEXT NOT NULL,
    definition TEXT NOT NULL,
    automation TEXT,
    status TEXT NOT NULL,
    current_node TEXT,
    steps TEXT NOT NULL DEFAULT '[]',
    branch TEXT,
    pr_url TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workflow_runs_status ON workflow_runs (status, created_at);
CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL REFERENCES repos (id),
    text TEXT NOT NULL,
    task TEXT,
    run TEXT,
    node TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_repo ON notes (repo, created_at);
CREATE TABLE IF NOT EXISTS integrations (
    repo TEXT NOT NULL REFERENCES repos (id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    config TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (repo, name)
);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_issue ON tasks (repo, issue) WHERE issue IS NOT NULL;
`;

// Notes are ordered by an explicit column instead of SQLite's rowid, which VACUUM may renumber.
const V2 = `
CREATE TABLE notes_new (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    repo TEXT NOT NULL REFERENCES repos (id),
    text TEXT NOT NULL,
    task TEXT,
    run TEXT,
    node TEXT,
    created_at TEXT NOT NULL
);
INSERT INTO notes_new (seq, id, repo, text, task, run, node, created_at)
    SELECT rowid, id, repo, text, task, run, node, created_at FROM notes;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;
CREATE INDEX notes_repo ON notes (repo, created_at);
`;

// Repository memory: pages, their ordered sections and the notes each section cites. Note ids are
// unique across repositories and a section only cites notes of its own, so the citations need no
// repository column; a note may be deleted while cited, so there is no foreign key to notes.
const V3 = `
CREATE TABLE memory_pages (
    repo TEXT NOT NULL REFERENCES repos (id),
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    kind TEXT NOT NULL,
    version INTEGER NOT NULL,
    task TEXT,
    run TEXT,
    node TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (repo, slug)
);
CREATE TABLE memory_sections (
    id TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    page TEXT NOT NULL,
    position INTEGER NOT NULL,
    heading TEXT NOT NULL,
    body TEXT NOT NULL,
    version INTEGER NOT NULL,
    task TEXT,
    run TEXT,
    node TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (repo, page) REFERENCES memory_pages (repo, slug)
);
CREATE UNIQUE INDEX memory_sections_heading ON memory_sections (repo, page, heading);
CREATE TABLE memory_sources (
    section TEXT NOT NULL REFERENCES memory_sections (id),
    note TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (section, note)
);
CREATE INDEX memory_sources_note ON memory_sources (note);
`;

// Tables whose records name the account that created or last changed them. No foreign key: a
// deleted account stays the author of what it did.
const AUTHORED = [
    "tasks",
    "automations",
    "workflows",
    "workflow_runs",
    "notes",
    "memory_pages",
    "memory_sections",
];

// Accounts and the SHA-256 hashes of their tokens; the authors of existing records stay NULL.
const V5 = `
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);
CREATE INDEX tokens_user ON tokens (user_id);
${AUTHORED.map((table) => `ALTER TABLE ${table} ADD COLUMN author TEXT;`).join("\n")}
ALTER TABLE repos ADD COLUMN issue_author TEXT;
`;

const USAGE_COLUMNS: [string, string][] = [
    ["turns", "INTEGER"],
    ["cost_usd", "REAL"],
    ["input_tokens", "INTEGER"],
    ["output_tokens", "INTEGER"],
    ["duration_ms", "INTEGER"],
];

// Usage of tasks and runs, task threads and retries, and the agent events of every step. Existing
// tasks and runs keep no usage, and each task is a thread of its own.
const V6 = `
${["tasks", "workflow_runs"]
    .flatMap((table) => [
        `ALTER TABLE ${table} ADD COLUMN retry_of TEXT;`,
        ...USAGE_COLUMNS.map(
            ([column, type]) => `ALTER TABLE ${table} ADD COLUMN ${column} ${type};`,
        ),
    ])
    .join("\n")}
ALTER TABLE tasks ADD COLUMN thread TEXT;
CREATE INDEX tasks_thread ON tasks (thread, created_at);
CREATE TABLE agent_events (
    seq INTEGER PRIMARY KEY,
    task TEXT,
    run TEXT,
    node TEXT,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX agent_events_task ON agent_events (task, seq);
CREATE INDEX agent_events_run ON agent_events (run, seq);
CREATE INDEX agent_events_time ON agent_events (created_at);
`;

// Archived tasks leave the active lists. Pins are an account's own; "" is the installation while
// there are no accounts.
const V8 = `
ALTER TABLE tasks ADD COLUMN archived_at TEXT;
CREATE TABLE task_pins (
    user_id TEXT NOT NULL,
    task TEXT NOT NULL REFERENCES tasks (id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, task)
);
`;

// Projects are named by a short slug; a GitHub repository keeps owner/name in
// `github`. The slug is the name lowercased with . and _ as -, or owner-name when two share a name.
const slug = (text: string) => `trim(REPLACE(REPLACE(LOWER(${text}), '.', '-'), '_', '-'), '-')`;
const short = (id: string) => slug(`substr(${id}, instr(${id}, '/') + 1)`);
const REPO_IDS =
    `CREATE TEMP TABLE repo_ids AS SELECT r.id AS old_id, CASE WHEN ${short("r.id")} <> '' ` +
    `AND (SELECT COUNT(*) FROM repos s WHERE ${short("s.id")} = ${short("r.id")}) = 1 ` +
    `THEN ${short("r.id")} ELSE ${slug("REPLACE(r.id, '/', '-')")} END AS new_id FROM repos r`;
const RENAME_REPOS = [
    ...[
        "tasks",
        "automations",
        "workflows",
        "workflow_runs",
        "notes",
        "integrations",
        "memory_pages",
        "memory_sections",
    ].map(
        (table) =>
            `UPDATE ${table} SET repo = ` +
            `COALESCE((SELECT new_id FROM repo_ids WHERE old_id = ${table}.repo), repo)`,
    ),
    "UPDATE repos SET id = (SELECT new_id FROM repo_ids WHERE old_id = repos.id)",
];
const GITHUB_FROM_ID = "UPDATE repos SET github = id WHERE github IS NULL AND id LIKE '%/%'";

// The new ids are checked once, at commit.
const V9 = [
    "PRAGMA defer_foreign_keys = ON",
    "ALTER TABLE repos ADD COLUMN github TEXT",
    GITHUB_FROM_ID,
    REPO_IDS,
    ...RENAME_REPOS,
    "DROP TABLE repo_ids",
]
    .map((statement) => `${statement};`)
    .join("\n");

const V10 = `
CREATE TABLE settings (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
`;

const USER_COLUMNS = ["email", "password_hash", "totp_secret", "backup_codes", "last_login_at"];

const V11 = `
${USER_COLUMNS.map((name) => `ALTER TABLE users ADD COLUMN ${name} TEXT;`).join("\n")}
CREATE UNIQUE INDEX users_email ON users (email);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    created_at TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    verified_at TEXT,
    code_hash TEXT,
    code_expires_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    ip TEXT,
    user_agent TEXT
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE TABLE auth_links (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id),
    kind TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
`;

// Lines a task's commit adds and deletes (earlier tasks keep none), and the finished tasks and runs
// each account has read; "" is the installation. What finished before counts as read by everyone.
const READ_BEFORE = (kind: string, table: string) =>
    `INSERT INTO job_reads (user_id, kind, job, read_at)
    SELECT '', '${kind}', id, updated_at FROM ${table} WHERE status IN ('done', 'failed', 'cancelled')
    UNION ALL
    SELECT users.id, '${kind}', ${table}.id, ${table}.updated_at FROM users CROSS JOIN ${table}
    WHERE ${table}.status IN ('done', 'failed', 'cancelled')`;

const V12 = `
ALTER TABLE tasks ADD COLUMN lines_added INTEGER;
ALTER TABLE tasks ADD COLUMN lines_deleted INTEGER;
CREATE TABLE job_reads (
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    job TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY (user_id, kind, job)
);
${READ_BEFORE("task", "tasks")};
${READ_BEFORE("run", "workflow_runs")};
`;

const V13 = `
ALTER TABLE tasks ADD COLUMN model TEXT;
ALTER TABLE tasks ADD COLUMN attachments TEXT;
ALTER TABLE tasks ADD COLUMN variant_group TEXT;
ALTER TABLE tasks ADD COLUMN variant TEXT;
ALTER TABLE tasks ADD COLUMN dispatch TEXT;
ALTER TABLE tasks ADD COLUMN parent TEXT;
ALTER TABLE tasks ADD COLUMN dispatch_merge TEXT;
CREATE INDEX tasks_variant_group ON tasks (variant_group);
CREATE INDEX tasks_parent ON tasks (parent);
`;

// What a migration moves that SQL alone cannot: `run` goes after `sql`, in the same transaction.
export interface Migration {
    version: number;
    sql: string;
    run?: (db: DatabaseSync) => void;
}

// Applied in order, each in one transaction with its row in schema_migrations; never reordered or
// rewritten.
export const MIGRATIONS: Migration[] = [
    { version: 1, sql: V1 },
    { version: 2, sql: V2 },
    { version: 3, sql: V3 },
    // The commands a repository lets agents run, a JSON list; NULL is none.
    {
        version: 4,
        sql: "ALTER TABLE repos ADD COLUMN commands TEXT;",
    },
    { version: 5, sql: V5 },
    { version: 6, sql: V6 },
    // The folder a repository works in; NULL keeps OLIMP's clone in OLIMP_HOME.
    {
        version: 7,
        sql: "ALTER TABLE repos ADD COLUMN path TEXT;",
    },
    { version: 8, sql: V8 },
    { version: 9, sql: V9 },
    // Settings changed in the panel, as JSON; a missing row keeps the value from the environment.
    { version: 10, sql: V10 },
    // Panel sign-in: e-mail and password, a second factor, sessions and one-time e-mail links.
    { version: 11, sql: V11 },
    { version: 12, sql: V12 },
    // The model a task asked for, its attached files, its group of variants (A, B, C), and the
    // subtasks a dispatched task splits into with the step that merges them.
    { version: 13, sql: V13 },
    // What the user who started a workflow run asked; where a task works when not in a worktree
    // of its own, and the branch it makes there; when a repository was unregistered (its tasks
    // keep pointing at it).
    {
        version: 14,
        sql:
            "ALTER TABLE workflow_runs ADD COLUMN input TEXT;\n" +
            "ALTER TABLE tasks ADD COLUMN workspace TEXT;\n" +
            "ALTER TABLE tasks ADD COLUMN branch_name TEXT;\n" +
            "ALTER TABLE repos ADD COLUMN removed_at TEXT;",
    },
    // What an agent's edit changed, for the panel's preview of a tool call.
    {
        version: 15,
        sql: "ALTER TABLE agent_events ADD COLUMN detail TEXT;",
    },
    // The agent, models and logins a project chose, as JSON; NULL takes the installation's.
    {
        version: 16,
        sql: "ALTER TABLE repos ADD COLUMN agents TEXT;",
    },
    // A project's own settings, its sealed secrets and its webhook receivers, as JSON; NULL is none.
    {
        version: 17,
        sql:
            "ALTER TABLE repos ADD COLUMN settings TEXT;\n" +
            "ALTER TABLE repos ADD COLUMN secrets TEXT;\n" +
            "ALTER TABLE repos ADD COLUMN webhooks TEXT;",
    },
    // Graph workflows: a description, where a run's walk is while it waits, and the run whose
    // sub-workflow, fork or dispatch node started a run or a task.
    {
        version: 18,
        sql:
            "ALTER TABLE workflows ADD COLUMN description TEXT;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN state TEXT;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN parent_run TEXT;\n" +
            "ALTER TABLE tasks ADD COLUMN parent_run TEXT;",
    },
    // The memory upkeep OLIMP gives every project, one automation of each kind per project.
    {
        version: 19,
        sql:
            "ALTER TABLE automations ADD COLUMN builtin TEXT;\n" +
            "CREATE UNIQUE INDEX automations_builtin ON automations (repo, builtin);",
    },
    // The agent session a continuation resumes.
    {
        version: 20,
        sql: "ALTER TABLE tasks ADD COLUMN session_id TEXT;",
    },
    // The cache's share of a job's input tokens; jobs before it keep only the total.
    {
        version: 21,
        sql:
            "ALTER TABLE tasks ADD COLUMN cache_read_tokens INTEGER;\n" +
            "ALTER TABLE tasks ADD COLUMN cache_write_tokens INTEGER;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN cache_read_tokens INTEGER;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN cache_write_tokens INTEGER;",
    },
    // The first run of the thread a run continues, as tasks have.
    {
        version: 22,
        sql:
            "ALTER TABLE workflow_runs ADD COLUMN thread TEXT;\n" +
            "CREATE INDEX workflow_runs_thread ON workflow_runs (thread, created_at);",
    },
    // The pull request a task reviews, and the head it was queued for: one review per head.
    {
        version: 23,
        sql:
            "ALTER TABLE tasks ADD COLUMN review_pr INTEGER;\n" +
            "ALTER TABLE tasks ADD COLUMN review_sha TEXT;\n" +
            "CREATE UNIQUE INDEX tasks_review ON tasks (repo, review_pr, review_sha) " +
            "WHERE review_sha IS NOT NULL;",
    },
    // The second factor became optional: accounts without the app keep the e-mail codes they had.
    {
        version: 24,
        sql:
            "ALTER TABLE users ADD COLUMN email_codes INTEGER NOT NULL DEFAULT 0;\n" +
            "UPDATE users SET email_codes = 1 WHERE totp_secret IS NULL;",
    },
    // The model a task's agent ran on, for the cost report by model.
    {
        version: 25,
        sql: "ALTER TABLE tasks ADD COLUMN used_model TEXT;",
    },
    // A shell command that decides whether a scheduled start of an automation queues anything
    // (`condition` is a reserved word in SQL).
    {
        version: 26,
        sql: "ALTER TABLE automations ADD COLUMN run_if TEXT;",
    },
    // Effort levels: what a task, an automation's template and a run asked for, and what a task
    // ran at; an automation's model and a run's agent and model as picked when it was started.
    {
        version: 27,
        sql:
            "ALTER TABLE tasks ADD COLUMN effort TEXT;\n" +
            "ALTER TABLE tasks ADD COLUMN used_effort TEXT;\n" +
            "ALTER TABLE automations ADD COLUMN model TEXT;\n" +
            "ALTER TABLE automations ADD COLUMN effort TEXT;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN agent TEXT;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN model TEXT;\n" +
            "ALTER TABLE workflow_runs ADD COLUMN effort TEXT;",
    },
    // The last known state of the pull requests and issues of tasks and runs on GitHub, by
    // `owner/name#number` in lower case (issues and pull requests share the numbers).
    {
        version: 28,
        sql:
            "CREATE TABLE github_refs (ref TEXT PRIMARY KEY, github TEXT NOT NULL, " +
            "kind TEXT NOT NULL, number INTEGER NOT NULL, url TEXT NOT NULL, state TEXT NOT NULL, " +
            "title TEXT NOT NULL, checks TEXT, review TEXT, merge_state TEXT, merged_at TEXT, " +
            "checked_at TEXT NOT NULL);",
    },
    // The Now page: since when a pull request has its state (a new state is a new item), and
    // what each account dismissed or snoozed there, by project and the item's key ("" is the
    // installation); two projects on one GitHub repository show its pull requests apart.
    {
        version: 29,
        sql:
            "ALTER TABLE github_refs ADD COLUMN changed_at TEXT;\n" +
            "UPDATE github_refs SET changed_at = checked_at;\n" +
            "CREATE TABLE now_marks (user_id TEXT NOT NULL, item TEXT NOT NULL, " +
            "repo TEXT NOT NULL, until TEXT, created_at TEXT NOT NULL, " +
            "PRIMARY KEY (user_id, repo, item));\n" +
            "CREATE INDEX now_marks_until ON now_marks (until) WHERE until IS NOT NULL;",
    },
    // Managers: an account's long-lived agents, their chat, the cards a person decides, their
    // questions and the tasks they follow. Only the hash of a manager's token is kept; a manager
    // has at most one undecided card per pull request or automation.
    {
        version: 30,
        sql:
            "CREATE TABLE managers (id TEXT PRIMARY KEY, name TEXT NOT NULL, " +
            "character TEXT NOT NULL, goal TEXT NOT NULL, instructions TEXT NOT NULL, " +
            "projects TEXT NOT NULL, cadence INTEGER NOT NULL, agent TEXT NOT NULL, model TEXT, " +
            "effort TEXT, author TEXT, token_hash TEXT NOT NULL UNIQUE, session_id TEXT, " +
            "seen_keys TEXT NOT NULL DEFAULT '[]', failures INTEGER NOT NULL DEFAULT 0, " +
            "next_check_at TEXT, checked_at TEXT, turn_kind TEXT, turn_started_at TEXT, " +
            "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n" +
            "CREATE TABLE manager_messages (seq INTEGER PRIMARY KEY, " +
            "id TEXT NOT NULL UNIQUE, manager TEXT NOT NULL, role TEXT NOT NULL, " +
            "text TEXT NOT NULL, notice TEXT, ref TEXT, author TEXT, status TEXT, cost_usd REAL, " +
            "input_tokens INTEGER, output_tokens INTEGER, duration_ms INTEGER, " +
            "created_at TEXT NOT NULL);\n" +
            "CREATE INDEX manager_messages_manager ON manager_messages (manager, seq);\n" +
            "CREATE TABLE manager_cards (id TEXT PRIMARY KEY, manager TEXT NOT NULL, " +
            "kind TEXT NOT NULL, repo TEXT NOT NULL, target TEXT NOT NULL, title TEXT NOT NULL, " +
            "reason TEXT NOT NULL, number INTEGER, url TEXT, sha TEXT, method TEXT, " +
            "automation TEXT, version TEXT, status TEXT NOT NULL, closed TEXT, error TEXT, " +
            "decided_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n" +
            "CREATE UNIQUE INDEX manager_cards_open ON manager_cards (manager, target) " +
            "WHERE status IN ('pending', 'approved');\n" +
            "CREATE TABLE manager_questions (id TEXT PRIMARY KEY, manager TEXT NOT NULL, " +
            "question TEXT NOT NULL, options TEXT NOT NULL, answer TEXT, answered_by TEXT, " +
            "answered_at TEXT, created_at TEXT NOT NULL);\n" +
            "CREATE INDEX manager_questions_manager ON manager_questions (manager, created_at);\n" +
            "CREATE TABLE manager_tasks (manager TEXT NOT NULL, task TEXT NOT NULL, " +
            "started INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (manager, task));",
    },
    // The messages a manager's running turn took, so a restart puts OLIMP's events back in the
    // queue; JSON list of ids, null between turns.
    {
        version: 31,
        sql: "ALTER TABLE managers ADD COLUMN turn_messages TEXT;",
    },
    // What an open pull request last asked of a person (ready, failing, conflict, none), so a
    // pass through an unknown merge state or pending checks does not make it a new state, and
    // when GitHub says a pull request was closed (null until read again: no time is made up).
    {
        version: 32,
        sql:
            "ALTER TABLE github_refs ADD COLUMN asks TEXT;\n" +
            "ALTER TABLE github_refs ADD COLUMN closed_at TEXT;",
    },
    // The tool calls of the turn a manager's answer ends, which the panel folds above the answer.
    {
        version: 33,
        sql: "ALTER TABLE manager_messages ADD COLUMN tools TEXT;",
    },
    // Spaces (workspaces in the panel) and goals: an account's space has one agent, its projects
    // and its looks; the goals inside it have their own chat, session, memory, tasks and
    // automations. Messages, cards and questions belong to the space and to a goal (null: the
    // space's own chat); a task the agent follows is filed under at most one goal of a space
    // (null: not yet), an automation serves at most one. Every manager becomes a goal
    // (managersToGoals).
    {
        version: 34,
        sql:
            "CREATE TABLE spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, " +
            "instructions TEXT NOT NULL, projects TEXT NOT NULL, cadence INTEGER NOT NULL, " +
            "agent TEXT NOT NULL, model TEXT, effort TEXT, author TEXT, session_id TEXT, " +
            "seen_keys TEXT NOT NULL DEFAULT '[]', failures INTEGER NOT NULL DEFAULT 0, " +
            "next_check_at TEXT, checked_at TEXT, turn_kind TEXT, turn_goal TEXT, " +
            "turn_started_at TEXT, turn_messages TEXT, created_at TEXT NOT NULL, " +
            "updated_at TEXT NOT NULL);\n" +
            "CREATE INDEX spaces_author ON spaces (author, created_at);\n" +
            "CREATE TABLE goals (id TEXT PRIMARY KEY, space TEXT NOT NULL, " +
            "title TEXT NOT NULL, purpose TEXT NOT NULL, instructions TEXT NOT NULL, " +
            "character TEXT NOT NULL, state TEXT NOT NULL, session_id TEXT, " +
            "state_changed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n" +
            "CREATE INDEX goals_space ON goals (space, created_at);\n" +
            "CREATE TABLE goal_memory (goal TEXT NOT NULL, key TEXT NOT NULL, text TEXT NOT NULL, " +
            "author TEXT, by_agent INTEGER NOT NULL, updated_at TEXT NOT NULL, " +
            "PRIMARY KEY (goal, key));\n" +
            "CREATE TABLE space_messages (seq INTEGER PRIMARY KEY, " +
            "id TEXT NOT NULL UNIQUE, space TEXT NOT NULL, goal TEXT, role TEXT NOT NULL, " +
            "text TEXT NOT NULL, notice TEXT, ref TEXT, author TEXT, status TEXT, cost_usd REAL, " +
            "input_tokens INTEGER, output_tokens INTEGER, duration_ms INTEGER, tools TEXT, " +
            "created_at TEXT NOT NULL);\n" +
            "CREATE INDEX space_messages_chat ON space_messages (space, goal, seq);\n" +
            "CREATE INDEX space_messages_queued ON space_messages (space, status) " +
            "WHERE status = 'queued';\n" +
            "CREATE TABLE space_cards (id TEXT PRIMARY KEY, space TEXT NOT NULL, " +
            "goal TEXT, kind TEXT NOT NULL, repo TEXT NOT NULL, target TEXT NOT NULL, " +
            "title TEXT NOT NULL, reason TEXT NOT NULL, number INTEGER, url TEXT, sha TEXT, " +
            "method TEXT, automation TEXT, version TEXT, status TEXT NOT NULL, closed TEXT, " +
            "error TEXT, decided_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n" +
            "CREATE INDEX space_cards_space ON space_cards (space, created_at);\n" +
            "CREATE UNIQUE INDEX space_cards_open ON space_cards (space, target) " +
            "WHERE status IN ('pending', 'approved');\n" +
            "CREATE TABLE space_questions (id TEXT PRIMARY KEY, space TEXT NOT NULL, " +
            "goal TEXT, question TEXT NOT NULL, options TEXT NOT NULL, answer TEXT, " +
            "answered_by TEXT, answered_at TEXT, created_at TEXT NOT NULL);\n" +
            "CREATE INDEX space_questions_space ON space_questions " +
            "(space, created_at);\n" +
            "CREATE TABLE space_tasks (space TEXT NOT NULL, task TEXT NOT NULL, " +
            "goal TEXT, started INTEGER NOT NULL, created_at TEXT NOT NULL, " +
            "PRIMARY KEY (space, task));\n" +
            "CREATE INDEX space_tasks_goal ON space_tasks (goal);\n" +
            "CREATE TABLE goal_automations (space TEXT NOT NULL, automation TEXT NOT NULL, " +
            "goal TEXT NOT NULL, paused_with_goal INTEGER NOT NULL DEFAULT 0, " +
            "created_at TEXT NOT NULL, PRIMARY KEY (space, automation));\n" +
            "CREATE INDEX goal_automations_goal ON goal_automations (goal);",
        run: managersToGoals,
    },
    // An automation serves one goal, of one space: pausing a goal turns it off, which must not
    // reach a goal of another space. Of the links of one automation the oldest stays, and one
    // that stays to a goal that is not open turns its automation off.
    {
        version: 35,
        sql:
            "CREATE TABLE goal_automations_one (automation TEXT PRIMARY KEY, " +
            "space TEXT NOT NULL, goal TEXT NOT NULL, " +
            "paused_with_goal INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);\n" +
            "INSERT INTO goal_automations_one (automation, space, goal, paused_with_goal, " +
            "created_at) SELECT automation, space, goal, paused_with_goal, created_at " +
            "FROM goal_automations g WHERE rowid = (SELECT rowid FROM goal_automations h " +
            "WHERE h.automation = g.automation ORDER BY created_at, rowid LIMIT 1);\n" +
            "DROP TABLE goal_automations;\n" +
            "ALTER TABLE goal_automations_one RENAME TO goal_automations;\n" +
            "CREATE INDEX goal_automations_goal ON goal_automations (goal);\n" +
            // A link that stays to a goal that is not open: its automation rests with it.
            "UPDATE goal_automations SET paused_with_goal = 1 WHERE goal IN " +
            "(SELECT id FROM goals WHERE state != 'open') AND automation IN " +
            "(SELECT id FROM automations WHERE enabled = 1);\n" +
            "UPDATE automations SET enabled = 0 WHERE id IN (SELECT automation FROM " +
            "goal_automations WHERE goal IN (SELECT id FROM goals WHERE state != 'open'));",
    },
    // "Say something": what became of each request of a person's message in a workspace's own
    // chat, one row per request, while OLIMP filed requests into goals (none is written since
    // goals left the panel); the message keeps its chat and gains the goal the request went to.
    {
        version: 36,
        sql:
            "CREATE TABLE space_routes (id TEXT PRIMARY KEY, space TEXT NOT NULL, " +
            "message TEXT NOT NULL, part INTEGER NOT NULL, text TEXT NOT NULL, " +
            "kind TEXT NOT NULL, goal TEXT, task TEXT, question TEXT, choices TEXT, " +
            "moved INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, " +
            "updated_at TEXT NOT NULL);\n" +
            "CREATE INDEX space_routes_message ON space_routes (space, message, part);\n" +
            "CREATE INDEX space_routes_question ON space_routes (question) " +
            "WHERE question IS NOT NULL;",
    },
    // A card asking the person to finish or close a goal (the state asked for) or to move a
    // task the agent follows (the task and the goal it would go to).
    {
        version: 37,
        sql:
            "ALTER TABLE space_cards ADD COLUMN state TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN task TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN to_goal TEXT;",
    },
    // What each account saw of a workspace, as in Cezar's `seenAt`: the latest message it read
    // in each chat (`goal` '' for the workspace's own) and, on that own row, when it last opened
    // the workspace (`user_id` '' while OLIMP has no accounts). The routines read the jobs of an
    // automation, the latest first.
    {
        version: 38,
        sql:
            "CREATE TABLE space_seen (user_id TEXT NOT NULL, space TEXT NOT NULL, " +
            "goal TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, visited_at TEXT, " +
            "updated_at TEXT NOT NULL, PRIMARY KEY (user_id, space, goal));\n" +
            "CREATE INDEX tasks_automation ON tasks (automation, created_at) " +
            "WHERE automation IS NOT NULL;\n" +
            "CREATE INDEX workflow_runs_automation ON workflow_runs (automation, created_at) " +
            "WHERE automation IS NOT NULL;\n" +
            // What was read was kept per browser until now: the owner starts with every chat read,
            // so an upgrade does not turn them all unread at once.
            "INSERT INTO space_seen (user_id, space, goal, seq, updated_at) " +
            "SELECT COALESCE(s.author, ''), m.space, COALESCE(m.goal, ''), MAX(m.seq), " +
            "strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_messages m " +
            "JOIN spaces s ON s.id = m.space GROUP BY m.space, m.goal;",
    },
    // A workspace is the manager, as in Cezar: it has the character (its oldest goal's until now;
    // the goals' column stays one release, unread), a state (active, paused, closed), how much it
    // does alone, what the panel notifies of, what becomes of a ready pull request, the login of
    // its agent and the agents it falls back on, and a memory every chat of it keeps in mind.
    {
        version: 39,
        sql:
            "ALTER TABLE spaces ADD COLUMN character TEXT NOT NULL DEFAULT 'zeus';\n" +
            "ALTER TABLE spaces ADD COLUMN state TEXT NOT NULL DEFAULT 'active';\n" +
            "ALTER TABLE spaces ADD COLUMN state_changed_at TEXT;\n" +
            "ALTER TABLE spaces ADD COLUMN autonomy TEXT NOT NULL DEFAULT 'routine';\n" +
            "ALTER TABLE spaces ADD COLUMN notify TEXT NOT NULL DEFAULT 'decisions';\n" +
            "ALTER TABLE spaces ADD COLUMN merges TEXT NOT NULL DEFAULT 'card';\n" +
            "ALTER TABLE spaces ADD COLUMN login TEXT;\n" +
            "ALTER TABLE spaces ADD COLUMN backups TEXT NOT NULL DEFAULT '[]';\n" +
            "ALTER TABLE spaces ADD COLUMN failback TEXT NOT NULL DEFAULT 'auto';\n" +
            "ALTER TABLE spaces ADD COLUMN agent_slot INTEGER NOT NULL DEFAULT 0;\n" +
            "UPDATE spaces SET character = COALESCE((SELECT g.character FROM goals g " +
            "WHERE g.space = spaces.id ORDER BY g.created_at, g.id LIMIT 1), 'zeus');\n" +
            "CREATE TABLE space_memory (space TEXT NOT NULL, key TEXT NOT NULL, " +
            "text TEXT NOT NULL, author TEXT, by_agent INTEGER NOT NULL, " +
            "updated_at TEXT NOT NULL, PRIMARY KEY (space, key));",
    },
    // Managers as Cezar's: an answer may be important (its headline notifies); a workspace
    // follows up on its tasks and may cancel any task when asked to; a goal is one-off or
    // recurring and may override how much it does alone, its merges and notifications, but keeps
    // no instructions of its own (they join its purpose); cards propose splits, hand-offs and
    // clean-ups; a workspace watches pull requests; a tracked task remembers what was told of it.
    // A goal or workspace no longer closes, and no clock wakes a workspace.
    {
        version: 40,
        sql:
            "ALTER TABLE space_messages ADD COLUMN important INTEGER NOT NULL DEFAULT 0;\n" +
            "ALTER TABLE space_messages ADD COLUMN headline TEXT;\n" +
            "ALTER TABLE spaces ADD COLUMN follow_up INTEGER NOT NULL DEFAULT 1;\n" +
            "ALTER TABLE spaces ADD COLUMN cancel_any INTEGER NOT NULL DEFAULT 0;\n" +
            "ALTER TABLE goals ADD COLUMN kind TEXT NOT NULL DEFAULT 'ongoing';\n" +
            "ALTER TABLE goals ADD COLUMN autonomy TEXT;\n" +
            "ALTER TABLE goals ADD COLUMN merges TEXT;\n" +
            "ALTER TABLE goals ADD COLUMN notify TEXT;\n" +
            "UPDATE goals SET purpose = CASE WHEN purpose = '' THEN instructions " +
            "ELSE purpose || char(10) || char(10) || instructions END, session_id = NULL " +
            "WHERE instructions <> '';\n" +
            "UPDATE goals SET instructions = '';\n" +
            "ALTER TABLE space_cards ADD COLUMN body TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN message TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN new_goal TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN goals TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN mode TEXT;\n" +
            "ALTER TABLE space_cards ADD COLUMN to_space TEXT;\n" +
            "ALTER TABLE space_tasks ADD COLUMN told TEXT;\n" +
            // What settled before follow-ups existed is not told again.
            "UPDATE space_tasks SET told = (SELECT status FROM tasks WHERE tasks.id = " +
            "space_tasks.task AND status IN ('done', 'failed', 'cancelled'));\n" +
            "CREATE TABLE space_watches (id TEXT PRIMARY KEY, space TEXT NOT NULL, goal TEXT, " +
            "repo TEXT NOT NULL, number INTEGER NOT NULL, conditions TEXT NOT NULL, " +
            "fired TEXT NOT NULL DEFAULT '{}', checked_at TEXT, created_at TEXT NOT NULL);\n" +
            "CREATE UNIQUE INDEX space_watches_pr ON space_watches (space, repo, number);\n" +
            // Cezar has no closed goal: a closed goal is done, and a workspace wakes on what
            // happens, not on a clock. A closed workspace is paused in migration 41.
            "UPDATE goals SET state = 'done' WHERE state = 'closed';\n" +
            "UPDATE space_cards SET state = 'done' WHERE kind = 'goal' AND state = 'closed';\n" +
            "UPDATE space_messages SET text = 'done' WHERE role = 'notice' AND " +
            "notice IN ('state', 'agentState', 'unanswered') AND text = 'closed';\n" +
            "UPDATE space_messages SET text = 'paused' WHERE role = 'notice' AND " +
            "notice = 'spaceState' AND text = 'closed';\n" +
            "UPDATE spaces SET next_check_at = NULL;",
    },
    // A closed workspace is paused, remembering since when it was closed: as Cezar leaves a
    // closed workspace out, "Say something" passes it by and makes a new one, where a paused one
    // holds the message until it is resumed. Resuming it clears the mark. (A database migration
    // 40 already paused keeps no mark: what was closed there is not known any more.)
    {
        version: 41,
        sql:
            "ALTER TABLE spaces ADD COLUMN closed_at TEXT;\n" +
            "UPDATE spaces SET closed_at = COALESCE(state_changed_at, updated_at), " +
            "state = 'paused' WHERE state = 'closed';",
    },
];

type Row = Record<string, string | number | null>;

const projectsOf = (value: unknown): { repo: string; access: string }[] => {
    try {
        const list = JSON.parse(String(value ?? "[]"));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
};

// A space's name within what the API takes (NAME_MAX when this migration was written).
const spaceName = (name: Row[string]) => {
    const text = String(name ?? "");
    return text.length > 100 ? `${text.slice(0, 99)}…` : text;
};

// Migration 34: every manager becomes a goal, keeping its id, in a space of its owner made for
// its projects. Managers of one owner with the same projects and access share one space, which
// takes the agent, model, level, cadence and look state of the oldest; each keeps its name (the
// goal's title), goal (its purpose), instructions and character. Its chat, cards, questions and
// tasks move with it; sessions start anew, since a goal's agent runs in a folder of its own. A
// turn a restart cut off ends as recoverManagers ended it.
export function managersToGoals(db: DatabaseSync): void {
    const managers = db.prepare("SELECT * FROM managers ORDER BY created_at, id").all() as Row[];
    const spaces = new Map<string, string>();
    // The turns a restart cut off: space, goal and the messages the turn took.
    const cut: [string, string, Row[string]][] = [];
    const now = new Date().toISOString();
    const addSpace = db.prepare(
        "INSERT INTO spaces (id, name, instructions, projects, cadence, agent, model, " +
            "effort, author, seen_keys, failures, next_check_at, checked_at, created_at, " +
            "updated_at) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const addGoal = db.prepare(
        "INSERT INTO goals (id, space, title, purpose, instructions, character, state, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)",
    );
    const messages = db.prepare(
        "INSERT INTO space_messages (seq, id, space, goal, role, text, notice, ref, " +
            "author, status, cost_usd, input_tokens, output_tokens, duration_ms, tools, " +
            "created_at) SELECT seq, id, ?, manager, role, text, notice, ref, author, status, " +
            "cost_usd, input_tokens, output_tokens, duration_ms, tools, created_at " +
            "FROM manager_messages WHERE manager = ?",
    );
    const requeue = db.prepare(
        "UPDATE space_messages SET status = 'queued' WHERE goal = ? AND role = 'event' AND " +
            "status = 'taken' AND id IN (SELECT value FROM json_each(?))",
    );
    const interrupted = db.prepare(
        "INSERT INTO space_messages (id, space, goal, role, text, notice, created_at) " +
            "VALUES (?, ?, ?, 'notice', '', 'interrupted', ?)",
    );
    const questions = db.prepare(
        "INSERT INTO space_questions (id, space, goal, question, options, answer, " +
            "answered_by, answered_at, created_at) SELECT id, ?, manager, question, options, " +
            "answer, answered_by, answered_at, created_at FROM manager_questions WHERE manager = ?",
    );
    const tasks = db.prepare(
        "INSERT INTO space_tasks (space, task, goal, started, created_at) " +
            "SELECT ?, task, manager, started, created_at FROM manager_tasks WHERE manager = ? " +
            "ON CONFLICT (space, task) DO UPDATE SET started = MAX(started, excluded.started)",
    );
    const cards = db.prepare(
        "SELECT * FROM manager_cards WHERE manager = ? ORDER BY created_at, id",
    );
    const openCard = db.prepare(
        "SELECT id, created_at FROM space_cards WHERE space = ? AND target = ? AND " +
            "status IN ('pending', 'approved')",
    );
    const replace = db.prepare(
        "UPDATE space_cards SET status = 'dismissed', closed = 'replaced', updated_at = ? " +
            "WHERE id = ?",
    );
    const addCard = db.prepare(
        "INSERT INTO space_cards (id, space, goal, kind, repo, target, title, reason, " +
            "number, url, sha, method, automation, version, status, closed, error, decided_by, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
            "?, ?, ?)",
    );
    for (const m of managers) {
        const projects = projectsOf(m.projects);
        const key = JSON.stringify([
            m.author ?? null,
            projects
                .map((p) => [p.repo, p.access])
                .sort((a, b) => String(a).localeCompare(String(b))),
        ]);
        let space = spaces.get(key);
        if (!space) {
            space = randomBytes(6).toString("hex");
            spaces.set(key, space);
            addSpace.run(
                space,
                spaceName(projects.length ? projects.map((p) => p.repo).join(", ") : m.name),
                m.projects,
                m.cadence,
                m.agent,
                m.model,
                m.effort,
                m.author,
                m.seen_keys,
                m.failures,
                m.next_check_at,
                m.checked_at,
                m.created_at,
                m.updated_at,
            );
        }
        const id = m.id as string;
        addGoal.run(
            id,
            space,
            m.name,
            m.goal,
            m.instructions,
            m.character,
            m.created_at,
            m.updated_at,
        );
        messages.run(space, id);
        if (m.turn_started_at) cut.push([space, id, m.turn_messages]);
        questions.run(space, id);
        tasks.run(space, id);
        // One undecided card per target in a space: of two managers' cards, the newer stays.
        for (const c of cards.all(id) as Row[]) {
            let status = c.status;
            let closed = c.closed;
            if (status === "pending" || status === "approved") {
                const open = openCard.get(space, c.target) as Row | undefined;
                if (open && String(open.created_at) <= String(c.created_at))
                    replace.run(now, open.id);
                else if (open) {
                    status = "dismissed";
                    closed = "replaced";
                }
            }
            addCard.run(
                c.id,
                space,
                id,
                c.kind,
                c.repo,
                c.target,
                c.title,
                c.reason,
                c.number,
                c.url,
                c.sha,
                c.method,
                c.automation,
                c.version,
                status,
                closed,
                c.error,
                c.decided_by,
                c.created_at,
                c.updated_at,
            );
        }
    }
    // After every chat is copied, so a notice takes a number after all of them.
    for (const [space, id, taken] of cut) {
        requeue.run(id, taken ?? "[]");
        interrupted.run(randomBytes(6).toString("hex"), space, id, now);
    }
    db.exec(
        "DROP TABLE manager_messages; DROP TABLE manager_cards; DROP TABLE manager_questions; " +
            "DROP TABLE manager_tasks; DROP TABLE managers;",
    );
}
