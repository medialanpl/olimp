import { type Pick as ElementPick, PICK_LIMITS, parsePicked } from "../../../src/design-pick.ts";
import type { ProjectCommand } from "./types.ts";

// What the Preview keeps in this browser: the picks of each task or run not sent yet, so a
// half-written note outlives a reload of the panel, and the command each project's app was last
// started with, as a suggestion only.

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export interface KeptPick extends ElementPick {
    id: string;
}

const PICKS_KEY = "olimp.previewPicks";
const COMMANDS_KEY = "olimp.previewCommands";
// Owners and projects remembered, the least recently written going first, and picks per owner.
export const OWNERS_MAX = 20;
export const PICKS_MAX = 30;
const ID_MAX = 40;

function readList(storage: Storage, key: string): [string, unknown][] {
    try {
        const saved: unknown = JSON.parse(storage.getItem(key) ?? "[]");
        return Array.isArray(saved)
            ? saved.filter(
                  (entry): entry is [string, unknown] =>
                      Array.isArray(entry) && typeof entry[0] === "string",
              )
            : [];
    } catch {
        return [];
    }
}

function writeList(storage: Storage, key: string, owner: string, value: unknown): void {
    const rest = readList(storage, key).filter(([k]) => k !== owner);
    const next = value === null ? rest : [...rest, [owner, value]];
    try {
        storage.setItem(key, JSON.stringify(next.slice(-OWNERS_MAX)));
    } catch {}
}

// Read back through the same check as a page's report: the storage is this browser's, but a pick
// it holds came from a page.
export function readPicks(storage: Storage, owner: string): KeptPick[] {
    const saved = readList(storage, PICKS_KEY).find(([k]) => k === owner)?.[1];
    if (!Array.isArray(saved)) return [];
    const seen = new Set<string>();
    return saved.slice(0, PICKS_MAX).flatMap((raw): KeptPick[] => {
        const picked = parsePicked(raw);
        const item = raw as { id?: unknown; note?: unknown };
        const id = typeof item.id === "string" ? item.id.slice(0, ID_MAX) : "";
        if (!picked || !id || seen.has(id)) return [];
        seen.add(id);
        const note = typeof item.note === "string" ? item.note.slice(0, PICK_LIMITS.note) : "";
        return [{ ...picked, id, note }];
    });
}

export function writePicks(storage: Storage, owner: string, picks: readonly KeptPick[]): void {
    writeList(storage, PICKS_KEY, owner, picks.length ? picks.slice(0, PICKS_MAX) : null);
}

// A pick's id: the page's own when it is usable and new, else one of the panel's.
export function pickId(offered: unknown, taken: readonly { id: string }[], fallback: string) {
    const id = typeof offered === "string" ? offered.slice(0, ID_MAX) : "";
    return id && !taken.some((p) => p.id === id) ? id : fallback;
}

// The script names that start an app, the likeliest first.
const START = ["dev", "start", "serve", "preview", "run"];

export function rememberedCommand(storage: Storage, project: string): string | null {
    const saved = readList(storage, COMMANDS_KEY).find(([k]) => k === project)?.[1];
    return typeof saved === "string" && saved.trim() ? saved : null;
}

export function rememberCommand(storage: Storage, project: string, command: string): void {
    writeList(storage, COMMANDS_KEY, project, command.trim() || null);
}

// The command the empty Preview offers: the one this browser last started the app with, else a
// package.json script or a Makefile target named like a start, else the first one found.
export function startCommand(
    commands: readonly ProjectCommand[],
    remembered: string | null,
): string | null {
    if (remembered) return remembered;
    for (const name of START) {
        const found =
            commands.find(
                (c) => c.source === "package.json" && c.command.endsWith(` run ${name}`),
            ) ?? commands.find((c) => c.source !== "package.json" && c.command === `make ${name}`);
        if (found) return found.command;
    }
    return commands[0]?.command ?? null;
}
