import {
    type QueryClient,
    useInfiniteQuery,
    useMutation,
    useMutationState,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { MANAGER_MESSAGES_PAGE } from "../../../src/limits.ts";
import { api } from "./api";
import type {
    AgentName,
    GoalDetail,
    GoalMemoryEntry,
    GoalState,
    GoalView,
    RouteView,
    SpaceCard,
    SpaceDetail,
    SpaceMessage,
    SpaceProject,
    SpaceQuestion,
    SpaceView,
} from "./types";

// Every key of a workspace starts with ["spaces", id]: an event about it, or about one of its
// goals, reads them all again.
export const spaceKeys = {
    list: ["spaces"] as const,
    space: (id: string) => ["spaces", id] as const,
    detail: (id: string) => ["spaces", id, "detail"] as const,
    chat: (id: string) => ["spaces", id, "chat"] as const,
    goal: (space: string, goal: string) => ["spaces", space, "goals", goal] as const,
    goalChat: (space: string, goal: string) => ["spaces", space, "goals", goal, "chat"] as const,
};

export interface ChatPage {
    messages: SpaceMessage[];
    // Only in the workspace's own chat: what became of the requests of the person's messages.
    routes?: RouteView[];
    cards: SpaceCard[];
    questions: SpaceQuestion[];
    turn: SpaceView["turn"];
}

export const useSpaces = () =>
    useQuery({ queryKey: spaceKeys.list, queryFn: () => api<SpaceView[]>("/api/spaces") });

export const useSpace = (id: string | null) =>
    useQuery({
        queryKey: spaceKeys.detail(id ?? ""),
        queryFn: () => api<SpaceDetail>(`/api/spaces/${id}`),
        enabled: !!id,
    });

export const useGoal = (space: string, goal: string, enabled = true) =>
    useQuery({
        queryKey: spaceKeys.goal(space, goal),
        queryFn: () => api<GoalDetail>(`/api/goals/${goal}`),
        enabled,
    });

// A chat in pages of messages, the latest first; every page carries the cards and questions.
function useChat(key: readonly string[], path: string) {
    return useInfiniteQuery({
        queryKey: key,
        queryFn: ({ pageParam }) =>
            api<ChatPage>(`${path}${pageParam === null ? "" : `?before=${pageParam}`}`),
        initialPageParam: null as number | null,
        getNextPageParam: (last) =>
            last.messages.length >= MANAGER_MESSAGES_PAGE ? (last.messages[0]?.seq ?? null) : null,
    });
}

export const useSpaceChat = (space: string) =>
    useChat(spaceKeys.chat(space), `/api/spaces/${space}/messages`);

export const useGoalChat = (space: string, goal: string) =>
    useChat(spaceKeys.goalChat(space, goal), `/api/goals/${goal}/messages`);

export interface SpaceFields {
    name: string;
    instructions: string;
    projects: SpaceProject[];
    cadence: number;
    agent: AgentName;
    model: string | null;
    effort: string | null;
}

export interface GoalFields {
    title: string;
    purpose: string;
    instructions: string;
    character: string;
}

const rereadSpace = (client: QueryClient, id?: string) => {
    void client.invalidateQueries({ queryKey: spaceKeys.list, exact: true });
    if (id) void client.invalidateQueries({ queryKey: spaceKeys.space(id) });
};

export function useCreateSpace() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: Partial<SpaceFields> & Pick<SpaceFields, "name">) =>
            api<SpaceView>("/api/spaces", { method: "POST", body: fields }),
        onSuccess: () => rereadSpace(client),
    });
}

export function useUpdateSpace(id: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: Partial<SpaceFields>) =>
            api<SpaceView>(`/api/spaces/${id}`, { method: "PATCH", body: fields }),
        onSuccess: () => rereadSpace(client, id),
    });
}

export function useDeleteSpace() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => api<SpaceView>(`/api/spaces/${id}`, { method: "DELETE" }),
        onSuccess: (_, id) => {
            client.removeQueries({ queryKey: spaceKeys.space(id) });
            rereadSpace(client);
        },
    });
}

// What a person's message in the workspace's own chat became.
export type Said = SpaceMessage & { status: SpaceMessage["status"]; routes?: RouteView[] };

// What a person does in a chat (the workspace's own with `goal` null): write, stop the turn,
// ask for a look. The event stream brings the result in; the chat is read again at once too.
export function useChatActions(space: string, goal: string | null = null) {
    const client = useQueryClient();
    const done = () => rereadSpace(client, space);
    return {
        send: useMutation({
            mutationFn: (text: string) =>
                api<Said>(goal ? `/api/goals/${goal}/messages` : `/api/spaces/${space}/messages`, {
                    method: "POST",
                    body: { text },
                }),
            onSuccess: done,
        }),
        stop: useMutation({
            mutationFn: () => api(`/api/spaces/${space}/stop`, { method: "POST" }),
            onSuccess: done,
        }),
        check: useMutation({
            mutationFn: () => api(`/api/spaces/${space}/check`, { method: "POST" }),
            onSuccess: done,
        }),
    };
}

// "Say something" with no workspace yet: the workspace for the project, or a new one.
export function useSayNew() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (body: { text: string; repo: string }) =>
            api<{ space: SpaceView; created: boolean; message: Said }>("/api/spaces/say", {
                method: "POST",
                body,
            }),
        onSuccess: ({ space }) => rereadSpace(client, space.id),
    });
}

export type MoveTo = { goal: string | null } | { newGoal: true };

