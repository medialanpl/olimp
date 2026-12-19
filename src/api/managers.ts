import type { IncomingMessage } from "node:http";
import type { Config } from "../config.ts";
import { readJson } from "../http.ts";
import { type Decision, stopSpace, wakeSpace } from "../managers.ts";
import type {
    ChatScope,
    Goal,
    Manager,
    ManagerCard,
    ManagerMessage,
    ManagerQuestion,
    Space,
    SpaceCard,
    SpaceMessage,
    SpaceQuestion,
    Store,
    User,
} from "../store.ts";
import { userHome } from "../users.ts";
import type { Answer } from "./shared.ts";
import {
    answer,
    chatState,
    decide,
    dropGoal,
    dropSpace,
    goalInput,
    ownGoal,
    pageOf,
    postMessage,
    sees,
    spaceInput,
    trackedTasks,
} from "./spaces.ts";

// /api/managers, kept until the panel moves to spaces and goals: every goal shows as the manager
// it was before them, with its id. A manager's chat is its goal's with the space's own beside it
// (where the looks report), and so are its cards, questions and tasks; its projects, cadence,
// agent, model and level are its space's, shared by the other goals there. A new manager is a new
// space with one goal; deleting the last goal of a space deletes the space.

const ID = "([0-9a-f]{12})";
const MANAGER_PATH = new RegExp(
    `^/api/managers/${ID}(?:/(messages|stop|check|cards/${ID}/(approve|reject|dismiss)|questions/${ID}/answer))?$`,
);

const shared = (goal: Goal): ChatScope => ({ goal: goal.id, shared: true });

// The goal as the manager it was.
export function managerOf(goal: Goal, space: Space): Manager {
    const turn =
        space.turn && (space.turn.goal === null || space.turn.goal === goal.id)
            ? { kind: space.turn.kind, startedAt: space.turn.startedAt }
            : null;
    return {
        id: goal.id,
        name: goal.title,
        character: goal.character,
        goal: goal.purpose,
        instructions: goal.instructions,
        projects: space.projects,
        cadence: space.cadence,
        agent: space.agent,
        model: space.model,
        effort: space.effort,
        author: space.author,
        sessionId: goal.sessionId,
        seenKeys: space.seenKeys,
        failures: space.failures,
        nextCheckAt: space.nextCheckAt,
        checkedAt: space.checkedAt,
        turn,
        createdAt: goal.createdAt,
        updatedAt: goal.updatedAt,
    };
}

const asManager = <T extends { space: string; goal: string | null }>(item: T, goal: Goal) => {
    const { space: _, goal: __, ...rest } = item;
    return { ...rest, manager: goal.id };
};
const messageOf = (m: SpaceMessage, goal: Goal): ManagerMessage => asManager(m, goal);
const cardOf = (c: SpaceCard, goal: Goal): ManagerCard => asManager(c, goal);
const questionOf = (q: SpaceQuestion, goal: Goal): ManagerQuestion => asManager(q, goal);

async function managerView(store: Store, goal: Goal, space: Space) {
    return { ...managerOf(goal, space), ...(await chatState(store, space.id, shared(goal))) };
}

export type ManagerView = Awaited<ReturnType<typeof managerView>>;
export type ManagerDetail = ManagerView & { tasks: Awaited<ReturnType<typeof trackedTasks>> };

// The goals of the caller's spaces, as managers.
async function managers(store: Store, actor: User | null): Promise<[Goal, Space][]> {
    const list: [Goal, Space][] = [];
    for (const space of await store.spaces())
        if (sees(space, actor))
            for (const goal of await store.goals(space.id)) list.push([goal, space]);
    return list.sort(([a], [b]) => a.createdAt.localeCompare(b.createdAt));
}

export async function managersRoute(
    store: Store,
    cfg: Config,
    req: IncomingMessage,
    url: URL,
    actor: User | null,
): Promise<Answer | undefined> {
    const path = url.pathname;
    const method = req.method;
    const home = actor ? userHome(cfg, actor.id) : cfg.installationHome;
    if (path === "/api/managers") {
        if (method === "GET") {
            const list = await managers(store, actor);
            return [200, await Promise.all(list.map(([g, s]) => managerView(store, g, s)))];
        }
        if (method === "POST") {
            const body = await readJson(req);
            const goal = goalInput(body, undefined, "name", "goal");
            const input = await spaceInput(store, cfg, home, { ...body, instructions: "" });
            const space = await store.createSpace(input, actor?.id ?? null);
            const made = await store.createGoal(space.id, goal);
            return [201, await managerView(store, made, space)];
        }
        return undefined;
    }
    const match = MANAGER_PATH.exec(path);
    if (!match) return undefined;
    const [, id = "", action, card, decision, question] = match;
    const { goal, space } = await ownGoal(store, id, actor, "manager.notFound");
    if (!action) {
        if (method === "GET")
            return [
                200,
                {
                    ...(await managerView(store, goal, space)),
                    tasks: await trackedTasks(store, space.id, shared(goal)),
                },
            ];
        if (method === "PATCH") {
            const body = await readJson(req);
            const { instructions: _, name: __, ...settings } = body;
            const spaceSet = await spaceInput(store, cfg, home, settings, space);
            const updated = (await store.updateSpace(space.id, spaceSet)) as Space;
            const goalSet = goalInput(body, goal, "name", "goal");
            const now = (await store.updateGoal(goal.id, goalSet)) as Goal;
            return [200, await managerView(store, now, updated)];
        }
        if (method === "DELETE") {
            const rest = (await store.goals(space.id)).filter((g) => g.id !== goal.id);
            if (rest.length) await dropGoal(store, cfg, goal);
            else await dropSpace(store, cfg, space.id);
            return [200, managerOf(goal, space)];
        }
        return undefined;
    }
    const chats = [goal.id, null];
    if (action === "messages") {
        if (method === "GET") {
            const { limit, before } = pageOf(url);
            const scope = shared(goal);
            return [
                200,
                {
                    messages: (await store.spaceMessages(space.id, scope, limit, before)).map((m) =>
                        messageOf(m, goal),
                    ),
                    cards: (await store.spaceCards(space.id, scope)).map((c) => cardOf(c, goal)),
                    questions: (await store.spaceQuestions(space.id, scope)).map((q) =>
                        questionOf(q, goal),
                    ),
                    turn: managerOf(goal, space).turn,
                },
            ];
        }
        if (method === "POST") {
            const sent = await postMessage(store, cfg, space, goal, await readJson(req), actor);
            return [201, messageOf(sent, goal)];
        }
        return undefined;
    }
    if (method !== "POST") return undefined;
    // Another goal's chat turn is another manager's: only this goal's or the space's look stops.
    if (action === "stop") {
        const mine = !space.turn || space.turn.goal === null || space.turn.goal === goal.id;
        return [200, { stopped: mine && stopSpace(space.id) }];
    }
    if (action === "check") {
        wakeSpace(store, cfg, space.id, true);
        return [202, { checking: true }];
    }
    if (card && decision) {
        const decided = await decide(store, cfg, space, card, decision as Decision, actor, chats);
        return [200, cardOf(decided, goal)];
    }
    if (question) {
        const body = await readJson(req);
        const answered = await answer(store, cfg, space, question, body, actor, chats);
        return [200, questionOf(answered, goal)];
    }
    return undefined;
}
