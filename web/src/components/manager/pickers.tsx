import { CheckIcon, ChevronDownIcon, FolderGit2Icon, UserRoundIcon } from "lucide-react";
import { useId } from "react";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { PromptChip } from "@/components/prompt-box";
import { ProjectsPicker } from "@/components/spaces/form";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type CharacterId, PICKER_ORDER } from "@/lib/characters";
import { useAgents, useRepos } from "@/lib/queries";
import type { AgentName, Repo, SpaceAccess, SpaceProject } from "@/lib/types";
import { cn } from "@/lib/utils";

// The nine looks of a manager, as Cezar's character grid: native radios, so the arrows move the
// pick and the grid is one tab stop. The first is the house's own (Zeus, as Cezar's Cezar); the
// rest go by the role their face suggests.
export function CharacterPicker({
    value,
    onChange,
}: {
    value: string;
    onChange: (id: CharacterId) => void;
}) {
    const t = useTranslations("web");
    const name = useId();
    return (
        <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">{t("manager.character")}</legend>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {PICKER_ORDER.map((id, index) => (
                    <label key={id} className="relative cursor-pointer">
                        <input
                            type="radio"
                            name={name}
                            value={id}
                            checked={value === id}
                            onChange={() => onChange(id)}
                            className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0"
                        />
                        <span
                            className={cn(
                                "flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border p-1.5 text-xs transition-colors peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 sm:min-h-24 sm:p-2",
                                value === id
                                    ? "border-primary bg-primary/10 text-foreground"
                                    : "border-border bg-background text-muted-foreground hover:bg-muted",
                            )}
                        >
                            <CharacterAvatar id={id} className="size-12 sm:size-16" />
                            <span>
                                {index === 0
                                    ? t(`characters.${id}.name`)
                                    : t(`characters.${id}.role`)}
                            </span>
                        </span>
                    </label>
                ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t("manager.characterHint")}</p>
        </fieldset>
    );
}

// Every registered project with one access: Cezar's "All projects".
export const allProjects = (repos: Pick<Repo, "id">[], access: SpaceAccess): SpaceProject[] =>
    repos.map((repo) => ({ repo: repo.id, access }));

// What the scope reads as: all projects with one access, or how many and with which.
export function scopeOf(
    projects: SpaceProject[],
    repos: Pick<Repo, "id">[] | undefined,
): { all: boolean; count: number; access: SpaceAccess | "mixed" } {
    const accesses = new Set(projects.map((p) => p.access));
    const access = accesses.size === 1 ? ([...accesses][0] as SpaceAccess) : "mixed";
    const all =
        !!repos?.length &&
        projects.length === repos.length &&
        repos.every((repo) => projects.some((p) => p.repo === repo.id));
    return { all, count: projects.length, access: projects.length ? access : "write" };
}

// The projects a manager watches, as a chip of the composer: "All projects · write", or how many
// with which access; it opens the list, with all of them one click away.
export function ScopeChip({
    value,
    onChange,
}: {
    value: SpaceProject[];
    onChange: (projects: SpaceProject[]) => void;
}) {
    const t = useTranslations("web");
    const repos = useRepos();
    const scope = scopeOf(value, repos.data);
    const label = scope.all
        ? t("manager.scope.all", { access: t(`manager.scope.access.${scope.access}`) })
        : t("manager.scope.some", {
              count: scope.count,
              access: t(`manager.scope.access.${scope.access}`),
          });
    return (
        <Popover>
            <PopoverTrigger asChild>
                <PromptChip aria-label={t("manager.scope.label")} empty={!value.length}>
                    <FolderGit2Icon />
                    <span>{label}</span>
                    <ChevronDownIcon />
                </PromptChip>
            </PopoverTrigger>
            <PopoverContent
                align="center"
                className="max-h-[70svh] w-[min(28rem,calc(100vw-2rem))] space-y-3 overflow-y-auto"
            >
                <div className="flex flex-wrap gap-2">
                    {(["write", "read"] as const).map((access) => (
                        <Button
                            key={access}
                            type="button"
                            size="sm"
                            variant={scope.all && scope.access === access ? "secondary" : "outline"}
                            disabled={!repos.data?.length}
                            onClick={() => onChange(allProjects(repos.data ?? [], access))}
                        >
                            {t("manager.scope.all", {
                                access: t(`manager.scope.access.${access}`),
                            })}
                        </Button>
                    ))}
                </div>
                <ProjectsPicker value={value} onChange={onChange} />
            </PopoverContent>
        </Popover>
    );
}

const DEFAULT_LOGIN = "default";

// The account a manager's agent signs in with (Settings, Agent accounts), as Cezar's Account
// picker; the default one first.
export function AccountChip({
    agent,
    value,
    onChange,
}: {
    agent: AgentName;
    value: string | null;
    onChange: (login: string | null) => void;
}) {
    const t = useTranslations("web");
    const agents = useAgents();
    const logins = agents.data?.find((info) => info.agent === agent)?.logins ?? [];
    const names = [DEFAULT_LOGIN, ...logins.map((login) => login.name)];
    const labelOf = (name: string) =>
        name === DEFAULT_LOGIN ? t("spaces.agentChain.defaultLogin") : name;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <PromptChip aria-label={t("manager.account")} disabled={agents.isPending}>
                    <UserRoundIcon />
                    <span>{value ? value : t("manager.account")}</span>
                    <ChevronDownIcon />
                </PromptChip>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" className="w-64">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    {t("manager.accountHint")}
                </DropdownMenuLabel>
                {names.map((name) => {
                    const login = logins.find((l) => l.name === name);
                    const picked = (value ?? DEFAULT_LOGIN) === name;
                    return (
                        <DropdownMenuItem
                            key={name}
                            onSelect={() => onChange(name === DEFAULT_LOGIN ? null : name)}
                        >
                            <span className="min-w-0 flex-1 break-all">
                                {labelOf(name)}
                                {login?.loggedIn === false &&
                                    ` · ${t("spaces.agentChain.loggedOut")}`}
                            </span>
                            {picked ? <CheckIcon /> : <span className="size-4" />}
                        </DropdownMenuItem>
                    );
                })}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
