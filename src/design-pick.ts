// An element a person picked in the Preview's Design Mode, as the agent reads it. No Node imports:
// the proxy puts the limits into the script it adds to the app's pages, and the panel checks what
// that script posts against the same limits, since the page it runs in is not trusted.

// Characters of each field, and how many components and styles one element brings.
export const PICK_LIMITS = {
    selector: 500,
    text: 300,
    html: 3000,
    url: 2000,
    page: 2000,
    name: 120,
    file: 300,
    components: 8,
    style: 120,
    note: 2000,
} as const;

// The computed styles a change to the look usually starts from.
export const PICK_STYLES = [
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "padding",
    "margin",
    "border-radius",
    "display",
    "gap",
] as const;

// The most a box's number can be: a page is never wider or taller than this, in CSS pixels.
const BOX_MAX = 1_000_000;

export interface PickComponent {
    name: string;
    file: string;
    line: number;
}

export interface PickBox {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
}

export interface PickedElement {
    selector: string;
    text: string;
    html: string;
    // The app's own address of the page, and the page as the script tells pages apart.
    url: string;
    page: string;
    components: PickComponent[];
    box: PickBox | null;
    styles: Record<string, string>;
}

export interface Pick extends PickedElement {
    note: string;
}

const cut = (value: unknown, max: number): string =>
    typeof value === "string" ? value.slice(0, max) : "";

const number = (value: unknown, min: number): number | null =>
    typeof value === "number" && Number.isFinite(value)
        ? Math.round(Math.min(BOX_MAX, Math.max(min, value)))
        : null;

export function parseBox(value: unknown): PickBox | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    const box = {
        x: number(raw.x, -BOX_MAX),
        y: number(raw.y, -BOX_MAX),
        width: number(raw.width, 0),
        height: number(raw.height, 0),
        viewportWidth: number(raw.viewportWidth, 0),
        viewportHeight: number(raw.viewportHeight, 0),
    };
    return Object.values(box).every((n) => n !== null) ? (box as PickBox) : null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

// What the page's script posted, cut to the limits; null when it is not a picked element at all.
export function parsePicked(value: unknown): PickedElement | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    const selector = cut(raw.selector, PICK_LIMITS.selector).trim();
    if (!selector) return null;
    const components = (Array.isArray(raw.components) ? raw.components : [])
        .slice(0, PICK_LIMITS.components)
        .flatMap((item): PickComponent[] => {
            if (!item || typeof item !== "object") return [];
            const c = item as Record<string, unknown>;
            const name = oneLine(cut(c.name, PICK_LIMITS.name));
            if (!name) return [];
            const line = number(c.line, 0) ?? 0;
            return [{ name, file: oneLine(cut(c.file, PICK_LIMITS.file)), line }];
        });
    const rawStyles =
        raw.styles && typeof raw.styles === "object" ? (raw.styles as Record<string, unknown>) : {};
    const styles: Record<string, string> = {};
    for (const name of PICK_STYLES) {
        const style = cut(rawStyles[name], PICK_LIMITS.style).trim();
        if (style) styles[name] = style;
    }
    return {
        selector,
        text: cut(raw.text, PICK_LIMITS.text).trim(),
        html: cut(raw.html, PICK_LIMITS.html),
        // Each goes on a line of its own in the agent's text: a line break could forge the note's.
        url: oneLine(cut(raw.url, PICK_LIMITS.url)),
        page: cut(raw.page, PICK_LIMITS.page),
        components,
        box: parseBox(raw.box),
        styles,
    };
}

// A fence of backticks longer than any run of them inside, so the page's HTML cannot close it.
export function fenceFor(text: string, least = 3): string {
    const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
    return "`".repeat(Math.max(least, longest + 1));
}

function code(text: string): string {
    const fence = fenceFor(text, 1);
    const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
    return `${fence}${pad}${text}${pad}${fence}`;
}

export interface PickLabels {
    heading: string;
    untrusted: string;
    page: string;
    components: string;
    box: (box: PickBox) => string;
    styles: string;
    html: string;
    note: string;
}

const where = (c: PickComponent) =>
    c.file ? `${c.name} (${c.file}${c.line ? `:${c.line}` : ""})` : c.name;

// The picked elements as the agent reads them: which element, where it is and what to do with
// it. What came from the page (selector, text, HTML) is data; the note is the person's request.
export function picksText(labels: PickLabels, picks: Pick[]): string {
    const blocks = picks.map((pick, index) => {
        const text = oneLine(pick.text);
        const lines = [`${index + 1}. ${code(oneLine(pick.selector))}${text ? ` “${text}”` : ""}`];
        if (pick.url) lines.push(`${labels.page}: ${pick.url}`);
        if (pick.components.length)
            lines.push(`${labels.components}: ${pick.components.map(where).join(" < ")}`);
        if (pick.box) lines.push(labels.box(pick.box));
        const styles = Object.entries(pick.styles).map(([name, value]) => `${name}: ${value}`);
        if (styles.length) lines.push(`${labels.styles}: ${oneLine(styles.join("; "))}`);
        if (pick.note.trim()) lines.push(`${labels.note}: ${oneLine(pick.note)}`);
        const html = pick.html.trim();
        if (html) {
            const fence = fenceFor(html);
            lines.push(`${labels.html}:`, `${fence}html`, html, fence);
        }
        return lines.join("\n");
    });
    return [`${labels.heading}`, labels.untrusted, ...blocks].join("\n\n");
}
