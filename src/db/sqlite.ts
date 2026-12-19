import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RepoAgents } from "../agents.ts";
import type { Integration, ServerSpec } from "../integrations.ts";
import type { RepoSettings, StoredSecret } from "../project.ts";
import { askOf, NO_REFS, REF_FRESH_MS, type RefAsk, refKey, refOfUrl, unread } from "../refs.ts";
import type { Webhook } from "../webhooks.ts";
import type {
    AgentEvent,
    AgentEventInput,
    AuthLink,
    Automation,
    AutomationInput,
    Builtin,
    CostGroup,
    CostRow,
    Credentials,
    EventSource,
    Job,
    JobKind,
    JobRefs,
    Manager,
    ManagerCard,
    ManagerCardInput,
    ManagerInput,
    ManagerMessage,
    ManagerMessageInput,
    ManagerQuestion,
    ManagerTask,
    ManagerTurnKind,
    MemoryPage,
    MemoryPageInput,
    MemorySection,
    MemorySectionInput,
    Note,
    NoteSource,
    NowMark,
    Reads,
    Reference,
    RefRead,
    Repo,
    RunPatch,
    RunPick,
    RunState,
    RunSummary,
    RunTemplate,
    Session,
    SessionPatch,
    SkillSource,
    Task,
    TaskInput,
    TaskPatch,
    Token,
    User,
    UserInput,
    UserPatch,
    Workflow,
    WorkflowInput,
    WorkflowRun,
} from "./database.ts";
import { automationsTable, MIGRATIONS } from "./migrations.ts";
import {
    commandsColumn,
    costsSql,
    creationTime,
    eventsSql,
    eventValues,
    INSERT_EVENT,
    jobTable,
    MODEL_COSTS_SQL,
    memorySql,
    NO_SKIP,
    newId,
    num,
    OLDEST_UNWOVEN,
    queuedJobs,
    type Row,
    runSets,
    sessionSets,
    taskSets,
    toAgentEvent,
    toAutomation,
    toCostRow,
    toCredentials,
    toIntegration,
    toLink,
    toManager,
    toManagerCard,
    toManagerMessage,
    toManagerQuestion,
    toMemoryPages,
    toMemorySection,
    toModelCosts,
    toNote,
    toReads,
    toRef,
    toRepo,
    toRun,
    toSession,
    toSource,
    toSummary,
    toTask,
    toToken,
    toUser,
    toWorkflow,
    UNWOVEN_COUNT,
    UNWOVEN_NOTES,
    userSets,
} from "./rows.ts";

// A run nobody picked an agent, model or level for.
const NO_PICK: RunPick = { agent: null, model: null, effort: null };

const AUTOMATION_COLUMNS =
    "id, name, cron, repo, title, body, agent, skill, enabled, last_run_at, last_slot, created_at";

