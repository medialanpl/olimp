import { ArrowLeftIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { AgentMark, agentLabel } from "@/components/agent-mark";
import { Loading } from "@/components/page";
import { PromptChip } from "@/components/prompt-box";
import { times } from "@/components/skeletons";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { levelsOf, type ModelChoice, modelGroups, withModel } from "@/lib/model-choice";
import { useInstalled, useModels } from "@/lib/queries";
import type { AgentName } from "@/lib/types";

// A list longer than this gets a search field.
const SEARCH_FROM = 8;
// cmdk's value for the level "default": no level of its own.
const DEFAULT_LEVEL = "default";

const keyOf = (agent: AgentName, model: string | null) => `${agent}:${model ?? ""}`;

// The levels the CLIs name today, which the catalogs translate.
const NAMED = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const named = (level: string): level is (typeof NAMED)[number] =>
    NAMED.includes(level as (typeof NAMED)[number]);

// A level as the panel names it: the catalog's word for a known id, the id itself otherwise.
export function useEffortLabel() {
    const t = useTranslations("web");
    return (level: string | null) => {
        if (!level) return t("effort.default");
        return named(level) ? t(`effort.${level}`) : level.charAt(0).toUpperCase() + level.slice(1);
    };
}

// The model is picked, not the agent: a Codex model runs the task with Codex. Auto is no model at
// all, so the agent's CLI takes its own default. A model with effort levels asks for one in a
// second step of the same popover, "Default" first; a new agent or model goes back to the default.
// `agents` limits the list (a continuation stays on its agent); `primary` is listed first.
export function ModelChip({
    value,
    onChange,
    agents,
    primary,
    disabled,
}: {
    value: ModelChoice;
    onChange: (choice: ModelChoice) => void;
    agents?: AgentName[];
    primary?: AgentName;
    disabled?: boolean;
}) {
    const t = useTranslations("web");
    const effortLabel = useEffortLabel();
    const models = useModels();
    const installed = useInstalled();
    const [open, setOpen] = useState(false);
    // The model whose level is being picked; null shows the models.
    const [pending, setPending] = useState<{ agent: AgentName; model: string | null } | null>(null);
    const listed = agents ?? (installed.length ? installed : [value.agent]);
    const groups = modelGroups(models.data, listed, primary ?? value.agent);
    const count = groups.reduce((sum, group) => sum + group.models.length + 1, 0);
    const labelOf = (agent: AgentName, model: string | null) =>
        model
            ? (models.data?.find((m) => m.agent === agent && m.value === model)?.label ?? model)
            : t("prompt.auto");
    const pick = (agent: AgentName, model: string | null) => {
        if (levelsOf(models.data, agent, model).length) return setPending({ agent, model });
        onChange(withModel(value, agent, model));
        setOpen(false);
    };
    const choose = (effort: string | null) => {
        if (!pending) return;
        onChange({ ...withModel(value, pending.agent, pending.model), effort });
        setOpen(false);
    };
    const item = (agent: AgentName, model: string | null, label: string, hint: string) => (
        <CommandItem
            key={keyOf(agent, model)}
            value={keyOf(agent, model)}
            keywords={[label, model ?? "auto", agentLabel(agent)]}
            data-checked={value.agent === agent && value.model === model}
            onSelect={() => pick(agent, model)}
        >
            <div className="flex min-w-0 flex-1 flex-col">
                <span className="wrap-anywhere">{label}</span>
                {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
            </div>
        </CommandItem>
    );
    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setPending(null);
            }}
        >
            <PopoverTrigger asChild>
                <PromptChip
                    aria-label={t("prompt.modelAndEffort")}
                    disabled={disabled}
                    className="max-w-64"
                >
                    <AgentMark agent={value.agent} />
                    <span>
                        {labelOf(value.agent, value.model)}
                        {value.effort && ` · ${effortLabel(value.effort)}`}
                    </span>
                    <ChevronDownIcon />
                </PromptChip>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">
                {pending ? (
                    <EffortStep
                        title={labelOf(pending.agent, pending.model)}
                        agent={pending.agent}
                        levels={levelsOf(models.data, pending.agent, pending.model)}
                        current={
                            pending.agent === value.agent && pending.model === value.model
                                ? value.effort
                                : null
                        }
                        onBack={() => setPending(null)}
                        onPick={choose}
                    />
                ) : (
                    // Opens on the current choice, so Enter keeps it; typing selects the first hit.
                    // Without a search field the list itself takes the keyboard.
                    <Command
                        ref={(node) => {
                            if (node && count <= SEARCH_FROM) node.focus();
                        }}
                        tabIndex={-1}
                        className="outline-none"
                        defaultValue={keyOf(value.agent, value.model)}
                    >
                        {count > SEARCH_FROM && (
                            <CommandInput placeholder={t("prompt.searchModels")} />
                        )}
                        <CommandList className="max-h-96">
                            <CommandEmpty>{t("search.empty")}</CommandEmpty>
                            {models.isPending && (
                                <Loading className="space-y-4 p-3">
                                    {times(3).map((row) => (
                                        <div key={row} className="space-y-1.5">
                                            <Skeleton className="h-4 w-32" />
                                            <Skeleton className="h-3 w-48" />
                                        </div>
                                    ))}
                                </Loading>
                            )}
                            {models.isError && (
                                <p className="px-3 pt-3 text-xs text-destructive">
                                    {t("prompt.modelsError")}
                                </p>
                            )}
                            {groups.map((group) => (
                                <CommandGroup
                                    key={group.agent}
                                    heading={
                                        <span className="inline-flex items-center gap-1.5">
                                            <AgentMark agent={group.agent} className="size-3.5" />
                                            {agentLabel(group.agent)}
                                        </span>
                                    }
                                >
                                    {item(
                                        group.agent,
                                        null,
                                        t("prompt.auto"),
                                        t("prompt.autoHint"),
                                    )}
                                    {group.models.map((m) =>
                                        item(group.agent, m.value, m.label, m.description),
                                    )}
                                </CommandGroup>
                            ))}
                        </CommandList>
                    </Command>
                )}
            </PopoverContent>
        </Popover>
    );
}

