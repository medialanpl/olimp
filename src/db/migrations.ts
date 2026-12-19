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

// Applied in order, each in one transaction with its row in schema_migrations; never reordered or
// rewritten.
export const MIGRATIONS: { version: number; sql: string }[] = [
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
];
