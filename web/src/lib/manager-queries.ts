import {
    type QueryClient,
    useInfiniteQuery,
    useMutation,
    useMutationState,
    useQueries,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { MANAGER_MESSAGES_PAGE } from "../../../src/limits.ts";
import { api } from "./api";
import type { ManagerItems } from "./managers";
import type {
    AgentName,
    ManagerCard,
    ManagerDetail,
    ManagerMessage,
    ManagerProject,
    ManagerQuestion,
    ManagerView,
} from "./types";

// Every key of a manager starts with ["managers", id]: an event about it reads them all again.
export const managerKeys = {
    list: ["managers"] as const,
    manager: (id: string) => ["managers", id] as const,
    chat: (id: string) => ["managers", id, "chat"] as const,
    // Its cards and questions without the messages, for the pages across managers.
    items: (id: string) => ["managers", id, "items"] as const,
};

export interface ManagerChatPage {
    messages: ManagerMessage[];
    cards: ManagerCard[];
    questions: ManagerQuestion[];
    turn: ManagerView["turn"];
}

export const useManagers = () =>
    useQuery({ queryKey: managerKeys.list, queryFn: () => api<ManagerView[]>("/api/managers") });

export const useManager = (id: string) =>
    useQuery({
        queryKey: managerKeys.manager(id),
        queryFn: () => api<ManagerDetail>(`/api/managers/${id}`),
    });

// The chat in pages of messages, the latest first; every page carries all cards and questions.
export const useManagerChat = (id: string) =>
    useInfiniteQuery({
        queryKey: managerKeys.chat(id),
        queryFn: ({ pageParam }) =>
            api<ManagerChatPage>(
                `/api/managers/${id}/messages${pageParam === null ? "" : `?before=${pageParam}`}`,
            ),
        initialPageParam: null as number | null,
        getNextPageParam: (last) =>
            last.messages.length >= MANAGER_MESSAGES_PAGE ? (last.messages[0]?.seq ?? null) : null,
    });

// The cards, questions and tasks of every manager on the list, for Approvals and Now.
export function useManagersItems(managers: ManagerView[] | undefined): {
    items: ManagerItems[];
    pending: boolean;
    error: unknown;
    // Reads again the list and whatever failed of it.
    retry: () => void;
} {
    const list = managers ?? [];
    const chats = useQueries({
        queries: list.map((m) => ({
            queryKey: managerKeys.items(m.id),
            queryFn: () => api<ManagerChatPage>(`/api/managers/${m.id}/messages?limit=1`),
        })),
    });
    const details = useQueries({
        queries: list.map((m) => ({
            queryKey: managerKeys.manager(m.id),
            queryFn: () => api<ManagerDetail>(`/api/managers/${m.id}`),
        })),
    });
    const items = list.map((manager, i) => ({
        manager,
        cards: chats[i]?.data?.cards ?? [],
        questions: chats[i]?.data?.questions ?? [],
        tasks: details[i]?.data?.tasks ?? [],
    }));
    const all = [...chats, ...details];
    return {
        items,
        pending: all.some((q) => q.isPending),
        error: all.find((q) => q.error)?.error ?? null,
        retry: () => {
            for (const query of all) if (query.isError) void query.refetch();
        },
    };
}

export interface ManagerFields {
    name: string;
    character: string;
    goal: string;
    instructions: string;
    projects: ManagerProject[];
    cadence: number;
    agent: AgentName;
    model: string | null;
    effort: string | null;
}

const reread = (client: QueryClient, id?: string) => {
    void client.invalidateQueries({ queryKey: managerKeys.list, exact: true });
    if (id) void client.invalidateQueries({ queryKey: managerKeys.manager(id) });
};

export function useCreateManager() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: ManagerFields) =>
            api<ManagerView>("/api/managers", { method: "POST", body: fields }),
        onSuccess: () => reread(client),
    });
}

export function useUpdateManager(id: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: Partial<ManagerFields>) =>
            api<ManagerView>(`/api/managers/${id}`, { method: "PATCH", body: fields }),
        onSuccess: () => reread(client, id),
    });
}

export function useDeleteManager() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => api<ManagerView>(`/api/managers/${id}`, { method: "DELETE" }),
        onSuccess: (_, id) => {
            client.removeQueries({ queryKey: managerKeys.manager(id) });
            reread(client);
        },
    });
}

// What a person does in a manager's chat: write, stop its turn, ask for a look, decide a card,
// answer a question. The event stream brings the result in; the chat is read again at once too.
export function useManagerActions(id: string) {
    const client = useQueryClient();
    const done = () => reread(client, id);
    return {
        send: useMutation({
            mutationFn: (text: string) =>
                api<ManagerMessage>(`/api/managers/${id}/messages`, {
                    method: "POST",
                    body: { text },
                }),
            onSuccess: done,
        }),
        stop: useMutation({
            mutationFn: () => api(`/api/managers/${id}/stop`, { method: "POST" }),
            onSuccess: done,
        }),
        check: useMutation({
            mutationFn: () => api(`/api/managers/${id}/check`, { method: "POST" }),
            onSuccess: done,
        }),
    };
}

export type CardDecision = "approve" | "reject" | "dismiss";

export const DECIDE_KEY = ["manager-decide"] as const;

export function useDecideCard() {
    const client = useQueryClient();
    return useMutation({
        mutationKey: DECIDE_KEY,
        mutationFn: ({ card, decision }: { card: ManagerCard; decision: CardDecision }) =>
            api<ManagerCard>(`/api/managers/${card.manager}/cards/${card.id}/${decision}`, {
                method: "POST",
            }),
        onSettled: (_, __, { card }) => reread(client, card.manager),
    });
}

export function useAnswerQuestion() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: ({ question, answer }: { question: ManagerQuestion; answer: string }) =>
            api<ManagerQuestion>(
                `/api/managers/${question.manager}/questions/${question.id}/answer`,
                { method: "POST", body: { answer } },
            ),
        onSettled: (_, __, { question }) => reread(client, question.manager),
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

// ---- What the person saw ----

// The latest message seen in each manager's chat, per browser: what came after is unread.
const SEEN_KEY = "olimp.managerSeen";
// The manager whose chat was open last, where the Manager mode returns.
const LAST_KEY = "olimp.lastManager";

function readSeen(): Record<string, number> {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
        return saved && typeof saved === "object" ? (saved as Record<string, number>) : {};
    } catch {
        return {};
    }
}

let seen: Record<string, number> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
        if (event.key !== SEEN_KEY) return;
        seen = readSeen();
        listener();
    };
    window.addEventListener("storage", onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
    };
}

const snapshot = () => {
    seen ??= readSeen();
    return seen;
};

export const useSeen = () => useSyncExternalStore(subscribe, snapshot);

export function markSeen(id: string, seq: number): void {
    const current = snapshot();
    if ((current[id] ?? 0) >= seq) return;
    seen = { ...current, [id]: seq };
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    for (const listener of listeners) listener();
}

export const lastManager = () => localStorage.getItem(LAST_KEY);
export const rememberManager = (id: string) => localStorage.setItem(LAST_KEY, id);
