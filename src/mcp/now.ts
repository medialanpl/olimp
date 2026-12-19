import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NOW_KEY, NOW_KEY_MAX } from "../now.ts";
import { type Call, repo, repoPath } from "./shared.ts";

const key = z
    .string()
    .max(NOW_KEY_MAX)
    .regex(NOW_KEY)
    .describe("The item's key, as olimp_list_now gives it");

export function registerNowTools(server: McpServer, call: Call): void {
    server.registerTool(
        "olimp_list_now",
        {
            description:
                "Show a project's Now page for the calling account: what waits for a person, " +
                "what is at work and what probably got handled. Replies with { needs, progress, " +
                "settled, snoozed, dismissed }. needs: runs waiting at a gate or a question (wait: " +
                "kind, question, options; answer with olimp_answer_workflow_run), finished tasks " +
                "and runs not read yet (done), failed ones (failed), and pull requests that are " +
                "ready to merge, have failing checks or a conflict (pr: ready, failing, conflict). " +
                "progress: queued and running tasks and runs, and runs waiting for CI or subtasks, " +
                "with the newest line of their trace (job.activity). settled: items whose pull " +
                "request was merged or closed (on GitHub too) after they began, or whose question " +
                "someone else answered or whose time ran out (settled says which). Each item has " +
                "a key: its kind, what it is and since when it is so; the same thing in a new " +
                "state is a new key, so it shows again even if dismissed. Finished items stay 7 " +
                "days. snoozed lists snoozed items with the time each comes back; dismissed counts " +
                "the dismissed ones.",
            inputSchema: { repo },
        },
        ({ repo }) => call("GET", repoPath(repo, "now")),
    );
    server.registerTool(
        "olimp_dismiss_now_item",
        {
            description:
                "Dismiss an item of a project's Now page for the calling account (for the " +
                "installation while there are no accounts). It stays hidden while it keeps its " +
                "key, at most 30 days; olimp_restore_now_item undoes it. Replies with the page.",
            inputSchema: { repo, key },
        },
        ({ repo, key }) => call("POST", repoPath(repo, "now/dismiss"), { key }),
    );
    server.registerTool(
        "olimp_snooze_now_item",
        {
            description:
                "Snooze an item of a project's Now page for the calling account until a moment " +
                "(ISO 8601, in the next 60 days); it comes back by itself then if it still holds " +
                "that key, and an item that changes state meanwhile comes back at once under its " +
                "new key. olimp_restore_now_item undoes it. Replies with the page.",
            inputSchema: {
                repo,
                key,
                until: z.iso.datetime({ offset: true }).describe("When the item comes back"),
            },
        },
        ({ repo, key, until }) => call("POST", repoPath(repo, "now/snooze"), { key, until }),
    );
    server.registerTool(
        "olimp_restore_now_item",
        {
            description:
                "Bring back an item of a project's Now page the calling account dismissed or " +
                "snoozed. Replies with the page.",
            inputSchema: { repo, key },
        },
        ({ repo, key }) => call("POST", repoPath(repo, "now/restore"), { key }),
    );
}