// The second step: the model's levels, "Default" first; the list takes the keyboard at once.
function EffortStep({
    title,
    agent,
    levels,
    current,
    onBack,
    onPick,
}: {
    title: string;
    agent: AgentName;
    levels: string[];
    current: string | null;
    onBack: () => void;
    onPick: (effort: string | null) => void;
}) {
    const t = useTranslations("web");
    const effortLabel = useEffortLabel();
    const list = useRef<HTMLDivElement>(null);
    useEffect(() => list.current?.focus(), []);
    return (
        <Command
            ref={list}
            tabIndex={-1}
            defaultValue={current ?? DEFAULT_LEVEL}
            className="outline-none"
            onKeyDown={(event) => {
                if (event.key === "Backspace" || event.key === "ArrowLeft") {
                    event.preventDefault();
                    onBack();
                }
            }}
        >
            <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
                <button
                    type="button"
                    onClick={onBack}
                    aria-label={t("prompt.backToModels")}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
                >
                    <ArrowLeftIcon />
                </button>
                <AgentMark agent={agent} className="size-3.5 shrink-0" />
                <span className="min-w-0 text-sm font-medium wrap-anywhere">{title}</span>
            </div>
            <CommandList className="max-h-96">
                <CommandGroup heading={t("prompt.effort")}>
                    {[null, ...levels].map((level) => (
                        <CommandItem
                            key={level ?? DEFAULT_LEVEL}
                            value={level ?? DEFAULT_LEVEL}
                            data-checked={level === current}
                            onSelect={() => onPick(level)}
                        >
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span>{effortLabel(level)}</span>
                                {!level && (
                                    <span className="text-xs text-muted-foreground">
                                        {t("prompt.effortDefaultHint")}
                                    </span>
                                )}
                            </div>
                        </CommandItem>
                    ))}
                </CommandGroup>
            </CommandList>
        </Command>
    );
}
