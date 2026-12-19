import type { IncomingMessage } from "node:http";
import { basename } from "node:path";
import { repoDir } from "../clones.ts";
import type { Config } from "../config.ts";
import { FileBody, HttpError, readJson, requireAdmin, text } from "../http.ts";
import {
    BUILD_REQUEST_MAX,
    NAME_MAX,
    RUN_IMAGE_MAX,
    TASK_BODY_MAX,
    WORKFLOW_DESCRIPTION_MAX,
} from "../limits.ts";
import { archivedFolder } from "../outputs.ts";
import { projectAgent } from "../settings.ts";
import { listSkills } from "../skills.ts";
import type { RunPick, Store, User, WorkflowInput } from "../store.ts";
import { buildWorkflow } from "../workflow-builder.ts";
import {
    answerRun,
    cancelWaitingRun,
    continueThread,
    resumeFailedRun,
} from "../workflow-runner.ts";
import { type Definition, parseDefinition } from "../workflows.ts";
import { folderImage, runFolder, runWorkFolder } from "../worktrees.ts";
import {
    type Answer,
    agentOf,
    cancel,
    changesOf,
    effortOf,
    filePath,
    inputError,
    known,
    modelOf,
    pinnerOf,
    registered,
    resolved,
} from "./shared.ts";

// What a run is started or continued on: an agent, its model and level, each null for the
// project's. A continuation keeps what the thread's last run had for what it leaves out, but a new
// agent drops the model, and a new agent or model the level.
async function runPickOf(
    store: Store,
    cfg: Config,
    home: string,
    body: Record<string, unknown>,
    repo: string,
    base: RunPick = { agent: null, model: null, effort: null },
): Promise<RunPick> {
    const project = await store.repo(repo);
    const agent =
        body.agent === undefined ? base.agent : body.agent === null ? null : agentOf(body.agent);
    const model =
        body.model !== undefined ? modelOf(body.model) : agent === base.agent ? base.model : null;
    if (body.effort === undefined)
        return {
            agent,
            model,
            effort: agent === base.agent && model === base.model ? base.effort : null,
        };
    const runsOn = agent ?? (project ? await projectAgent(store, project) : "claude");
    return {
        agent,
        model,
        effort: await effortOf(store, cfg, home, body.effort, runsOn, model, project),
    };
}

const agentNodes = (definition: Definition) => definition.nodes.filter((n) => n.type === "agent");

// Agent steps name skills the same way as tasks; the sources are fetched once per definition.
async function definitionOf(
    store: Store,
    cfg: Config,
    home: string,
    value: unknown,
): Promise<Definition> {
    let definition: Definition;
    try {
        definition = parseDefinition(value);
    } catch (error) {
        inputError(error);
    }
    const agents = agentNodes(definition);
    if (agents.some((n) => n.skill)) {
        const skills = await listSkills(store, cfg, home);
        for (const node of agents) if (node.skill) node.skill = resolved(skills, node.skill);
    }
    return definition;
}

// The integrations of agent steps are checked against the workflow's repository, also when only
// the repository changes.
async function workflowInput(
    store: Store,
    cfg: Config,
    home: string,
    body: Record<string, unknown>,
    base?: WorkflowInput,
): Promise<WorkflowInput> {
    const repo = base && body.repo === undefined ? base.repo : await registered(store, body.repo);
    const definition =
        base && body.definition === undefined
            ? base.definition
            : await definitionOf(store, cfg, home, body.definition);
    if (!base || body.definition !== undefined || repo !== base.repo) {
        for (const node of agentNodes(definition))
            await known(store, repo, node.integrations ?? []);
        // A level is checked against the model when the node names its agent; a node without one
        // runs on the run's or the project's agent, which only the run knows.
        const project = await store.repo(repo);
        for (const node of definition.nodes)
            if ((node.type === "agent" || node.type === "dispatch") && node.effort && node.agent)
                await effortOf(
                    store,
                    cfg,
                    home,
                    node.effort,
                    node.agent,
                    node.model ?? null,
                    project,
                );
        // A sub-workflow node runs another workflow, of this repository or of another one, in its
        // own repository; never the one it is in.
        for (const node of definition.nodes) {
            if (node.type !== "workflow") continue;
            const sub = await store.workflow(node.workflow);
            if (!sub || (base && "id" in base && sub.id === base.id))
                throw new HttpError(400, "workflow.unknownSubWorkflow", {
                    node: node.id,
                    workflow: node.workflow,
                });
        }
    }
    return {
        name: base && body.name === undefined ? base.name : text(body.name, "name", NAME_MAX),
        description:
            base && body.description === undefined
                ? (base.description ?? "")
                : text(body.description ?? "", "description", WORKFLOW_DESCRIPTION_MAX, false),
        repo,
        definition,
    };
}

