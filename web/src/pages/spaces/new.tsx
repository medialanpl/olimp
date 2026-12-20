import {
    ArrowLeftIcon,
    ArrowRightIcon,
    BoxesIcon,
    CheckIcon,
    MessageSquarePlusIcon,
    PlugZapIcon,
    PlusIcon,
    TargetIcon,
} from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { AgentMark, agentLabel } from "@/components/agent-mark";
import { FormActions, Loading, PageHeader } from "@/components/page";
import { AgentFields, CharacterGallery, ProjectsPicker } from "@/components/spaces/form";
import { openSay } from "@/components/spaces/say";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { DEFAULT_CHARACTER } from "@/lib/characters";
import { useAgents, useRepos } from "@/lib/queries";
import { type SpaceFields, useCreateSpace } from "@/lib/space-queries";
import { goalPath, goalTitleFrom, SPACES_HOME, spaceNameFor, spacePath } from "@/lib/spaces";
import type { AgentInfo, GoalView, SpaceProject } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConnectDialog } from "@/pages/settings/agent-login";
import { MANAGER_GOAL_MAX, NAME_MAX } from "../../../../src/limits.ts";

// The first run step by step, as in Cezar: the agent and its login, the projects with their
// access and base branch, then the workspace's name (from its repository) and a first goal. The
// step is in the address, so Back in the browser goes back a step.

const STEPS = ["agent", "projects", "space"] as const;
type Step = (typeof STEPS)[number];

type Made = { space: string; name: string; goal: GoalView | null };

// How the account's login of the agent stands: not installed, signed in, not, or unknown.
function loginState(info: AgentInfo | undefined): "missing" | "yes" | "no" | "unknown" {
    if (!info?.bin) return "missing";
    const login = info.logins.find((l) => l.discovered) ?? info.logins[0];
    if (login?.loggedIn === true) return "yes";
    return login?.loggedIn === false ? "no" : "unknown";
}

const STATE_BADGE = {
    yes: "constructive",
    no: "destructive",
    unknown: "secondary",
    missing: "secondary",
} as const;

