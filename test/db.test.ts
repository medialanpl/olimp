import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, mock, test } from "node:test";
import { databaseUrlProblem } from "../src/config.ts";
import { MIGRATIONS } from "../src/db/migrations.ts";
import { transaction } from "../src/db/sqlite.ts";
import type { ServerSpec } from "../src/integrations.ts";
import { Store } from "../src/store.ts";
import { parseDefinition } from "../src/workflows.ts";
import { chain, openStore } from "./fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-db-"));
after(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
const home = () => join(root, `home-${n++}`);
const stdio: ServerSpec = { kind: "stdio", command: "mcp", args: [], env: {} };
const ALL_MIGRATIONS = Array.from({ length: 39 }, (_, i) => i + 1);

test("the database is SQLite in OLIMP_HOME", async () => {
    const h = home();
    const store = await Store.open(h);
    assert.equal(store.description, `SQLite ${join(h, "olimp.db")}`);
    await store.close();
});

test("OLIMP_DATABASE_URL stops the start: MySQL is no longer supported", () => {
    assert.equal(databaseUrlProblem({}), null);
    assert.equal(databaseUrlProblem({ OLIMP_DATABASE_URL: "" }), null);
    const url = "mysql://olimp:db-s3cret@127.0.0.1:3306/olimp";
    const problem = databaseUrlProblem({ OLIMP_DATABASE_URL: url }) ?? "";
    assert.match(
        problem,
        /OLIMP_DATABASE_URL is set, but MySQL and MariaDB are no longer supported/,
    );
    assert.ok(!problem.includes("db-s3cret"), problem);
    // The whole start: it fails before it opens (and so creates) an empty SQLite database.
    const h = home();
    const started = spawnSync(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
        env: { ...process.env, OLIMP_HOME: h, OLIMP_DATABASE_URL: url, OLIMP_PORT: "1" },
        encoding: "utf8",
        timeout: 30_000,
    });
    assert.equal(started.status, 1, started.stderr);
    assert.match(started.stderr, /OLIMP does not start: OLIMP_DATABASE_URL is set, but MySQL/);
    assert.ok(!`${started.stdout}${started.stderr}`.includes("db-s3cret"));
    assert.equal(existsSync(join(h, "olimp.db")), false);
});

test("a SQLite transaction refuses asynchronous work, which would commit before it ended", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (x INTEGER)");
    const one = transaction(db, () => {
        db.exec("INSERT INTO t VALUES (1)");
        return 1;
    });
    assert.equal(one, 1);
    // @ts-expect-error the callback returns a Promise
    const refused = () => transaction(db, async () => 2);
    assert.equal(typeof refused, "function");
    db.close();
});

test("ids and names compare with their case, so Acme/Demo and acme/demo are two repositories", async () => {
    const store = await openStore(home());
    await store.addRepo("Acme/Demo", "main");
    await store.addRepo("acme/demo", "trunk");
    assert.deepEqual(
        (await store.repos()).map((r) => [r.id, r.defaultBranch]),
        [
            ["Acme/Demo", "main"],
            ["acme/demo", "trunk"],
        ],
    );
    assert.equal(await store.repo("ACME/DEMO"), undefined);
    assert.ok(await store.addIntegration("acme/demo", "Sentry", stdio));
    assert.ok(await store.addIntegration("acme/demo", "sentry", stdio));
    assert.equal(await store.addIntegration("acme/demo", "sentry", stdio), undefined);
    assert.deepEqual(
        (await store.integrations("acme/demo")).map((i) => i.name),
        ["Sentry", "sentry"],
    );
    assert.deepEqual(await store.integrations("Acme/Demo"), []);
});

test("an issue gets one task in its repository, also from concurrent polls", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    await store.addRepo("Acme/Demo", "main");
    const issue = { repo: "acme/demo", title: "Issue", body: "", issue: 4 };
    const polled = await Promise.all(Array.from({ length: 5 }, () => store.createIssueTask(issue)));
    assert.equal(polled.filter(Boolean).length, 1);
    assert.ok(await store.createIssueTask({ ...issue, repo: "Acme/Demo" }));
    assert.ok(await store.createIssueTask({ ...issue, issue: 5 }));
    // Tasks without an issue never collide.
    await store.createTask({ repo: "acme/demo", title: "Plain", body: "" });
    await store.createTask({ repo: "acme/demo", title: "Plain", body: "" });
    assert.equal((await store.tasks()).length, 5);
});

