import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { AccountChip, allProjects, CharacterPicker, ScopeChip } from "@/components/manager/pickers";
import { ModelChip } from "@/components/model-chip";
import { FormError } from "@/components/page";
import { PromptBox } from "@/components/prompt-box";
import { api } from "@/lib/api";
import { type CharacterId, DEFAULT_CHARACTER } from "@/lib/characters";
import { useRepos } from "@/lib/queries";
import { useCreateSpace } from "@/lib/space-queries";
import {
    MANAGER_AGENTS,
    MANAGER_PRESETS,
    type ManagerPreset,
    managerNameFrom,
    managerPath,
} from "@/lib/spaces";
import type { AgentName, SpaceProject } from "@/lib/types";
import { MANAGER_INSTRUCTIONS_MAX, NAME_MAX } from "../../../../src/limits.ts";

// What a try already made: a retry after a failed first message never makes a second manager.
type Made = { id: string } | null;

// `/manager/new`, as Cezar's Classic: a character, one field that is both the manager's
// instructions and the first thing it is told, three suggestions, and its projects, model and
// account. Create makes the manager (a workspace) and opens its chat. `first` is the first run.
export function NewManagerPage({ first = false }: { first?: boolean }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const repos = useRepos();
    const create = useCreateSpace();
    const [prompt, setPrompt] = useState("");
    const [preset, setPreset] = useState<ManagerPreset | null>(null);
    const [character, setCharacter] = useState<CharacterId>(DEFAULT_CHARACTER);
    const [projects, setProjects] = useState<SpaceProject[] | null>(null);
    const [agent, setAgent] = useState<{
        agent: AgentName;
        model: string | null;
        effort: string | null;
    }>({ agent: "claude", model: null, effort: null });
    const [login, setLogin] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<unknown>(null);
    const made = useRef<Made>(null);
    // All projects with write access until the person picks, as Cezar's default.
    const scope = projects ?? allProjects(repos.data ?? [], "write");
    const mounted = useRef(true);
    useEffect(
        () => () => {
            mounted.current = false;
        },
        [],
    );

    const presetText = (id: ManagerPreset) => ({
        prompt: t(`manager.presets.${id}.prompt`),
        name: t(`manager.presets.${id}.name`),
    });

    const submit = async (text: string) => {
        const said = text.trim();
        if (!said || busy) return;
        setBusy(true);
        setError(null);
        try {
            const fields = {
                name:
                    managerNameFrom(said, preset ? presetText(preset) : null).slice(0, NAME_MAX) ||
                    t("manager.defaultName"),
                instructions: said.slice(0, MANAGER_INSTRUCTIONS_MAX),
                projects: scope,
                character,
                ...agent,
                login,
            };
            // A retry after the first message failed keeps the manager made, with what the form
            // says now.
            if (made.current)
                await api(`/api/spaces/${made.current.id}`, { method: "PATCH", body: fields });
            else made.current = { id: (await create.mutateAsync(fields)).id };
            const id = made.current.id;
            // The instructions are also its first message: its agent starts from them at once.
            await api(`/api/spaces/${id}/messages`, {
                method: "POST",
                body: { text: said, route: false },
            });
            if (mounted.current) void navigate(managerPath(id), { replace: true });
        } catch (failed) {
            setError(failed);
            setBusy(false);
        }
    };

    return (
        <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex min-h-full flex-col items-center justify-center gap-5 px-4 py-8 md:py-10">
                <h1 className="text-center text-2xl font-bold tracking-tight text-balance md:text-3xl">
                    {first ? t("manager.firstRun") : t("manager.new")}
                </h1>
                <div className="w-full max-w-xl">
                    <CharacterPicker value={character} onChange={setCharacter} />
                </div>
                <div className="w-full max-w-xl space-y-2">
                    <PromptBox
                        value={prompt}
                        onChange={(next) => {
                            setPrompt(next);
                            if (preset && next !== presetText(preset).prompt) setPreset(null);
                        }}
                        onSubmit={(text) => void submit(text)}
                        label={t("manager.prompt")}
                        placeholder={t("manager.prompt")}
                        pending={busy}
                        disabled={busy}
                        // "All projects" are the registered ones: none is sent before they are read.
                        canSend={!!prompt.trim() && (projects !== null || repos.isSuccess)}
                        sendLabel={t("manager.create")}
                        autoFocus={!window.matchMedia?.("(pointer: coarse)").matches}
                    />
                    <FormError error={error} />
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                    {MANAGER_PRESETS.map((id) => (
                        <button
                            key={id}
                            type="button"
                            onClick={() => {
                                setPrompt(presetText(id).prompt);
                                setPreset(id);
                            }}
                            className="rounded-full border px-3 py-1 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 pointer-coarse:px-4"
                        >
                            {t(`manager.presets.${id}.label`)}
                        </button>
                    ))}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
                    <ScopeChip value={scope} onChange={setProjects} />
                    <ModelChip
                        value={agent}
                        onChange={(choice) =>
                            setAgent({
                                agent: choice.agent,
                                model: choice.model,
                                effort: choice.effort,
                            })
                        }
                        agents={[...MANAGER_AGENTS]}
                    />
                    <AccountChip agent={agent.agent} value={login} onChange={setLogin} />
                </div>
            </div>
        </div>
    );
}
