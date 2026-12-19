import type {
    AgentEvent,
    ChatScope,
    Goal,
    JobKind,
    Reference,
    RunSummary,
    Space,
    SpaceCard,
    SpaceRoute,
    Store,
    Task,
} from "./store.ts";

export type BusEvent =
    | { type: "task"; task: Omit<Task, "log"> }
    | { type: "run"; run: RunSummary }
    | { type: "agent"; event: AgentEvent }
    // A pull request or issue of a task or run changed on GitHub; the jobs that name it carry it.
    | { type: "reference"; reference: Reference }
    // Only which terminal changed: its output is read through the API, by those who may.
    | { type: "terminal"; owner: string; id: string }
    // A project's Now page may have changed (GET /api/repos/:repo/now tells how); `user` when
    // only that account's view changed ("" is the installation without accounts).
    | { type: "now"; repo: string; user?: string }
    // A space, one of its goals (`goal`, null for the space or its own chat) or what is in them
    // changed (`what`), for its owner ("" without accounts) to read again through the API; it
    // carries no content, since every stream gets it.
    | { type: "space"; id: string; goal: string | null; user: string; what: SpaceChange }
    // The same for /api/managers, which shows every goal as a manager (`id` is the goal's): a
    // change in the space's own chat or settings is one of each of its goals.
    | { type: "manager"; id: string; user: string; what: ManagerChange };

export type SpaceChange =
    | "space"
    | "deleted"
    | "goal"
    | "goalDeleted"
    | "turn"
    | "messages"
    | "cards"
    | "questions"
    | "tasks"
    | "memory"
    | "automations"
    // What became of the requests of a person's message in the space's own chat (its routes).
    | "routes";

const AS_MANAGER: Record<SpaceChange, ManagerChange> = {
    space: "manager",
    deleted: "deleted",
    goal: "manager",
    goalDeleted: "deleted",
    turn: "turn",
    messages: "messages",
    cards: "cards",
    questions: "questions",
    tasks: "tasks",
    memory: "manager",
    automations: "manager",
    routes: "messages",
};

export type ManagerChange =
    | "manager"
    | "deleted"
    | "turn"
    | "messages"
    | "cards"
    | "questions"
    | "tasks";

type Listener = (event: BusEvent) => void;

// The API process's own event bus: the worker, scheduler and API publish through the store, the
// event stream (GET /api/events) subscribes.
export class EventBus {
    private readonly listeners = new Set<Listener>();

    get size(): number {
        return this.listeners.size;
    }

    subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    publish(event: BusEvent): void {
        for (const listener of this.listeners)
            try {
                listener(event);
            } catch (error) {
                console.error(`event listener: ${error}`);
            }
    }
}

const summaryOf = ({ log: _, ...task }: Task): Omit<Task, "log"> => task;