test("a removed repository leaves the lists, its tasks stay, adding it again brings it back", async () => {
    const store = await openStore(home());
    await store.addRepo("kit", "main");
    const task = await store.createTask({ repo: "kit", title: "Kept", body: "" });
    assert.equal(await store.activeJobs("kit"), 1);
    await store.update(task.id, { status: "done" });
    assert.equal(await store.activeJobs("kit"), 0);
    assert.equal(await store.deleteRepo("kit"), true);
    assert.equal(await store.deleteRepo("kit"), false);
    assert.deepEqual(await store.repos(), []);
    assert.equal(await store.repo("kit"), undefined);
    assert.equal((await store.task(task.id))?.repo, "kit");
    await store.addRepo("kit", "trunk");
    assert.equal((await store.repo("kit"))?.defaultBranch, "trunk");
});

test("an archived task keeps its history, and each account has its own pins", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    const task = await store.createTask({ repo: "acme/demo", title: "Done", body: "" });
    await store.update(task.id, { status: "done", branch: "olimp/x" });
    const archived = await store.archiveTask(task.id, true);
    assert.ok(archived?.archivedAt);
    assert.equal(archived?.branch, "olimp/x");
    assert.equal((await store.tasks()).length, 1);
    assert.equal((await store.archiveTask(task.id, false))?.archivedAt, null);
    assert.equal(await store.archiveTask("ffffffffffff", true), undefined);
    await store.pinTask("ann", task.id, true);
    await store.pinTask("ann", task.id, true);
    assert.deepEqual(await store.pins("ann"), [task.id]);
    assert.deepEqual(await store.pins("bob"), []);
    assert.deepEqual(await store.pins(""), []);
    await store.pinTask("ann", task.id, false);
    assert.deepEqual(await store.pins("ann"), []);
});

test("each account reads tasks and runs on its own", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    const task = await store.createTask({ repo: "acme/demo", title: "Done", body: "" });
    const workflow = await store.createWorkflow({
        name: "Flow",
        repo: "acme/demo",
        definition: parseDefinition(chain({ id: "pr", type: "github.draft-pr" })),
    });
    const run = await store.createRun(workflow);
    await store.markRead("ann", "task", task.id, true);
    await store.markRead("ann", "task", task.id, true);
    await store.markRead("ann", "run", run.id, true);
    assert.deepEqual(await store.reads("ann"), { tasks: [task.id], runs: [run.id] });
    assert.deepEqual(await store.reads(""), { tasks: [], runs: [] });
    await store.markRead("ann", "task", task.id, false);
    assert.deepEqual(await store.reads("ann"), { tasks: [], runs: [run.id] });
});

