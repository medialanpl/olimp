// The terminal panel of a task's thread or a workflow run, docked under the page: whether it is
// open, how tall and which tab is active, kept per thread in this browser.

export interface DockLayout {
    open: boolean;
    height: number;
    active: string | null;
}

export const DOCK_DEFAULT: DockLayout = { open: false, height: 320, active: null };
export const DOCK_MIN = 160;
// The page keeps at least this much above the panel.
export const DOCK_ROOM = 200;
// Threads remembered; the least recently used one goes first.
export const DOCKS_MAX = 50;

const KEY = "olimp.terminalDock";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export const clampHeight = (height: number, viewport: number): number =>
    Math.round(Math.max(DOCK_MIN, Math.min(height, Math.max(DOCK_MIN, viewport - DOCK_ROOM))));

function readAll(storage: Storage): [string, DockLayout][] {
    try {
        const saved = JSON.parse(storage.getItem(KEY) ?? "[]");
        if (!Array.isArray(saved)) return [];
        return saved.flatMap((entry): [string, DockLayout][] => {
            if (!Array.isArray(entry) || typeof entry[0] !== "string") return [];
            const raw = (entry[1] ?? {}) as Partial<Record<keyof DockLayout, unknown>>;
            return [
                [
                    entry[0],
                    {
                        open: raw.open === true,
                        height:
                            typeof raw.height === "number" && Number.isFinite(raw.height)
                                ? raw.height
                                : DOCK_DEFAULT.height,
                        active: typeof raw.active === "string" ? raw.active : null,
                    },
                ],
            ];
        });
    } catch {
        return [];
    }
}

export function readDock(storage: Storage, key: string): DockLayout {
    return readAll(storage).find(([k]) => k === key)?.[1] ?? DOCK_DEFAULT;
}

export function writeDock(storage: Storage, key: string, layout: DockLayout): void {
    const rest = readAll(storage).filter(([k]) => k !== key);
    const next = [...rest, [key, layout] as const].slice(-DOCKS_MAX);
    try {
        storage.setItem(KEY, JSON.stringify(next));
    } catch {}
}
