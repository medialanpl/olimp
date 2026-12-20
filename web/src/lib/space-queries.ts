import {
    type QueryClient,
    useInfiniteQuery,
    useMutation,
    useMutationState,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { MANAGER_MESSAGES_PAGE } from "../../../src/limits.ts";
import { api } from "./api";
import type {
    GoalDetail,
    GoalMemoryEntry,
    RouteView,
    SpaceCard,
    SpaceDetail,
    SpaceMessage,
    SpaceQuestion,
    SpaceView,
    WaitingView,
} from "./types";

// Every key of a workspace starts with ["spaces", id]: an event about it, or about one of its
// goals, reads them all again.
export const spaceKeys = {
    list: ["spaces"] as const,
    // Every workspace's, read again on any change of one.
    waiting: ["spaces-waiting"] as const,
    space: (id: string) => ["spaces", id] as const,
    detail: (id: string) => ["spaces", id, "detail"] as const,
    chat: (id: string) => ["spaces", id, "chat"] as const,
    goal: (space: string, goal: string) => ["spaces", space, "goals", goal] as const,
    memory: (id: string) => ["spaces", id, "memory"] as const,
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

export type SpaceFields = Pick<
    SpaceView,
    | "name"
    | "instructions"
    | "projects"
    | "agent"
    | "model"
    | "effort"
    | "login"
    | "backups"
    | "failback"
    | "character"
    | "autonomy"
    | "notify"
    | "merges"
    | "followUp"
    | "cancelAny"
>;

// What a change of a workspace may carry besides its fields: pausing or resuming it, and
// switching the agent that answers.
export type SpacePatch = Partial<SpaceFields> & {
    state?: SpaceView["state"];
    agentSlot?: number;
};

// For you reads every workspace, so a burst of changes (a turn writing, a run ending) reads it
// once, a second after the first of them.
const waitingTimers = new WeakMap<QueryClient, ReturnType<typeof setTimeout>>();
export const rereadWaiting = (client: QueryClient) => {
    if (waitingTimers.has(client)) return;
    waitingTimers.set(
        client,
        setTimeout(() => {
            waitingTimers.delete(client);
            void client.invalidateQueries({ queryKey: spaceKeys.waiting });
        }, 1000),
    );
};

export const rereadSpaces = (client: QueryClient, id?: string) => {
    void client.invalidateQueries({ queryKey: spaceKeys.list, exact: true });
    rereadWaiting(client);
    if (id) void client.invalidateQueries({ queryKey: spaceKeys.space(id) });
};

export function useCreateSpace() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: Partial<SpaceFields> & Pick<SpaceFields, "name">) =>
            api<SpaceView>("/api/spaces", { method: "POST", body: fields }),
        onSuccess: () => rereadSpaces(client),
    });
}

export function useUpdateSpace(id: string) {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (fields: SpacePatch) =>
            api<SpaceView>(`/api/spaces/${id}`, { method: "PATCH", body: fields }),
        onSuccess: () => rereadSpaces(client, id),
    });
}

export function useDeleteSpace() {
    const client = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => api<SpaceView>(`/api/spaces/${id}`, { method: "DELETE" }),
        onSuccess: (_, id) => {
            client.removeQueries({ queryKey: spaceKeys.space(id) });
            rereadSpaces(client);
        },
    });
}

// What a person's message in the workspace's own chat became.
// `held`: a paused workspace keeps it for its agent until it is resumed.
export type Said = SpaceMessage & {
    status: SpaceMessage["status"];
    routes?: RouteView[];
    held?: boolean;
};