// The store with every change of a task, a run, an agent event or the state of a pull request or
// issue published on the bus once it is stored. Nothing is read back while no one listens.
export function publishing(store: Store, bus: EventBus): Store {
    const task = async (id: string) => {
        const found = await store.task(id);
        if (found) {
            bus.publish({ type: "task", task: summaryOf(found) });
            bus.publish({ type: "now", repo: found.repo });
        }
    };
    const run = async (id: string) => {
        const found = await store.run(id);
        if (found) {
            const { definition: _, steps: __, ...summary } = found;
            bus.publish({ type: "run", run: summary });
            bus.publish({ type: "now", repo: found.repo });
        }
    };
    // The projects on that GitHub repository, whose pages show its pull requests.
    const projectsOf = async (references: Reference[]) => {
        const githubs = new Set(references.map((ref) => ref.github.toLowerCase()));
        if (!githubs.size) return;
        for (const repo of await store.repos())
            if (repo.github && githubs.has(repo.github.toLowerCase()))
                bus.publish({ type: "now", repo: repo.id });
    };
    const reader = async (user: string, kind: JobKind, id: string) => {
        const found = kind === "task" ? await store.task(id) : await store.run(id);
        if (found) bus.publish({ type: "now", repo: found.repo, user });
    };
    // `goals` are those a manager event goes to, when not just `goal` (or every goal of the
    // space, for a change of the space or its own chat).
    const space = async (
        id: string,
        goal: string | null,
        what: SpaceChange,
        found?: Space,
        goals?: Goal[],
    ) => {
        const known = found ?? (await store.space(id));
        if (!known) return;
        const user = known.author ?? "";
        bus.publish({ type: "space", id, goal, user, what });
        const ids = goal ? [goal] : (goals ?? (await store.goals(id))).map((g) => g.id);
        for (const one of ids)
            bus.publish({ type: "manager", id: one, user, what: AS_MANAGER[what] });
    };
    const ofGoal = async (id: string, what: SpaceChange) => {
        const found = await store.goal(id);
        if (found) await space(found.space, found.id, what);
    };
    const scopeGoal = (scope: unknown) => (scope as ChatScope | undefined)?.goal ?? null;
    const job = (kind: JobKind, id: string) => (kind === "task" ? task(id) : run(id));
    const created = (result: unknown) => {
        if (!result || typeof result !== "object") return;
        const { id } = result as { id: string };
        return "workflow" in result ? run(id) : task(id);
    };
    const after: Partial<Record<keyof Store, (args: unknown[], result: unknown) => unknown>> = {
        createTask: (_, result) => created(result),
        createIssueTask: (_, result) => created(result),
        createReviewTask: (_, result) => created(result),
        runAutomation: (_, result) => created(result),
        createRun: (_, result) => created(result),
        update: ([id]) => task(id as string),
        archiveTask: ([id]) => task(id as string),
        updateRun: ([id]) => run(id as string),
        startJob: ([kind, id], result) => result && job(kind as JobKind, id as string),
        cancelQueued: ([kind, id], result) => result && job(kind as JobKind, id as string),
        addAgentEvent: (_, result) => bus.publish({ type: "agent", event: result as AgentEvent }),
        saveReferences: async (_, result) => {
            for (const reference of result as Reference[])
                bus.publish({ type: "reference", reference });
            await projectsOf(result as Reference[]);
        },
        markRead: ([user, kind, id]) => reader(user as string, kind as JobKind, id as string),
        markNow: ([user, repo]) =>
            bus.publish({ type: "now", repo: repo as string, user: user as string }),
        createSpace: (_, result) => space((result as Space).id, null, "space"),
        updateSpace: ([id]) => space(id as string, null, "space"),
        deleteSpace: ([id], result) => {
            const deleted = result as (Space & { goals: Goal[] }) | undefined;
            if (deleted) return space(id as string, null, "deleted", deleted, deleted.goals);
        },
        setSpaceTurn: ([id]) => space(id as string, null, "turn"),
        addSpaceMessage: ([id, goal]) => space(id as string, goal as string | null, "messages"),
        takeSpaceMessages: ([id, scope]) => space(id as string, scopeGoal(scope), "messages"),
        proposeSpaceCard: ([id, goal]) => space(id as string, goal as string | null, "cards"),
        moveSpaceCard: (_, result) => {
            const card = result as SpaceCard | undefined;
            if (card) return space(card.space, card.goal, "cards");
        },
        addSpaceQuestion: ([id, goal]) => space(id as string, goal as string | null, "questions"),
        answerSpaceQuestion: async ([question], done) => {
            const found = done ? await store.spaceQuestion(question as string) : undefined;
            if (found) await space(found.space, found.goal, "questions");
        },
        queueSpaceMessage: ([id], done) => done && space(id as string, null, "messages"),
        unqueueSpaceEvents: ([id, goal], n) =>
            n ? space(id as string, goal as string | null, "messages") : undefined,
        addSpaceRoute: ([id]) => space(id as string, null, "routes"),
        updateSpaceRoute: (_, result) => {
            const route = result as SpaceRoute | undefined;
            if (route) return space(route.space, null, "routes");
        },
        trackSpaceTask: ([id, , , goal]) =>
            space(id as string, (goal as string | null | undefined) ?? null, "tasks"),
        untrackSpaceTask: ([id], done) => done && space(id as string, null, "tasks"),
        createGoal: ([id], result) => space(id as string, (result as Goal).id, "goal"),
        updateGoal: ([id]) => ofGoal(id as string, "goal"),
        setGoalState: async ([id], result) => {
            if (!result) return;
            await ofGoal(id as string, "goal");
            if ((result as { unanswered: number }).unanswered)
                await ofGoal(id as string, "messages");
        },
        deleteGoal: (_, result) => {
            const deleted = result as Goal | undefined;
            if (deleted) return space(deleted.space, deleted.id, "goalDeleted");
        },
        setGoalMemory: ([id], result) => result && ofGoal(id as string, "memory"),
        deleteGoalMemory: ([id], done) => done && ofGoal(id as string, "memory"),
        // The whole space: the goal the automation moved from changes too.
        linkGoalAutomation: ([id], done) => done && space(id as string, null, "automations"),
        unlinkGoalAutomation: ([goal], done) => done && ofGoal(goal as string, "automations"),
        unmarkNow: ([user, repo], done) => {
            if (done) bus.publish({ type: "now", repo: repo as string, user: user as string });
        },
    };
    return new Proxy(store, {
        get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver);
            if (typeof value !== "function") return value;
            const hook = after[property as keyof Store];
            if (!hook) return value.bind(target);
            return async (...args: unknown[]) => {
                const result = await value.apply(target, args);
                if (bus.size)
                    try {
                        await hook(args, result);
                    } catch (error) {
                        console.error(`event bus: ${error}`);
                    }
                return result;
            };
        },
    });
}
