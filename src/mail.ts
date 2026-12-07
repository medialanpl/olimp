import { createTransport } from "nodemailer";
import { EMAIL, seal, unseal } from "./auth.ts";
import type { Config } from "./config.ts";
import { text as field, HttpError } from "./http.ts";
import type { Store } from "./store.ts";

export const mailReady = (cfg: Pick<Config, "smtpUrl" | "mailFrom">) =>
    Boolean(cfg.smtpUrl && cfg.mailFrom);

export interface Mail {
    to: string;
    subject: string;
    // Blocks of plain text with the light markup of `block`; `link` becomes a button in the HTML
    // part and a line in the text.
    paragraphs: string[];
    link?: { label: string; url: string };
    code?: string;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = "#1c1f26";
const PAPER = "#f4f1ea";
const LINE = "#e6e1d5";
const TEXT = `margin:0 0 12px;font:15px/1.55 ${FONT};color:${INK}`;
const BUTTON = `display:inline-block;border-radius:8px;background:${INK};color:${PAPER};text-decoration:none`;

// An address ends before the punctuation of the sentence around it.
const ADDRESS = /https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)]/.source;
const INLINE = new RegExp(`\\*\\*(.+?)\\*\\*|\`([^\`]+)\`|${ADDRESS}`, "g");
const ALONE = new RegExp(`^${ADDRESS}$`);

// **bold**, `a value` as a chip and bare addresses as links. A link always shows its own address:
// the text often comes from an agent that read a stranger's mail.
function inline(text: string): string {
    let out = "";
    let at = 0;
    for (const match of text.matchAll(INLINE)) {
        out += escapeHtml(text.slice(at, match.index));
        const [whole, bold, chip] = match;
        if (bold !== undefined) out += `<strong>${inline(bold)}</strong>`;
        else if (chip !== undefined)
            out += `<span style="padding:2px 8px;border-radius:6px;background:${PAPER};font-weight:600;white-space:nowrap">${escapeHtml(chip)}</span>`;
        else {
            const url = escapeHtml(whole);
            out += `<a href="${url}" style="color:${INK}">${url}</a>`;
        }
        at = match.index + whole.length;
    }
    return out + escapeHtml(text.slice(at));
}

const hostOf = (line: string) =>
    ALONE.test(line) && URL.canParse(line) ? new URL(line).hostname.replace(/^www\./, "") : null;

const HEADING = [
    `margin:0 0 16px;font:700 22px/1.3 ${FONT};color:${INK}`,
    `margin:24px 0 12px;padding-top:20px;border-top:1px solid ${LINE};font:600 17px/1.35 ${FONT};color:${INK}`,
    `margin:0 0 10px;font:600 16px/1.35 ${FONT};color:${INK}`,
];

// One block of the body, line by line: `#` the title, `##` a section, `###` an item, `- ` a list
// and an address alone on its line a button named after its host. A block that starts with `###`
// is a card.
function block(paragraph: string): string {
    const lines = paragraph
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const parts: string[] = [];
    let open: "p" | "ul" | null = null;
    let buffer: string[] = [];
    const close = () => {
        if (open === "p") parts.push(`<p style="${TEXT}">${buffer.join("<br>")}</p>`);
        if (open === "ul")
            parts.push(
                `<ul style="${TEXT};padding-left:20px">${buffer.map((item) => `<li style="margin:0 0 6px">${item}</li>`).join("")}</ul>`,
            );
        open = null;
        buffer = [];
    };
    const add = (kind: "p" | "ul", html: string) => {
        if (open !== kind) close();
        open = kind;
        buffer.push(html);
    };
    for (const line of lines) {
        const heading = /^(#{1,3}) (.+)$/.exec(line);
        const host = hostOf(line);
        if (heading) {
            close();
            const level = (heading[1] as string).length;
            parts.push(
                `<h${level} style="${HEADING[level - 1]}">${inline(heading[2] as string)}</h${level}>`,
            );
        } else if (host) {
            close();
            parts.push(
                `<p style="margin:4px 0 12px"><a href="${escapeHtml(line)}" style="${BUTTON};padding:8px 14px;font:600 13px ${FONT}">${escapeHtml(host)} &rarr;</a></p>`,
            );
        } else if (line.startsWith("- ")) add("ul", inline(line.slice(2)));
        else add("p", inline(line));
    }
    close();
    const body = parts.join("");
    return lines[0]?.startsWith("### ")
        ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;border-collapse:separate;border:1px solid ${LINE};border-radius:10px;background:#fbfaf6"><tr><td style="padding:18px 20px 6px">${body}</td></tr></table>`
        : body;
}

// One layout for every message: the wordmark on Paper, the body on a white sheet, no images.
export function mailHtml(mail: Mail): string {
    const body = [
        ...mail.paragraphs.map(block),
        mail.code
            ? `<p style="margin:4px 0 16px;font:600 28px/1 ui-monospace,monospace;letter-spacing:.3em;color:${INK}">${escapeHtml(mail.code)}</p>`
            : "",
        mail.link
            ? `<p style="margin:20px 0 12px"><a href="${escapeHtml(mail.link.url)}" style="${BUTTON};padding:11px 20px;font:600 14px ${FONT}">${escapeHtml(mail.link.label)}</a></p>`
            : "",
    ].join("");
    return [
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>',
        `<body style="margin:0;padding:0;background:${PAPER}">`,
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAPER}"><tr><td align="center" style="padding:28px 12px 40px">`,
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">',
        `<tr><td style="padding:0 6px 14px;font:700 14px ${FONT};letter-spacing:.18em;color:${INK}">OLIMP</td></tr>`,
        `<tr><td style="padding:28px 26px 16px;border:1px solid ${LINE};border-top:3px solid #b87a20;border-radius:14px;background:#ffffff">${body}</td></tr>`,
        "</table></td></tr></table></body></html>",
    ].join("");
}

