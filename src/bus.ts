import type {
    AgentEvent,
    JobKind,
    Manager,
    ManagerCard,
    ManagerQuestion,
    Reference,
    RunSummary,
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
    // A manager's chat, cards, questions or turn changed (`what`), for its owner ("" without
    // accounts) to read again through the API; it carries no content, since every stream gets it.
    | { type: "manager"; id: string; user: string; what: ManagerChange };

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
    const manager = async (id: string, what: ManagerChange) => {
        const found = await store.manager(id);
        if (found) bus.publish({ type: "manager", id, user: found.author ?? "", what });
    };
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
        createManager: (_, result) => manager((result as Manager).id, "manager"),
        updateManager: ([id]) => manager(id as string, "manager"),
        deleteManager: ([id], result) => {
            const deleted = result as Manager | undefined;
            if (deleted)
                bus.publish({
                    type: "manager",
                    id: id as string,
                    user: deleted.author ?? "",
                    what: "deleted",
                });
        },
        setManagerTurn: ([id]) => manager(id as string, "turn"),
        addManagerMessage: ([id]) => manager(id as string, "messages"),
        takeManagerMessages: ([id]) => manager(id as string, "messages"),
        proposeManagerCard: ([id]) => manager(id as string, "cards"),
        moveManagerCard: (_, result) => result && manager((result as ManagerCard).manager, "cards"),
        addManagerQuestion: ([id]) => manager(id as string, "questions"),
        answerManagerQuestion: async ([question], done) => {
            const found = done ? await store.managerQuestion(question as string) : undefined;
            if (found) await manager((found as ManagerQuestion).manager, "questions");
        },
        trackManagerTask: ([id]) => manager(id as string, "tasks"),
        untrackManagerTask: ([id], done) => done && manager(id as string, "tasks"),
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
