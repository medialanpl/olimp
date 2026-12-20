import { HttpError } from "../http.ts";
import { MANAGER_GOAL_MAX } from "../limits.ts";
import { tellMoved } from "../managers.ts";
import type { Goal, Space, SpaceQuestion, SpaceRoute, Store } from "../store.ts";

// What OLIMP once did with the requests of a person's message in a workspace's own chat ("Say
// something", which filed them into goals at once). As in Cezar's Classic Manager mode, a message
// now goes whole to the manager's agent, in its own chat, so no new route is made: these read the
// routes of older messages and settle what is left of them, never into a goal.

const quote = (text: string, max = 120) => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// The person answered OLIMP's own question of where a request goes, asked before routing ended:
// the request is the manager's now, in its own chat, with the pick for its agent to weigh.
export async function settleAsked(
    store: Store,
    space: Space,
    route: SpaceRoute,
    question: SpaceQuestion,
): Promise<SpaceRoute | undefined> {
    const settled = await store.updateSpaceRoute(
        route.id,
        { kind: "answer", goal: null, task: null },
        "asked",
    );
    await store.addSpaceMessage(space.id, null, {
        role: "event",
        text:
            `The person answered OLIMP's question of where their request "` +
            `${quote(route.text, MANAGER_GOAL_MAX)}" goes with "${question.answer ?? ""}". ` +
            "OLIMP no longer files requests into goals, so whatever the pick says of a goal, " +
            "the request is yours, in this chat: start it here, with no goal, once.",
        ref: route.message,
        queued: true,
    });
    return settled;
}

// The person takes the task a request started out of the goal OLIMP filed it under: it is
// followed in the workspace's own chat, the manager's, from then on. Only there: goals are hidden
// in the panel, so no task moves into one.
export async function moveRoute(
    store: Store,
    space: Space,
    id: string,
    body: Record<string, unknown>,
): Promise<SpaceRoute> {
    const route = await store.spaceRoute(id);
    if (!route || route.space !== space.id)
        throw new HttpError(404, "space.routeNotFound", { route: id });
    const followed = route.task
        ? (await store.spaceTasks(space.id)).find((t) => t.task === route.task)
        : undefined;
    if (!route.task || !followed) throw new HttpError(409, "space.routeNotMovable");
    if (body.goal !== null || body.newGoal !== undefined)
        throw new HttpError(400, "space.invalidMove");
    await store.trackSpaceTask(space.id, route.task, false, null);
    await tellMoved(store, space.id, route.task, followed.goal, null, "person");
    const moved = await store.updateSpaceRoute(route.id, { kind: "task", goal: null, moved: true });
    return moved as SpaceRoute;
}

// Routes as people read them: each with the title and state of the goal it went to.
export async function routesView(store: Store, routes: SpaceRoute[]) {
    const goals = new Map<string, Goal | undefined>();
    const out = [];
    for (const route of routes) {
        if (route.goal && !goals.has(route.goal))
            goals.set(route.goal, await store.goal(route.goal));
        const goal = route.goal ? goals.get(route.goal) : undefined;
        out.push({ ...route, goalTitle: goal?.title ?? null, goalState: goal?.state ?? null });
    }
    return out;
}

export type RouteView = Awaited<ReturnType<typeof routesView>>[number];
