import type { Gate } from "./automation-condition.ts";
import { cronMatches, parseCron } from "./cron.ts";
import { upkeepDue } from "./memory-upkeep.ts";
import type { Automation, Store, Task, WorkflowRun } from "./store.ts";

const MINUTE = 60_000;

export const minuteOf = (at: Date) => new Date(Math.floor(at.getTime() / MINUTE) * MINUTE);

export function dueAutomations(automations: Automation[], at: Date): Automation[] {
    return automations.filter((a) => {
        if (!a.enabled) return false;
        try {
            return cronMatches(parseCron(a.cron), at);
        } catch (error) {
            console.error(`automation ${a.id}: ${error}`);
            return false;
        }
    });
}

const pass: Gate = async () => true;

// Each due automation queues one task or workflow run per minute; the minute is claimed in the
// database. The conditions of the due automations run side by side before anything is queued, so
// a slow one does not push the others past their minute.
export async function runDue(
    store: Store,
    at: Date = new Date(),
    gate: Gate = pass,
): Promise<(Task | WorkflowRun)[]> {
    const slot = minuteOf(at).toISOString();
    const due = dueAutomations(await store.automations(), at);
    const open = await Promise.all(
        due.map(async (a) => {
            if (a.builtin && !(await upkeepDue(store, a, at))) return false;
            // One serving a goal of a paused or closed workspace waits for it to be resumed.
            const link = await store.goalAutomation(a.id);
            const space = link ? await store.space(link.space) : undefined;
            if (space && space.state !== "active") return false;
            try {
                return await gate(a);
            } catch (error) {
                console.error(`automation ${a.id}: condition ${error}`);
                return false;
            }
        }),
    );
    const jobs: (Task | WorkflowRun)[] = [];
    for (const [i, a] of due.entries()) {
        if (!open[i]) continue;
        const job = await store.runAutomation(a.id, slot);
        if (!job) continue;
        const kind = "workflow" in job ? "workflow run" : "task";
        console.log(`automation ${a.id} (${a.name}) queued ${kind} ${job.id}`);
        jobs.push(job);
    }
    return jobs;
}

// Checks the current minute on start and then just after every minute boundary; minutes the
// server was down for are not made up.
export function startScheduler(store: Store, gate: Gate = pass): () => void {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const tick = async () => {
        try {
            await runDue(store, new Date(), gate);
        } catch (error) {
            console.error(`scheduler: ${error}`);
        }
        if (!stopped) timer = setTimeout(tick, MINUTE - (Date.now() % MINUTE) + 100);
    };
    void tick();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
