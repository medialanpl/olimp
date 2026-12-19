import { GitBranchIcon } from "lucide-react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { agentLabel } from "@/components/agent-mark";
import { AgentSelect, EffortSelect, ModelSelect } from "@/components/agent-select";
import { CharacterAvatar } from "@/components/character-avatar";
import { FormError, Loading } from "@/components/page";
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
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CHARACTERS } from "@/lib/characters";
import { useBranches, useRepos, useSetBaseBranch } from "@/lib/queries";
import type { SpaceFields } from "@/lib/space-queries";
import { CADENCES, MANAGER_AGENTS } from "@/lib/spaces";
import type { Repo, SpaceAccess, SpaceProject } from "@/lib/types";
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

// The branch a picked project's tasks start from and their pull requests go to: the project's
// base, as on a new task, so changing it here changes it for the project.
function BaseBranch({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    const branches = useBranches(repo.id);
    const set = useSetBaseBranch();
    const list = branches.data?.branches.length ? branches.data.branches : [repo.defaultBranch];
    return (
        <div className="flex basis-full items-center gap-2 pl-7 sm:basis-auto sm:pl-0">
            <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <Select
                value={repo.defaultBranch}
                disabled={branches.isPending || set.isPending}
                onValueChange={(branch) => set.mutate({ repo: repo.id, branch })}
            >
                <SelectTrigger
                    size="sm"
                    aria-label={t("spaces.form.branchOf", { repo: repo.id })}
                    className="max-w-48 font-mono text-xs"
                >
                    {set.isPending ? <Spinner /> : <SelectValue />}
                </SelectTrigger>
                <SelectContent>
                    {list.map((branch) => (
                        <SelectItem key={branch} value={branch} className="font-mono">
                            <span className="break-all">{branch}</span>
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <FormError error={set.error} />
        </div>
    );
}

// The projects a workspace watches, each with write access (its agent may start tasks) or
// read-only; with `branches`, each picked project with git shows its base branch to change.
export function ProjectsPicker({
    value,
    onChange,
    branches = false,
}: {
    value: SpaceProject[];
    onChange: (projects: SpaceProject[]) => void;
    branches?: boolean;
}) {
    const t = useTranslations("web");
    const repos = useRepos();
    // A project deleted since it was attached stays on the list, to be unchecked.
    const known = new Set((repos.data ?? []).map((repo) => repo.id));
    const rows: { id: string; gone: boolean; repo?: Repo }[] = [
        ...(repos.data ?? []).map((repo) => ({ id: repo.id, gone: false, repo })),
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
                                {branches && picked && repo.repo?.git && (
                                    <BaseBranch repo={repo.repo} />
                                )}
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="text-sm text-muted-foreground">
                    {t("spaces.form.noRepos")}{" "}
                    <Link
                        to="/settings/general/projects"
                        className="font-medium text-foreground underline underline-offset-4"
                    >
                        {t("spaces.form.addRepo")}
                    </Link>
                </p>
            )}
            <p className="text-xs text-muted-foreground">
                {t(branches ? "spaces.form.projectsBranchHint" : "spaces.form.projectsHint")}
            </p>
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