// Move the task a request of the workspace's chat started: another open goal, none or a new one.
export function useMoveRoute(space: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ route, to }: { route: string; to: MoveTo }) =>
            api<RouteView>(`/api/spaces/${space}/routes/${route}/move`, {
                method: "POST",
                body: to,
            }),
        onSettled: () => rereadSpace(client, space),
    });
}

export type CardDecision = "approve" | "reject" | "dismiss";

export const DECIDE_KEY = ["space-decide"] as const;

export function useDecideCard() {
    const client = useQueryClient();
    return useMutation({
        mutationKey: DECIDE_KEY,
        mutationFn: ({ card, decision }: { card: SpaceCard; decision: CardDecision }) =>
            api<SpaceCard>(`/api/spaces/${card.space}/cards/${card.id}/${decision}`, {
                method: "POST",
            }),
        onSettled: (_, __, { card }) => rereadSpace(client, card.space),
    });
}

// The error of the latest decision that failed anywhere on the page, until another one is made.
export function useDecisionError(): unknown {
    const states = useMutationState({
        filters: { mutationKey: DECIDE_KEY },
        select: (mutation) => mutation.state,
    });
    const last = states.at(-1);
    return last?.status === "error" ? last.error : null;
}

export function useAnswerQuestion() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ question, answer }: { question: SpaceQuestion; answer: string }) =>
            api<SpaceQuestion>(`/api/spaces/${question.space}/questions/${question.id}/answer`, {
                method: "POST",
                body: { answer },
            }),
        onSettled: (_, __, { question }) => rereadSpace(client, question.space),
    });
}

// ---- Goals ----

export function useCreateGoal(space: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: Partial<GoalFields> & Pick<GoalFields, "title">) =>
            api<GoalView>(`/api/spaces/${space}/goals`, { method: "POST", body: fields }),
        onSuccess: () => rereadSpace(client, space),
    });
}

export type GoalPatch = Partial<GoalFields> & { state?: GoalState; resumeAutomations?: boolean };

export function useUpdateGoal(space: string, goal: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (patch: GoalPatch) =>
            api<GoalView & { pausedAutomations: string[] }>(`/api/goals/${goal}`, {
                method: "PATCH",
                body: patch,
            }),
        onSettled: () => rereadSpace(client, space),
    });
}

export function useDeleteGoal(space: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (goal: string) => api<GoalView>(`/api/goals/${goal}`, { method: "DELETE" }),
        onSuccess: (_, goal) => {
            client.removeQueries({ queryKey: spaceKeys.goal(space, goal) });
            rereadSpace(client, space);
        },
    });
}

// A task the workspace follows, filed under a goal or under none (`goal` null), by the person.
export function useFileTask(space: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({
            task,
            from,
            to,
        }: {
            task: string;
            from: string | null;
            to: string | null;
        }) =>
            to
                ? api(`/api/goals/${to}/tasks/${task}`, { method: "PUT" })
                : api(`/api/goals/${from}/tasks/${task}`, { method: "DELETE" }),
        onSettled: () => rereadSpace(client, space),
    });
}

export function useGoalMemory(space: string, goal: string) {
    const client = useQueryClient();
    const done = () => rereadSpace(client, space);
    return {
        set: useMutation({
            mutationFn: ({ key, text }: { key: string; text: string }) =>
                api<GoalMemoryEntry>(`/api/goals/${goal}/memory/${key}`, {
                    method: "PUT",
                    body: { text },
                }),
            onSuccess: done,
        }),
        remove: useMutation({
            mutationFn: (key: string) =>
                api(`/api/goals/${goal}/memory/${key}`, { method: "DELETE" }),
            onSuccess: done,
        }),
    };
}

// ---- What the person saw ----

// Kept per browser in localStorage, under one key each: `seen` the latest message seen in each
// chat (what came after is unread), `visits` when each workspace was last opened (what changed
// since shows on its page).
const SEEN_KEY = "olimp.spaceSeen";
const VISITS_KEY = "olimp.spaceVisits";
// The workspace open last, where the switch to the workspaces returns.
const LAST_KEY = "olimp.lastSpace";

function readMap<T>(key: string): Record<string, T> {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
        return saved && typeof saved === "object" ? (saved as Record<string, T>) : {};
    } catch {
        return {};
    }
}

function storedMap<T>(key: string) {
    let current: Record<string, T> | null = null;
    const listeners = new Set<() => void>();
    const snapshot = () => {
        current ??= readMap<T>(key);
        return current;
    };
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        const onStorage = (event: StorageEvent) => {
            if (event.key !== key) return;
            current = readMap<T>(key);
            listener();
        };
        window.addEventListener("storage", onStorage);
        return () => {
            listeners.delete(listener);
            window.removeEventListener("storage", onStorage);
        };
    };
    const set = (id: string, value: T) => {
        current = { ...snapshot(), [id]: value };
        try {
            localStorage.setItem(key, JSON.stringify(current));
        } catch {}
        for (const listener of listeners) listener();
    };
    return { snapshot, subscribe, set };
}

const seenStore = storedMap<number>(SEEN_KEY);
const visitStore = storedMap<string>(VISITS_KEY);

export const useSeen = () => useSyncExternalStore(seenStore.subscribe, seenStore.snapshot);

export function markSeen(chat: string, seq: number): void {
    if ((seenStore.snapshot()[chat] ?? 0) >= seq) return;
    seenStore.set(chat, seq);
}

// When the workspace was opened before, and from now on now.
export function takeVisit(space: string): string | null {
    const before = visitStore.snapshot()[space] ?? null;
    visitStore.set(space, new Date().toISOString());
    return before;
}

export const lastSpace = () => localStorage.getItem(LAST_KEY);
export const rememberSpace = (id: string) => {
    try {
        localStorage.setItem(LAST_KEY, id);
    } catch {}
};
