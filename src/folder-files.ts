import { constants, type Dirent } from "node:fs";
import { type FileHandle, lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { FOLDER_ENTRIES_MAX, FOLDER_FILE_MAX, FOLDER_FILES_MAX } from "./limits.ts";

// What the panel does with a file of a job's folder: an image it shows, a document it renders,
// text it prints as code, anything else it offers to download.
export type FileKind = "image" | "svg" | "markdown" | "html" | "pdf" | "text" | "file";

export interface FolderEntry {
    // From the folder's root, with `/` between its parts.
    path: string;
    size: number;
    modified: string;
    kind: FileKind;
}

export interface FolderFiles {
    files: FolderEntry[];
    truncated: boolean;
}

// Never listed: git's own data and installed packages, which no agent leaves as a result.
export const SKIPPED = new Set([".git", "node_modules"]);

const KINDS: Record<string, FileKind> = {
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".gif": "image",
    ".webp": "image",
    ".svg": "svg",
    ".md": "markdown",
    ".markdown": "markdown",
    ".mdx": "markdown",
    ".html": "html",
    ".htm": "html",
    ".pdf": "pdf",
};

const TEXT = new Set(
    (
        "txt log csv tsv json jsonl ndjson yml yaml toml ini cfg conf xml env sh bash zsh fish " +
        "ts tsx js jsx mjs cjs css scss less sass py rb php go rs java kt kts swift c h cc cpp " +
        "hpp cs sql graphql gql vue svelte astro lua pl r dart ex exs erl hs ml scala clj " +
        "gradle properties diff patch rst adoc tex bib srt vtt"
    )
        .split(" ")
        .map((ext) => `.${ext}`),
);
const TEXT_NAMES = new Set([
    "Dockerfile",
    "Makefile",
    "LICENSE",
    "README",
    "Procfile",
    ".gitignore",
    ".editorconfig",
]);

export function fileKind(path: string): FileKind {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const ext = extname(name).toLowerCase();
    return KINDS[ext] ?? (TEXT.has(ext) || TEXT_NAMES.has(name) ? "text" : "file");
}

// Every file of a job's folder, also the ones git ignores, by path. Links are not followed: one
// may point anywhere, and its target is listed where it is if it is in the folder. The walk stops
// after FOLDER_ENTRIES_MAX entries, so a checkout of a large project answers quickly.
export async function folderFiles(folder: string): Promise<FolderFiles> {
    const files: FolderEntry[] = [];
    let seen = 0;
    let truncated = false;
    const dirs = [""];
    while (dirs.length) {
        const dir = dirs.shift() as string;
        let entries: Dirent[];
        try {
            entries = await readdir(join(folder, dir), { withFileTypes: true });
        } catch {
            continue;
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
            if (++seen > FOLDER_ENTRIES_MAX || files.length >= FOLDER_FILES_MAX) {
                truncated = true;
                break;
            }
            const path = dir ? `${dir}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (!SKIPPED.has(entry.name)) dirs.push(path);
            } else if (entry.isFile()) {
                try {
                    // Not followed even if a link took the file's place since the folder was read.
                    const info = await lstat(join(folder, path));
                    if (!info.isFile()) continue;
                    files.push({
                        path,
                        size: info.size,
                        modified: info.mtime.toISOString(),
                        kind: fileKind(path),
                    });
                } catch {
                    // Removed while the folder was read.
                }
            }
        }
        if (truncated) break;
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { files, truncated };
}

// What a raster image starts with: the name alone would let a link called shot.png serve any file.
const HEAD = 12;
function rasterType(head: Buffer): string | null {
    const starts = (hex: string, at = 0) =>
        head.subarray(at, at + hex.length / 2).toString("hex") === hex;
    if (starts("89504e470d0a1a0a")) return "image/png";
    if (starts("ffd8ff")) return "image/jpeg";
    if (starts("474946383761") || starts("474946383961")) return "image/gif";
    if (starts("52494646") && starts("57454250", 8)) return "image/webp";
    return null;
}

export interface FolderFile {
    data: Buffer;
    // The content type it is served with.
    type: string;
    kind: FileKind;
}

const TYPES: Partial<Record<FileKind, string>> = {
    svg: "image/svg+xml",
    html: "text/html; charset=utf-8",
    markdown: "text/plain; charset=utf-8",
    text: "text/plain; charset=utf-8",
    pdf: "application/pdf",
    file: "application/octet-stream",
};

// A file of a job's folder by its path there, also one git ignores. Agents write that folder, so
// the file is taken by its real path (a link that leaves the folder reads nothing); a pipe or a
// link put there after the check is not opened. An image is one by what it holds; a file whose
// content does not match its kind is served as bytes to download. Null when there is none, or it
// is larger than `max`.
export async function folderFile(
    folder: string,
    path: string,
    max = FOLDER_FILE_MAX,
): Promise<FolderFile | null> {
    // What the list leaves out is not served either: git's own data holds the remote's address.
    if (path.split("/").some((part) => SKIPPED.has(part))) return null;
    let handle: FileHandle | null = null;
    try {
        const root = await realpath(folder);
        const file = await realpath(join(root, path));
        if (!file.startsWith(root + sep)) return null;
        handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        const info = await handle.stat();
        if (!info.isFile() || info.size > max) return null;
        const head = Buffer.alloc(HEAD);
        const { bytesRead } = await handle.read(head, 0, HEAD, 0);
        const start = head.subarray(0, bytesRead);
        const data = await handle.readFile();
        let kind = fileKind(path);
        if (kind === "image") {
            const type = rasterType(start);
            if (type) return { data, type, kind };
            kind = "file";
        }
        if (kind === "pdf" && !start.toString("latin1").startsWith("%PDF-")) kind = "file";
        // Git's own test for binary content: a NUL in the first 8000 bytes.
        if ((kind === "text" || kind === "markdown") && data.subarray(0, 8000).includes(0))
            kind = "file";
        return { data, type: TYPES[kind] as string, kind };
    } catch {
        // Missing, unreadable or a broken link: there is no such file either way.
        return null;
    } finally {
        await handle?.close();
    }
}

// Headers of a file served from a job's folder. Agents write what is in it, so nothing it holds
// may run: `sandbox` runs no script, sends no form and opens no window, also when the file is
// opened in a tab; it loads nothing from elsewhere, and only the panel may frame it. Any file but
// HTML gets an origin of its own too. An HTML report keeps the panel's (`allow-same-origin`, still
// without scripts), so the session reaches the pictures and styles it loads from the folder. A PDF
// gets no sandbox, as browsers show none in a sandboxed frame; their viewers run none of its
// scripts on the page's origin.
const LOADS =
    "default-src 'none'; img-src 'self' data:; media-src 'self' data:; " +
    "style-src 'self' 'unsafe-inline'; font-src 'self' data:; form-action 'none'; " +
    "base-uri 'none'; frame-ancestors 'self'";
export function folderFileHeaders(kind: FileKind): Record<string, string> {
    return {
        "content-security-policy":
            kind === "pdf"
                ? "frame-ancestors 'self'"
                : `${kind === "html" ? "sandbox allow-same-origin" : "sandbox"}; ${LOADS}`,
        "cache-control": "private, no-cache",
    };
}
