import type { AgentName, ModelOption } from "./types.ts";

// What a composer runs on: an agent, its model (null is Auto, the CLI's own default) and the
// effort level (null is the agent's default: the project's, the installation's, the CLI's).
export interface ModelChoice {
    agent: AgentName;
    model: string | null;
    effort: string | null;
}

// The agents whose CLI takes a level, as the API checks it.
export const EFFORT_AGENTS: readonly AgentName[] = ["claude", "codex"];

// The levels the CLI lists for a model of the agent, Auto's for no model; none when unknown.
export function levelsOf(
    models: readonly ModelOption[] | undefined,
    agent: AgentName,
    model: string | null,
): string[] {
    if (!EFFORT_AGENTS.includes(agent)) return [];
    return models?.find((m) => m.agent === agent && m.value === (model ?? ""))?.efforts ?? [];
}

// Another agent or model starts at the agent's default level, which the new model surely takes.
export function withModel(
    current: ModelChoice,
    agent: AgentName,
    model: string | null,
): ModelChoice {
    return current.agent === agent && current.model === model
        ? current
        : { agent, model, effort: null };
}

export interface ModelGroup {
    agent: AgentName;
    // The agent's models as its CLI lists them (aliases first), without the Auto entry.
    models: ModelOption[];
}

// One group per agent, `first` (the project's agent) on top, so its Auto is the list's first entry.
export function modelGroups(
    models: readonly ModelOption[] | undefined,
    agents: readonly AgentName[],
    first: AgentName,
): ModelGroup[] {
    const ordered = [...new Set([first, ...agents])].filter((agent) => agents.includes(agent));
    return ordered.map((agent) => ({
        agent,
        models: (models ?? []).filter((m) => m.agent === agent && m.value !== ""),
    }));
}

// What the API takes for a choice: only what differs from the defaults.
export const choiceBody = (choice: ModelChoice) => ({
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.effort ? { effort: choice.effort } : {}),
});