// What a person does in a chat (the workspace's own with `goal` null): write, stop the turn,
// ask for a look. The event stream brings the result in; the chat is read again at once too.
export function useChatActions(space: string, goal: string | null = null) {
    const client = useQueryClient();
    const done = () => rereadSpaces(client, space);
    return {
        send: useMutation({
            mutationFn: (text: string) =>
                api<Said>(goal ? `/api/goals/${goal}/messages` : `/api/spaces/${space}/messages`, {
                    method: "POST",
                    // The manager's chat talks to its agent: no request goes to a goal on its own.
                    body: goal ? { text } : { text, route: false },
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
        onSettled: (_, __, { card }) => rereadSpaces(client, card.space),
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
        onSettled: (_, __, { question }) => rereadSpaces(client, question.space),
    });
}

// The memory every chat of a workspace keeps in mind, and what the person does with it.
export function useSpaceMemory(space: string) {
    const client = useQueryClient();
    const done = () => {
        void client.invalidateQueries({ queryKey: spaceKeys.memory(space) });
        rereadSpaces(client, space);
    };
    return {
        list: useQuery({
            queryKey: spaceKeys.memory(space),
            queryFn: () => api<GoalMemoryEntry[]>(`/api/spaces/${space}/memory`),
        }),
        set: useMutation({
            mutationFn: ({ key, text }: { key: string; text: string }) =>
                api<GoalMemoryEntry>(`/api/spaces/${space}/memory/${key}`, {
                    method: "PUT",
                    body: { text },
                }),
            onSuccess: done,
        }),
        remove: useMutation({
            mutationFn: (key: string) =>
                api(`/api/spaces/${space}/memory/${key}`, { method: "DELETE" }),
            onSuccess: done,
        }),
    };
}

// ---- What the person saw ----

type Seen = { seen: number };

// Moves the person's mark in a chat (`goal` null for the workspace's own) to `seq` in every view
// that shows it, before the server answers.
function showSeen(client: QueryClient, space: string, goal: string | null, seq: number) {
    const lift = <T extends Seen>(item: T): T => (item.seen >= seq ? item : { ...item, seen: seq });
    if (!goal)
        client.setQueryData<SpaceView[]>(spaceKeys.list, (list) =>
            list?.map((s) => (s.id === space ? lift(s) : s)),
        );
    client.setQueryData<SpaceDetail>(spaceKeys.detail(space), (detail) =>
        !detail
            ? detail
            : goal
              ? { ...detail, goals: detail.goals.map((g) => (g.id === goal ? lift(g) : g)) }
              : lift(detail),
    );
    if (goal) client.setQueryData<GoalDetail>(spaceKeys.goal(space, goal), (d) => d && lift(d));
}

// The latest message the person read in a chat, kept per account on the server (as Cezar's
// seenAt): the views move at once, and a mark already that far is not sent again.
export function useMarkSeen(space: string, goal: string | null) {
    const client = useQueryClient();
    const sent = useRef(0);
    return useCallback(
        (seq: number) => {
            const known = goal
                ? client
                      .getQueryData<SpaceDetail>(spaceKeys.detail(space))
                      ?.goals.find((g) => g.id === goal)?.seen
                : client.getQueryData<SpaceDetail>(spaceKeys.detail(space))?.seen;
            if (seq <= Math.max(sent.current, known ?? 0)) return;
            sent.current = seq;
            showSeen(client, space, goal, seq);
            void api(`/api/spaces/${space}/seen`, { method: "POST", body: { goal, seq } }).catch(
                () => {
                    // Back to what the server keeps, so the next look sends the mark again.
                    sent.current = 0;
                    void client.invalidateQueries({ queryKey: spaceKeys.list, exact: true });
                    void client.invalidateQueries({ queryKey: spaceKeys.detail(space) });
                    if (goal)
                        void client.invalidateQueries({ queryKey: spaceKeys.goal(space, goal) });
                },
            );
        },
        [client, space, goal],
    );
}

// The workspace open last, where the switch to the workspaces returns: this browser's.
const LAST_KEY = "olimp.lastSpace";

export const lastSpace = () => {
    try {
        return localStorage.getItem(LAST_KEY);
    } catch {
        return null;
    }
};
export const rememberSpace = (id: string) => {
    try {
        localStorage.setItem(LAST_KEY, id);
    } catch {}
};

// ---- Now and Approvals ----

export const useWaiting = () =>
    useQuery({
        queryKey: spaceKeys.waiting,
        queryFn: () => api<WaitingView>("/api/spaces/waiting"),
    });
