import { useTranslations } from "use-intl";
import { agentLabel } from "@/components/agent-mark";
import { AgentSelect, EffortSelect, ModelSelect } from "@/components/agent-select";
import { CharacterAvatar } from "@/components/character-avatar";
import { Loading } from "@/components/page";
import { useCadenceLabel } from "@/components/spaces/labels";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CHARACTERS } from "@/lib/characters";
import { useRepos } from "@/lib/queries";
import type { SpaceFields } from "@/lib/space-queries";
import { CADENCES, MANAGER_AGENTS } from "@/lib/spaces";
import type { SpaceAccess, SpaceProject } from "@/lib/types";
import { cn } from "@/lib/utils";

// The nine looks of a goal's chat, as a group of radio tiles: a face, not a job.
export function CharacterGallery({
    value,
    onChange,
}: {
    value: string;
    onChange: (id: string) => void;
}) {
    const t = useTranslations("web");
    return (
        <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("spaces.form.look")}</legend>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9">
                {CHARACTERS.map(({ id }) => (
                    <label
                        key={id}
                        className={cn(
                            "flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border bg-card p-2 text-center transition-colors hover:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                            value === id && "border-primary ring-2 ring-primary/30",
                        )}
                    >
                        <input
                            type="radio"
                            name="goal-character"
                            value={id}
                            checked={value === id}
                            onChange={() => onChange(id)}
                            className="sr-only"
                        />
                        <CharacterAvatar id={id} className="size-14" />
                        <span className="text-xs font-medium">{t(`characters.${id}.name`)}</span>
                        <span className="text-[0.7rem] leading-tight text-muted-foreground">
                            {t(`characters.${id}.role`)}
                        </span>
                    </label>
                ))}
            </div>
            <p className="text-xs text-muted-foreground">{t("spaces.form.lookHint")}</p>
        </fieldset>
    );
}

// The projects a workspace watches, each with write access (its agent may start tasks) or
// read-only.
export function ProjectsPicker({
    value,
    onChange,
}: {
    value: SpaceProject[];
    onChange: (projects: SpaceProject[]) => void;
}) {
    const t = useTranslations("web");
    const repos = useRepos();
    // A project deleted since it was attached stays on the list, to be unchecked.
    const known = new Set((repos.data ?? []).map((repo) => repo.id));
    const rows = [
        ...(repos.data ?? []).map((repo) => ({ id: repo.id, gone: false })),
        ...value.filter((p) => !known.has(p.repo)).map((p) => ({ id: p.repo, gone: true })),
    ];
    const toggle = (repo: string, on: boolean) =>
        onChange(
            on
                ? [...value, { repo, access: "write" }]
                : value.filter((project) => project.repo !== repo),
        );
    const access = (repo: string, next: SpaceAccess) =>
        onChange(value.map((p) => (p.repo === repo ? { ...p, access: next } : p)));
    return (
        <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("spaces.form.projects")}</legend>
            {repos.isPending ? (
                <Loading className="space-y-2">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                </Loading>
            ) : rows.length ? (
                <ul className="divide-y rounded-lg border">
                    {rows.map((repo) => {
                        const picked = value.find((p) => p.repo === repo.id);
                        const field = `space-project-${repo.id}`;
                        return (
                            <li
                                key={repo.id}
                                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2"
                            >
                                <Checkbox
                                    id={field}
                                    checked={!!picked}
                                    onCheckedChange={(on) => toggle(repo.id, on === true)}
                                />
                                <Label
                                    htmlFor={field}
                                    className="min-w-0 flex-1 font-mono text-sm break-all"
                                >
                                    {repo.id}
                                    {repo.gone && (
                                        <span className="ml-2 font-sans text-xs text-destructive">
                                            {t("spaces.form.gone")}
                                        </span>
                                    )}
                                </Label>
                                {picked && (
                                    <ToggleGroup
                                        type="single"
                                        variant="outline"
                                        size="sm"
                                        value={picked.access}
                                        onValueChange={(next) =>
                                            next && access(repo.id, next as SpaceAccess)
                                        }
                                        aria-label={t("spaces.form.accessOf", { repo: repo.id })}
                                    >
                                        <ToggleGroupItem value="write">
                                            {t("spaces.access.write")}
                                        </ToggleGroupItem>
                                        <ToggleGroupItem value="read">
                                            {t("spaces.access.read")}
                                        </ToggleGroupItem>
                                    </ToggleGroup>
                                )}
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="text-sm text-muted-foreground">{t("spaces.form.noRepos")}</p>
            )}
            <p className="text-xs text-muted-foreground">{t("spaces.form.projectsHint")}</p>
        </fieldset>
    );
}

export function CadenceSelect({
    value,
    onChange,
}: {
    value: number;
    onChange: (minutes: number) => void;
}) {
    const t = useTranslations("web");
    const label = useCadenceLabel();
    // A cadence set through the API that the list does not have stays a choice.
    const options = CADENCES.includes(value as (typeof CADENCES)[number])
        ? [...CADENCES]
        : [...CADENCES, value].sort((a, b) => a - b);
    return (
        <div className="space-y-2">
            <Label htmlFor="space-cadence">{t("spaces.form.cadence")}</Label>
            <Select value={String(value)} onValueChange={(next) => onChange(Number(next))}>
                <SelectTrigger id="space-cadence" className="w-full sm:w-56">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    {options.map((minutes) => (
                        <SelectItem key={minutes} value={String(minutes)}>
                            {label(minutes)}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t("spaces.form.cadenceHint")}</p>
        </div>
    );
}

// The agent a workspace runs on (today only Claude can), its model and effort level.
export function AgentFields({
    value,
    onChange,
}: {
    value: Pick<SpaceFields, "agent" | "model" | "effort">;
    onChange: (next: Pick<SpaceFields, "agent" | "model" | "effort">) => void;
}) {
    const t = useTranslations("web");
    const only = MANAGER_AGENTS.length === 1;
    return (
        <div className="space-y-2">
            <Label htmlFor="space-agent">{t("spaces.form.agent")}</Label>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto]">
                <AgentSelect
                    id="space-agent"
                    value={value.agent}
                    fallback={{ agent: "claude", label: agentLabel("claude") }}
                    disabled={only}
                    onChange={(agent) =>
                        agent &&
                        MANAGER_AGENTS.includes(agent) &&
                        onChange({ agent, model: null, effort: null })
                    }
                />
                <ModelSelect
                    agent={value.agent}
                    value={value.model}
                    onChange={(model) => onChange({ ...value, model, effort: null })}
                />
                <EffortSelect
                    agent={value.agent}
                    model={value.model}
                    value={value.effort}
                    onChange={(effort) => onChange({ ...value, effort })}
                />
            </div>
            {only && (
                <p className="text-xs text-muted-foreground">
                    {t("spaces.form.agentOnly", {
                        agent: agentLabel(MANAGER_AGENTS[0] ?? "claude"),
                    })}
                </p>
            )}
        </div>
    );
}
