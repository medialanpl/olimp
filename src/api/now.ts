import type { IncomingMessage } from "node:http";
import { HttpError, readJson } from "../http.ts";
import { MARKS_MAX, NOW_KEY, NOW_KEY_MAX, projectNow, SNOOZE_MAX_MS } from "../now.ts";
import type { Store, User } from "../store.ts";
import { type Answer, pinnerOf } from "./shared.ts";

const ROUTE = /^\/api\/repos\/([a-z0-9][a-z0-9-]*)\/now(?:\/(dismiss|snooze|restore))?$/;

function keyOf(value: unknown): string {
    if (typeof value !== "string" || value.length > NOW_KEY_MAX || !NOW_KEY.test(value))
        throw new HttpError(400, "now.invalidKey");
    return value;
}

// A moment in the future, at most SNOOZE_MAX_MS away; the panel picks it in the person's time zone.
function untilOf(value: unknown, now: number): string {
    const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
    if (Number.isNaN(at) || at <= now || at - now > SNOOZE_MAX_MS)
        throw new HttpError(400, "now.invalidUntil", { days: SNOOZE_MAX_MS / 86_400_000 });
    return new Date(at).toISOString();
}

// A project's Now page, and the caller's own dismissals and snoozes of its items. Each change
// answers with the page as it is after it.
export async function nowRoute(
    store: Store,
    req: IncomingMessage,
    path: string,
    actor: User | null,
): Promise<Answer | undefined> {
    const match = ROUTE.exec(path);
    if (!match) return undefined;
    const [, repo = "", action] = match;
    const method = req.method;
    if (!(await store.repo(repo))) throw new HttpError(404, "repo.notRegistered", { repo });
    const user = pinnerOf(actor);
    if (!action && method === "GET") return [200, await projectNow(store, repo, user)];
    if (!action || method !== "POST") return undefined;
    const body = await readJson(req);
    const key = keyOf(body.key);
    // Restoring what is neither dismissed nor snoozed (a snooze that just ended) changes nothing.
    if (action === "restore") await store.unmarkNow(user, repo, key);
    else {
        const until = action === "snooze" ? untilOf(body.until, Date.now()) : null;
        await store.markNow(user, repo, key, until, MARKS_MAX);
    }
    return [200, await projectNow(store, repo, user)];
}
