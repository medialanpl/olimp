import type { IncomingMessage } from "node:http";
import { basename } from "node:path";
import type { Config } from "../config.ts";
import { folderFile, folderFileHeaders, folderFiles } from "../folder-files.ts";
import { FileBody, HttpError } from "../http.ts";
import { FOLDER_FILE_MAX, PATH_MAX } from "../limits.ts";
import type { Store } from "../store.ts";
import { jobFolder, runWorkFolder } from "../worktrees.ts";
import { type Answer, filePath, repoOf } from "./shared.ts";

const ROUTE = /^\/api\/(tasks|workflow-runs)\/([0-9a-f]{12})\/folder(?:\/(.*))?$/;

// Where a task or a run works: its worktree (a scratch run's folder) while it is there, or the
// project's folder. Null once the folder is gone.
async function folderOf(store: Store, cfg: Config, kind: string, id: string) {
    if (kind === "tasks") {
        const task = await store.task(id);
        if (!task) throw new HttpError(404, "task.notFound", { task: id });
        const tree = task.workspace === "worktree" ? (task.thread ?? task.id) : null;
        return jobFolder(cfg, await repoOf(store, task.repo), tree);
    }
    const run = await store.run(id);
    if (!run) throw new HttpError(404, "run.notFound", { run: id });
    return runWorkFolder(cfg, await repoOf(store, run.repo), run);
}

// The path after /folder/, each part as the address encodes it, so an HTML report's relative
// links reach the files beside it.
function pathOf(encoded: string): string {
    try {
        return filePath(encoded.split("/").map(decodeURIComponent).join("/"));
    } catch {
        throw new HttpError(400, "task.badPath", { max: PATH_MAX });
    }
}

// The files of a task's or a run's folder, also the ones git ignores (git's own data and
// node_modules aside), and one of them as it is, for the panel to show or download.
export async function folderRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    path: string,
): Promise<Answer | undefined> {
    const match = ROUTE.exec(path);
    if (!match || req.method !== "GET") return undefined;
    const [, kind = "", id = "", rest] = match;
    const owner = kind === "tasks" ? { task: id } : { run: id };
    const folder = await folderOf(store, cfg, kind, id);
    if (rest === undefined || rest === "") {
        if (!folder) return [200, { ...owner, present: false, files: [], truncated: false }];
        return [200, { ...owner, present: true, ...(await folderFiles(folder)) }];
    }
    const file = pathOf(rest);
    if (!folder) throw new HttpError(404, "folder.gone", { job: id });
    const found = await folderFile(folder, file);
    if (!found)
        throw new HttpError(404, "folder.fileNotFound", {
            job: id,
            path: file,
            max: FOLDER_FILE_MAX / 1024 / 1024,
        });
    const name = encodeURIComponent(basename(file));
    return [
        200,
        new FileBody(
            found.data,
            found.type,
            `${found.kind === "file" ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
            folderFileHeaders(found.kind),
        ),
    ];
}
