// Markdown images with a path relative to the run's folder: ![alt](shots/home.png), also with
// <…> around the path and a title after it. An image that is itself a link, [![alt](…)](…), is
// left alone: its thumbnail would be a link inside a link.
const IMAGE =
    /(?<!\[)!\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s()<>]+))(\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
// Fenced blocks and code spans show Markdown as it was written.
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/;
const RASTER = /\.(png|jpe?g|gif|webp)$/i;

// A file name may hold a % of its own.
function decoded(path: string): string {
    try {
        return decodeURIComponent(path);
    } catch {
        return path;
    }
}

// A path the run's folder can hold: no scheme, no host, not from the panel's root, no way up.
function inFolder(path: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || /^[/#?]/.test(path) || path.includes("\\"))
        return null;
    const parts = path.replace(/^(\.\/)+/, "").split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
    const clean = parts.join("/");
    return RASTER.test(clean) ? clean : null;
}

// Points the images a gate's message or a question names in its run's folder at the API, which
// serves them to the signed-in panel; the Markdown renderer drops a relative path otherwise.
// `version` changes with every wait, so a file written again under the same name is read again.
export function withRunImages(markdown: string, run: string, version: string): string {
    const shown = (text: string) =>
        text.replace(IMAGE, (whole, alt: string, angled?: string, bare?: string) => {
            const path = inFolder(decoded(angled ?? bare ?? ""));
            if (!path) return whole;
            const query = new URLSearchParams({ path, v: version });
            return `![${alt}](/api/workflow-runs/${run}/image?${query})`;
        });
    return markdown
        .split(CODE)
        .map((part, i) => (i % 2 ? part : shown(part)))
        .join("");
}
