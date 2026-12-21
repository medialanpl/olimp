import assert from "node:assert/strict";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { agentRunner } from "../src/agents.ts";
import { createApi } from "../src/api.ts";
import { loadConfig } from "../src/config.ts";
import { FOLDER_FILE_MAX, RUN_IMAGE_MAX, UPLOAD_MAX } from "../src/limits.ts";
import {
    claudeControl,
    claudeModels,
    discoverClaudeModels,
    discoverCodexModels,
    listModels,
} from "../src/models.ts";
import { planUsageOf } from "../src/plan-usage.ts";
import { must } from "../src/proc.ts";
import type { Workflow } from "../src/store.ts";
import { attachmentsDir, safeName, uniqueNames } from "../src/uploads.ts";
import { openOlimpDir, SHOWN_DIR } from "../src/worktrees.ts";
import { bareRepo, commitFiles, openStore, ref, script } from "./fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "olimp-compose-"));
const servers: Server[] = [];
after(() => {
    for (const server of servers) server.close();
    rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

// A local git project with a second branch and a task branch, and a gh that logs `pr close`.
async function setup() {
    const home = mkdtempSync(join(root, "home-"));
    const project = join(home, "project");
    await must("git", ["init", "-q", "-b", "main", project]);
    await commitFiles(project, { "README.md": "# Demo\n" }, "init");
    await must("git", ["-C", project, "branch", "release"]);
    await must("git", ["-C", project, "branch", "olimp/0123456789ab"]);
    const closed = join(home, "gh-pr-close.log");
    const gh = script(home, "gh", `[ "$1 $2" = "pr close" ] && echo "$3 $4" >> "${closed}"`);
    const store = await openStore(home);
    await store.addRepo("demo", "main", project, "acme/demo");
    await store.addRepo("plain", "", mkdtempSync(join(home, "plain-")), null);
    const cfg = { ...loadConfig({ OLIMP_HOME: home }), gh, webDir: join(root, "no-panel") };
    const server = createApi(store, cfg);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const raw = (
        method: string,
        path: string,
        body?: object,
    ): Promise<{ status: number; headers: IncomingHttpHeaders; data: Buffer }> =>
        new Promise((resolve, reject) => {
            const req = request(
                {
                    host: "127.0.0.1",
                    port,
                    method,
                    path,
                    headers: {
                        host: `127.0.0.1:${port}`,
                        ...(body ? { "content-type": "application/json" } : {}),
                    },
                },
                (res) => {
                    const chunks: Buffer[] = [];
                    res.on("data", (chunk) => chunks.push(chunk));
                    res.on("end", () =>
                        resolve({
                            status: res.statusCode ?? 0,
                            headers: res.headers,
                            data: Buffer.concat(chunks),
                        }),
                    );
                },
            );
            req.on("error", reject);
            req.end(body ? JSON.stringify(body) : undefined);
        });
    // biome-ignore lint/suspicious/noExplicitAny: test replies are read field by field
    const call = async (method: string, path: string, body?: object): Promise<any> => {
        const res = await raw(method, path, body);
        return { status: res.status, json: JSON.parse(res.data.toString() || "null") };
    };
    const upload = async (name: string, data: Buffer) =>
        (await call("POST", "/api/uploads", { name, data: data.toString("base64") })).json
            .id as string;
    return { home, cfg, store, call, raw, upload, closed };
}

test("a task keeps its model, and a retry or continuation keeps it too", async () => {
    const { call } = await setup();
    const created = await call("POST", "/api/tasks", { repo: "demo", title: "Fix", model: "opus" });
    assert.equal(created.status, 201);
    assert.equal(created.json.model, "opus");
    const plain = await call("POST", "/api/tasks", { repo: "demo", title: "Fix" });
    assert.equal(plain.json.model, null);
    const bad = await call("POST", "/api/tasks", { repo: "demo", title: "x", model: "a b" });
    assert.equal(bad.json.code, "task.invalidModel");
    const next = await call("POST", `/api/tasks/${created.json.id}/continue`, { body: "More" });
    assert.equal(next.json.model, "opus");
    const other = await call("POST", `/api/tasks/${created.json.id}/continue`, {
        body: "Again",
        model: "haiku",
    });
    assert.equal(other.json.model, "haiku");
    // Another agent, as in Cezar, starts on its own default model unless the request names one.
    const codex = await call("POST", `/api/tasks/${created.json.id}/continue`, {
        body: "Over to Codex",
        agent: "codex",
    });
    assert.deepEqual(
        [codex.json.agent, codex.json.model, codex.json.thread],
        ["codex", null, created.json.id],
    );
    const named = await call("POST", `/api/tasks/${created.json.id}/continue`, {
        body: "On a model",
        agent: "codex",
        model: "gpt-5.5",
    });
    assert.deepEqual([named.json.agent, named.json.model], ["codex", "gpt-5.5"]);
    const unknown = await call("POST", `/api/tasks/${created.json.id}/continue`, {
        body: "x",
        agent: "nobody",
    });
    assert.equal(unknown.status, 400);
});

// A Claude CLI whose list_models answer gives each model its levels; Auto takes low to high.
const CATALOG = JSON.stringify({
    type: "control_response",
    response: {
        subtype: "success",
        request_id: "olimp-list-models",
        response: {
            models: [
                { value: "default", supportedEffortLevels: ["low", "medium", "high"] },
                { value: "opus", supportedEffortLevels: ["low", "high", "max"] },
                { value: "haiku", supportsEffort: false },
            ],
        },
    },
});
const catalogClaude = (dir: string) =>
    script(dir, "claude", `read -r line; echo '${CATALOG}'; sleep 5`);

test("an effort level is kept with its task, checked against its model, and refused when unknown", async () => {
    const { cfg, call, home, store } = await setup();
    cfg.claude = catalogClaude(home);
    const post = (body: object) =>
        call("POST", "/api/tasks", { repo: "demo", title: "Fix", ...body });
    const high = await post({ model: "opus", effort: "max" });
    assert.equal(high.status, 201, JSON.stringify(high.json));
    assert.deepEqual(
        [high.json.model, high.json.effort, high.json.usedEffort],
        ["opus", "max", null],
    );
    // Auto takes the levels of the CLI's default.
    assert.equal((await post({ effort: "medium" })).json.effort, "medium");
    assert.equal((await post({ effort: "max" })).json.code, "effort.unknown");
    assert.equal((await post({ model: "opus", effort: "medium" })).json.code, "effort.unknown");
    assert.equal((await post({ model: "haiku", effort: "low" })).json.code, "effort.noLevels");
    assert.equal((await post({ agent: "cursor", effort: "low" })).json.code, "effort.unsupported");
    assert.equal((await post({ effort: "Very high" })).json.code, "effort.invalid");
    // A model the CLI does not list takes any well-formed level: the CLI decides.
    assert.equal((await post({ model: "claude-next", effort: "ultra" })).json.effort, "ultra");
    // A continuation keeps the level; a new model drops it, unless the request names one.
    const id = high.json.id;
    const kept = await call("POST", `/api/tasks/${id}/continue`, { body: "More" });
    assert.equal(kept.json.effort, "max");
    const other = await call("POST", `/api/tasks/${id}/continue`, { body: "x", model: "haiku" });
    assert.deepEqual([other.json.model, other.json.effort], ["haiku", null]);
    const named = await call("POST", `/api/tasks/${id}/continue`, { body: "x", effort: "low" });
    assert.deepEqual([named.json.model, named.json.effort], ["opus", "low"]);
    const wrong = await call("POST", `/api/tasks/${id}/continue`, { body: "x", effort: "medium" });
    assert.equal(wrong.json.code, "effort.unknown");
    // A retry runs as the task did; variants share the level.
    await store.update(id, { status: "failed" });
    const retried = await call("POST", `/api/tasks/${id}/retry`, {});
    assert.equal(retried.json.effort, "max");
    const variants = await post({ model: "opus", effort: "high", variants: 2 });
    assert.deepEqual(
        variants.json.tasks.map((t: { effort: string }) => t.effort),
        ["high", "high"],
    );
    // A subtask's level is checked for its own agent and model.
    const sub = await post({ model: "opus", dispatch: { effort: "medium", model: "haiku" } });
    assert.equal(sub.json.code, "effort.noLevels");
    const subs = await post({ model: "opus", effort: "max", dispatch: { effort: "high" } });
    assert.equal(subs.json.dispatch.effort, "high");
    // Defaults are checked against the model they pair with.
    const defaults = await call("PUT", "/api/repos/demo/agents", {
        models: { claude: "opus" },
        efforts: { claude: "medium" },
    });
    assert.equal(defaults.json.code, "effort.unknown");
});

test("an automation's template and a run keep their model and level; a new model drops the level", async () => {
    const { cfg, call, home, store } = await setup();
    cfg.claude = catalogClaude(home);
    const created = await call("POST", "/api/automations", {
        name: "Nightly",
        cron: "0 3 * * *",
        repo: "demo",
        title: "Tidy",
        agent: "claude",
        model: "opus",
        effort: "max",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.deepEqual([created.json.model, created.json.effort], ["opus", "max"]);
    const id = created.json.id;
    const renamed = await call("PATCH", `/api/automations/${id}`, { name: "Nightly 2" });
    assert.equal(renamed.json.effort, "max");
    const moved = await call("PATCH", `/api/automations/${id}`, { model: "haiku" });
    assert.deepEqual([moved.json.model, moved.json.effort], ["haiku", null]);
    const refused = await call("PATCH", `/api/automations/${id}`, { effort: "high" });
    assert.equal(refused.json.code, "effort.noLevels");
    // Another agent drops the model it no longer has.
    const codex = await call("PATCH", `/api/automations/${id}`, { agent: "codex" });
    assert.deepEqual(
        [codex.json.agent, codex.json.model, codex.json.effort],
        ["codex", null, null],
    );
    await call("PATCH", `/api/automations/${id}`, { agent: "claude", model: "haiku" });
    const queued = await call("POST", `/api/automations/${id}/run`, {});
    assert.equal(queued.status, 201, JSON.stringify(queued.json));
    const task = await store.task(queued.json.id);
    assert.deepEqual([task?.model, task?.effort], ["haiku", null]);

    const definition = {
        nodes: [
            { id: "start", type: "start" },
            { id: "a", type: "agent", prompt: "x", agent: "claude", model: "opus", effort: "max" },
        ],
        edges: [{ from: "start.next", to: "a" }],
    };
    const workflow = await call("POST", "/api/workflows", { name: "F", repo: "demo", definition });
    assert.equal(workflow.status, 201, JSON.stringify(workflow.json));
    const node = (patch: object) => ({
        ...definition,
        nodes: [definition.nodes[0], { ...definition.nodes[1], ...patch }],
    });
    for (const [patch, code] of [
        [{ effort: "medium" }, "effort.unknown"],
        [{ agent: "pi" }, "workflow.invalidField"],
        [{ effort: "Max" }, "workflow.invalidField"],
    ] as const) {
        const bad = await call("PATCH", `/api/workflows/${workflow.json.id}`, {
            definition: node(patch),
        });
        assert.equal(bad.json.code, code, JSON.stringify(patch));
    }
    const run = await call("POST", `/api/workflows/${workflow.json.id}/run`, {
        input: "Go",
        agent: "claude",
        model: "opus",
        effort: "high",
    });
    assert.equal(run.status, 201, JSON.stringify(run.json));
    assert.deepEqual([run.json.agent, run.json.model, run.json.effort], ["claude", "opus", "high"]);
    const badRun = await call("POST", `/api/workflows/${workflow.json.id}/run`, {
        model: "opus",
        effort: "medium",
    });
    assert.equal(badRun.json.code, "effort.unknown");
    await store.updateRun(run.json.id, { status: "done" });
    const next = await call("POST", `/api/workflow-runs/${run.json.id}/continue`, { input: "On" });
    assert.deepEqual([next.json.model, next.json.effort], ["opus", "high"]);
    await store.updateRun(next.json.id, { status: "done" });
    // What a continuation leaves out comes from the thread's last run; a new agent drops the rest.
    const lower = await call("POST", `/api/workflow-runs/${next.json.id}/continue`, {
        input: "On",
        effort: "low",
    });
    assert.deepEqual(
        [lower.json.agent, lower.json.model, lower.json.effort],
        ["claude", "opus", "low"],
    );
    await store.updateRun(lower.json.id, { status: "done" });
    const first = await call("POST", `/api/workflow-runs/${run.json.id}/continue`, {
        input: "On",
    });
    assert.deepEqual([first.json.model, first.json.effort], ["opus", "low"], "the last run's");
    await store.updateRun(first.json.id, { status: "done" });
    const project = await call("POST", `/api/workflow-runs/${first.json.id}/continue`, {
        input: "On",
        agent: null,
    });
    assert.deepEqual(
        [project.json.agent, project.json.model, project.json.effort],
        [null, null, null],
    );
});

test("files attached to a task are kept beside it and served, images inline only", async () => {
    const { cfg, store, call, raw, upload } = await setup();
    const image = await upload("screen shot.png", PNG);
    const page = await upload("../evil.svg", Buffer.from("<svg onload=alert(1)>"));
    const twin = await upload("screen shot.png", Buffer.from("other"));
    const task = await call("POST", "/api/tasks", {
        repo: "demo",
        title: "Look",
        attachments: [image, page, twin],
    });
    assert.equal(task.status, 201, JSON.stringify(task.json));
    assert.deepEqual(task.json.attachments, ["screen shot.png", "evil.svg", "screen shot-2.png"]);
    assert.ok(existsSync(join(attachmentsDir(cfg, task.json.id), "screen shot-2.png")));
    const png = await raw("GET", `/api/tasks/${task.json.id}/attachments/screen%20shot.png`);
    assert.equal(png.status, 200);
    assert.equal(png.headers["content-type"], "image/png");
    assert.match(String(png.headers["content-disposition"]), /^inline;/);
    assert.deepEqual(png.data, PNG);
    const svg = await raw("GET", `/api/tasks/${task.json.id}/attachments/evil.svg`);
    assert.equal(svg.headers["content-type"], "application/octet-stream");
    assert.match(String(svg.headers["content-disposition"]), /^attachment;/);
    assert.equal(svg.headers["x-content-type-options"], "nosniff");
    const missing = await call("GET", `/api/tasks/${task.json.id}/attachments/nope.png`);
    assert.equal(missing.json.code, "task.attachmentNotFound");
    // An upload is used once.
    const again = await call("POST", "/api/tasks", {
        repo: "demo",
        title: "Again",
        attachments: [image],
    });
    assert.equal(again.json.code, "task.uploadExpired");
    await store.update(task.json.id, { status: "failed" });
    const retried = await call("POST", `/api/tasks/${task.json.id}/retry`, {});
    assert.equal(retried.status, 201, JSON.stringify(retried.json));
    assert.deepEqual(
        readFileSync(join(attachmentsDir(cfg, retried.json.id), "screen shot.png")),
        PNG,
    );
    const empty = await call("POST", "/api/uploads", { name: "a.txt", data: "" });
    assert.equal(empty.json.code, "upload.tooLarge");
    // A body too large to read names the file limit too.
    const huge = await call("POST", "/api/uploads", { name: "a.txt", data: "A".repeat(8 << 20) });
    assert.deepEqual([huge.status, huge.json.code], [413, "upload.tooLarge"]);
    const garbage = await call("POST", "/api/uploads", { name: "a.txt", data: "%%%" });
    assert.equal(garbage.json.code, "upload.invalid");
});

test("a run's folder serves its raster images, also ones git ignores, and nothing else", async () => {
    const { home, store, call, raw } = await setup();
    const definition: Workflow["definition"] = {
        nodes: [
            { id: "start", type: "start" },
            { id: "ask", type: "ask-user", question: "![Board](shots/board.png)" },
        ],
        edges: [{ from: "start.next", to: "ask" }],
    };
    const workflow = await store.createWorkflow({ name: "Ask", repo: "demo", definition });
    const run = await store.createRun(workflow);
    const at = (path: string, id = run.id) =>
        `/api/workflow-runs/${id}/image?path=${encodeURIComponent(path)}`;
    // Before its worktree is made there is nothing to read.
    assert.equal((await call("GET", at("shots/board.png"))).json.code, "run.imageNotFound");

    const tree = join(home, "worktrees", run.id);
    mkdirSync(join(tree, "shots"), { recursive: true });
    writeFileSync(join(tree, "shots", "board.png"), PNG);
    writeFileSync(join(tree, "shots", "page.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    writeFileSync(join(tree, "notes.txt"), "secret");
    writeFileSync(join(home, "outside.png"), PNG);
    symlinkSync(join(home, "outside.png"), join(tree, "shots", "link.png"));
    symlinkSync(join(tree, "notes.txt"), join(tree, "shots", "notes.png"));
    symlinkSync(home, join(tree, "up"));
    // A pipe would hold the reader until somebody wrote to it.
    await must("mkfifo", [join(tree, "shots", "pipe.png")]);

    const png = await raw("GET", `${at("shots/board.png")}&v=1`);
    assert.equal(png.status, 200);
    assert.equal(png.headers["content-type"], "image/png");
    assert.match(
        png.headers["content-disposition"] ?? "",
        /^inline; filename\*=UTF-8''board\.png$/,
    );
    assert.equal(png.headers["x-content-type-options"], "nosniff");
    assert.deepEqual(png.data, PNG);
    // A link that stays in the folder shows what it points at.
    symlinkSync(join(tree, "shots", "board.png"), join(tree, "shots", "same.png"));
    assert.deepEqual((await raw("GET", at("shots/same.png"))).data, PNG);

    // Not an image by its name, by what it holds, or outside the folder.
    for (const path of [
        "shots/page.svg",
        "notes.txt",
        "shots/notes.png",
        "shots/link.png",
        "up/outside.png",
        "shots/pipe.png",
        "shots",
    ])
        assert.equal((await call("GET", at(path))).json.code, "run.imageNotFound", path);
    for (const path of ["../outside.png", "shots/../../outside.png", "/etc/passwd", ""])
        assert.equal((await call("GET", at(path))).json.code, "task.badPath", path);
    const large = Buffer.alloc(RUN_IMAGE_MAX + 1);
    PNG.copy(large);
    writeFileSync(join(tree, "large.png"), large);
    const refused = await call("GET", at("large.png"));
    assert.equal(refused.status, 404);
    assert.match(refused.json.error, /10 MB/);
    assert.equal((await call("GET", at("a.png", "cccccccccccc"))).json.code, "run.notFound");

    // A run in a folder without git works in the project's folder.
    const plain = await store.createRun(
        await store.createWorkflow({ name: "Plain", repo: "plain", definition }),
    );
    const folder = (await store.repo("plain"))?.path as string;
    writeFileSync(join(folder, "shot.webp"), Buffer.from("RIFF\x10\0\0\0WEBPVP8 ", "latin1"));
    writeFileSync(join(folder, "shot.jpg"), Buffer.from("ffd8ffe000104a464946", "hex"));
    writeFileSync(join(folder, "shot.gif"), Buffer.from("GIF89a\x01\0\x01\0", "latin1"));
    for (const [name, type] of [
        ["shot.webp", "image/webp"],
        ["shot.jpg", "image/jpeg"],
        ["shot.gif", "image/gif"],
    ]) {
        const image = await raw("GET", at(name as string, plain.id));
        assert.deepEqual([image.status, image.headers["content-type"]], [200, type], name);
    }
});

test("a job's folder lists its files, also ones git ignores, and serves them sandboxed", async () => {
    const { home, store, call, raw } = await setup();
    const task = await call("POST", "/api/tasks", { repo: "demo", title: "Shots" });
    const id = task.json.id as string;
    // Before its worktree is made there is nothing to list or read.
    const before = await call("GET", `/api/tasks/${id}/folder`);
    assert.deepEqual(before.json, {
        task: id,
        present: false,
        archived: false,
        files: [],
        truncated: false,
    });
    const gone = await call("GET", `/api/tasks/${id}/folder/report.md`);
    assert.deepEqual([gone.status, gone.json.code], [404, "folder.gone"]);

    const tree = join(home, "worktrees", id);
    for (const dir of [".zrzuty", ".git", "node_modules/x", "docs"])
        mkdirSync(join(tree, dir), { recursive: true });
    writeFileSync(join(tree, ".zrzuty", "hero light.png"), PNG);
    writeFileSync(join(tree, ".zrzuty", "fake.png"), "not a png");
    writeFileSync(join(tree, "report.md"), "# Report\n");
    writeFileSync(join(tree, "docs", "page.html"), "<script>alert(1)</script><p>Hi</p>");
    writeFileSync(join(tree, "docs", "spec.pdf"), "%PDF-1.7\n");
    writeFileSync(join(tree, "docs", "fake.pdf"), "<html>");
    writeFileSync(join(tree, "data.json"), "{}");
    writeFileSync(join(tree, "blob.bin"), Buffer.from([0, 1, 2]));
    writeFileSync(join(tree, "notes.txt"), Buffer.from([65, 0, 66]));
    writeFileSync(join(tree, ".git", "config"), "secret");
    writeFileSync(join(tree, "node_modules", "x", "index.js"), "x");
    writeFileSync(join(home, "outside.txt"), "outside");
    symlinkSync(join(home, "outside.txt"), join(tree, "link.txt"));
    symlinkSync(home, join(tree, "up"));
    symlinkSync(join(tree, "report.md"), join(tree, "same.md"));
    await must("mkfifo", [join(tree, "pipe.txt")]);

    const list = await call("GET", `/api/tasks/${id}/folder`);
    assert.equal(list.status, 200);
    assert.equal(list.json.present, true);
    assert.deepEqual(
        list.json.files.map((f: { path: string; kind: string }) => [f.path, f.kind]),
        [
            [".zrzuty/fake.png", "image"],
            [".zrzuty/hero light.png", "image"],
            ["blob.bin", "file"],
            ["data.json", "text"],
            ["docs/fake.pdf", "pdf"],
            ["docs/page.html", "html"],
            ["docs/spec.pdf", "pdf"],
            ["notes.txt", "text"],
            ["report.md", "markdown"],
        ],
    );
    const hero = list.json.files[1];
    assert.equal(hero.size, PNG.length);
    assert.ok(!Number.isNaN(Date.parse(hero.modified)));

    const at = (path: string) => `/api/tasks/${id}/folder/${path}`;
    const png = await raw("GET", at(".zrzuty/hero%20light.png"));
    assert.deepEqual([png.status, png.headers["content-type"]], [200, "image/png"]);
    assert.deepEqual(png.data, PNG);
    assert.equal(png.headers["x-content-type-options"], "nosniff");
    assert.equal(png.headers["cache-control"], "private, no-cache");
    const html = await raw("GET", at("docs/page.html"));
    assert.equal(html.headers["content-type"], "text/html; charset=utf-8");
    assert.match(html.headers["content-disposition"] ?? "", /^inline;/);
    const csp = String(html.headers["content-security-policy"]);
    // A report keeps the panel's origin for its pictures, and still runs nothing.
    assert.match(csp, /^sandbox allow-same-origin;/);
    assert.doesNotMatch(csp, /allow-scripts|script-src/);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'self'/);
    const md0 = await raw("GET", at("report.md"));
    assert.match(String(md0.headers["content-security-policy"]), /^sandbox;/);
    const pdf = await raw("GET", at("docs/spec.pdf"));
    assert.deepEqual(
        [pdf.headers["content-type"], pdf.headers["content-security-policy"]],
        ["application/pdf", "frame-ancestors 'self'"],
    );
    const md = await raw("GET", at("report.md"));
    assert.deepEqual(
        [md.headers["content-type"], md.data.toString()],
        ["text/plain; charset=utf-8", "# Report\n"],
    );
    // A link that stays in the folder reads what it points at.
    assert.equal((await raw("GET", at("same.md"))).data.toString(), "# Report\n");
    // A file that is not what its name says is only offered to download.
    for (const path of [".zrzuty/fake.png", "docs/fake.pdf", "blob.bin", "notes.txt"]) {
        const file = await raw("GET", at(path));
        assert.equal(file.headers["content-type"], "application/octet-stream", path);
        assert.match(file.headers["content-disposition"] ?? "", /^attachment;/, path);
        assert.match(String(file.headers["content-security-policy"]), /^sandbox;/, path);
    }
    // Outside the folder, through a link, a pipe, a folder, git's own data.
    for (const path of [
        "link.txt",
        "up/outside.txt",
        "pipe.txt",
        "docs",
        "missing.md",
        ".git/config",
        "node_modules/x/index.js",
    ])
        assert.equal((await call("GET", at(path))).json.code, "folder.fileNotFound", path);
    for (const path of ["..%2Foutside.txt", "docs%2F..%2F..%2Foutside.txt", "a%00b", "a//b"])
        assert.equal((await call("GET", at(path))).json.code, "task.badPath", path);
    // The address itself drops dot segments before any route sees it.
    const up = await call("GET", at("docs/%2E%2E/%2E%2E/outside.txt"));
    assert.equal(up.json.code, "request.notFound");
    assert.equal((await call("GET", at("%E0%A4%A"))).json.code, "task.badPath");
    // The limit is the same for every kind.
    writeFileSync(join(tree, "large.txt"), Buffer.alloc(FOLDER_FILE_MAX + 1, 65));
    const large = await call("GET", at("large.txt"));
    assert.equal(large.status, 404);
    assert.match(large.json.error, /25 MB/);
    assert.equal((await call("GET", "/api/tasks/cccccccccccc/folder")).json.code, "task.notFound");

    // A run in a folder without git works in the project's folder.
    const definition: Workflow["definition"] = {
        nodes: [{ id: "start", type: "start" }],
        edges: [],
    };
    const run = await store.createRun(
        await store.createWorkflow({ name: "Plain", repo: "plain", definition }),
    );
    const folder = (await store.repo("plain"))?.path as string;
    writeFileSync(join(folder, "out.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    const runList = await call("GET", `/api/workflow-runs/${run.id}/folder`);
    assert.deepEqual(
        runList.json.files.map((f: { path: string }) => f.path),
        ["out.svg"],
    );
    const svg = await raw("GET", `/api/workflow-runs/${run.id}/folder/out.svg`);
    assert.equal(svg.headers["content-type"], "image/svg+xml");
    assert.match(String(svg.headers["content-security-policy"]), /^sandbox;/);
    assert.equal(
        (await call("GET", "/api/workflow-runs/cccccccccccc/folder")).json.code,
        "run.notFound",
    );
});

test("a continuation may carry files without a written request", async () => {
    const { cfg, call, upload } = await setup();
    const task = await call("POST", "/api/tasks", { repo: "demo", title: "Fix" });
    const file = await upload("log.txt", Buffer.from("boom"));
    const next = await call("POST", `/api/tasks/${task.json.id}/continue`, {
        body: "",
        attachments: [file],
    });
    assert.equal(next.status, 201, JSON.stringify(next.json));
    assert.deepEqual(next.json.attachments, ["log.txt"]);
    assert.equal(readFileSync(join(attachmentsDir(cfg, next.json.id), "log.txt"), "utf8"), "boom");
    const none = await call("POST", `/api/tasks/${task.json.id}/continue`, { body: "" });
    assert.equal(none.json.code, "field.invalidText");
});

test("variants of one prompt lean different ways, and picking one archives the rest", async () => {
    const { store, call, upload, closed } = await setup();
    const file = await upload("spec.md", Buffer.from("# Spec"));
    const created = await call("POST", "/api/tasks", {
        repo: "demo",
        title: "Fix",
        body: "Fix it",
        variants: 3,
        attachments: [file],
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const [a, b, c] = created.json.tasks;
    assert.deepEqual(
        created.json.tasks.map((t: { variant: string }) => t.variant),
        ["A", "B", "C"],
    );
    assert.equal(a.body, "Fix it");
    assert.match(b.body, /change as little as you can/);
    assert.match(c.body, /fix the underlying design/);
    assert.deepEqual(c.attachments, ["spec.md"]);
    const group = created.json.group;
    assert.equal((await call("GET", `/api/task-groups/${group}`)).json.tasks.length, 3);
    const early = await call("POST", `/api/task-groups/${group}/pick`, { task: a.id });
    assert.equal(early.json.code, "task.variantsRunning");
    await store.update(a.id, { status: "done", prUrl: "https://github.com/acme/demo/pull/1" });
    await store.update(b.id, { status: "done", prUrl: "https://github.com/acme/demo/pull/2" });
    await store.update(c.id, { status: "failed" });
    const picked = await call("POST", `/api/task-groups/${group}/pick`, { task: a.id });
    assert.equal(picked.status, 200, JSON.stringify(picked.json));
    const archived = Object.fromEntries(
        picked.json.tasks.map((t: { variant: string; archivedAt: string | null }) => [
            t.variant,
            !!t.archivedAt,
        ]),
    );
    assert.deepEqual(archived, { A: false, B: true, C: true });
    assert.equal(
        readFileSync(closed, "utf8"),
        "https://github.com/acme/demo/pull/2 --delete-branch\n",
    );
    const stranger = await call("POST", `/api/task-groups/${group}/pick`, { task: "aaaaaaaaaaaa" });
    assert.equal(stranger.json.code, "task.notInGroup");
    const plain = await call("POST", "/api/tasks", { repo: "plain", title: "x", variants: 2 });
    assert.equal(plain.json.code, "task.variantsNeedGit");
    const many = await call("POST", "/api/tasks", { repo: "demo", title: "x", variants: 4 });
    assert.equal(many.json.code, "task.invalidVariants");
});

test("a project's branches leave out task branches, its base can change, new ones start from it", async () => {
    const { call, home } = await setup();
    const branches = await call("GET", "/api/repos/demo/branches");
    assert.deepEqual(branches.json, { base: "main", branches: ["main", "release"] });
    const unknown = await call("PUT", "/api/repos/demo/branch", { branch: "nope" });
    assert.equal(unknown.json.code, "repo.unknownBranch");
    const changed = await call("PUT", "/api/repos/demo/branch", { branch: "release" });
    assert.equal(changed.json.defaultBranch, "release");
    assert.equal((await call("GET", "/api/repos/plain/branches")).json.code, "repo.noGit");
    const created = await call("POST", "/api/repos/demo/branches", { name: "feat/x" });
    assert.equal(created.status, 201);
    assert.deepEqual(created.json.branches, ["feat/x", "main", "release"]);
    const project = join(home, "project");
    assert.equal(
        await must("git", ["-C", project, "rev-parse", "feat/x"]),
        await must("git", ["-C", project, "rev-parse", "release"]),
    );
    for (const name of ["olimp/x", "-x", "a..b", "@{-1}"])
        assert.equal(
            (await call("POST", "/api/repos/demo/branches", { name })).json.code,
            "repo.invalidBranch",
        );
    assert.equal(
        (await call("POST", "/api/repos/demo/branches", { name: "main" })).json.code,
        "repo.branchExists",
    );
});

test("fetching a GitHub project shows origin's newer branch on its Git page, not a diverged one", async () => {
    const { call, home, store } = await setup();
    const { bare, seed } = await bareRepo(home, "site", { "README.md": "# Site\n" });
    const site = join(home, "site");
    await must("git", ["clone", "-q", bare, site]);
    await store.addRepo("site", "main", site, "acme/site");
    await commitFiles(seed, { "page.ts": "export {};\n" }, "Merged on GitHub");
    await must("git", ["-C", seed, "push", "-q", bare, "main"]);
    const top = async () => (await call("GET", "/api/repos/site/commits")).json.commits[0].title;
    assert.equal(await top(), "init");
    assert.equal((await call("POST", "/api/repos/site/fetch", {})).status, 200);
    assert.equal(await top(), "Merged on GitHub");
    assert.equal(
        (await call("GET", "/api/repos/site/files?path=page.ts")).json.content,
        "export {};\n",
    );
    // The folder's checkout is left as it was.
    assert.equal(existsSync(join(site, "page.ts")), false);
    await commitFiles(site, { "local.ts": "export {};\n" }, "Only in the folder");
    assert.equal(await top(), "Only in the folder");
    assert.equal((await call("POST", "/api/repos/demo/fetch", {})).json.code, "repo.fetchFailed");
    assert.equal(
        (await call("POST", "/api/repos/plain/fetch", {})).json.code,
        "github.localProject",
    );
});

test("pulling a GitHub project fast-forwards its folder and refuses changes or a diverged branch", async () => {
    const { call, home, store } = await setup();
    const { bare, seed } = await bareRepo(home, "site", { "README.md": "# Site\n" });
    const site = join(home, "site");
    await must("git", ["clone", "-q", bare, site]);
    await store.addRepo("site", "main", site, "acme/site");
    await commitFiles(seed, { "AGENTS.md": "# Agents\n" }, "Merged on GitHub");
    await must("git", ["-C", seed, "push", "-q", bare, "main"]);
    const pulled = await call("POST", "/api/repos/site/pull", {});
    assert.equal(pulled.status, 200);
    assert.equal(pulled.json.pulled.branch, "main");
    assert.equal(pulled.json.pulled.commits, 1);
    assert.equal(readFileSync(join(site, "AGENTS.md"), "utf8"), "# Agents\n");
    // Up to date: nothing moves.
    assert.equal((await call("POST", "/api/repos/site/pull", {})).json.pulled.commits, 0);
    // A changed tracked file stops it, and stays as it was.
    await commitFiles(seed, { "page.ts": "export {};\n" }, "Second merge");
    await must("git", ["-C", seed, "push", "-q", bare, "main"]);
    writeFileSync(join(site, "AGENTS.md"), "# Mine\n");
    const dirty = await call("POST", "/api/repos/site/pull", {});
    assert.deepEqual([dirty.status, dirty.json.code], [409, "repo.pullDirty"]);
    assert.equal(readFileSync(join(site, "AGENTS.md"), "utf8"), "# Mine\n");
    assert.equal(existsSync(join(site, "page.ts")), false);
    // A local commit GitHub lacks: diverged, the folder keeps it.
    await must("git", ["-C", site, "checkout", "-q", "--", "AGENTS.md"]);
    await commitFiles(site, { "local.ts": "export {};\n" }, "Only in the folder");
    const diverged = await call("POST", "/api/repos/site/pull", {});
    assert.deepEqual([diverged.status, diverged.json.code], [409, "repo.pullDiverged"]);
    assert.equal(existsSync(join(site, "local.ts")), true);
    assert.equal(existsSync(join(site, "page.ts")), false);
    // A detached HEAD has no branch to move.
    await must("git", ["-C", site, "checkout", "-q", "--detach"]);
    assert.equal((await call("POST", "/api/repos/site/pull", {})).json.code, "repo.pullDetached");
    // A branch origin does not have.
    await must("git", ["-C", site, "checkout", "-q", "-b", "local-only"]);
    assert.equal((await call("POST", "/api/repos/site/pull", {})).json.code, "repo.pullNoUpstream");
    assert.equal(
        (await call("POST", "/api/repos/plain/pull", {})).json.code,
        "github.localProject",
    );
});

test("prompt templates are saved as a whole, null brings the built-in ones back", async () => {
    const { call } = await setup();
    assert.equal((await call("GET", "/api/prompt-templates")).json, null);
    const templates = [{ id: "tests", label: "Add tests", text: "Add tests for the change." }];
    assert.deepEqual((await call("PUT", "/api/prompt-templates", { templates })).json, templates);
    assert.deepEqual((await call("GET", "/api/prompt-templates")).json, templates);
    const bad = await call("PUT", "/api/prompt-templates", {
        templates: [{ id: "x y", label: "a", text: "b" }],
    });
    assert.equal(bad.json.code, "templates.invalid");
    await call("PUT", "/api/prompt-templates", { templates: null });
    assert.equal((await call("GET", "/api/prompt-templates")).json, null);
});

test("the global instructions are saved trimmed, and empty clears them", async () => {
    const { call } = await setup();
    assert.deepEqual((await call("GET", "/api/instructions")).json, { instructions: "" });
    const saved = await call("PUT", "/api/instructions", { instructions: "  Be brief.\n" });
    assert.deepEqual(saved.json, { instructions: "Be brief." });
    assert.deepEqual((await call("GET", "/api/instructions")).json, { instructions: "Be brief." });
    const long = await call("PUT", "/api/instructions", { instructions: "x".repeat(20_001) });
    assert.equal(long.status, 200);
    const bad = await call("PUT", "/api/instructions", { instructions: "x".repeat(100_001) });
    assert.equal(bad.json.code, "instructions.invalid");
    await call("PUT", "/api/instructions", { instructions: " " });
    assert.deepEqual((await call("GET", "/api/instructions")).json, { instructions: "" });
});

test("a task without an agent takes its project's, then the installation's default", async () => {
    const { call } = await setup();
    assert.deepEqual((await call("GET", "/api/agent-defaults")).json, {
        agent: "claude",
        models: {},
        efforts: {},
    });
    const defaults = {
        agent: "codex",
        models: { claude: "opus", codex: "" },
        efforts: { claude: "high", codex: "" },
    };
    const saved = await call("PUT", "/api/agent-defaults", defaults);
    assert.deepEqual(saved.json, {
        agent: "codex",
        models: { claude: "opus" },
        efforts: { claude: "high" },
    });
    // Only Claude and Codex take a level.
    for (const efforts of [{ cursor: "high" }, { claude: "Very High" }]) {
        const refused = await call("PUT", "/api/agent-defaults", { agent: "claude", efforts });
        assert.equal(refused.json.code, "agents.invalid", JSON.stringify(efforts));
    }
    const bad = await call("PUT", "/api/agent-defaults", { agent: "gpt" });
    assert.equal(bad.json.code, "agents.invalid");
    const task = async (body: object = {}) =>
        (await call("POST", "/api/tasks", { repo: "demo", title: "T", body: "", ...body })).json;
    assert.equal((await task()).agent, "codex");
    assert.equal((await task({ agent: "claude" })).agent, "claude");
    const chosen = await call("PUT", "/api/repos/demo/agents", {
        agent: "claude",
        models: { codex: "gpt-5-codex" },
        logins: { claude: "work", codex: "default" },
    });
    assert.deepEqual(chosen.json.agents, {
        agent: "claude",
        models: { codex: "gpt-5-codex" },
        efforts: {},
        logins: { claude: "work" },
    });
    assert.equal((await task()).agent, "claude");
    for (const body of [
        { agent: "gpt" },
        { logins: { claude: "../x" } },
        { models: { x: "a" } },
        { efforts: { pi: "low" } },
    ]) {
        const refused = await call("PUT", "/api/repos/demo/agents", body);
        assert.equal(refused.json.code, "agents.invalid", JSON.stringify(body));
    }
});

test("the model and the attachments' folder reach each agent's command line", () => {
    const cfg = loadConfig({ OLIMP_HOME: root });
    const claude = agentRunner(cfg, "claude").call("Do it", "/tree", {}, {}, [], {
        model: "opus",
        dirs: ["/home/x/attachments/t1"],
    });
    assert.deepEqual(claude.args.slice(-4), [
        "--model",
        "opus",
        "--add-dir",
        "/home/x/attachments/t1",
    ]);
    const codex = agentRunner(cfg, "codex").call("Do it", "/tree", {}, {}, [], {
        model: "gpt-5-codex",
        dirs: [],
    });
    assert.deepEqual(codex.args.slice(-4), ["-m", "gpt-5-codex", "--", "Do it"]);
    assert.ok(!agentRunner(cfg, "claude").call("x", "/t", {}, {}, []).args.includes("--model"));
});

test("the effort level reaches Claude as --effort and Codex as model_reasoning_effort", () => {
    const cfg = loadConfig({ OLIMP_HOME: root });
    const claude = agentRunner(cfg, "claude").call("Do it", "/tree", {}, {}, [], {
        model: "opus",
        effort: "high",
        dirs: [],
    });
    assert.deepEqual(claude.args.slice(-4), ["--model", "opus", "--effort", "high"]);
    const codex = agentRunner(cfg, "codex").call("Do it", "/tree", {}, {}, [], {
        model: null,
        effort: "low",
        dirs: [],
    });
    assert.deepEqual(codex.args.slice(-4), ["-c", 'model_reasoning_effort="low"', "--", "Do it"]);
    for (const agent of ["claude", "codex"] as const) {
        const args = agentRunner(cfg, agent).call("x", "/t", {}, {}, [], {
            model: null,
            effort: null,
            dirs: [],
        }).args;
        assert.ok(!args.includes("--effort") && !args.some((a) => a.includes("reasoning")));
    }
});

test("without accounts a second login may point at any config folder, which removal keeps", async () => {
    const { call } = await setup();
    const folder = join(root, `claude-work-${Date.now()}`);
    const added = await call("POST", "/api/agents/claude/logins", { folder });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    assert.deepEqual(
        [added.json.name, added.json.dir, added.json.linked],
        [folder.split("/").at(-1), folder, true],
    );
    assert.ok(existsSync(folder));
    const own = await call("POST", "/api/agents/claude/logins", { name: "spare" });
    assert.equal(own.json.linked, false);
    for (const [body, code] of [
        [{ folder: "relative/x" }, "login.invalidFolder"],
        [{ folder: "/x", name: "Bad Name" }, "login.invalidName"],
    ] as const) {
        const refused = await call("POST", "/api/agents/claude/logins", body);
        assert.equal(refused.json.code, code, JSON.stringify(body));
    }
    const single = await call("POST", "/api/agents/cursor/logins", { name: "work" });
    assert.equal(single.json.code, "login.single");
    await call("DELETE", `/api/agents/claude/logins/${added.json.name}`, {});
    assert.ok(existsSync(folder));
});

test("OpenCode gets the step's MCP servers in its environment; Cursor and pi refuse them", () => {
    const cfg = loadConfig({ OLIMP_HOME: root });
    const servers = {
        gh: {
            kind: "stdio" as const,
            command: "npx",
            args: ["gh-mcp"],
            env: { GITHUB_TOKEN: ref("GH_SECRET") },
        },
    };
    const opencode = agentRunner(cfg, "opencode").call(
        "Do it",
        "/tree",
        servers,
        {
            GH_SECRET: "s3cret",
        },
        [],
    );
    assert.deepEqual(JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT ?? ""), {
        mcp: {
            gh: {
                type: "local",
                command: ["npx", "gh-mcp"],
                environment: { GITHUB_TOKEN: "s3cret" },
                enabled: true,
            },
        },
    });
    assert.ok(!opencode.args.join(" ").includes("s3cret"));
    for (const agent of ["cursor", "pi"] as const)
        assert.throws(
            () => agentRunner(cfg, agent).call("Do it", "/tree", servers, {}, []),
            /cannot be given MCP servers/,
        );
});

test("attached file names stay on the disk as they are, without folders", () => {
    assert.equal(safeName("../../etc/passwd"), "passwd");
    assert.equal(safeName("C:\\Users\\a\\zrzut ekranu.png"), "zrzut ekranu.png");
    assert.equal(safeName(".env"), "env");
    assert.equal(safeName("a\u0000b<c>.txt"), "a_b_c_.txt");
    assert.deepEqual(uniqueNames(["a.png", "A.png", "a.png", "b"]), [
        "a.png",
        "A-2.png",
        "a-3.png",
        "b",
    ]);
});

test("Claude's models come from its CLI's list_models answer with their effort levels", async () => {
    const dir = mkdtempSync(join(root, "models-"));
    const answer = JSON.stringify({
        type: "control_response",
        response: {
            subtype: "success",
            request_id: "olimp-list-models",
            response: {
                models: [
                    {
                        value: "default",
                        displayName: "Default (recommended)",
                        supportsEffort: true,
                        supportedEffortLevels: ["low", "medium", "high"],
                    },
                    {
                        value: "claude-opus-4-6",
                        displayName: "Opus 4.6",
                        supportsEffort: true,
                        supportedEffortLevels: ["low", "high", "max"],
                    },
                    {
                        value: "opus",
                        displayName: "Opus 5.5",
                        description: "For complex work",
                        supportsEffort: true,
                        // A bad entry is skipped, a repeated one counted once.
                        supportedEffortLevels: ["low", 7, "High Effort", "high", "high", " max "],
                    },
                    { value: "haiku", supportsEffort: false, supportedEffortLevels: ["low"] },
                    { value: "sonnet", supportedEffortLevels: "all" },
                ],
            },
        },
    });
    const cli = script(
        dir,
        "claude",
        `read -r line; echo '{"type":"system"}'; echo '${answer}'; sleep 5`,
    );
    // Auto first, with the levels of the CLI's default; then aliases before pinned versions.
    assert.deepEqual(await discoverClaudeModels(cli, { PATH: process.env.PATH ?? "" }), [
        {
            agent: "claude",
            value: "",
            label: "Default (recommended)",
            description: "",
            efforts: ["low", "medium", "high"],
        },
        {
            agent: "claude",
            value: "opus",
            label: "Opus 5.5",
            description: "For complex work",
            efforts: ["low", "high", "max"],
        },
        { agent: "claude", value: "haiku", label: "haiku", description: "", efforts: [] },
        { agent: "claude", value: "sonnet", label: "sonnet", description: "", efforts: [] },
        {
            agent: "claude",
            value: "claude-opus-4-6",
            label: "Opus 4.6",
            description: "",
            efforts: ["low", "high", "max"],
        },
    ]);
    // A default without levels is no entry of its own: Auto stays the panel's.
    assert.deepEqual(
        claudeModels({ models: [{ value: "default" }, { value: "opus" }] }).map((m) => m.value),
        ["opus"],
    );
    assert.throws(() => claudeModels({ models: "none" }));
    const old = script(dir, "old-claude", "read -r line; exit 1");
    await assert.rejects(discoverClaudeModels(old, { PATH: process.env.PATH ?? "" }));
});

test("the plan's limits come from the Claude CLI's get_usage answer; without them there are none", async () => {
    const dir = mkdtempSync(join(root, "usage-"));
    const resets = "2026-12-08T11:00:00.799368+00:00";
    const answer = JSON.stringify({
        type: "control_response",
        response: {
            subtype: "success",
            request_id: "olimp-get-usage",
            response: {
                subscription_type: "max",
                rate_limits_available: true,
                rate_limits: {
                    five_hour: { utilization: 5, resets_at: resets },
                    seven_day: { utilization: 143, resets_at: null },
                    seven_day_opus: null,
                    model_scoped: [
                        { display_name: "Fable", utilization: 43, resets_at: resets },
                        { display_name: "Unknown", utilization: null, resets_at: null },
                    ],
                },
            },
        },
    });
    // Answers only a request that skips the scan of local transcripts.
    const cli = script(
        dir,
        "claude",
        `read -r line; case "$line" in *'"skip_behaviors":true'*) echo '${answer}';; esac; sleep 5`,
    );
    const usage = await claudeControl(
        cli,
        { PATH: process.env.PATH ?? "" },
        {
            subtype: "get_usage",
            skip_behaviors: true,
        },
    );
    assert.deepEqual(planUsageOf(usage), {
        plan: "max",
        session: { used: 5, resetsAt: resets },
        week: { used: 100, resetsAt: null },
        models: [{ name: "Fable", used: 43, resetsAt: resets }],
    });
    assert.equal(planUsageOf({ subscription_type: null, rate_limits: null }), null);
    assert.equal(planUsageOf({ rate_limits: { five_hour: null, model_scoped: [] } }), null);
    assert.equal(planUsageOf(null), null);
});

test("Codex's models come from its app-server, page by page; an agent not installed lists none", async () => {
    const dir = mkdtempSync(join(root, "codex-models-"));
    const pages = [
        {
            data: [
                {
                    model: "gpt-5.5-codex",
                    displayName: "GPT-5.5 Codex",
                    isDefault: true,
                    supportedReasoningEfforts: [
                        { reasoningEffort: "low", description: "Fast" },
                        { reasoningEffort: "high" },
                        { description: "no level" },
                    ],
                },
                { model: "x", hidden: true },
            ],
            nextCursor: "p2",
        },
        {
            data: [
                {
                    model: "gpt-5.5-mini",
                    description: "Fast",
                    supportedReasoningEfforts: ["minimal", "medium"],
                },
            ],
            nextCursor: null,
        },
    ];
    const cli = script(
        dir,
        "codex",
        `[ "$1" = app-server ] || exit 9
read -r line; echo '{"id":1,"result":{}}'
read -r line
read -r line; echo '{"id":2,"result":${JSON.stringify(pages[0])}}'
read -r line; echo '{"id":3,"result":${JSON.stringify(pages[1])}}'
sleep 5`,
    );
    // Auto takes the levels of the model Codex runs by default.
    assert.deepEqual(await discoverCodexModels(cli, { PATH: process.env.PATH ?? "" }), [
        {
            agent: "codex",
            value: "",
            label: "Auto",
            description: "GPT-5.5 Codex",
            efforts: ["low", "high"],
        },
        {
            agent: "codex",
            value: "gpt-5.5-codex",
            label: "GPT-5.5 Codex",
            description: "",
            efforts: ["low", "high"],
        },
        {
            agent: "codex",
            value: "gpt-5.5-mini",
            label: "gpt-5.5-mini",
            description: "Fast",
            efforts: ["minimal", "medium"],
        },
    ]);
    const cfg = {
        ...loadConfig({ OLIMP_HOME: root }),
        claude: "",
        codex: cli,
        cursor: null,
        opencode: null,
    };
    const models = await listModels(cfg, dir);
    assert.deepEqual([...new Set(models.map((m) => m.agent))], ["codex"]);
});

test("a source from a file or a link becomes a note and a task that weaves it, citing the note", async () => {
    const { cfg, call, upload } = await setup();
    const served = createServer((req, res) => {
        const [type, body] =
            req.url === "/docs/guide"
                ? ["text/html; charset=utf-8", "<h1>Guide</h1>"]
                : req.url === "/logo"
                  ? ["image/png", "png"]
                  : req.url === "/huge"
                    ? ["text/plain", "A".repeat(UPLOAD_MAX + 1)]
                    : ["text/plain", ""];
        res.writeHead(req.url === "/gone" ? 404 : 200, { "content-type": type });
        res.end(body);
    });
    servers.push(served);
    await new Promise<void>((resolve) => served.listen(0, "127.0.0.1", resolve));
    const site = `http://127.0.0.1:${(served.address() as AddressInfo).port}`;

    const id = await upload("notes.md", Buffer.from("# Notes\nUse pnpm."));
    const off = await call("POST", "/api/repos/demo/memory/sources", { upload: id });
    assert.deepEqual([off.status, off.json.code], [409, "memory.off"]);
    await call("PATCH", "/api/repos/demo/settings", { memory: true });
    const filed = await call("POST", "/api/repos/demo/memory/sources", { upload: id });
    assert.equal(filed.status, 201, JSON.stringify(filed.json));
    assert.match(filed.json.note.text, /^Source: notes\.md \(/);
    assert.equal(filed.json.task.title, "Ingest notes.md");
    assert.match(filed.json.task.body, new RegExp(`note ${filed.json.note.id} records it`));
    assert.deepEqual(filed.json.task.attachments, ["notes.md"]);
    assert.equal(
        readFileSync(join(attachmentsDir(cfg, filed.json.task.id), "notes.md"), "utf8"),
        "# Notes\nUse pnpm.",
    );

    const linked = await call("POST", "/api/repos/demo/memory/sources", {
        url: `${site}/docs/guide`,
    });
    assert.equal(linked.status, 201, JSON.stringify(linked.json));
    assert.match(linked.json.note.text, new RegExp(`^Source: ${site}/docs/guide \\(text/html`));
    assert.deepEqual(linked.json.task.attachments, ["guide.html"]);
    const file = join(attachmentsDir(cfg, linked.json.task.id), "guide.html");
    assert.equal(readFileSync(file, "utf8"), "<h1>Guide</h1>");

    const refused: [object, number, string][] = [
        [{}, 400, "memory.sourceMissing"],
        [{ url: `${site}/docs/guide`, upload: id }, 400, "memory.sourceMissing"],
        [{ url: "ftp://example.com/x" }, 400, "memory.invalidSourceUrl"],
        [{ upload: "0".repeat(24) }, 400, "task.uploadExpired"],
        [{ url: `${site}/logo` }, 400, "memory.sourceType"],
        [{ url: `${site}/huge` }, 413, "memory.sourceTooLarge"],
        [{ url: `${site}/gone` }, 502, "memory.sourceFetch"],
    ];
    for (const [body, status, code] of refused) {
        const res = await call("POST", "/api/repos/demo/memory/sources", body);
        assert.deepEqual([res.status, res.json.code], [status, code], JSON.stringify(body));
    }
});

test("what only shows an agent's work stays out of its commits", async () => {
    const { home } = await setup();
    const tree = join(home, "project");
    await openOlimpDir(tree);
    await openOlimpDir(tree);
    const exclude = readFileSync(join(tree, ".git", "info", "exclude"), "utf8");
    assert.equal(exclude.split("\n").filter((line) => line === "/.olimp/").length, 1);
    assert.equal(exclude.split("\n").filter((line) => line === `/${SHOWN_DIR}/`).length, 1);
    mkdirSync(join(tree, SHOWN_DIR));
    writeFileSync(join(tree, SHOWN_DIR, "home.png"), PNG);
    const status = await must("git", [
        "-C",
        tree,
        "status",
        "--porcelain",
        "--untracked-files=all",
    ]);
    assert.doesNotMatch(status, /olimp-out/);
});
