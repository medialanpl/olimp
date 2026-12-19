import type { IncomingMessage } from "node:http";
import { basename } from "node:path";
import { repoDir } from "../clones.ts";
import type { Config } from "../config.ts";
import { folderFile, folderFileHeaders, folderFiles } from "../folder-files.ts";
import { FileBody, HttpError } from "../http.ts";
import { FOLDER_FILE_MAX, FOLDER_FILES_MAX, PATH_MAX } from "../limits.ts";
import { archivedFolder, SHOWN_DIR } from "../outputs.ts";
import type { Store, WorkflowRun } from "../store.ts";
import { jobFolder, runFolder, runWorkFolder } from "../worktrees.ts";
import { type Answer, filePath, repoOf } from "./shared.ts";

const ROUTE = /^\/api\/(tasks|workflow-runs)\/([0-9a-f]{12})\/folder(?:\/(.*))?$/;

// Where a task or a run works: its worktree (a scratch run's folder) while it is there, or the project's folder (null once
// it is gone), and the copy of its .olimp-out/ OLIMP kept when a folder of it went (null for none).
// `shared` is the project's folder, which later jobs write too.
async function foldersOf(store: Store, cfg: Config, kind: string, id: string) {
    let repoId: string;
    let tree: string | null;
    let folder: string;
    let run: WorkflowRun | undefined;
    if (kind === "tasks") {
        const task = await store.task(id);
        if (!task) throw new HttpError(404, "task.notFound", { task: id });
        repoId = task.repo;
        folder = task.thread ?? task.id;
        tree = task.workspace === "worktree" ? folder : null;
    } else {
        run = await store.run(id);
        if (!run) throw new HttpError(404, "run.notFound", { run: id });
        repoId = run.repo;
        folder = tree = runFolder(run);
    }
    const repo = await repoOf(store, repoId);
    const live = run ? runWorkFolder(cfg, repo, run) : jobFolder(cfg, repo, tree);
    return {
        live,
        archive: archivedFolder(cfg.home, repo.id, folder),
        shared: live !== null && live === repoDir(cfg, repo),
    };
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
// node_modules aside), and one of them as it is, for the panel to show or download. A worktree
// wins over the kept copy of .olimp-out/, which serves what it lacks and alone answers once it is
// gone (`present: false, archived: true`). In the project's folder, which the next job writes, the
// job's kept copy wins for .olimp-out/.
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
    const { live, archive, shared } = await foldersOf(store, cfg, kind, id);
    if (rest === undefined || rest === "") {
        const kept = archive ? await folderFiles(archive) : null;
        if (!live)
            return [
                200,
                {
                    ...owner,
                    present: false,
                    archived: Boolean(kept),
                    files: kept?.files ?? [],
                    truncated: kept?.truncated ?? false,
                },
            ];
        const listed = await folderFiles(live);
        const shown = new Set(listed.files.map((file) => file.path));
        // The kept files come first, so a large project folder does not crowd them out.
        const older = (kept?.files ?? []).filter((file) => !shown.has(file.path));
        const room = Math.max(0, FOLDER_FILES_MAX - older.length);
        return [
            200,
            {
                ...owner,
                present: true,
                archived: older.length > 0,
                files: [...listed.files.slice(0, room), ...older].sort((a, b) =>
                    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
                ),
                truncated:
                    listed.truncated || Boolean(kept?.truncated) || listed.files.length > room,
            },
        ];
    }
    const file = pathOf(rest);
    if (!live && !archive) throw new HttpError(404, "folder.gone", { job: id });
    const order = shared && file.startsWith(`${SHOWN_DIR}/`) ? [archive, live] : [live, archive];
    let found = null;
    for (const dir of order) if (dir && !found) found = await folderFile(dir, file);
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
