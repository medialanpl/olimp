// Paths an answer, a question or a gate's message names in its job's folder, as Markdown writes
// them: an image ![alt](shots/home.png) and a link [report](report.md), also with <…> around the
// path and a title after it. An image that is itself a link, [![alt](…)](…), is left alone: its
// thumbnail would be a link inside a link.
const IMAGE =
    /(?<!\[)!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s()<>]+))(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
const LINK =
    /(?<![!\]\\])\[([^[\]\n]+)\]\(\s*(?:<([^>\n]+)>|([^\s()<>]+))(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
// Fenced blocks and code spans show Markdown as it was written.
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/;
const SHOWN = /\.(png|jpe?g|gif|webp|svg)$/i;

// A file name may hold a % of its own.
function decoded(path: string): string {
    try {
        return decodeURIComponent(path);
    } catch {
        return path;
    }
}

// A path the job's folder can hold, from its root: no scheme, no host, not from the panel's root,
// no way above the folder. `dir` is where a file that names it sits (`docs/` for docs/a.md).
export function inFolder(path: string, dir = ""): string | null {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || /^[/#?]/.test(path) || path.includes("\\"))
        return null;
    const parts: string[] = dir.split("/").filter(Boolean);
    for (const part of path.split("/")) {
        if (part === "") return null;
        if (part === ".") continue;
        if (part === "..") {
            if (!parts.length) return null;
            parts.pop();
        } else parts.push(part);
    }
    return parts.length ? parts.join("/") : null;
}

// The API address of a file of a job's folder, each part encoded on its own; parentheses too, so
// the address never ends a Markdown link early.
export function folderUrl(base: string, path: string, version?: string): string {
    const encoded = path
        .split("/")
        .map((part) => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29"))
        .join("/");
    return `${base}/folder/${encoded}${version ? `?${new URLSearchParams({ v: version })}` : ""}`;
}

// The path of a folder file an address points at, for a link the panel opens as a preview.
export function folderPathOf(base: string, href: string): string | null {
    const prefix = `${base}/folder/`;
    if (!href.startsWith(prefix)) return null;
    try {
        return (
            href.slice(prefix.length).split("?")[0]?.split("/").map(decodeURIComponent).join("/") ??
            null
        );
    } catch {
        return null;
    }
}

// Points the images and links a job's Markdown names in its folder at the API, which serves them
// to the signed-in panel; the Markdown renderer drops a relative path otherwise. `base` is the
// job's address (/api/tasks/<id> or /api/workflow-runs/<id>); `version` changes when the text
// does, so a file written again under the same name is read again. `dir` is the folder of a file
// whose Markdown this is, as its own relative paths start there.
export function withFolderFiles(markdown: string, base: string, version: string, dir = ""): string {
    const shown = (text: string) =>
        text
            .replace(IMAGE, (whole, alt: string, angled?: string, bare?: string) => {
                const path = inFolder(decoded(angled ?? bare ?? ""), dir);
                if (!path || !SHOWN.test(path)) return whole;
                return `![${alt}](${folderUrl(base, path, version)})`;
            })
            .replace(LINK, (whole, label: string, angled?: string, bare?: string) => {
                const path = inFolder(decoded(angled ?? bare ?? ""), dir);
                if (!path) return whole;
                return `[${label}](${folderUrl(base, path)})`;
            });
    return markdown
        .split(CODE)
        .map((part, i) => (i % 2 ? part : shown(part)))
        .join("");
}