export async function workflowsRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    url: URL,
    actor: User | null,
    home: string,
): Promise<Answer | undefined> {
    const path = url.pathname;
    const method = req.method;
    const author = actor?.id ?? null;
    const pinner = pinnerOf(actor);
    if (path === "/api/workflows") {
        if (method === "GET") return [200, await store.workflows()];
        if (method === "POST") {
            const input = await workflowInput(store, cfg, home, await readJson(req));
            return [201, await store.createWorkflow(input, author)];
        }
    }
    if (path === "/api/workflows/build" && method === "POST") {
        const body = await readJson(req);
        const repo = await registered(store, body.repo);
        const request = text(body.request, "request", BUILD_REQUEST_MAX);
        return [200, await buildWorkflow(store, cfg, home, author, repo, request)];
    }
    const flow = /^\/api\/workflows\/([0-9a-f]{12})(\/run)?$/.exec(path);
    const workflow = flow && (await store.workflow(flow[1] as string));
    if (flow && workflow) {
        if (flow[2] && method === "POST") {
            const body = await readJson(req);
            const input = text(body.input, "input", TASK_BODY_MAX, false);
            // A run's own name tells it apart from the workflow's other runs in lists and alerts.
            const title = text(body.title ?? "", "title", NAME_MAX, false);
            const template = title ? { ...workflow, name: title } : workflow;
            const pick = await runPickOf(store, cfg, home, body, workflow.repo);
            return [
                201,
                await store.createRun(
                    template,
                    null,
                    author,
                    null,
                    input || null,
                    null,
                    null,
                    pick,
                ),
            ];
        }
        if (!flow[2] && method === "GET") return [200, workflow];
        if (!flow[2] && method === "PATCH") {
            const input = await workflowInput(store, cfg, home, await readJson(req), workflow);
            // An automation's condition runs in its workflow's project, with that project's secrets.
            if (
                input.repo !== workflow.repo &&
                (await store.automationsOf(workflow.id)).some((a) => a.condition)
            )
                requireAdmin(actor);
            return [200, await store.updateWorkflow(workflow.id, input)];
        }
        if (!flow[2] && method === "DELETE") {
            const users = await store.automationsOf(workflow.id);
            if (users.length)
                throw new HttpError(409, "workflow.inUse", {
                    workflow: workflow.id,
                    automations: users.map((a) => a.id).join(", "),
                });
            await store.deleteWorkflow(workflow.id);
            return [200, workflow];
        }
    }
    if (path === "/api/workflow-runs" && method === "GET") return [200, await store.runs()];
    const runId =
        /^\/api\/workflow-runs\/([0-9a-f]{12})(?:\/(trace|changes|image|cancel|retry|resume|read|answer|thread|continue))?$/.exec(
            path,
        );
    if (runId) {
        const [, id = "", action] = runId;
        const found = await store.run(id);
        if (!found) throw new HttpError(404, "run.notFound", { run: id });
        if (!action && method === "GET") return [200, found];
        if (action === "trace" && method === "GET")
            return [200, { run: id, events: await store.agentEvents({ run: id }) }];
        if (action === "changes" && method === "GET")
            return [200, { run: id, ...(await changesOf(store, cfg, found.repo, found.branch)) }];
        if (action === "image" && method === "GET") {
            const file = filePath(url.searchParams.get("path") ?? "");
            const repo = await store.repo(found.repo);
            const folder = repo ? runWorkFolder(cfg, repo, found) : null;
            const kept = repo ? archivedFolder(cfg.home, repo.id, runFolder(found)) : null;
            // The project's folder is shared with later jobs: there the run's kept copy wins.
            const shared = repo !== undefined && folder === repoDir(cfg, repo);
            let image = null;
            for (const dir of shared ? [kept, folder] : [folder, kept])
                if (dir && !image) image = await folderImage(dir, file);
            if (!image)
                throw new HttpError(404, "run.imageNotFound", {
                    run: id,
                    path: file,
                    max: RUN_IMAGE_MAX / 1024 / 1024,
                });
            return [
                200,
                new FileBody(
                    image.data,
                    image.type,
                    `inline; filename*=UTF-8''${encodeURIComponent(basename(file))}`,
                ),
            ];
        }
        if (action === "cancel" && method === "POST") {
            const reason = actor ? `cancelled by ${actor.name}` : "cancelled";
            if (
                !(found.status === "waiting" && (await cancelWaitingRun(store, cfg, found, reason)))
            )
                await cancel(store, "run", id, found.status, actor);
            return [200, await store.run(id)];
        }
        if (action === "answer" && method === "POST") {
            const body = await readJson(req);
            const wait = found.state?.wait;
            if (found.status !== "waiting" || (wait?.kind !== "gate" && wait?.kind !== "ask"))
                throw new HttpError(409, "run.notAsking", { run: id });
            const answer = text(body.answer, "answer", TASK_BODY_MAX);
            if (wait.kind === "gate" && answer !== "approve" && answer !== "reject")
                throw new HttpError(400, "run.invalidAnswer", { answer });
            const comment = text(body.comment ?? "", "comment", TASK_BODY_MAX, false) || null;
            if (!(await answerRun(store, found, answer, comment, actor?.id ?? null, cfg)))
                throw new HttpError(409, "run.notAsking", { run: id });
            return [200, await store.run(id)];
        }
        if (action === "read" && (method === "PUT" || method === "DELETE")) {
            await store.markRead(pinner, "run", id, method === "PUT");
            return [200, await store.reads(pinner)];
        }
        if (action === "retry" && method === "POST") {
            if (
                found.status === "queued" ||
                found.status === "running" ||
                found.status === "waiting"
            )
                throw new HttpError(409, "run.notFinished", { run: id, status: found.status });
            const copy = { ...found, id: found.workflow };
            return [
                201,
                await store.createRun(copy, null, author, id, found.input, null, found.thread, {
                    agent: found.agent,
                    model: found.model,
                    effort: found.effort,
                }),
            ];
        }
        if (action === "thread" && method === "GET")
            return [200, await store.threadRuns(found.thread ?? found.id)];
        if (action === "continue" && method === "POST") {
            const body = await readJson(req);
            const input = text(body.input, "input", TASK_BODY_MAX);
            const last = (await store.threadRuns(found.thread ?? found.id)).at(-1) ?? found;
            const pick = await runPickOf(store, cfg, home, body, found.repo, last);
            return [201, await continueThread(store, cfg, found, input, author, pick)];
        }
        if (action === "resume" && method === "POST") {
            if (!(await resumeFailedRun(store, found, cfg)))
                throw new HttpError(409, "run.notResumable", { run: id, status: found.status });
            return [200, await store.run(id)];
        }
    }
    return undefined;
}