function Rail({ step, onOpen }: { step: Step | "done"; onOpen: (step: Step) => void }) {
    const t = useTranslations("web");
    const at = step === "done" ? STEPS.length : STEPS.indexOf(step);
    return (
        <ol aria-label={t("spaces.setup.steps")} className="mb-6 flex flex-wrap gap-x-5 gap-y-2">
            {STEPS.map((id, index) => {
                const done = index < at;
                const mark = (
                    <span
                        className={cn(
                            "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                            done && "border-constructive bg-constructive text-background",
                            index === at && "border-primary text-primary ring-2 ring-primary/20",
                        )}
                    >
                        {done ? <CheckIcon className="size-3.5" /> : index + 1}
                    </span>
                );
                const label = t(`spaces.setup.step.${id}`);
                return (
                    <li
                        key={id}
                        aria-current={index === at ? "step" : undefined}
                        className={cn(
                            "flex items-center gap-2 text-sm",
                            index === at ? "font-medium" : "text-muted-foreground",
                        )}
                    >
                        {done && step !== "done" ? (
                            <button
                                type="button"
                                onClick={() => onOpen(id)}
                                className="flex items-center gap-2 rounded-md outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                            >
                                {mark}
                                {label}
                            </button>
                        ) : (
                            <>
                                {mark}
                                {label}
                            </>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

function AgentStep({
    value,
    onChange,
    onNext,
}: {
    value: Pick<SpaceFields, "agent" | "model" | "effort">;
    onChange: (next: Pick<SpaceFields, "agent" | "model" | "effort">) => void;
    onNext: () => void;
}) {
    const t = useTranslations("web");
    const agents = useAgents();
    const info = agents.data?.find((entry) => entry.agent === value.agent);
    const login = info?.logins.find((l) => l.discovered) ?? info?.logins[0];
    const state = loginState(info);
    const [connecting, setConnecting] = useState(false);
    return (
        <div className="space-y-6">
            {agents.isPending ? (
                <Loading>
                    <Skeleton className="h-16 w-full rounded-xl" />
                </Loading>
            ) : (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted">
                        <AgentMark agent={value.agent} className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <p className="font-medium">{agentLabel(value.agent)}</p>
                        <p className="text-sm text-muted-foreground">
                            {t(`spaces.setup.login.${state}`)}
                        </p>
                    </div>
                    <Badge variant={STATE_BADGE[state]}>
                        {t(`spaces.setup.loginBadge.${state}`)}
                    </Badge>
                    {info && login && state !== "yes" && state !== "missing" && (
                        <Button size="sm" onClick={() => setConnecting(true)}>
                            <PlugZapIcon />
                            {t("settings.connect")}
                        </Button>
                    )}
                </div>
            )}
            {info && login && (
                <ConnectDialog
                    info={info}
                    login={login}
                    open={connecting}
                    onOpenChange={(open) => {
                        setConnecting(open);
                        if (!open) void agents.refetch();
                    }}
                />
            )}
            <AgentFields value={value} onChange={onChange} />
            <Alert variant="info">
                <AlertDescription>{t("spaces.setup.agentHint")}</AlertDescription>
            </Alert>
            <FormActions>
                <Button onClick={onNext}>
                    {t("spaces.setup.next")}
                    <ArrowRightIcon />
                </Button>
            </FormActions>
        </div>
    );
}

function ProjectsStep({
    value,
    onChange,
    onBack,
    onNext,
}: {
    value: SpaceProject[];
    onChange: (projects: SpaceProject[]) => void;
    onBack: () => void;
    onNext: () => void;
}) {
    const t = useTranslations("web");
    return (
        <div className="space-y-6">
            <ProjectsPicker value={value} onChange={onChange} branches />
            <FormActions>
                <Button disabled={!value.length} onClick={onNext}>
                    {t("spaces.setup.next")}
                    <ArrowRightIcon />
                </Button>
                <Button variant="outline" onClick={onBack}>
                    <ArrowLeftIcon />
                    {t("spaces.setup.back")}
                </Button>
                {!value.length && (
                    <span className="text-sm text-muted-foreground">
                        {t("spaces.setup.pickProject")}
                    </span>
                )}
            </FormActions>
        </div>
    );
}

// What a try already made, kept by the page: a retry after a failure goes on from there and never
// makes a second workspace or goal, even after Back.
type Progress = { space: { id: string; name: string } | null; goal: GoalView | null };

function SpaceStep({
    projects,
    agent,
    progress,
    onBack,
    onMade,
}: {
    projects: SpaceProject[];
    agent: Pick<SpaceFields, "agent" | "model" | "effort">;
    progress: RefObject<Progress>;
    onBack: () => void;
    onMade: (made: Made) => void;
}) {
    const t = useTranslations("web");
    const repos = useRepos();
    const create = useCreateSpace();
    const [name, setName] = useState<string | null>(null);
    const [goal, setGoal] = useState("");
    const [character, setCharacter] = useState<string>(DEFAULT_CHARACTER);
    const [error, setError] = useState<unknown>(null);
    const [busy, setBusy] = useState(false);
    const made = progress.current;
    const picked = projects.map((p) => ({
        id: p.repo,
        github: repos.data?.find((r) => r.id === p.repo)?.github ?? null,
    }));
    const suggested = spaceNameFor(picked);
    const finalName = (name ?? suggested.name).trim().slice(0, NAME_MAX);
    const submit = async () => {
        if (!finalName || busy) return;
        setBusy(true);
        setError(null);
        try {
            if (!made.space) {
                const space = await create.mutateAsync({
                    name: finalName,
                    projects,
                    character,
                    ...agent,
                });
                made.space = { id: space.id, name: space.name };
            }
            const space = made.space;
            const text = goal.trim();
            if (text && !made.goal) {
                // A short name, as Cezar's; the whole request is its purpose when it says more.
                const title = goalTitleFrom(text);
                made.goal = await api<GoalView>(`/api/spaces/${space.id}/goals`, {
                    method: "POST",
                    body: {
                        title,
                        ...(title !== text ? { purpose: text.slice(0, MANAGER_GOAL_MAX) } : {}),
                    },
                });
            }
            // The request is the goal chat's first message: its agent starts from it.
            if (made.goal)
                await api(`/api/goals/${made.goal.id}/messages`, {
                    method: "POST",
                    body: { text: text || made.goal.title },
                });
            onMade({ space: space.id, name: space.name, goal: made.goal });
        } catch (failed) {
            setError(failed);
            setBusy(false);
        }
    };
    return (
        <form
            className="space-y-6"
            onSubmit={(event) => {
                event.preventDefault();
                void submit();
            }}
        >
            <fieldset disabled={busy} className="space-y-6">
                <div className="space-y-2">
                    <Label htmlFor="setup-name">{t("spaces.form.name")}</Label>
                    <Input
                        id="setup-name"
                        disabled={!!made.space}
                        value={made.space?.name ?? name ?? suggested.name}
                        maxLength={NAME_MAX}
                        placeholder={t("spaces.newPage.namePlaceholder")}
                        onChange={(event) => setName(event.target.value)}
                        className="sm:max-w-sm"
                    />
                    {name === null && suggested.why && (
                        <p className="text-xs text-muted-foreground">
                            {t(`spaces.setup.nameFrom.${suggested.why}`)}
                        </p>
                    )}
                </div>
                {!made.space && <CharacterGallery value={character} onChange={setCharacter} />}
                <div className="space-y-2">
                    <Label htmlFor="setup-goal">{t("spaces.setup.goal")}</Label>
                    <Textarea
                        id="setup-goal"
                        value={goal}
                        rows={3}
                        maxLength={MANAGER_GOAL_MAX}
                        placeholder={t("spaces.setup.goalPlaceholder")}
                        onChange={(event) => setGoal(event.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">{t("spaces.setup.goalHint")}</p>
                </div>
            </fieldset>
            <FormActions error={error}>
                <Button type="submit" disabled={!finalName || busy}>
                    {busy ? <Spinner /> : <PlusIcon />}
                    {t("spaces.newPage.create")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !!made.space}
                    onClick={onBack}
                >
                    <ArrowLeftIcon />
                    {t("spaces.setup.back")}
                </Button>
            </FormActions>
        </form>
    );
}

function Done({ made }: { made: Made }) {
    const t = useTranslations("web");
    return (
        <div className="space-y-5">
            <Alert variant="info">
                <AlertDescription>
                    {t(made.goal ? "spaces.setup.readyGoal" : "spaces.setup.ready", {
                        name: made.name,
                    })}
                </AlertDescription>
            </Alert>
            <div className="flex flex-wrap gap-2">
                {made.goal && (
                    <Button asChild>
                        <Link to={goalPath(made.space, made.goal.id)} replace>
                            <TargetIcon />
                            {t("spaces.setup.openGoal")}
                        </Link>
                    </Button>
                )}
                <Button asChild variant={made.goal ? "outline" : "default"}>
                    <Link to={spacePath(made.space)} replace>
                        <BoxesIcon />
                        {t("spaces.setup.openSpace")}
                    </Link>
                </Button>
            </div>
        </div>
    );
}

// A new workspace step by step; "Say something" stays the quickest start, one click away.
export function NewSpacePage() {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const [agent, setAgent] = useState<Pick<SpaceFields, "agent" | "model" | "effort">>({
        agent: "claude",
        model: null,
        effort: null,
    });
    const [projects, setProjects] = useState<SpaceProject[]>([]);
    const [made, setMade] = useState<Made | null>(null);
    const progress = useRef<Progress>({ space: null, goal: null });
    const asked = params.get("step");
    // A step further than what the person filled in, or the end of a reloaded page, starts over.
    const step: Step | "done" =
        asked === "done"
            ? made
                ? "done"
                : "agent"
            : asked === "space" || asked === "projects"
              ? projects.length || asked === "projects"
                  ? asked
                  : "projects"
              : "agent";
    const go = (next: Step | "done", replace = false) => setParams({ step: next }, { replace });
    return (
        <div className="mx-auto max-w-3xl">
            <PageHeader
                title={t("spaces.newPage.title")}
                description={t("spaces.newPage.description")}
            />
            <div className="space-y-6">
                {step !== "done" && (
                    <Alert variant="info">
                        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                            <span>{t("spaces.newPage.sayHint")}</span>
                            <Button size="xs" variant="outline" onClick={() => openSay()}>
                                <MessageSquarePlusIcon />
                                {t("spaces.say.title")}
                            </Button>
                        </AlertDescription>
                    </Alert>
                )}
                <Card>
                    <CardContent>
                        <Rail step={step} onOpen={(next) => go(next)} />
                        <h2 className="mb-4 text-lg font-semibold">
                            {t(`spaces.setup.title.${step}`)}
                        </h2>
                        {step === "agent" && (
                            <AgentStep
                                value={agent}
                                onChange={setAgent}
                                onNext={() => go("projects")}
                            />
                        )}
                        {step === "projects" && (
                            <ProjectsStep
                                value={projects}
                                onChange={setProjects}
                                onBack={() => go("agent")}
                                onNext={() => go("space")}
                            />
                        )}
                        {step === "space" && (
                            <SpaceStep
                                projects={projects}
                                agent={agent}
                                progress={progress}
                                onBack={() => go("projects")}
                                onMade={(next) => {
                                    setMade(next);
                                    go("done", true);
                                }}
                            />
                        )}
                        {step === "done" && made && <Done made={made} />}
                    </CardContent>
                </Card>
                {step === "agent" && (
                    <Button variant="ghost" onClick={() => navigate(SPACES_HOME)}>
                        <ArrowLeftIcon />
                        {t("spaces.backToList")}
                    </Button>
                )}
            </div>
        </div>
    );
}