const text = (mail: Mail) =>
    [
        ...mail.paragraphs.map((p) => p.replace(/^#{1,3} /gm, "").replace(/\*\*|`/g, "")),
        mail.code ?? "",
        mail.link ? `${mail.link.label}: ${mail.link.url}` : "",
    ]
        .filter(Boolean)
        .join("\n\n");

export async function sendMail(cfg: Pick<Config, "smtpUrl" | "mailFrom">, mail: Mail) {
    if (!cfg.smtpUrl || !cfg.mailFrom)
        throw new Error("OLIMP_SMTP_URL and OLIMP_MAIL_FROM are not set");
    await createTransport(cfg.smtpUrl).sendMail({
        from: cfg.mailFrom,
        to: mail.to,
        subject: mail.subject,
        text: text(mail),
        html: mailHtml(mail),
    });
}

// A mail server saved in the panel; it replaces OLIMP_SMTP_URL and OLIMP_MAIL_FROM.
export interface MailServer {
    host: string;
    port: number;
    // TLS from the first byte (smtps, usually 465); otherwise STARTTLS when the server offers it.
    secure: boolean;
    user: string;
    from: string;
}

// The password is sealed with OLIMP_HOME/auth.key, as the TOTP secret.
type SavedMail = MailServer & { password: string | null };

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

const savedOf = async (store: Store): Promise<SavedMail | null> => {
    const row = (await store.settings()).mail;
    return row ? JSON.parse(row) : null;
};

function urlOf(server: MailServer, password: string): string {
    const url = new URL(`${server.secure ? "smtps" : "smtp"}://${server.host}:${server.port}`);
    if (server.user) {
        url.username = server.user;
        url.password = password;
    }
    return url.href;
}

function fromEnvironment(cfg: Config): { server: MailServer; password: string } | null {
    const { smtpUrl, mailFrom } = cfg.mailEnv;
    if (!smtpUrl) return null;
    try {
        const url = new URL(smtpUrl);
        const secure = url.protocol === "smtps:";
        return {
            server: {
                host: url.hostname,
                port: Number(url.port) || (secure ? 465 : 587),
                secure,
                user: decodeURIComponent(url.username),
                from: mailFrom ?? "",
            },
            password: decodeURIComponent(url.password),
        };
    } catch {
        return null;
    }
}

function applyMail(cfg: Config, saved: SavedMail | null): void {
    cfg.smtpUrl = saved
        ? urlOf(saved, saved.password ? unseal(cfg.home, saved.password) : "")
        : cfg.mailEnv.smtpUrl;
    cfg.mailFrom = saved ? saved.from : cfg.mailEnv.mailFrom;
}

// A password that no longer unseals (auth.key replaced) leaves the environment's server in force.
export async function loadMail(store: Store, cfg: Config): Promise<void> {
    try {
        applyMail(cfg, await savedOf(store));
    } catch (error) {
        console.warn(`mail server: saved one unreadable (${(error as Error).message}), env used`);
        applyMail(cfg, null);
    }
}

// Never the password, only whether there is one.
export async function mailView(store: Store, cfg: Config) {
    const saved = await savedOf(store);
    const env = fromEnvironment(cfg);
    return {
        saved: Boolean(saved),
        ready: mailReady(cfg),
        server: saved
            ? { ...saved, password: Boolean(saved.password) }
            : env && { ...env.server, password: Boolean(env.password) },
    };
}

export async function saveMail(store: Store, cfg: Config, body: Record<string, unknown>) {
    const host = field(body.host, "host", 253);
    if (!HOST.test(host)) throw new HttpError(400, "mail.invalidHost");
    const port = body.port;
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535)
        throw new HttpError(400, "mail.invalidPort");
    if (typeof body.secure !== "boolean")
        throw new HttpError(400, "field.invalidBoolean", { field: "secure" });
    const user = field(body.user, "user", 254, false);
    const from = field(body.from, "from", 320);
    if (!EMAIL.test(/<([^<>]+)>$/.exec(from)?.[1] ?? from))
        throw new HttpError(400, "mail.invalidFrom");
    const previous = await savedOf(store);
    const sealed = (value: string) => (value ? seal(cfg.home, value) : null);
    // No password keeps the one in force, saved or from the environment; "" signs in without one.
    const password =
        body.password !== undefined
            ? sealed(field(body.password, "password", 1024, false))
            : previous
              ? previous.password
              : sealed(fromEnvironment(cfg)?.password ?? "");
    const saved: SavedMail = { host, port, secure: body.secure, user, from, password };
    await store.saveSettings({ mail: JSON.stringify(saved) });
    applyMail(cfg, saved);
    return mailView(store, cfg);
}

export async function resetMail(store: Store, cfg: Config) {
    await store.saveSettings({ mail: null });
    applyMail(cfg, null);
    return mailView(store, cfg);
}
