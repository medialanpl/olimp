import { constants, type Dirent, existsSync } from "node:fs";
import {
    type FileHandle,
    mkdir,
    open,
    readdir,
    realpath,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { SKIPPED } from "./folder-files.ts";
import { FOLDER_ENTRIES_MAX, FOLDER_FILE_MAX, OUTPUTS_MAX } from "./limits.ts";

// Where an agent leaves what only shows its work (screenshots, a report), kept out of commits;
// unlike .olimp/ it stays after the step, and OLIMP keeps a copy when the folder goes.
export const SHOWN_DIR = ".olimp-out";

// A repository's id or a job folder's name (a task id, a thread's or a run's): one plain part of
// a path, never `..`.
const NAME = /^[A-Za-z0-9_-]+$/;

// What a job left in its folder's .olimp-out/, kept after the folder goes, under its folder's name
// (`task.thread ?? task.id`, `runFolder(run)`): its answers link those files as long as it exists.
export const outputsDir = (home: string, repo: string, folder: string) =>
    join(home, "outputs", repo, folder);

// The kept copy of a job folder, holding .olimp-out/ as the folder had it; null when there is none.
export function archivedFolder(home: string, repo: string, folder: string): string | null {
    if (!NAME.test(repo) || !NAME.test(folder)) return null;
    const dir = outputsDir(home, repo, folder);
    return existsSync(join(dir, SHOWN_DIR)) ? dir : null;
}

// Copies the regular files of `tree`'s .olimp-out/ into the job folder's archive, over what an
// earlier job of the thread kept under the same path, before the folder goes. Agents write that
// folder, so a file is taken by its real path inside it (a link that leads out, a pipe or a
// device is skipped), up to FOLDER_FILE_MAX each and OUTPUTS_MAX in all. `since` (ms) leaves out
// what changed before the job began, for a project folder that every job shares. What is skipped
// is logged; nothing here fails the job or keeps the folder.
export async function archiveOutputs(
    home: string,
    repo: string,
    folder: string,
    tree: string,
    since = 0,
): Promise<void> {
    if (!NAME.test(repo) || !NAME.test(folder)) return;
    try {
        let root: string;
        try {
            root = await realpath(join(tree, SHOWN_DIR));
            // .olimp-out itself may be a link elsewhere: then it is not the folder's.
            if (root !== join(await realpath(tree), SHOWN_DIR)) {
                console.error(`outputs of ${folder}: ${SHOWN_DIR} leads outside ${tree}, not kept`);
                return;
            }
        } catch {
            return;
        }
        const target = join(outputsDir(home, repo, folder), SHOWN_DIR);
        const skipped: string[] = [];
        let total = 0;
        let seen = 0;
        const dirs = [""];
        walk: while (dirs.length) {
            const dir = dirs.shift() as string;
            let entries: Dirent[];
            try {
                entries = await readdir(join(root, dir), { withFileTypes: true });
            } catch {
                continue;
            }
            for (const entry of entries) {
                if (++seen > FOLDER_ENTRIES_MAX) {
                    skipped.push(`entries beyond ${FOLDER_ENTRIES_MAX}`);
                    break walk;
                }
                const path = dir ? `${dir}/${entry.name}` : entry.name;
                if (SKIPPED.has(entry.name)) continue;
                if (entry.isDirectory()) {
                    dirs.push(path);
                    continue;
                }
                if (!entry.isFile()) {
                    skipped.push(`${path} (not a regular file)`);
                    continue;
                }
                const read = await readOutput(root, path, since);
                if (read === "old") continue;
                if (typeof read === "string") {
                    skipped.push(`${path} (${read})`);
                    continue;
                }
                if (total + read.length > OUTPUTS_MAX) {
                    skipped.push(`${path} (over ${OUTPUTS_MAX / 1024 / 1024} MB in all)`);
                    continue;
                }
                const dest = join(target, path);
                // Written beside and renamed over, so a half-written file never shows. A path an
                // earlier copy holds as a folder (or the other way round) is skipped.
                const part = `${dest}.${process.pid}.part`;
                try {
                    await mkdir(dirname(dest), { recursive: true });
                    await writeFile(part, read);
                    await rename(part, dest);
                    total += read.length;
                } catch (error) {
                    await rm(part, { force: true }).catch(() => {});
                    skipped.push(`${path} (${error instanceof Error ? error.message : error})`);
                }
            }
        }
        if (skipped.length)
            console.error(`outputs of ${folder}: not kept: ${skipped.slice(0, 20).join(", ")}`);
    } catch (error) {
        console.error(`outputs of ${folder}: ${error instanceof Error ? error.message : error}`);
    }
}

// Linux stamps files from a coarse clock that trails Date.now() by up to one tick (measured ~8 ms),
// so a file written just after a job began can look older than the job.
const MTIME_SLACK_MS = 100;

// One file of .olimp-out/ by its real path there, as `folderFile` reads it: a reason when it is
// not kept, "old" when it changed before `since` (within the clock's slack).
async function readOutput(root: string, path: string, since: number): Promise<Buffer | string> {
    let handle: FileHandle | null = null;
    try {
        const file = await realpath(join(root, path));
        if (!file.startsWith(root + sep)) return "leads outside";
        handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        const info = await handle.stat();
        if (!info.isFile()) return "not a regular file";
        if (info.mtimeMs < since - MTIME_SLACK_MS) return "old";
        const over = `over ${FOLDER_FILE_MAX / 1024 / 1024} MB`;
        if (info.size > FOLDER_FILE_MAX) return over;
        const data = await handle.readFile();
        return data.length > FOLDER_FILE_MAX ? over : data;
    } catch {
        return "unreadable";
    } finally {
        await handle?.close();
    }
}