test("the queue skips jobs already taken and projects that are busy", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    await store.addRepo("acme/other", "main");
    const a = await store.createTask({ repo: "acme/demo", title: "a", body: "" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const b = await store.createTask({ repo: "acme/demo", title: "b", body: "" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const workflow = await store.createWorkflow({
        name: "Flow",
        repo: "acme/other",
        definition: parseDefinition(chain({ id: "pr", type: "github.draft-pr" })),
    });
    const run = await store.createRun(workflow);
    const next = async (ids: string[], repos: string[]) => {
        const job = await store.nextJob({ ids, repos });
        return job && (job.kind === "task" ? job.task.id : job.run.id);
    };
    assert.equal(await next([], []), a.id);
    assert.equal(await next([a.id], []), b.id);
    assert.equal(await next([a.id], ["acme/demo"]), run.id);
    assert.equal(await next([a.id, b.id, run.id], []), undefined);
});

test("jobs added within one millisecond leave the queue in the order they were added", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    const workflow = await store.createWorkflow({
        name: "Flow",
        repo: "acme/demo",
        definition: parseDefinition(chain({ id: "pr", type: "github.draft-pr" })),
    });
    const now = Date.now();
    const clock = mock.method(Date, "now", () => now);
    const added: string[] = [];
    try {
        for (let i = 0; i < 6; i++) {
            added.push((await store.createTask({ repo: "acme/demo", title: `${i}`, body: "" })).id);
            if (i % 2) added.push((await store.createRun(workflow)).id);
        }
    } finally {
        clock.mock.restore();
    }
    const taken: string[] = [];
    for (;;) {
        const job = await store.nextJob({ ids: taken, repos: [] });
        if (!job) break;
        taken.push(job.kind === "task" ? job.task.id : job.run.id);
    }
    assert.deepEqual(taken, added);
});

test("settings are saved by name and deleted with null", async () => {
    const store = await openStore(home());
    await store.saveSettings({ maxParallel: "3", browseRoot: '"/srv"' });
    await store.saveSettings({ maxParallel: "4", browseRoot: null });
    assert.deepEqual(await store.settings(), { maxParallel: "4" });
});

test("concurrent restarts fail each interrupted task and run once", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    for (const title of ["a", "b", "c"]) {
        const task = await store.createTask({ repo: "acme/demo", title, body: "" });
        await store.update(task.id, { status: "running" });
    }
    const workflow = await store.createWorkflow({
        name: "Flow",
        repo: "acme/demo",
        definition: parseDefinition(chain({ id: "pr", type: "github.draft-pr" })),
    });
    const run = await store.createRun(workflow);
    await store.updateRun(run.id, { status: "running" });
    const counts = await Promise.all(Array.from({ length: 4 }, () => store.failInterrupted()));
    assert.equal(
        counts.reduce((a, b) => a + b),
        4,
    );
    assert.equal((await store.run(run.id))?.status, "failed");
});

test("concurrent memory writes: one change per version wins, added sections keep distinct places", async () => {
    const store = await openStore(home());
    await store.addRepo("acme/demo", "main");
    const none = { task: null, run: null, node: null };
    const page = { slug: "build", title: "Build", description: "How to build.", kind: "page" };
    const created = await Promise.all(
        Array.from({ length: 3 }, () =>
            store.createMemoryPage("acme/demo", { ...page, kind: "page" }, none),
        ),
    );
    assert.equal(created.filter(Boolean).length, 1);
    const added = await Promise.all(
        ["A", "B", "C", "A"].map((heading) =>
            store.addMemorySection(
                "acme/demo",
                "build",
                { heading, body: heading, sources: [] },
                none,
            ),
        ),
    );
    assert.equal(added.filter(Boolean).length, 3);
    assert.equal(
        await store.addMemorySection(
            "acme/demo",
            "nope",
            { heading: "A", body: "x", sources: [] },
            none,
        ),
        undefined,
    );
    const updates = await Promise.all(
        ["x", "y", "z"].map((body) =>
            store.updateMemorySection(
                "acme/demo",
                "build",
                { heading: "A", body, sources: [] },
                1,
                none,
            ),
        ),
    );
    assert.equal(updates.filter(Boolean).length, 1);
    const read = await store.memoryPage("acme/demo", "build");
    assert.deepEqual(read?.sections.map((s) => s.heading).sort(), ["A", "B", "C"]);
    assert.equal(read?.sections.find((s) => s.heading === "A")?.version, 2);
    const metas = await Promise.all(
        ["One", "Two"].map((title) =>
            store.updateMemoryPage("acme/demo", { ...page, kind: "page", title }, 1, none),
        ),
    );
    assert.equal(metas.filter(Boolean).length, 1);
    assert.equal((await store.memoryPage("acme/demo", "build"))?.version, 2);
});

const schemaOf = (dir: string) => {
    const db = new DatabaseSync(join(dir, "olimp.db"), { readOnly: true });
    try {
        const schema = db
            .prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")
            .all();
        const migrations = db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
        return { schema, migrations };
    } finally {
        db.close();
    }
};

test("a new database is migrated once, a restart changes nothing", async () => {
    const dir = home();
    const store = await Store.open(dir);
    assert.deepEqual(await store.migrations(), ALL_MIGRATIONS);
    await store.addRepo("acme/demo", "main");
    await store.addNotes("acme/demo", ["kept"], { task: null, run: null, node: null });
    await store.close();
    const before = schemaOf(dir);
    assert.equal(before.schema.filter((row) => row.type === "table").length, 33);
    const again = await Store.open(dir);
    assert.deepEqual(await again.migrations(), ALL_MIGRATIONS);
    assert.deepEqual(
        (await again.notes("acme/demo")).map((note) => note.text),
        ["kept"],
    );
    await again.close();
    assert.deepEqual(schemaOf(dir), before);
});

// A database as OLIMP left it before accounts (migrations 1 to 4), with a repository that has
// issues on, a task and a note.
function beforeAccounts(dir: string): void {
    const db = new DatabaseSync(join(dir, "olimp.db"));
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)");
    for (const m of MIGRATIONS.filter((m) => m.version <= 4)) {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(m.version);
    }
    db.exec(
        "INSERT INTO repos (id, default_branch, added_at, issue_label) " +
            "VALUES ('acme/demo', 'main', 'then', 'olimp');" +
            "INSERT INTO tasks (id, repo, title, body, status, created_at, updated_at) " +
            "VALUES ('0123456789ab', 'acme/demo', 'Old', '', 'done', 'then', 'then');" +
            "INSERT INTO notes (id, repo, text, created_at) " +
            "VALUES ('aaaaaaaaaaaa', 'acme/demo', 'Old note', 'then')",
    );
    db.close();
}

