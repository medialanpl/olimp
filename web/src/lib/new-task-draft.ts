import type { ModelChoice } from "./model-choice.ts";

// The new-task composer's draft, one per project as in Cezar: what was typed and the options
// picked for that project. It survives leaving the page; starting a task clears the text and the
// skill, and the options stay for the project's next task.
export interface NewTaskDraft {
    text: string;
    // undefined follows the project's default skill, null is none.
    skill?: string | null;
    // null follows the project's agent.
    choice?: ModelChoice | null;
    variants?: number;
    // null follows the project's "Where tasks work".
    worktree?: boolean | null;
    integrations?: string[];
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const KEY = "olimp.newTaskDraft";
const keyOf = (repo: string) => `${KEY}:${repo}`;

const browser = (): Storage | null => {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
};

export function readDraft(repo: string | null, storage = browser()): NewTaskDraft | null {
    if (!repo || !storage) return null;
    try {
        const saved = JSON.parse(storage.getItem(keyOf(repo)) ?? "null");
        return saved && typeof saved === "object" && typeof saved.text === "string" ? saved : null;
    } catch {
        return null;
    }
}

// A draft with nothing in it is removed, so the storage keeps only what was really started.
export function saveDraft(repo: string, draft: NewTaskDraft, storage = browser()): void {
    if (!storage) return;
    try {
        if (isEmpty(draft)) storage.removeItem(keyOf(repo));
        else storage.setItem(keyOf(repo), JSON.stringify(draft));
    } catch {}
}

export const isEmpty = (draft: NewTaskDraft) =>
    !draft.text.trim() &&
    draft.skill === undefined &&
    !draft.choice &&
    (draft.variants ?? 1) === 1 &&
    (draft.worktree ?? null) === null &&
    !draft.integrations?.length;

// After a task starts: its text and skill go, the options stay.
export const startedDraft = (draft: NewTaskDraft): NewTaskDraft => ({
    ...draft,
    text: "",
    skill: undefined,
});

// Switching project carries the typed text along, unless the other project has unsent text of its
// own; the options are always the other project's.
export function switchedDraft(text: string, target: NewTaskDraft | null): NewTaskDraft {
    if (target?.text.trim()) return target;
    return { ...(target ?? {}), text };
}