// node:sqlite works synchronously and all requests share one connection, so a transaction must
// never span an await or another request would run inside it. The type refuses async work, which
// would commit before it finished.
export function transaction<T>(
    db: DatabaseSync,
    work: () => T & (T extends PromiseLike<unknown> ? never : unknown),
): T {
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = work();
        db.exec("COMMIT");
        return result;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

// The database behind OLIMP: SQLite through the built-in node:sqlite, one file in OLIMP_HOME.
// Every operation that must be atomic is one method that goes from BEGIN to COMMIT without
// yielding; there is no transaction API outside this class. The methods are async though
// node:sqlite is not: callers await them, and an await between two calls lets other requests run.
export class SqliteDatabase {
    // Which database this is, for the start-up log; never contains a password.
    readonly description: string;
    private readonly db: DatabaseSync;

    private constructor(db: DatabaseSync, path: string) {
        this.db = db;
        this.description = `SQLite ${path}`;
    }

    static async open(home: string): Promise<SqliteDatabase> {
        mkdirSync(home, { recursive: true });
        const path = join(home, "olimp.db");
        const store = new SqliteDatabase(new DatabaseSync(path), path);
        store.migrate();
        return store;
    }

    async close(): Promise<void> {
        if (this.db.isOpen) this.db.close();
    }

    private transaction<T>(work: () => T & (T extends PromiseLike<unknown> ? never : unknown)): T {
        return transaction(this.db, work);
    }

    private migrate(): void {
        this.db.exec("PRAGMA journal_mode = WAL");
        this.db.exec(
            "CREATE TABLE IF NOT EXISTS schema_migrations " +
                "(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
        );
        const applied = new Set(
            (this.db.prepare("SELECT version FROM schema_migrations").all() as Row[]).map((r) =>
                Number(r.version),
            ),
        );
        for (const migration of MIGRATIONS) {
            if (applied.has(migration.version)) continue;
            this.transaction(() => {
                // A database from before numbered migrations has tables but no version yet.
                if (migration.version === 1 && this.columns("repos").length) this.adoptLegacy();
                this.db.exec(migration.sql);
                this.db
                    .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
                    .run(migration.version, new Date().toISOString());
            });
        }
    }

    private columns(table: string): string[] {
        const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
        return rows.map((c) => c.name as string);
    }

    // Brings the existing tables of a database from stages 0 to 5 to the stage 5 schema; the
    // tables it lacks are then created by migration 1.
    private adoptLegacy(): void {
        const tasks = this.columns("tasks");
        const addTo = (table: string, have: string[], column: string, type: string) => {
            if (have.length && !have.includes(column))
                this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
        };
        addTo("tasks", tasks, "agent", "TEXT NOT NULL DEFAULT 'claude'");
        addTo("tasks", tasks, "skill", "TEXT");
        addTo("tasks", tasks, "automation", "TEXT");
        addTo("tasks", tasks, "integrations", "TEXT NOT NULL DEFAULT '[]'");
        addTo("tasks", tasks, "issue", "INTEGER");
        addTo("repos", this.columns("repos"), "issue_label", "TEXT");
        const automations = this.columns("automations");
        if (!automations.length) return;
        // Automations from before workflows have NOT NULL template columns, which ALTER TABLE
        // cannot relax in SQLite: the table is rebuilt with every row copied.
        if (!automations.includes("workflow"))
            this.db.exec(
                `DROP TABLE IF EXISTS automations_new; ${automationsTable("automations_new")}
                INSERT INTO automations_new (${AUTOMATION_COLUMNS})
                    SELECT ${AUTOMATION_COLUMNS} FROM automations;
                DROP TABLE automations;
                ALTER TABLE automations_new RENAME TO automations;`,
            );
        addTo("automations", this.columns("automations"), "integrations", "TEXT");
    }

    async migrations(): Promise<number[]> {
        const rows = this.db.prepare("SELECT version FROM schema_migrations ORDER BY version");
        return (rows.all() as Row[]).map((r) => Number(r.version));
    }

    async hasUsers(): Promise<boolean> {
        return this.db.prepare("SELECT 1 FROM users LIMIT 1").get() !== undefined;
    }

    async users(): Promise<User[]> {
        const rows = this.db.prepare("SELECT * FROM users ORDER BY created_at, name").all();
        return (rows as Row[]).map(toUser);
    }

    private readUser(id: string): User | undefined {
        const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
        return row && toUser(row);
    }

    async user(id: string): Promise<User | undefined> {
        return this.readUser(id);
    }

    // The account with its first token, in one transaction. Undefined when the name is taken or,
    // with `first`, when any account exists already.
    async createUser(
        input: UserInput,
        tokenHash: string | null,
        first = false,
    ): Promise<{ user: User; token: Token | null } | undefined> {
        return this.transaction(() => {
            if (first && this.db.prepare("SELECT 1 FROM users LIMIT 1").get()) return undefined;
            const id = newId();
            const added = this.db
                .prepare(
                    "INSERT INTO users (id, name, role, created_at, email, password_hash) " +
                        "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                )
                .run(
                    id,
                    input.name,
                    input.role,
                    new Date().toISOString(),
                    input.email ?? null,
                    input.passwordHash ?? null,
                );
            if (!Number(added.changes)) return undefined;
            return {
                user: this.readUser(id) as User,
                token: tokenHash ? this.insertToken(id, tokenHash) : null,
            };
        });
    }

    async userByEmail(email: string): Promise<User | undefined> {
        const row = this.db.prepare("SELECT * FROM users WHERE email = ?").get(email) as
            | Row
            | undefined;
        return row && toUser(row);
    }

    async credentials(id: string): Promise<Credentials | undefined> {
        const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
        return row && toCredentials(row);
    }

    // "taken" when another account has the name or e-mail; the last admin stays an admin.
    async updateUser(
        id: string,
        patch: UserPatch,
    ): Promise<User | "missing" | "lastAdmin" | "taken"> {
        return this.transaction(() => {
            const user = this.readUser(id);
            if (!user) return "missing";
            if (user.role === "admin" && patch.role && patch.role !== "admin") {
                const admins = this.db
                    .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")
                    .get() as Row;
                if (Number(admins.n) <= 1) return "lastAdmin";
            }
            const { sql, values } = userSets(patch);
            if (sql) {
                const clash = this.db
                    .prepare("SELECT 1 FROM users WHERE id <> ? AND (name = ? OR email = ?)")
                    .get(id, patch.name ?? null, patch.email ?? null);
                if (clash) return "taken";
                this.db.prepare(`UPDATE users SET ${sql} WHERE id = ?`).run(...values, id);
            }
            return this.readUser(id) as User;
        });
    }

    // Uses up one backup code; false when the account does not have it (any more).
    async spendBackupCode(id: string, hash: string): Promise<boolean> {
        return this.transaction(() => {
            const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as
                | Row
                | undefined;
            const codes = row ? toCredentials(row).backupCodes : [];
            if (!codes.includes(hash)) return false;
            this.db
                .prepare("UPDATE users SET backup_codes = ? WHERE id = ?")
                .run(JSON.stringify(codes.filter((code) => code !== hash)), id);
            return true;
        });
    }

    async createSession(session: Session): Promise<void> {
        this.db
            .prepare(
                "INSERT INTO sessions (id, user_id, created_at, seen_at, verified_at, code_hash, " +
                    "code_expires_at, attempts, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
                session.id,
                session.user,
                session.createdAt,
                session.seenAt,
                session.verifiedAt,
                session.codeHash,
                session.codeExpiresAt,
                session.attempts,
                session.ip,
                session.userAgent,
            );
    }

    async session(id: string): Promise<Session | undefined> {
        const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as
            | Row
            | undefined;
        return row && toSession(row);
    }

    async updateSession(id: string, patch: SessionPatch): Promise<void> {
        const { sql, values } = sessionSets(patch);
        if (sql) this.db.prepare(`UPDATE sessions SET ${sql} WHERE id = ?`).run(...values, id);
    }

    // Newest first.
    async sessions(user: string): Promise<Session[]> {
        const rows = this.db
            .prepare("SELECT * FROM sessions WHERE user_id = ? ORDER BY seen_at DESC, id")
            .all(user) as Row[];
        return rows.map(toSession);
    }

    async deleteSession(id: string): Promise<void> {
        this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    }

    // Every session of the account but `keep`.
    async deleteSessions(user: string, keep = ""): Promise<void> {
        this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?").run(user, keep);
    }

    // Sessions idle since `idleBefore` or started before `startedBefore`; returns how many.
    async purgeSessions(idleBefore: string, startedBefore: string): Promise<number> {
        return Number(
            this.db
                .prepare("DELETE FROM sessions WHERE seen_at < ? OR created_at < ?")
                .run(idleBefore, startedBefore).changes,
        );
    }

    // Replaces the account's earlier link of the same kind.
    async createLink(link: AuthLink): Promise<void> {
        this.transaction(() => {
            this.db
                .prepare("DELETE FROM auth_links WHERE user_id = ? AND kind = ?")
                .run(link.user, link.kind);
            this.db
                .prepare(
                    "INSERT INTO auth_links (id, user_id, kind, expires_at) VALUES (?, ?, ?, ?)",
                )
                .run(link.id, link.user, link.kind, link.expiresAt);
        });
    }

    async link(id: string): Promise<AuthLink | undefined> {
        const row = this.db.prepare("SELECT * FROM auth_links WHERE id = ?").get(id) as
            | Row
            | undefined;
        return row && toLink(row);
    }

    // The link, deleted so it works once; undefined when it is gone.
    async takeLink(id: string): Promise<AuthLink | undefined> {
        return this.transaction(() => {
            const row = this.db.prepare("SELECT * FROM auth_links WHERE id = ?").get(id) as
                | Row
                | undefined;
            if (!row) return undefined;
            this.db.prepare("DELETE FROM auth_links WHERE id = ?").run(id);
            return toLink(row);
        });
    }

    // Deletes the account with its tokens, sessions and links; the last admin stays.
    async deleteUser(id: string): Promise<"deleted" | "missing" | "lastAdmin"> {
        return this.transaction(() => {
            const user = this.readUser(id);
            if (!user) return "missing";
            const admins = this.db
                .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")
                .get() as Row;
            if (user.role === "admin" && Number(admins.n) <= 1) return "lastAdmin";
            for (const table of ["tokens", "sessions", "auth_links"])
                this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
            this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
            return "deleted";
        });
    }

    private insertToken(user: string, tokenHash: string): Token {
        const id = newId();
        this.db
            .prepare("INSERT INTO tokens (id, user_id, hash, created_at) VALUES (?, ?, ?, ?)")
            .run(id, user, tokenHash, new Date().toISOString());
        return this.readToken(id) as Token;
    }

    async addToken(user: string, tokenHash: string): Promise<Token> {
        return this.insertToken(user, tokenHash);
    }

    private readToken(id: string): Token | undefined {
        const row = this.db.prepare("SELECT * FROM tokens WHERE id = ?").get(id) as Row | undefined;
        return row && toToken(row);
    }

    async tokens(user: string): Promise<Token[]> {
        const rows = this.db
            .prepare("SELECT * FROM tokens WHERE user_id = ? ORDER BY created_at, id")
            .all(user);
        return (rows as Row[]).map(toToken);
    }

    async token(id: string): Promise<Token | undefined> {
        return this.readToken(id);
    }

    async deleteToken(id: string): Promise<boolean> {
        return Number(this.db.prepare("DELETE FROM tokens WHERE id = ?").run(id).changes) > 0;
    }

    async userByToken(tokenHash: string): Promise<User | undefined> {
        const row = this.db
            .prepare("SELECT u.* FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ?")
            .get(tokenHash) as Row | undefined;
        return row && toUser(row);
    }

    // A repository registered again keeps its folder and GitHub repository unless given.
    async addRepo(
        id: string,
        defaultBranch: string,
        path: string | null = null,
        github: string | null = null,
    ): Promise<Repo> {
        this.db
            .prepare(
                "INSERT INTO repos (id, default_branch, added_at, path, github) VALUES (?, ?, ?, ?, ?) " +
                    "ON CONFLICT (id) DO UPDATE SET default_branch = excluded.default_branch, " +
                    "removed_at = NULL, " +
                    "path = COALESCE(excluded.path, repos.path), " +
                    "github = COALESCE(excluded.github, repos.github)",
            )
            .run(id, defaultBranch, new Date().toISOString(), path, github);
        return this.readRepo(id) as Repo;
    }

    private readRepo(id: string): Repo | undefined {
        const row = this.db
            .prepare("SELECT * FROM repos WHERE id = ? AND removed_at IS NULL")
            .get(id) as Row | undefined;
        return row && toRepo(row);
    }

    async repo(id: string): Promise<Repo | undefined> {
        return this.readRepo(id);
    }

    async repos(): Promise<Repo[]> {
        const sql = "SELECT * FROM repos WHERE removed_at IS NULL ORDER BY id";
        return (this.db.prepare(sql).all() as Row[]).map(toRepo);
    }

    async setIssueLabel(
        id: string,
        label: string | null,
        author: string | null = null,
    ): Promise<Repo | undefined> {
        this.db
            .prepare("UPDATE repos SET issue_label = ?, issue_author = ? WHERE id = ?")
            .run(label, label === null ? null : author, id);
        return this.readRepo(id);
    }

    async setCommands(id: string, commands: string[]): Promise<Repo | undefined> {
        this.db
            .prepare("UPDATE repos SET commands = ? WHERE id = ?")
            .run(commandsColumn(commands), id);
        return this.readRepo(id);
    }

    // The branch new tasks start from and their pull requests target.
    async setDefaultBranch(id: string, branch: string): Promise<Repo | undefined> {
        this.db.prepare("UPDATE repos SET default_branch = ? WHERE id = ?").run(branch, id);
        return this.readRepo(id);
    }

    async setRepoAgents(id: string, agents: RepoAgents): Promise<Repo | undefined> {
        this.db.prepare("UPDATE repos SET agents = ? WHERE id = ?").run(JSON.stringify(agents), id);
        return this.readRepo(id);
    }

    async setRepoSettings(id: string, settings: RepoSettings): Promise<Repo | undefined> {
        this.db
            .prepare("UPDATE repos SET settings = ? WHERE id = ?")
            .run(JSON.stringify(settings), id);
        return this.readRepo(id);
    }

    private repoColumn(repo: string, column: "secrets" | "webhooks"): string | null {
        const row = this.db.prepare(`SELECT ${column} FROM repos WHERE id = ?`).get(repo) as
            | Row
            | undefined;
        return row?.[column] ?? null;
    }

    // Kept out of Repo, so no listing of projects carries them, sealed as they are.
    async secrets(repo: string): Promise<Record<string, StoredSecret>> {
        return JSON.parse(this.repoColumn(repo, "secrets") ?? "{}");
    }

    async setSecrets(repo: string, secrets: Record<string, StoredSecret>): Promise<void> {
        this.db
            .prepare("UPDATE repos SET secrets = ? WHERE id = ?")
            .run(JSON.stringify(secrets), repo);
    }

    async webhooks(repo: string): Promise<Webhook[]> {
        return JSON.parse(this.repoColumn(repo, "webhooks") ?? "[]");
    }

    async setWebhooks(repo: string, webhooks: Webhook[]): Promise<void> {
        this.db
            .prepare("UPDATE repos SET webhooks = ? WHERE id = ?")
            .run(JSON.stringify(webhooks), repo);
    }

    // Only the registration, marked removed: the repository's tasks, runs, notes, memory and
    // integrations stay, and registering it again (addRepo) finds them.
    async deleteRepo(id: string): Promise<boolean> {
        const sql = "UPDATE repos SET removed_at = ? WHERE id = ? AND removed_at IS NULL";
        return Number(this.db.prepare(sql).run(new Date().toISOString(), id).changes) > 0;
    }

    // Its tasks and workflow runs that are queued or running.
    async activeJobs(repo: string): Promise<number> {
        const sql =
            "SELECT (SELECT COUNT(*) FROM tasks WHERE repo = ? AND status IN ('queued', 'running')) + " +
            "(SELECT COUNT(*) FROM workflow_runs WHERE repo = ? AND status IN ('queued', 'running')) AS n";
        return Number((this.db.prepare(sql).get(repo, repo) as Row).n);
    }

    async integrations(repo: string): Promise<Integration[]> {
        const rows = this.db
            .prepare("SELECT * FROM integrations WHERE repo = ? ORDER BY name")
            .all(repo);
        return (rows as Row[]).map(toIntegration);
    }

    private readIntegration(repo: string, name: string): Integration | undefined {
        const row = this.db
            .prepare("SELECT * FROM integrations WHERE repo = ? AND name = ?")
            .get(repo, name);
        return row ? toIntegration(row as Row) : undefined;
    }

    async integration(repo: string, name: string): Promise<Integration | undefined> {
        return this.readIntegration(repo, name);
    }

    // Undefined when the repository already has an integration of that name.
    async addIntegration(
        repo: string,
        name: string,
        spec: ServerSpec,
    ): Promise<Integration | undefined> {
        const now = new Date().toISOString();
        const { kind, ...config } = spec;
        const added = this.db
            .prepare(
                "INSERT INTO integrations (repo, name, kind, config, created_at, updated_at) " +
                    "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            )
            .run(repo, name, kind, JSON.stringify(config), now, now);
        return Number(added.changes) ? this.readIntegration(repo, name) : undefined;
    }

    async updateIntegration(
        repo: string,
        name: string,
        spec: ServerSpec,
    ): Promise<Integration | undefined> {
        const { kind, ...config } = spec;
        this.db
            .prepare(
                "UPDATE integrations SET kind = ?, config = ?, updated_at = ? " +
                    "WHERE repo = ? AND name = ?",
            )
            .run(kind, JSON.stringify(config), new Date().toISOString(), repo, name);
        return this.readIntegration(repo, name);
    }

    async deleteIntegration(repo: string, name: string): Promise<boolean> {
        const deleted = this.db
            .prepare("DELETE FROM integrations WHERE repo = ? AND name = ?")
            .run(repo, name);
        return Number(deleted.changes) > 0;
    }

    async addSkillSource(id: string, defaultBranch: string): Promise<SkillSource> {
        this.db
            .prepare(
                "INSERT INTO skill_sources (id, default_branch, added_at) VALUES (?, ?, ?) " +
                    "ON CONFLICT (id) DO UPDATE SET default_branch = excluded.default_branch",
            )
            .run(id, defaultBranch, new Date().toISOString());
        return this.readSkillSource(id) as SkillSource;
    }

    private readSkillSource(id: string): SkillSource | undefined {
        const row = this.db.prepare("SELECT * FROM skill_sources WHERE id = ?").get(id);
        return row ? toSource(row as Row) : undefined;
    }

    async skillSource(id: string): Promise<SkillSource | undefined> {
        return this.readSkillSource(id);
    }

    async skillSources(): Promise<SkillSource[]> {
        const rows = this.db.prepare("SELECT * FROM skill_sources ORDER BY id").all();
        return (rows as Row[]).map(toSource);
    }

    async deleteSkillSource(id: string): Promise<void> {
        this.db.prepare("DELETE FROM skill_sources WHERE id = ?").run(id);
    }

    async createTask(input: TaskInput): Promise<Task> {
        return this.insertTask(input) as Task;
    }

    // Undefined when the issue already has a task in its repository: the INSERT and the unique
    // index decide in one statement, so concurrent polls cannot both queue it.
    async createIssueTask(input: TaskInput & { issue: number }): Promise<Task | undefined> {
        return this.insertTask(input);
    }

    // Undefined when a review of that head was queued already.
    async createReviewTask(
        input: TaskInput & { reviewPr: number; reviewSha: string },
    ): Promise<Task | undefined> {
        return this.insertTask(input);
    }

    private insertTask(
        input: TaskInput & { issue?: number; reviewSha?: string },
    ): Task | undefined {
        const id = newId();
        const now = creationTime();
        const inserted = this.db
            .prepare(
                "INSERT INTO tasks (id, repo, title, body, agent, skill, integrations, automation, " +
                    "issue, review_pr, review_sha, author, thread, retry_of, model, effort, attachments, variant_group, variant, dispatch, parent, " +
                    "parent_run, workspace, branch_name, " +
                    "status, created_at, updated_at) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?) " +
                    "ON CONFLICT DO NOTHING",
            )
            .run(
                id,
                input.repo,
                input.title,
                input.body,
                input.agent ?? "claude",
                input.skill ?? null,
                JSON.stringify(input.integrations ?? []),
                input.automation ?? null,
                input.issue ?? null,
                input.reviewPr ?? null,
                input.reviewSha ?? null,
                input.author ?? null,
                input.thread ?? null,
                input.retryOf ?? null,
                input.model ?? null,
                input.effort ?? null,
                JSON.stringify(input.attachments ?? []),
                input.variantGroup ?? null,
                input.variant ?? null,
                input.dispatch ? JSON.stringify(input.dispatch) : null,
                input.parent ?? null,
                input.parentRun ?? null,
                input.workspace && input.workspace !== "worktree" ? input.workspace : null,
                input.branchName ?? null,
                now,
                now,
            );
        return Number(inserted.changes) ? this.readTask(id) : undefined;
    }

    private readTask(id: string): Task | undefined {
        const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined;
        return row && this.withRefs([toTask(row)])[0];
    }

    async task(id: string): Promise<Task | undefined> {
        return this.readTask(id);
    }

    async tasks(limit = 100): Promise<Task[]> {
        const rows = this.db
            .prepare("SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?")
            .all(limit) as Row[];
        return this.withRefs(rows.map(toTask));
    }

    // The first task of a thread and its continuations, oldest first.
    async threadTasks(thread: string): Promise<Task[]> {
        const rows = this.db
            .prepare("SELECT * FROM tasks WHERE id = ? OR thread = ? ORDER BY created_at, id")
            .all(thread, thread) as Row[];
        return this.withRefs(rows.map(toTask));
    }

    // The variants of one prompt, A first.
    async variantTasks(group: string): Promise<Task[]> {
        const rows = this.db
            .prepare("SELECT * FROM tasks WHERE variant_group = ? ORDER BY variant")
            .all(group) as Row[];
        return this.withRefs(rows.map(toTask));
    }

    // A dispatched task's subtasks, oldest first.
    async subtasks(parent: string): Promise<Task[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM tasks WHERE parent = ? AND thread IS NULL ORDER BY created_at, id",
            )
            .all(parent) as Row[];
        return this.withRefs(rows.map(toTask));
    }

    // True for exactly one caller: the one that queues the merge step.
    async claimDispatchMerge(parent: string): Promise<boolean> {
        const claimed = this.db
            .prepare("UPDATE tasks SET dispatch_merge = '' WHERE id = ? AND dispatch_merge IS NULL")
            .run(parent);
        return Number(claimed.changes) === 1;
    }

    async setDispatchMerge(parent: string, merge: string): Promise<void> {
        this.db.prepare("UPDATE tasks SET dispatch_merge = ? WHERE id = ?").run(merge, parent);
    }

    // Marks a queued job running on `branch`; false when it is no longer queued (cancelled).
    async startJob(kind: JobKind, id: string, branch: string | null): Promise<boolean> {
        const started = this.db
            .prepare(
                `UPDATE ${jobTable(kind)} SET status = 'running', branch = ?, updated_at = ? ` +
                    "WHERE id = ? AND status = 'queued'",
            )
            .run(branch, new Date().toISOString(), id);
        return Number(started.changes) > 0;
    }

    // Cancels a job that is still queued; false when it is not.
    async cancelQueued(kind: JobKind, id: string, error: string): Promise<boolean> {
        const cancelled = this.db
            .prepare(
                `UPDATE ${jobTable(kind)} SET status = 'cancelled', error = ?, updated_at = ? ` +
                    "WHERE id = ? AND status = 'queued'",
            )
            .run(error, new Date().toISOString(), id);
        return Number(cancelled.changes) > 0;
    }

    // Tasks and workflow runs share one queue, oldest first.
    // `skip` leaves out jobs already taken and jobs of projects that are busy.
    async nextJob(skip = NO_SKIP): Promise<Job | undefined> {
        const { sql, values } = queuedJobs(skip);
        const row = this.db.prepare(sql).get(...values) as Row | undefined;
        if (!row) return undefined;
        const id = row.id as string;
        return row.kind === "task"
            ? { kind: "task", task: this.readTask(id) as Task }
            : { kind: "run", run: this.readRun(id) as WorkflowRun };
    }

    async update(id: string, patch: TaskPatch): Promise<void> {
        const { sql, values } = taskSets(patch);
        if (!sql) return;
        this.db
            .prepare(`UPDATE tasks SET ${sql}, updated_at = ? WHERE id = ?`)
            .run(...values, new Date().toISOString(), id);
    }

    // Archives or restores a task; undefined when there is no such task.
    async archiveTask(id: string, archived: boolean): Promise<Task | undefined> {
        const now = new Date().toISOString();
        this.db
            .prepare("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?")
            .run(archived ? now : null, now, id);
        return this.task(id);
    }

    // The tasks an account pinned, in the order it pinned them (within one millisecond by task id);
    // "" is the installation without accounts.
    async pins(user: string): Promise<string[]> {
        const rows = this.db
            .prepare("SELECT task FROM task_pins WHERE user_id = ? ORDER BY created_at, task")
            .all(user) as Row[];
        return rows.map((r) => r.task as string);
    }

    async pinTask(user: string, task: string, pinned: boolean): Promise<void> {
        if (pinned)
            this.db
                .prepare("INSERT OR IGNORE INTO task_pins VALUES (?, ?, ?)")
                .run(user, task, new Date().toISOString());
        else
            this.db.prepare("DELETE FROM task_pins WHERE user_id = ? AND task = ?").run(user, task);
    }

    // The tasks and runs an account has read; one without a read is unread once it finishes.
    async reads(user: string): Promise<Reads> {
        const rows = this.db
            .prepare("SELECT kind, job FROM job_reads WHERE user_id = ? ORDER BY job")
            .all(user) as Row[];
        return toReads(rows);
    }

    async markRead(user: string, kind: JobKind, id: string, read: boolean): Promise<void> {
        if (read)
            this.db
                .prepare("INSERT OR IGNORE INTO job_reads VALUES (?, ?, ?, ?)")
                .run(user, kind, id, new Date().toISOString());
        else
            this.db
                .prepare("DELETE FROM job_reads WHERE user_id = ? AND kind = ? AND job = ?")
                .run(user, kind, id);
    }

    // The tasks of a project's threads that one of them changed since `since`, or that are
    // still at work, each thread whole; oldest first.
    async nowTasks(repo: string, since: string): Promise<Task[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM tasks WHERE COALESCE(thread, id) IN (SELECT COALESCE(thread, id) " +
                    "FROM tasks WHERE repo = ? AND (updated_at >= ? OR status IN ('queued', 'running'))) " +
                    "ORDER BY created_at, id",
            )
            .all(repo, since) as Row[];
        return this.withRefs(rows.map(toTask));
    }

    // The same for workflow runs, which also wait.
    async nowRuns(repo: string, since: string): Promise<WorkflowRun[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM workflow_runs WHERE COALESCE(thread, id) IN (SELECT COALESCE(thread, id) " +
                    "FROM workflow_runs WHERE repo = ? AND (updated_at >= ? OR " +
                    "status IN ('queued', 'running', 'waiting'))) ORDER BY created_at, id",
            )
            .all(repo, since) as Row[];
        return this.withRefs(rows.map(toRun));
    }

    // The newest line of the trace of each of these tasks and runs.
    async lastAgentEvents(jobs: { tasks: string[]; runs: string[] }): Promise<AgentEvent[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM agent_events WHERE seq IN (" +
                    "SELECT MAX(seq) FROM agent_events WHERE task IN (SELECT value FROM json_each(?)) " +
                    "AND kind IN ('text', 'tool') GROUP BY task UNION ALL " +
                    "SELECT MAX(seq) FROM agent_events WHERE run IN (SELECT value FROM json_each(?)) " +
                    "AND kind IN ('text', 'tool') GROUP BY run)",
            )
            .all(JSON.stringify(jobs.tasks), JSON.stringify(jobs.runs)) as Row[];
        return rows.map(toAgentEvent);
    }

    // What an account dismissed or snoozed on a project's Now page and still holds at `at`.
    async nowMarks(user: string, repo: string, at = new Date().toISOString()): Promise<NowMark[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM now_marks WHERE user_id = ? AND repo = ? AND " +
                    "(until IS NULL OR until > ?) ORDER BY created_at, item",
            )
            .all(user, repo, at) as Row[];
        return rows.map((r) => ({
            item: r.item as string,
            repo: r.repo as string,
            until: (r.until ?? null) as string | null,
            createdAt: r.created_at as string,
        }));
    }

    // Dismisses an item (`until` null) or snoozes it, for one account; an account keeps at
    // most `max`, the oldest go first.
    async markNow(
        user: string,
        repo: string,
        item: string,
        until: string | null,
        max: number,
    ): Promise<void> {
        this.transaction(() => {
            this.db
                .prepare(
                    "INSERT INTO now_marks VALUES (?, ?, ?, ?, ?) " +
                        "ON CONFLICT (user_id, repo, item) " +
                        "DO UPDATE SET until = excluded.until, created_at = excluded.created_at",
                )
                .run(user, item, repo, until, new Date().toISOString());
            this.db
                .prepare(
                    "DELETE FROM now_marks WHERE user_id = ? AND rowid NOT IN (SELECT rowid FROM " +
                        "now_marks WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)",
                )
                .run(user, user, max);
        });
    }

    // Brings a dismissed or snoozed item of a project back; false when it was neither.
    async unmarkNow(user: string, repo: string, item: string): Promise<boolean> {
        const deleted = this.db
            .prepare("DELETE FROM now_marks WHERE user_id = ? AND repo = ? AND item = ?")
            .run(user, repo, item);
        return Number(deleted.changes) > 0;
    }

    // Deletes the snoozes that ended by `at` and the dismissals made before `dismissedBefore`;
    // returns the projects whose pages they change.
    async endNowMarks(at: string, dismissedBefore: string): Promise<string[]> {
        const ended =
            "FROM now_marks WHERE (until IS NOT NULL AND until <= ?) OR " +
            "(until IS NULL AND created_at < ?)";
        return this.transaction(() => {
            const repos = this.db
                .prepare(`SELECT DISTINCT repo ${ended} ORDER BY repo`)
                .all(at, dismissedBefore) as Row[];
            this.db.prepare(`DELETE ${ended}`).run(at, dismissedBefore);
            return repos.map((r) => r.repo as string);
        });
    }

    // Saved settings by name; null deletes one.
    async settings(): Promise<Record<string, string>> {
        const rows = this.db.prepare("SELECT name, value FROM settings").all() as Row[];
        return Object.fromEntries(rows.map((r) => [r.name as string, r.value as string]));
    }

    async saveSettings(values: Record<string, string | null>): Promise<void> {
        const now = new Date().toISOString();
        this.transaction(() => {
            for (const [name, value] of Object.entries(values)) {
                if (value === null)
                    this.db.prepare("DELETE FROM settings WHERE name = ?").run(name);
                else
                    this.db
                        .prepare(
                            "INSERT INTO settings VALUES (?, ?, ?) ON CONFLICT (name) " +
                                "DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                        )
                        .run(name, value, now);
            }
        });
    }

    // A task or run left running by a crashed process would never finish; it fails on the next
    // start, and so does the step it was in.
    async failInterrupted(): Promise<number> {
        const now = new Date().toISOString();
        const error = "interrupted by restart";
        return this.transaction(() => {
            const tasks = this.db
                .prepare(
                    "UPDATE tasks SET status = 'failed', error = ?, updated_at = ? " +
                        "WHERE status = 'running'",
                )
                .run(error, now);
            const running = this.db
                .prepare("SELECT * FROM workflow_runs WHERE status = 'running'")
                .all() as Row[];
            for (const run of running.map(toRun))
                this.patchRun(run.id, {
                    status: "failed",
                    error,
                    steps: run.steps.map((s) =>
                        s.status === "running"
                            ? { ...s, status: "failed", finishedAt: now, error }
                            : s,
                    ),
                });
            return Number(tasks.changes) + running.length;
        });
    }

    async createAutomation(
        input: AutomationInput,
        author: string | null = null,
        builtin: Builtin | null = null,
    ): Promise<Automation> {
        const id = newId();
        this.db
            .prepare(
                "INSERT INTO automations (id, name, cron, workflow, repo, title, body, agent, " +
                    "model, effort, skill, integrations, run_if, enabled, created_at, author, builtin) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
                id,
                input.name,
                input.cron,
                input.workflow,
                input.repo,
                input.title,
                input.body,
                input.agent,
                input.model ?? null,
                input.effort ?? null,
                input.skill,
                input.integrations && JSON.stringify(input.integrations),
                input.condition ?? null,
                input.enabled ? 1 : 0,
                new Date().toISOString(),
                author,
                builtin,
            );
        return this.readAutomation(id) as Automation;
    }

    private readAutomation(id: string): Automation | undefined {
        const row = this.db.prepare("SELECT * FROM automations WHERE id = ?").get(id);
        return row ? toAutomation(row as Row) : undefined;
    }

    async automation(id: string): Promise<Automation | undefined> {
        return this.readAutomation(id);
    }

    async automations(): Promise<Automation[]> {
        const rows = this.db.prepare("SELECT * FROM automations ORDER BY created_at, id").all();
        return (rows as Row[]).map(toAutomation);
    }

    async updateAutomation(id: string, input: AutomationInput): Promise<Automation | undefined> {
        this.db
            .prepare(
                "UPDATE automations SET name = ?, cron = ?, workflow = ?, repo = ?, title = ?, " +
                    "body = ?, agent = ?, model = ?, effort = ?, skill = ?, integrations = ?, " +
                    "run_if = ?, enabled = ? " +
                    "WHERE id = ?",
            )
            .run(
                input.name,
                input.cron,
                input.workflow,
                input.repo,
                input.title,
                input.body,
                input.agent,
                input.model ?? null,
                input.effort ?? null,
                input.skill,
                input.integrations && JSON.stringify(input.integrations),
                input.condition ?? null,
                input.enabled ? 1 : 0,
                id,
            );
        return this.readAutomation(id);
    }

    // Gives an automation without an author one; one with an author keeps it.
    async adoptAutomation(id: string, author: string): Promise<boolean> {
        const sql = "UPDATE automations SET author = ? WHERE id = ? AND author IS NULL";
        return Number(this.db.prepare(sql).run(author, id).changes) > 0;
    }

    async deleteAutomation(id: string): Promise<boolean> {
        return Number(this.db.prepare("DELETE FROM automations WHERE id = ?").run(id).changes) > 0;
    }

    async automationsOf(workflow: string): Promise<Automation[]> {
        const rows = this.db.prepare("SELECT * FROM automations WHERE workflow = ?").all(workflow);
        return (rows as Row[]).map(toAutomation);
    }

    // Queues the automation's task or workflow run. With a slot (the scheduled minute) only an
    // enabled automation runs and only once per slot; the slot is stored in the same transaction
    // as the job, so a restart within that minute cannot queue it again.
    async runAutomation(id: string, slot?: string): Promise<Task | WorkflowRun | undefined> {
        const now = new Date().toISOString();
        return this.transaction(() => {
            const claimed = slot
                ? this.db
                      .prepare(
                          "UPDATE automations SET last_slot = ?, last_run_at = ? WHERE id = ? " +
                              "AND enabled = 1 AND (last_slot IS NULL OR last_slot < ?)",
                      )
                      .run(slot, now, id, slot)
                : this.db
                      .prepare("UPDATE automations SET last_run_at = ? WHERE id = ?")
                      .run(now, id);
            const a = Number(claimed.changes) ? this.readAutomation(id) : undefined;
            return a && (a.workflow ? this.queueAutomationRun(a) : this.queueAutomationTask(a));
        });
    }

    private queueAutomationTask(a: Automation): Task {
        return this.insertTask({
            repo: a.repo as string,
            title: a.title as string,
            body: a.body ?? "",
            agent: a.agent ?? "claude",
            model: a.model,
            effort: a.effort,
            skill: a.skill,
            integrations: a.integrations ?? [],
            automation: a.id,
            author: a.author,
        }) as Task;
    }

    private queueAutomationRun(a: Automation): WorkflowRun {
        const workflow = this.readWorkflow(a.workflow as string);
        if (!workflow) throw new Error(`workflow ${a.workflow} of automation ${a.id} is gone`);
        return this.insertRun(workflow, a.id, a.author);
    }

    async createWorkflow(input: WorkflowInput, author: string | null = null): Promise<Workflow> {
        const id = newId();
        const now = new Date().toISOString();
        this.db
            .prepare(
                "INSERT INTO workflows (id, name, description, repo, definition, author, " +
                    "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
                id,
                input.name,
                input.description ?? "",
                input.repo,
                JSON.stringify(input.definition),
                author,
                now,
                now,
            );
        return this.readWorkflow(id) as Workflow;
    }

    private readWorkflow(id: string): Workflow | undefined {
        const row = this.db.prepare("SELECT * FROM workflows WHERE id = ?").get(id);
        return row ? toWorkflow(row as Row) : undefined;
    }

    async workflow(id: string): Promise<Workflow | undefined> {
        return this.readWorkflow(id);
    }

    async workflows(): Promise<Workflow[]> {
        const rows = this.db.prepare("SELECT * FROM workflows ORDER BY created_at, id").all();
        return (rows as Row[]).map(toWorkflow);
    }

    async updateWorkflow(id: string, input: WorkflowInput): Promise<Workflow | undefined> {
        this.db
            .prepare(
                "UPDATE workflows SET name = ?, description = ?, repo = ?, definition = ?, " +
                    "updated_at = ? WHERE id = ?",
            )
            .run(
                input.name,
                input.description ?? "",
                input.repo,
                JSON.stringify(input.definition),
                new Date().toISOString(),
                id,
            );
        return this.readWorkflow(id);
    }

    async deleteWorkflow(id: string): Promise<boolean> {
        return Number(this.db.prepare("DELETE FROM workflows WHERE id = ?").run(id).changes) > 0;
    }

    async createRun(
        workflow: RunTemplate,
        automation: string | null = null,
        author: string | null = null,
        retryOf: string | null = null,
        input: string | null = null,
        parentRun: string | null = null,
        thread: string | null = null,
        pick: RunPick = NO_PICK,
    ): Promise<WorkflowRun> {
        return this.insertRun(
            workflow,
            automation,
            author,
            retryOf,
            input,
            parentRun,
            thread,
            pick,
        );
    }

    private insertRun(
        workflow: RunTemplate,
        automation: string | null,
        author: string | null,
        retryOf: string | null = null,
        input: string | null = null,
        parentRun: string | null = null,
        thread: string | null = null,
        pick: RunPick = NO_PICK,
    ): WorkflowRun {
        const id = newId();
        const now = creationTime();
        this.db
            .prepare(
                "INSERT INTO workflow_runs (id, workflow, name, repo, definition, automation, " +
                    "author, retry_of, input, parent_run, thread, agent, model, effort, status, " +
                    "created_at, updated_at) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
            )
            .run(
                id,
                workflow.id,
                workflow.name,
                workflow.repo,
                JSON.stringify(workflow.definition),
                automation,
                author,
                retryOf,
                input,
                parentRun,
                thread,
                pick.agent,
                pick.model,
                pick.effort,
                now,
                now,
            );
        return this.readRun(id) as WorkflowRun;
    }

    private readRun(id: string): WorkflowRun | undefined {
        const row = this.db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(id);
        return row ? this.withRefs([toRun(row as Row)])[0] : undefined;
    }

    async run(id: string): Promise<WorkflowRun | undefined> {
        return this.readRun(id);
    }

    // The first run of a thread and its continuations, oldest first.
    async threadRuns(thread: string): Promise<WorkflowRun[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM workflow_runs WHERE id = ? OR thread = ? ORDER BY created_at, id",
            )
            .all(thread, thread) as Row[];
        return this.withRefs(rows.map(toRun));
    }

    async runs(limit = 100): Promise<RunSummary[]> {
        const rows = this.db
            .prepare("SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT ?")
            .all(limit) as Row[];
        return this.withRefs(rows.map(toSummary));
    }

    async updateRun(id: string, patch: RunPatch): Promise<void> {
        this.patchRun(id, patch);
    }

    // A waiting run back in the queue with what ended its wait, or a failed one to go on from its
    // failed step; false when it was not in that status, so a second answer or a timeout after an
    // answer changes nothing.
    async resumeRun(id: string, state: RunState, from = "waiting"): Promise<boolean> {
        const resumed = this.db
            .prepare(
                "UPDATE workflow_runs SET status = 'queued', state = ?, error = NULL, updated_at = ? " +
                    "WHERE id = ? AND status = ?",
            )
            .run(JSON.stringify(state), new Date().toISOString(), id, from);
        return Number(resumed.changes) > 0;
    }

    // A waiting run cancelled in one step; false when it was not waiting.
    async cancelWaiting(id: string, error: string): Promise<boolean> {
        const cancelled = this.db
            .prepare(
                "UPDATE workflow_runs SET status = 'cancelled', error = ?, updated_at = ? " +
                    "WHERE id = ? AND status = 'waiting'",
            )
            .run(error, new Date().toISOString(), id);
        return Number(cancelled.changes) > 0;
    }

    async waitingRuns(): Promise<WorkflowRun[]> {
        const rows = this.db
            .prepare("SELECT * FROM workflow_runs WHERE status = 'waiting' ORDER BY created_at")
            .all() as Row[];
        return this.withRefs(rows.map(toRun));
    }

    // The folders (thread, else id) of the runs that have not ended: queued, running or waiting.
    async openRunFolders(): Promise<string[]> {
        const sql =
            "SELECT DISTINCT COALESCE(thread, id) AS folder FROM workflow_runs " +
            "WHERE status IN ('queued', 'running', 'waiting')";
        return (this.db.prepare(sql).all() as Row[]).map((r) => String(r.folder));
    }

    private patchRun(id: string, patch: RunPatch): void {
        const { sql, values } = runSets(patch);
        if (!sql) return;
        this.db
            .prepare(`UPDATE workflow_runs SET ${sql}, updated_at = ? WHERE id = ?`)
            .run(...values, new Date().toISOString(), id);
    }

    // The pull request and issue of each job, with their last known state: one read of the
    // projects and one of github_refs for the whole list.
    private withRefs<
        T extends { repo: string; prUrl: string | null; refs: JobRefs } & Partial<
            Pick<Task, "issue" | "reviewPr">
        >,
    >(jobs: T[]): T[] {
        if (!jobs.length) return jobs;
        const githubs = new Map(
            (
                this.db
                    .prepare(
                        "SELECT id, github FROM repos WHERE id IN (SELECT value FROM json_each(?))",
                    )
                    .all(JSON.stringify([...new Set(jobs.map((job) => job.repo))])) as Row[]
            ).map((r) => [r.id as string, (r.github ?? null) as string | null]),
        );
        const wanted = jobs.map((job) => this.refsOf(job, githubs.get(job.repo) ?? null));
        const keys = wanted.flatMap((refs) =>
            [refs.pr, refs.issue].flatMap((ref) => (ref ? [refKey(ref.github, ref.number)] : [])),
        );
        if (!keys.length) return jobs;
        const stored = new Map(
            (
                this.db
                    .prepare(
                        "SELECT * FROM github_refs WHERE ref IN (SELECT value FROM json_each(?))",
                    )
                    .all(JSON.stringify([...new Set(keys)])) as Row[]
            ).map((r) => [r.ref as string, toRef(r)]),
        );
        const known = (ref: Reference | null) =>
            ref ? (stored.get(refKey(ref.github, ref.number)) ?? ref) : null;
        return jobs.map((job, i) => {
            const refs = wanted[i] as JobRefs;
            return refs.pr || refs.issue
                ? { ...job, refs: { pr: known(refs.pr), issue: known(refs.issue) } }
                : job;
        });
    }

    // The pull request a job opened, else the one a review task reviews, and a task's issue.
    private refsOf(
        job: { prUrl: string | null; issue?: number | null; reviewPr?: number | null },
        github: string | null,
    ): JobRefs {
        const opened = refOfUrl(job.prUrl);
        const pr =
            opened?.kind === "pr"
                ? unread(opened.github, "pr", opened.number)
                : github && job.reviewPr
                  ? unread(github, "pr", job.reviewPr)
                  : null;
        const issue = github && job.issue ? unread(github, "issue", job.issue) : null;
        return { pr, issue };
    }

    // The references of the tasks not archived and of the runs, with their last known state,
    // each once.
    async trackedReferences(): Promise<Reference[]> {
        // Only the columns that name a reference: the rows' logs and definitions are large.
        const tasks = this.db
            .prepare(
                "SELECT repo, pr_url, issue, review_pr FROM tasks WHERE archived_at IS NULL AND " +
                    "(pr_url IS NOT NULL OR issue IS NOT NULL OR review_pr IS NOT NULL)",
            )
            .all() as Row[];
        const runs = this.db
            .prepare("SELECT repo, pr_url FROM workflow_runs WHERE pr_url IS NOT NULL")
            .all() as Row[];
        const jobs = this.withRefs(
            [...tasks, ...runs].map((r) => ({
                repo: r.repo as string,
                prUrl: (r.pr_url ?? null) as string | null,
                issue: num(r.issue),
                reviewPr: num(r.review_pr),
                refs: NO_REFS,
            })),
        );
        const found = new Map<string, Reference>();
        for (const job of jobs)
            for (const ref of [job.refs.pr, job.refs.issue])
                if (ref) found.set(refKey(ref.github, ref.number), ref);
        return [...found.values()];
    }

    async reference(github: string, number: number): Promise<Reference | undefined> {
        const row = this.db
            .prepare("SELECT * FROM github_refs WHERE ref = ?")
            .get(refKey(github, number)) as Row | undefined;
        return row && toRef(row);
    }

    // Stores what reads of GitHub told, all at `at`, and returns the references whose state
    // changed (or that were not known before), and once in every REF_FRESH_MS the others too,
    // so the time a view says it was checked does not fall far behind. A field the read left
    // undefined keeps its value.
    async saveReferences(reads: RefRead[], at = new Date().toISOString()): Promise<Reference[]> {
        if (!reads.length) return [];
        return this.transaction(() => {
            const changed: Reference[] = [];
            const get = this.db.prepare("SELECT * FROM github_refs WHERE ref = ?");
            const put = this.db.prepare(
                "INSERT INTO github_refs (ref, github, kind, number, url, state, title, checks, " +
                    "review, merge_state, merged_at, closed_at, checked_at, changed_at, asks) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
                    "ON CONFLICT (ref) DO UPDATE SET github = excluded.github, kind = excluded.kind, " +
                    "url = excluded.url, state = excluded.state, title = excluded.title, " +
                    "checks = excluded.checks, review = excluded.review, " +
                    "merge_state = excluded.merge_state, merged_at = excluded.merged_at, " +
                    "closed_at = excluded.closed_at, checked_at = excluded.checked_at, " +
                    "changed_at = excluded.changed_at, asks = excluded.asks",
            );
            for (const read of reads) {
                const key = refKey(read.github, read.number);
                const row = get.get(key) as Row | undefined;
                const before = row ? toRef(row) : null;
                // A pull request cannot be deleted: one GitHub no longer finds was moved or its
                // repository closed to OLIMP, and what was known of it stays. An issue can be.
                if (
                    read.state === "missing" &&
                    before?.kind === "pr" &&
                    before.state &&
                    before.state !== "missing"
                )
                    continue;
                const keep = <K extends "checks" | "review" | "merge" | "mergedAt" | "closedAt">(
                    field: K,
                ) =>
                    read[field] === undefined ? (before?.[field] ?? null) : (read[field] ?? null);
                const next: Reference = {
                    github: read.github,
                    kind: read.kind,
                    number: read.number,
                    url: read.url,
                    state: read.state,
                    title: read.title,
                    checks: read.kind === "issue" ? null : keep("checks"),
                    review: read.kind === "issue" ? null : keep("review"),
                    // Whether it merges is a question only while it is open.
                    merge: read.state === "open" || read.state === "draft" ? keep("merge") : null,
                    mergedAt: read.kind === "issue" ? null : keep("mergedAt"),
                    closedAt:
                        read.kind === "pr" && read.state === "closed" ? keep("closedAt") : null,
                    checkedAt: at,
                    changedAt: at,
                };
                // What the Now page tells apart: a pull request's ask (a pass through an unknown
                // merge state or pending checks keeps the one before), an issue's state.
                const askedBefore = before
                    ? ((row?.asks as RefAsk | undefined) ?? askOf(before))
                    : null;
                const asks = next.kind === "pr" ? (askOf(next) ?? askedBefore) : null;
                const same =
                    next.kind === "pr" ? asks === askedBefore : before?.state === next.state;
                if (before && same) next.changedAt = before.changedAt;
                put.run(
                    key,
                    next.github,
                    next.kind,
                    next.number,
                    next.url,
                    next.state as string,
                    next.title as string,
                    next.checks,
                    next.review,
                    next.merge,
                    next.mergedAt,
                    next.closedAt,
                    at,
                    next.changedAt,
                    asks,
                );
                const fields = ["kind", "state", "title", "checks", "review", "merge"] as const;
                // Once in each window of REF_FRESH_MS, wherever the reads fall in it.
                const window = (iso: string) => Math.floor(Date.parse(iso) / REF_FRESH_MS);
                const stale = !before?.checkedAt || window(at) !== window(before.checkedAt);
                if (!before || stale || fields.some((field) => before[field] !== next[field]))
                    changed.push(next);
            }
            return changed;
        });
    }

    async addAgentEvent(source: EventSource, event: AgentEventInput): Promise<AgentEvent> {
        const at = new Date().toISOString();
        const added = this.db.prepare(INSERT_EVENT).run(...eventValues(source, event, at));
        return {
            seq: Number(added.lastInsertRowid),
            ...source,
            ...event,
            detail: event.detail ?? null,
            createdAt: at,
        };
    }

    // The trace of a task, or of every agent step of a run, in order.
    async agentEvents(of: { task: string } | { run: string }): Promise<AgentEvent[]> {
        const { sql, value } = eventsSql(of);
        return (this.db.prepare(sql).all(value) as Row[]).map(toAgentEvent);
    }

    // Deletes events older than `before` (an ISO time); returns how many.
    async purgeAgentEvents(before: string): Promise<number> {
        const sql = "DELETE FROM agent_events WHERE created_at < ?";
        return Number(this.db.prepare(sql).run(before).changes);
    }

    // Usage of the tasks and runs queued since `since` (an ISO time) that ran an agent, by group.
    async costs(group: CostGroup, since: string): Promise<CostRow[]> {
        if (group === "model") {
            const rows = (sql: string) => this.db.prepare(sql).all(since) as Row[];
            return toModelCosts(rows(MODEL_COSTS_SQL.tasks), rows(MODEL_COSTS_SQL.runs));
        }
        return (this.db.prepare(costsSql(group)).all(since, since) as Row[]).map(toCostRow);
    }

    async addNotes(repo: string, texts: string[], source: NoteSource): Promise<Note[]> {
        const now = new Date().toISOString();
        const insert = this.db.prepare(
            "INSERT INTO notes (id, repo, text, task, run, node, author, created_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const author = source.author ?? null;
        return this.transaction(() =>
            texts.map((text) => {
                const id = newId();
                insert.run(id, repo, text, source.task, source.run, source.node, author, now);
                return this.readNote(id) as Note;
            }),
        );
    }

    private readNote(id: string): Note | undefined {
        const row = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(id);
        return row ? toNote(row as Row) : undefined;
    }

    async note(id: string): Promise<Note | undefined> {
        return this.readNote(id);
    }

    // Newest first; the notes of one step share a timestamp, so insertion order breaks the tie.
    async notes(repo: string | null, limit = 500): Promise<Note[]> {
        const order = "ORDER BY created_at DESC, seq DESC LIMIT ?";
        const rows = repo
            ? this.db.prepare(`SELECT * FROM notes WHERE repo = ? ${order}`).all(repo, limit)
            : this.db.prepare(`SELECT * FROM notes ${order}`).all(limit);
        return (rows as Row[]).map(toNote);
    }

    async deleteNote(id: string): Promise<boolean> {
        return Number(this.db.prepare("DELETE FROM notes WHERE id = ?").run(id).changes) > 0;
    }

    private readPages(repo: string, slug?: string): MemoryPage[] {
        const sql = memorySql(slug !== undefined);
        const args = slug === undefined ? [repo] : [repo, slug];
        const rows = (query: string) => this.db.prepare(query).all(...args) as Row[];
        return toMemoryPages(rows(sql.pages), rows(sql.sections), rows(sql.sources));
    }

    // Every page of the repository with its sections in order, pages by slug.
    async memoryPages(repo: string): Promise<MemoryPage[]> {
        return this.readPages(repo);
    }

    async memoryPage(repo: string, slug: string): Promise<MemoryPage | undefined> {
        return this.readPages(repo, slug)[0];
    }

    // Notes of the repository that no section cites, newest first (or oldest), and how many there are.
    async unwovenNotes(
        repo: string,
        limit = 500,
        oldestFirst = false,
    ): Promise<{ total: number; notes: Note[] }> {
        const count = this.db.prepare(UNWOVEN_COUNT).get(repo) as Row;
        const rows = this.db
            .prepare(oldestFirst ? OLDEST_UNWOVEN : UNWOVEN_NOTES)
            .all(repo, limit) as Row[];
        return { total: Number(count.total), notes: rows.map(toNote) };
    }

    // Undefined when the repository already has a page with that slug.
    async createMemoryPage(
        repo: string,
        input: MemoryPageInput,
        source: NoteSource,
    ): Promise<MemoryPage | undefined> {
        const now = new Date().toISOString();
        const added = this.db
            .prepare(
                "INSERT INTO memory_pages (repo, slug, title, description, kind, version, task, " +
                    "run, node, author, created_at, updated_at) " +
                    "VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            )
            .run(
                repo,
                input.slug,
                input.title,
                input.description,
                input.kind,
                source.task,
                source.run,
                source.node,
                source.author ?? null,
                now,
                now,
            );
        return Number(added.changes) ? this.readPages(repo, input.slug)[0] : undefined;
    }

    // The writes below change a record only while it still has `version`; otherwise, and when it
    // does not exist, they return undefined and change nothing.
    async updateMemoryPage(
        repo: string,
        input: MemoryPageInput,
        version: number,
        source: NoteSource,
    ): Promise<MemoryPage | undefined> {
        const updated = this.db
            .prepare(
                "UPDATE memory_pages SET title = ?, description = ?, kind = ?, " +
                    "version = version + 1, task = ?, run = ?, node = ?, author = ?, " +
                    "updated_at = ? WHERE repo = ? AND slug = ? AND version = ?",
            )
            .run(
                input.title,
                input.description,
                input.kind,
                source.task,
                source.run,
                source.node,
                source.author ?? null,
                new Date().toISOString(),
                repo,
                input.slug,
                version,
            );
        return Number(updated.changes) ? this.readPages(repo, input.slug)[0] : undefined;
    }

    private readSection(repo: string, slug: string, heading: string): MemorySection | undefined {
        const row = this.db
            .prepare("SELECT * FROM memory_sections WHERE repo = ? AND page = ? AND heading = ?")
            .get(repo, slug, heading) as Row | undefined;
        if (!row) return undefined;
        const sources = this.db
            .prepare("SELECT note FROM memory_sources WHERE section = ? ORDER BY position")
            .all(row.id) as Row[];
        return toMemorySection(
            row,
            sources.map((s) => s.note as string),
        );
    }

    private cite(section: string, sources: string[]): void {
        this.db.prepare("DELETE FROM memory_sources WHERE section = ?").run(section);
        const insert = this.db.prepare(
            "INSERT INTO memory_sources (section, note, position) VALUES (?, ?, ?)",
        );
        for (const [i, note] of sources.entries()) insert.run(section, note, i);
    }

    // Appends a section; undefined when the page is missing or already has the heading.
    async addMemorySection(
        repo: string,
        slug: string,
        input: MemorySectionInput,
        source: NoteSource,
    ): Promise<MemorySection | undefined> {
        return this.transaction(() => {
            const page = this.db
                .prepare(
                    "SELECT (SELECT COALESCE(MAX(position), 0) FROM memory_sections " +
                        "WHERE repo = p.repo AND page = p.slug) AS last_position FROM memory_pages p " +
                        "WHERE p.repo = ? AND p.slug = ?",
                )
                .get(repo, slug) as Row | undefined;
            if (!page) return undefined;
            const id = newId();
            const added = this.db
                .prepare(
                    "INSERT INTO memory_sections (id, repo, page, position, heading, body, " +
                        "version, task, run, node, author, updated_at) " +
                        "VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                )
                .run(
                    id,
                    repo,
                    slug,
                    Number(page.last_position) + 1,
                    input.heading,
                    input.body,
                    source.task,
                    source.run,
                    source.node,
                    source.author ?? null,
                    new Date().toISOString(),
                );
            if (!Number(added.changes)) return undefined;
            this.cite(id, input.sources);
            return this.readSection(repo, slug, input.heading);
        });
    }

    async updateMemorySection(
        repo: string,
        slug: string,
        input: MemorySectionInput,
        version: number,
        source: NoteSource,
    ): Promise<MemorySection | undefined> {
        return this.transaction(() => {
            const updated = this.db
                .prepare(
                    "UPDATE memory_sections SET body = ?, version = version + 1, task = ?, " +
                        "run = ?, node = ?, author = ?, updated_at = ? " +
                        "WHERE repo = ? AND page = ? AND heading = ? AND version = ? RETURNING id",
                )
                .get(
                    input.body,
                    source.task,
                    source.run,
                    source.node,
                    source.author ?? null,
                    new Date().toISOString(),
                    repo,
                    slug,
                    input.heading,
                    version,
                ) as Row | undefined;
            if (!updated) return undefined;
            this.cite(updated.id as string, input.sources);
            return this.readSection(repo, slug, input.heading);
        });
    }

    // Managers. A manager's token is kept only as its hash; everything of a manager goes with it.
    async createManager(
        input: ManagerInput,
        author: string | null,
        tokenHash: string,
    ): Promise<Manager> {
        const id = newId();
        const now = new Date().toISOString();
        this.db
            .prepare(
                "INSERT INTO managers (id, name, character, goal, instructions, projects, " +
                    "cadence, agent, model, effort, author, token_hash, next_check_at, " +
                    "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
                id,
                input.name,
                input.character,
                input.goal,
                input.instructions,
                JSON.stringify(input.projects),
                input.cadence,
                input.agent,
                input.model,
                input.effort,
                author,
                tokenHash,
                now,
                now,
                now,
            );
        return (await this.manager(id)) as Manager;
    }

    async manager(id: string): Promise<Manager | undefined> {
        const row = this.db.prepare("SELECT * FROM managers WHERE id = ?").get(id) as
            | Row
            | undefined;
        return row ? toManager(row) : undefined;
    }

    // Every manager, or only an account's (`author`, null for those made without accounts).
    async managers(author?: string | null): Promise<Manager[]> {
        const rows = (
            author === undefined
                ? this.db.prepare("SELECT * FROM managers ORDER BY created_at, id").all()
                : author === null
                  ? this.db
                        .prepare(
                            "SELECT * FROM managers WHERE author IS NULL ORDER BY created_at, id",
                        )
                        .all()
                  : this.db
                        .prepare("SELECT * FROM managers WHERE author = ? ORDER BY created_at, id")
                        .all(author)
        ) as Row[];
        return rows.map(toManager);
    }

    async managerByToken(tokenHash: string): Promise<Manager | undefined> {
        const row = this.db.prepare("SELECT * FROM managers WHERE token_hash = ?").get(tokenHash) as
            | Row
            | undefined;
        return row ? toManager(row) : undefined;
    }

    // Another agent cannot resume the session of the one before, and a session keeps the name,
    // goal and instructions it was started with: a change of any of them starts a new one.
    async updateManager(id: string, input: ManagerInput): Promise<Manager | undefined> {
        this.db
            .prepare(
                "UPDATE managers SET name = ?, character = ?, goal = ?, instructions = ?, " +
                    "projects = ?, cadence = ?, model = ?, effort = ?, " +
                    "session_id = CASE WHEN agent = ? AND name = ? AND goal = ? AND " +
                    "instructions = ? THEN session_id ELSE NULL END, agent = ?, " +
                    "updated_at = ? WHERE id = ?",
            )
            .run(
                input.name,
                input.character,
                input.goal,
                input.instructions,
                JSON.stringify(input.projects),
                input.cadence,
                input.model,
                input.effort,
                input.agent,
                input.name,
                input.goal,
                input.instructions,
                input.agent,
                new Date().toISOString(),
                id,
            );
        return this.manager(id);
    }

    // The manager as it was, or undefined when there was none.
    async deleteManager(id: string): Promise<Manager | undefined> {
        const manager = await this.manager(id);
        if (!manager) return undefined;
        return this.transaction(() => {
            for (const table of [
                "manager_messages",
                "manager_cards",
                "manager_questions",
                "manager_tasks",
            ])
                this.db.prepare(`DELETE FROM ${table} WHERE manager = ?`).run(id);
            this.db.prepare("DELETE FROM managers WHERE id = ?").run(id);
            return manager;
        });
    }

    // What a turn or a look leaves for the next one.
    async saveManagerState(
        id: string,
        patch: Partial<
            Pick<Manager, "sessionId" | "seenKeys" | "failures" | "nextCheckAt" | "checkedAt">
        >,
    ): Promise<void> {
        const columns: Record<string, string> = {
            sessionId: "session_id",
            seenKeys: "seen_keys",
            failures: "failures",
            nextCheckAt: "next_check_at",
            checkedAt: "checked_at",
        };
        const sets: string[] = [];
        const values: (string | number | null)[] = [];
        for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) continue;
            sets.push(`${columns[key]} = ?`);
            values.push(Array.isArray(value) ? JSON.stringify(value) : value);
        }
        if (!sets.length) return;
        this.db.prepare(`UPDATE managers SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
    }

    // Marks a turn as running (a kind, with the ids of the messages it took) or over (null).
    async setManagerTurn(
        id: string,
        kind: ManagerTurnKind | null,
        messages: string[] = [],
    ): Promise<void> {
        this.db
            .prepare(
                "UPDATE managers SET turn_kind = ?, turn_started_at = ?, turn_messages = ? " +
                    "WHERE id = ?",
            )
            .run(
                kind,
                kind ? new Date().toISOString() : null,
                kind ? JSON.stringify(messages) : null,
                id,
            );
    }

    async addManagerMessage(manager: string, input: ManagerMessageInput): Promise<ManagerMessage> {
        const id = newId();
        this.db
            .prepare(
                "INSERT INTO manager_messages (id, manager, role, text, notice, ref, author, " +
                    "status, cost_usd, input_tokens, output_tokens, duration_ms, tools, " +
                    "created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
                id,
                manager,
                input.role,
                input.text,
                input.notice ?? null,
                input.ref ?? null,
                input.author ?? null,
                input.queued ? "queued" : null,
                input.costUsd ?? null,
                input.inputTokens ?? null,
                input.outputTokens ?? null,
                input.durationMs ?? null,
                input.tools?.length ? JSON.stringify(input.tools) : null,
                new Date().toISOString(),
            );
        return toManagerMessage(
            this.db.prepare("SELECT * FROM manager_messages WHERE id = ?").get(id) as Row,
        );
    }

    // The newest `limit` messages before `before` (a seq), oldest first.
    async managerMessages(
        manager: string,
        limit: number,
        before?: number,
    ): Promise<ManagerMessage[]> {
        const rows = this.db
            .prepare(
                "SELECT * FROM manager_messages WHERE manager = ? AND seq < ? " +
                    "ORDER BY seq DESC LIMIT ?",
            )
            .all(manager, before ?? Number.MAX_SAFE_INTEGER, limit) as Row[];
        return rows.map(toManagerMessage).reverse();
    }

    // The newest message of one of these roles, or undefined.
    async latestManagerMessage(
        manager: string,
        roles: string[],
    ): Promise<ManagerMessage | undefined> {
        const row = this.db
            .prepare(
                "SELECT * FROM manager_messages WHERE manager = ? AND " +
                    "role IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT 1",
            )
            .get(manager, JSON.stringify(roles)) as Row | undefined;
        return row ? toManagerMessage(row) : undefined;
    }

    // How many queued messages of these roles wait for a turn.
    async queuedManagerMessages(manager: string, roles: string[]): Promise<number> {
        const row = this.db
            .prepare(
                "SELECT COUNT(*) AS n FROM manager_messages WHERE manager = ? AND " +
                    "status = 'queued' AND role IN (SELECT value FROM json_each(?))",
            )
            .get(manager, JSON.stringify(roles)) as Row;
        return Number(row.n);
    }

    // The queued messages (of `roles` only, when given), in order, now taken by the turn that asks.
    async takeManagerMessages(manager: string, roles?: string[]): Promise<ManagerMessage[]> {
        const only = roles ? " AND role IN (SELECT value FROM json_each(?))" : "";
        const args = roles ? [manager, JSON.stringify(roles)] : [manager];
        return this.transaction(() => {
            const rows = this.db
                .prepare(
                    `SELECT * FROM manager_messages WHERE manager = ? AND status = 'queued'${only} ` +
                        "ORDER BY seq",
                )
                .all(...args) as Row[];
            this.db
                .prepare(
                    "UPDATE manager_messages SET status = 'taken' WHERE manager = ? AND " +
                        `status = 'queued'${only}`,
                )
                .run(...args);
            return rows.map((r) => ({ ...toManagerMessage(r), status: "taken" as const }));
        });
    }

    // Messages a failed turn took go back to the queue.
    async requeueManagerMessages(ids: string[]): Promise<void> {
        this.db
            .prepare(
                "UPDATE manager_messages SET status = 'queued' WHERE status = 'taken' AND " +
                    "id IN (SELECT value FROM json_each(?))",
            )
            .run(JSON.stringify(ids));
    }

    // After a restart: turns that were running end with a notice, OLIMP's events they took go back
    // to the queue (the person's messages do not: the notice asks to send them again), and cards
    // OLIMP was carrying out are undecided again (a person's approval reads GitHub again).
    // Returns those managers.
    async recoverManagers(): Promise<string[]> {
        const now = new Date().toISOString();
        return this.transaction(() => {
            const rows = this.db
                .prepare("SELECT id, turn_messages FROM managers WHERE turn_started_at IS NOT NULL")
                .all() as Row[];
            const requeue = this.db.prepare(
                "UPDATE manager_messages SET status = 'queued' WHERE manager = ? AND " +
                    "role = 'event' AND status = 'taken' AND " +
                    "id IN (SELECT value FROM json_each(?))",
            );
            for (const r of rows) requeue.run(r.id, r.turn_messages ?? "[]");
            const insert = this.db.prepare(
                "INSERT INTO manager_messages (id, manager, role, text, notice, created_at) " +
                    "VALUES (?, ?, 'notice', '', 'interrupted', ?)",
            );
            for (const r of rows) insert.run(newId(), r.id, now);
            this.db
                .prepare(
                    "UPDATE managers SET turn_kind = NULL, turn_started_at = NULL, " +
                        "turn_messages = NULL",
                )
                .run();
            this.db
                .prepare(
                    "UPDATE manager_cards SET status = 'pending', updated_at = ? " +
                        "WHERE status = 'approved'",
                )
                .run(now);
            return rows.map((r) => r.id as string);
        });
    }

    // A new card, unless the manager has one undecided for the same target: the same proposal
    // returns that one (`existing`), another one (a new head, method or version) replaces it.
    // `busy` while OLIMP carries the target's card out.
    async proposeManagerCard(
        manager: string,
        input: ManagerCardInput,
    ): Promise<
        | { card: ManagerCard; existing: boolean; replaced: ManagerCard | null }
        | { busy: ManagerCard }
    > {
        const now = new Date().toISOString();
        return this.transaction(() => {
            const open = this.db
                .prepare(
                    "SELECT * FROM manager_cards WHERE manager = ? AND target = ? AND " +
                        "status IN ('pending', 'approved')",
                )
                .get(manager, input.target) as Row | undefined;
            const before = open ? toManagerCard(open) : null;
            if (before?.status === "approved") return { busy: before };
            if (
                before &&
                before.sha === input.sha &&
                before.method === input.method &&
                before.version === input.version
            )
                return { card: before, existing: true, replaced: null };
            if (before)
                this.db
                    .prepare(
                        "UPDATE manager_cards SET status = 'dismissed', closed = 'replaced', " +
                            "updated_at = ? WHERE id = ?",
                    )
                    .run(now, before.id);
            const id = newId();
            this.db
                .prepare(
                    "INSERT INTO manager_cards (id, manager, kind, repo, target, title, reason, " +
                        "number, url, sha, method, automation, version, status, created_at, " +
                        "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
                )
                .run(
                    id,
                    manager,
                    input.kind,
                    input.repo,
                    input.target,
                    input.title,
                    input.reason,
                    input.number,
                    input.url,
                    input.sha,
                    input.method,
                    input.automation,
                    input.version,
                    now,
                    now,
                );
            const card = toManagerCard(
                this.db.prepare("SELECT * FROM manager_cards WHERE id = ?").get(id) as Row,
            );
            const replaced = before
                ? { ...before, status: "dismissed" as const, closed: "replaced" as const }
                : null;
            return { card, existing: false, replaced };
        });
    }

    async managerCard(id: string): Promise<ManagerCard | undefined> {
        const row = this.db.prepare("SELECT * FROM manager_cards WHERE id = ?").get(id) as
            | Row
            | undefined;
        return row ? toManagerCard(row) : undefined;
    }

    // A manager's cards, newest last; only those in `statuses` when given.
    async managerCards(manager: string, statuses?: string[]): Promise<ManagerCard[]> {
        const rows = (
            statuses
                ? this.db
                      .prepare(
                          "SELECT * FROM manager_cards WHERE manager = ? AND status IN " +
                              "(SELECT value FROM json_each(?)) ORDER BY created_at, id",
                      )
                      .all(manager, JSON.stringify(statuses))
                : this.db
                      .prepare(
                          "SELECT * FROM manager_cards WHERE manager = ? ORDER BY created_at, id",
                      )
                      .all(manager)
        ) as Row[];
        return rows.map(toManagerCard);
    }

    // Moves a card from one of `from` to `to` in one statement, so of two decisions only one
    // lands; undefined when the card was in none of them.
    async moveManagerCard(
        id: string,
        from: ManagerCard["status"][],
        to: ManagerCard["status"],
        patch: Partial<Pick<ManagerCard, "closed" | "error" | "decidedBy">> = {},
    ): Promise<ManagerCard | undefined> {
        const moved = this.db
            .prepare(
                "UPDATE manager_cards SET status = ?, closed = ?, error = ?, " +
                    "decided_by = COALESCE(?, decided_by), updated_at = ? " +
                    "WHERE id = ? AND status IN (SELECT value FROM json_each(?))",
            )
            .run(
                to,
                patch.closed ?? null,
                patch.error ?? null,
                patch.decidedBy ?? null,
                new Date().toISOString(),
                id,
                JSON.stringify(from),
            );
        return Number(moved.changes) ? this.managerCard(id) : undefined;
    }

    async addManagerQuestion(
        manager: string,
        question: string,
        options: ManagerQuestion["options"],
    ): Promise<ManagerQuestion> {
        const id = newId();
        this.db
            .prepare(
                "INSERT INTO manager_questions (id, manager, question, options, created_at) " +
                    "VALUES (?, ?, ?, ?, ?)",
            )
            .run(id, manager, question, JSON.stringify(options), new Date().toISOString());
        return (await this.managerQuestion(id)) as ManagerQuestion;
    }

    async managerQuestion(id: string): Promise<ManagerQuestion | undefined> {
        const row = this.db.prepare("SELECT * FROM manager_questions WHERE id = ?").get(id) as
            | Row
            | undefined;
        return row ? toManagerQuestion(row) : undefined;
    }

    // A manager's questions, newest last; only the unanswered ones with `open`.
    async managerQuestions(manager: string, open = false): Promise<ManagerQuestion[]> {
        const rows = this.db
            .prepare(
                `SELECT * FROM manager_questions WHERE manager = ?${open ? " AND answer IS NULL" : ""} ` +
                    "ORDER BY created_at, id",
            )
            .all(manager) as Row[];
        return rows.map(toManagerQuestion);
    }

    // The answer is written once: false when the question already has one.
    async answerManagerQuestion(id: string, answer: string, by: string | null): Promise<boolean> {
        const done = this.db
            .prepare(
                "UPDATE manager_questions SET answer = ?, answered_by = ?, answered_at = ? " +
                    "WHERE id = ? AND answer IS NULL",
            )
            .run(answer, by, new Date().toISOString(), id);
        return Number(done.changes) > 0;
    }

    // A task the manager started (`started`) or follows; following one it started keeps that.
    async trackManagerTask(manager: string, task: string, started: boolean): Promise<void> {
        this.db
            .prepare(
                "INSERT INTO manager_tasks (manager, task, started, created_at) VALUES (?, ?, ?, ?) " +
                    "ON CONFLICT (manager, task) DO UPDATE SET started = MAX(started, excluded.started)",
            )
            .run(manager, task, started ? 1 : 0, new Date().toISOString());
    }

    async untrackManagerTask(manager: string, task: string): Promise<boolean> {
        const done = this.db
            .prepare("DELETE FROM manager_tasks WHERE manager = ? AND task = ?")
            .run(manager, task);
        return Number(done.changes) > 0;
    }

    async managerTasks(manager: string): Promise<ManagerTask[]> {
        const rows = this.db
            .prepare("SELECT * FROM manager_tasks WHERE manager = ? ORDER BY created_at, task")
            .all(manager) as Row[];
        return rows.map((r) => ({
            task: r.task as string,
            started: Number(r.started) === 1,
            createdAt: r.created_at as string,
        }));
    }
}