test("a database from before accounts gets them, its records keep no author", async () => {
    const dir = home();
    mkdirSync(dir, { recursive: true });
    beforeAccounts(dir);
    const store = await Store.open(dir);
    try {
        assert.deepEqual(await store.migrations(), ALL_MIGRATIONS);
        assert.equal(await store.hasUsers(), false);
        // Migration 9 names the repository by its name and keeps owner/name as GitHub.
        const repo = await store.repo("demo");
        assert.equal(repo?.github, "acme/demo");
        assert.equal(repo?.issueLabel, "olimp");
        assert.equal(repo?.issueAuthor, null);
        const task = await store.task("0123456789ab");
        assert.equal(task?.title, "Old");
        assert.equal(task?.author, null);
        // Migration 6: no usage, no thread or retry, and an empty trace that accepts events.
        assert.deepEqual(
            [task?.thread, task?.retryOf, task?.turns, task?.costUsd, task?.durationMs],
            [null, null, null, null, null],
        );
        assert.deepEqual(await store.threadTasks("0123456789ab"), [task]);
        assert.deepEqual(await store.agentEvents({ task: "0123456789ab" }), []);
        const where = { task: "0123456789ab", run: null, node: null };
        await store.addAgentEvent(where, { type: "tool", summary: "Bash: ls", position: 0 });
        assert.deepEqual(
            (await store.agentEvents({ task: "0123456789ab" })).map((e) => e.summary),
            ["Bash: ls"],
        );
        assert.deepEqual(await store.costs("day", "2000-01-01"), []);
        const [note] = await store.notes("demo");
        assert.deepEqual([note?.text, note?.author], ["Old note", null]);
        const created = await store.createUser({ name: "ada", role: "admin" }, "a".repeat(64));
        assert.equal(created?.user.role, "admin");
        const mine = await store.createTask({
            repo: "demo",
            title: "New",
            body: "",
            author: created?.user.id,
        });
        assert.equal(mine.author, created?.user.id);
    } finally {
        await store.close();
    }
});

test("migration 24 keeps e-mail codes for accounts without the app; new accounts start without", async () => {
    const dir = home();
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "olimp.db"));
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)");
    for (const m of MIGRATIONS.filter((m) => m.version <= 23)) {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(m.version);
    }
    db.exec(
        "INSERT INTO users (id, name, role, created_at, email, totp_secret) VALUES " +
            "('aaaaaaaaaaaa', 'ada', 'admin', 'then', 'ada@example.com', 'sealed'), " +
            "('bbbbbbbbbbbb', 'bob', 'member', 'then', 'bob@example.com', NULL)",
    );
    db.close();
    const store = await Store.open(dir);
    try {
        assert.deepEqual(
            (await store.users()).map((u) => [u.name, u.totp, u.emailCodes]),
            [
                ["ada", true, false],
                ["bob", false, true],
            ],
        );
        const created = await store.createUser({ name: "cy", role: "member" }, "c".repeat(64));
        assert.equal(created?.user.emailCodes, false);
        await store.updateUser("bbbbbbbbbbbb", { emailCodes: false });
        assert.equal((await store.user("bbbbbbbbbbbb"))?.emailCodes, false);
    } finally {
        await store.close();
    }
});

