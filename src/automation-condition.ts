import { existsSync } from "node:fs";
import { repoDir } from "./clones.ts";
import type { Config } from "./config.ts";
import { stream } from "./proc.ts";
import { projectEnv } from "./project.ts";
import type { Automation, Store } from "./store.ts";
import { siteEnv } from "./workflow-nodes.ts";

export const CONDITION_TIMEOUT_MS = 30_000;

export type Gate = (automation: Automation) => Promise<boolean>;

// An automation's condition runs in its project's folder with the project's secrets, like a
// workflow's check; exit code 0 lets the scheduled start through. A failure to start it, a
// timeout or a missing folder skip the start too: an empty slot is cheaper than a wrong run.
export function conditionGate(store: Store, cfg: Config): Gate {
    return async (automation) => {
        const command = automation.condition;
        if (!command) return true;
        const id = automation.workflow
            ? (await store.workflow(automation.workflow))?.repo
            : automation.repo;
        const repo = id ? await store.repo(id) : undefined;
        const cwd = repo && repoDir(cfg, repo);
        if (!repo || !cwd || !existsSync(cwd)) {
            console.warn(`automation ${automation.id}: condition skipped the start, no folder`);
            return false;
        }
        let last = "";
        const done = await stream("sh", ["-c", command], {
            cwd,
            env: siteEnv(await projectEnv(store, cfg, repo.id)),
            timeoutMs: CONDITION_TIMEOUT_MS,
            onLine: (line) => {
                if (line.trim()) last = line.trim();
            },
        });
        if (done.code === 0 && !done.stopped) return true;
        const why = done.stopped === "timeout" ? "timed out" : `exit ${done.code}`;
        const said = (last || done.stderr.trim().split("\n").pop() || "").slice(0, 200);
        console.log(
            `automation ${automation.id} (${automation.name}): condition ${why}, ` +
                `start skipped${said ? `: ${said}` : ""}`,
        );
        return false;
    };
}
