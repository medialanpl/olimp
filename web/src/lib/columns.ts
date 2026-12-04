import type { ColumnVisibilityState } from "@tanstack/react-table";

// shortcut: kept per browser in localStorage, move to the account when one person uses several.
export function savedColumns(key: string): ColumnVisibilityState {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
        if (saved && typeof saved === "object")
            return Object.fromEntries(
                Object.entries(saved).filter(([, visible]) => typeof visible === "boolean"),
            );
    } catch {}
    return {};
}

// Only the columns the person switched are kept, so a default that depends on the view (the
// project column on one project's list) still applies elsewhere.
export function rememberColumns(
    saved: ColumnVisibilityState,
    prev: ColumnVisibilityState,
    next: ColumnVisibilityState,
): ColumnVisibilityState {
    const ids = new Set([...Object.keys(prev), ...Object.keys(next)]);
    const changed = [...ids].filter((id) => (prev[id] ?? true) !== (next[id] ?? true));
    return { ...saved, ...Object.fromEntries(changed.map((id) => [id, next[id] ?? true])) };
}

export function saveColumns(key: string, prev: ColumnVisibilityState, next: ColumnVisibilityState) {
    try {
        localStorage.setItem(key, JSON.stringify(rememberColumns(savedColumns(key), prev, next)));
    } catch {}
}