test("migration 39 gives a workspace its oldest goal's character and the settings' defaults", async () => {
    const dir = home();
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "olimp.db"));
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)");
    for (const m of MIGRATIONS.filter((m) => m.version <= 38)) {
        db.exec(m.sql);
        m.run?.(db);
        db.prepare("INSERT INTO schema_migrations VALUES (?, 'then')").run(m.version);
    }
    const space = (id: string, name: string) =>
        db
            .prepare(
                "INSERT INTO spaces (id, name, instructions, projects, cadence, agent, " +
                    "created_at, updated_at) VALUES (?, ?, '', '[]', 15, 'claude', 't', 't')",
            )
            .run(id, name);
    const goal = (id: string, owner: string, character: string, at: string) =>
        db
            .prepare(
                "INSERT INTO goals (id, space, title, purpose, instructions, character, state, " +
                    "created_at, updated_at) VALUES (?, ?, 'g', '', '', ?, 'open', ?, ?)",
            )
            .run(id, owner, character, at, at);
    space("aaaaaaaaaaaa", "With goals");
    space("bbbbbbbbbbbb", "Empty");
    goal("111111111111", "aaaaaaaaaaaa", "ares", "2026-02-01");
    goal("222222222222", "aaaaaaaaaaaa", "athena", "2026-01-01");
    db.close();
    const store = await Store.open(dir);
    try {
        const [first, second] = await store.spaces();
        assert.deepEqual(
            [first, second].map((s) => [s?.name, s?.character, s?.state]),
            [
                ["With goals", "athena", "active"],
                ["Empty", "zeus", "active"],
            ],
        );
        assert.deepEqual(
            [first?.autonomy, first?.notify, first?.merges, first?.failback, first?.agentSlot],
            ["routine", "decisions", "card", "auto", 0],
        );
        assert.deepEqual([first?.login, first?.backups], [null, []]);
        // The shared memory keeps its entries apart from the goals'.
        assert.ok(await store.setSpaceMemory("aaaaaaaaaaaa", "tone", "Short", null, false, 1));
        assert.equal(
            await store.setSpaceMemory("aaaaaaaaaaaa", "other", "x", null, false, 1),
            undefined,
        );
        assert.deepEqual((await store.goalMemory("aaaaaaaaaaaa")).length, 0);
        assert.deepEqual(
            (await store.spaceMemory("aaaaaaaaaaaa")).map((m) => [m.key, m.text]),
            [["tone", "Short"]],
        );
        // Pausing leaves a notice once; the same state again changes nothing.
        const paused = await store.setSpaceState("aaaaaaaaaaaa", "paused", null);
        assert.deepEqual([paused?.previous, paused?.space.state], ["active", "paused"]);
        await store.setSpaceState("aaaaaaaaaaaa", "paused", null);
        const notices = (await store.spaceMessages("aaaaaaaaaaaa", { goal: null }, 10)).filter(
            (m) => m.notice === "spaceState",
        );
        assert.deepEqual(
            notices.map((m) => m.text),
            ["paused"],
        );
        await store.deleteSpace("aaaaaaaaaaaa");
        assert.deepEqual(await store.spaceMemory("aaaaaaaaaaaa"), []);
    } finally {
        await store.close();
    }
});

test("accounts: one first account, unique names, the last admin stays, tokens by hash", async () => {
    const store = await openStore(home());
    const hash = (c: string) => c.repeat(64);
    const firsts = await Promise.all(
        ["ada", "bob"].map((name, i) =>
            store.createUser({ name, role: "admin" }, hash(String(i)), true),
        ),
    );
    assert.equal(firsts.filter(Boolean).length, 1);
    const admin = firsts.find(Boolean)?.user;
    assert.ok(admin);
    assert.equal(
        await store.createUser({ name: admin.name, role: "member" }, hash("x")),
        undefined,
    );
    const member = await store.createUser({ name: "dee", role: "member" }, hash("d"));
    assert.equal((await store.userByToken(hash("d")))?.name, "dee");
    assert.equal(await store.userByToken(hash("e")), undefined);
    const second = await store.addToken(admin.id, hash("f"));
    assert.deepEqual(
        (await store.tokens(admin.id)).map((t) => t.id).sort(),
        [firsts.find(Boolean)?.token?.id, second.id].sort(),
    );
    assert.equal(await store.deleteToken(second.id), true);
    assert.equal(await store.userByToken(hash("f")), undefined);
    assert.equal(await store.deleteUser(admin.id), "lastAdmin");
    assert.equal(await store.deleteUser(member?.user.id as string), "deleted");
    assert.equal(await store.userByToken(hash("d")), undefined);
    assert.equal(await store.deleteUser(member?.user.id as string), "missing");
    assert.deepEqual(
        (await store.users()).map((u) => u.name),
        [admin.name],
    );
});
