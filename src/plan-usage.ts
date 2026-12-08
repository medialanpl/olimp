import type { AgentName } from "./agents.ts";
import type { Config } from "./config.ts";
import { claudeControl } from "./models.ts";
import { agentEnv } from "./sandbox.ts";
import { agentDefaults } from "./settings.ts";
import type { Store, User } from "./store.ts";
import { agentHome } from "./users.ts";

// One window of the plan's limit: the share used, 0 to 100, and when it starts over.
export interface UsageWindow {
    used: number;
    resetsAt: string | null;
}

export interface PlanUsage {
    agent: AgentName;
    // As the CLI names it: pro, max, team, enterprise.
    plan: string | null;
    // Five hours.
    session: UsageWindow | null;
    week: UsageWindow | null;
    // A model's own weekly window, e.g. Fable's.
    models: (UsageWindow & { name: string })[];
}

const MODELS_MAX = 5;

function windowOf(value: unknown): UsageWindow | null {
    const window = value as { utilization?: unknown; resets_at?: unknown } | null;
    if (typeof window?.utilization !== "number") return null;
    return {
        used: Math.min(100, Math.max(0, window.utilization)),
        resetsAt: typeof window.resets_at === "string" ? window.resets_at : null,
    };
}

// The plan's limits in the Claude CLI's `get_usage` answer; null when none apply (an API key,
// or a token from `claude setup-token`, which lacks the profile scope).
export function planUsageOf(answer: unknown): Omit<PlanUsage, "agent"> | null {
    const usage = answer as { subscription_type?: unknown; rate_limits?: unknown } | null;
    const limits = usage?.rate_limits as Record<string, unknown> | null | undefined;
    if (!limits || typeof limits !== "object") return null;
    const scoped = Array.isArray(limits.model_scoped) ? limits.model_scoped : [];
    const models = scoped.flatMap((row: { display_name?: unknown }) => {
        const window = windowOf(row);
        return window && typeof row.display_name === "string"
            ? [{ name: row.display_name, ...window }]
            : [];
    });
    const session = windowOf(limits.five_hour);
    const week = windowOf(limits.seven_day);
    if (!session && !week && !models.length) return null;
    return {
        plan: typeof usage?.subscription_type === "string" ? usage.subscription_type : null,
        session,
        week,
        models: models.slice(0, MODELS_MAX),
    };
}

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; usage: Promise<PlanUsage | null> }>();

// The plan limits of the default agent's login of the caller (without accounts: the
// installation's), or null when there are none to read: only Claude's CLI reports them. Kept a
// minute per login, failures too, so the panel's polling starts the CLI at most once a minute.
export async function planUsage(
    store: Store,
    cfg: Config,
    actor: User | null,
): Promise<PlanUsage | null> {
    const agent = (await agentDefaults(store)).agent;
    if (agent !== "claude") return null;
    const login = await agentHome(store, cfg, actor?.id ?? null, agent).catch(() => null);
    if (!login) return null;
    const key = `${cfg.claude}:${login.dir}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.usage;
    const env = { ...agentEnv(agent, {}, cfg.agentEnv, process.env, login.home), ...login.env };
    const usage = claudeControl(cfg.claude, env, { subtype: "get_usage", skip_behaviors: true })
        .then((answer) => {
            const found = planUsageOf(answer);
            return found && { agent, ...found };
        })
        .catch((error: unknown) => {
            console.warn(`${agent} usage: ${error instanceof Error ? error.message : error}`);
            return null;
        });
    cache.set(key, { at: Date.now(), usage });
    return usage;
}
