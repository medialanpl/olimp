import {
    BellOffIcon,
    CheckIcon,
    LockIcon,
    MessageSquareIcon,
    PauseIcon,
    PlayIcon,
    PlusIcon,
    RotateCcwIcon,
    SaveIcon,
    WorkflowIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { ManagerNotFound } from "@/components/manager/not-found";
import { ErrorState, FormActions, FormError, Loading, PageHeader } from "@/components/page";
import { CardSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { MemoryEditor } from "@/components/spaces/aside";
import {
    AgentFields,
    BackupsEditor,
    CharacterGallery,
    ChoiceTiles,
    LoginSelect,
    ProjectsPicker,
    SettingSwitch,
} from "@/components/spaces/form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMe } from "@/lib/auth";
import { notifyEnabled } from "@/lib/notify";
import { useWorkflows } from "@/lib/queries";
import {
    type SpaceFields,
    useDeleteSpace,
    useSpace,
    useSpaceMemory,
    useSpaces,
    useUpdateSpace,
} from "@/lib/space-queries";
import { MANAGER_HOME, managerPath, managerSettingsPath } from "@/lib/spaces";
import type { SpaceDetail } from "@/lib/types";
import { ConfirmDelete, Section } from "@/pages/project/shared";
import { MANAGER_INSTRUCTIONS_MAX, NAME_MAX } from "../../../../src/limits.ts";

type Space = SpaceDetail;

// Only what the person changed goes to the API, so a project deleted since still lets the rest
// be saved.
function changedFields<T extends object>(draft: T, saved: T): Partial<T> {
    return Object.fromEntries(
        Object.entries(draft).filter(
            ([key, value]) => JSON.stringify(value) !== JSON.stringify(saved[key as keyof T]),
        ),
    ) as Partial<T>;
}

// A draft of some fields of the workspace, saved with its card's button.
function useDraft<K extends keyof SpaceFields>(space: Space, keys: readonly K[]) {
    const update = useUpdateSpace(space.id);
    const pick = (): Pick<SpaceFields, K> =>
        Object.fromEntries(keys.map((key) => [key, space[key]])) as unknown as Pick<SpaceFields, K>;
    const [draft, setDraft] = useState(pick);
    const saved = pick();
    const patch = changedFields(draft, saved);
    return {
        draft,
        set: (next: Partial<Pick<SpaceFields, K>>) => {
            update.reset();
            setDraft((current) => ({ ...current, ...next }));
        },
        patch,
        changed: Object.keys(patch).length > 0,
        update,
        save: (fields: Partial<Pick<SpaceFields, K>> = patch) => update.mutate(fields),
    };
}

function SaveButton({ pending, disabled }: { pending: boolean; disabled: boolean }) {
    const t = useTranslations("web");
    return (
        <Button type="submit" disabled={disabled || pending}>
            {pending ? <Spinner /> : <SaveIcon />}
            {t("common.save")}
        </Button>
    );
}

function Saved({ show }: { show: boolean }) {
    const t = useTranslations("web");
    if (!show) return null;
    return (
        <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
            <CheckIcon className="size-4" />
            {t("spaces.settings.saved")}
        </span>
    );
}

// Name and purpose: how the workspace introduces itself and guides its goals, and its face.
function IdentitySection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const form = useDraft(space, ["name", "instructions", "character"] as const);
    const { draft } = form;
    return (
        <Section
            title={t("spaces.settings.identity")}
            description={t("spaces.settings.identityHint")}
        >
            <form
                className="space-y-6"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (draft.name.trim())
                        form.save({
                            ...form.patch,
                            ...(form.patch.name !== undefined && { name: draft.name.trim() }),
                        });
                }}
            >
                <div className="space-y-2">
                    <Label htmlFor="space-name">{t("spaces.form.name")}</Label>
                    <Input
                        id="space-name"
                        value={draft.name}
                        maxLength={NAME_MAX}
                        onChange={(event) => form.set({ name: event.target.value })}
                        className="sm:max-w-sm"
                    />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="space-instructions">{t("spaces.settings.purpose")}</Label>
                    <Textarea
                        id="space-instructions"
                        value={draft.instructions}
                        maxLength={MANAGER_INSTRUCTIONS_MAX}
                        rows={5}
                        placeholder={t("spaces.form.instructionsPlaceholder")}
                        onChange={(event) => form.set({ instructions: event.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">
                        {t("spaces.form.instructionsHint")}
                    </p>
                </div>
                <CharacterGallery
                    value={draft.character}
                    onChange={(character) => form.set({ character })}
                />
                <FormActions error={form.update.error}>
                    <SaveButton
                        pending={form.update.isPending}
                        disabled={!form.changed || !draft.name.trim()}
                    />
                    <Saved show={form.update.isSuccess && !form.changed} />
                </FormActions>
            </form>
        </Section>
    );
}

// The projects with their access, shared by every goal of the workspace.
function ProjectsSection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const form = useDraft(space, ["projects"] as const);
    return (
        <Section
            title={t("spaces.settings.projects")}
            description={t("spaces.settings.projectsHint")}
        >
            <form
                className="space-y-6"
                onSubmit={(event) => {
                    event.preventDefault();
                    form.save();
                }}
            >
                <ProjectsPicker
                    value={form.draft.projects}
                    onChange={(projects) => form.set({ projects })}
                    branches
                />
                <FormActions error={form.update.error}>
                    <SaveButton pending={form.update.isPending} disabled={!form.changed} />
                    <Saved show={form.update.isSuccess && !form.changed} />
                </FormActions>
            </form>
        </Section>
    );
}

// How much the manager does alone, as Cezar's: the level, what it never does without the person,
// following up on its tasks and cancelling tasks it did not start; each choice saves at once.
function AutonomySection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const update = useUpdateSpace(space.id);
    return (
        <Section
            title={t("spaces.settings.autonomy")}
            description={t("spaces.settings.autonomyHint")}
        >
            <div className="space-y-6">
                <ChoiceTiles
                    name="space-autonomy"
                    label={t("spaces.settings.autonomy")}
                    value={space.autonomy}
                    disabled={update.isPending}
                    onChange={(autonomy) => update.mutate({ autonomy })}
                    options={(["ask", "routine", "all"] as const).map((value) => ({
                        value,
                        label: t(`spaces.settings.autonomyOptions.${value}`),
                        hint: t(`spaces.settings.autonomyOptions.${value}Hint`),
                    }))}
                />
                <p className="flex items-start gap-2 text-sm text-muted-foreground">
                    <LockIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {t("spaces.settings.locked")}
                </p>
                <SettingSwitch
                    id="space-follow-up"
                    label={t("spaces.settings.followUp")}
                    hint={t("spaces.settings.followUpHint")}
                    checked={space.followUp}
                    disabled={update.isPending}
                    onChange={(followUp) => update.mutate({ followUp })}
                />
                <SettingSwitch
                    id="space-cancel-any"
                    label={t("spaces.settings.cancelAny")}
                    hint={t("spaces.settings.cancelAnyHint")}
                    checked={space.cancelAny}
                    disabled={update.isPending}
                    onChange={(cancelAny) => update.mutate({ cancelAny })}
                />
                <FormError error={update.error} />
            </div>
        </Section>
    );
}

// What the panel tells of in this browser while OLIMP is in the background.
function NotifySection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const update = useUpdateSpace(space.id);
    return (
        <Section title={t("spaces.settings.notify")} description={t("spaces.settings.notifyHint")}>
            <div className="space-y-3">
                <ToggleGroup
                    type="single"
                    variant="outline"
                    value={space.notify}
                    disabled={update.isPending}
                    onValueChange={(notify) =>
                        notify && update.mutate({ notify: notify as SpaceFields["notify"] })
                    }
                    aria-label={t("spaces.settings.notify")}
                    className="flex-wrap"
                >
                    {(["decisions", "everything", "off"] as const).map((value) => (
                        <ToggleGroupItem key={value} value={value}>
                            {t(`spaces.settings.notifyOptions.${value}`)}
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
                <p className="text-xs text-muted-foreground">
                    {t(`spaces.settings.notifyOptions.${space.notify}Hint`)}
                </p>
                {space.notify !== "off" && !notifyEnabled() && (
                    <Alert variant="info">
                        <BellOffIcon />
                        <AlertDescription>
                            <p>
                                {t("spaces.settings.notifyBrowserOff")}{" "}
                                <Link
                                    to="/settings/general/notifications"
                                    className="font-medium text-foreground underline underline-offset-4"
                                >
                                    {t("spaces.settings.notifyTurnOn")}
                                </Link>
                            </p>
                        </AlertDescription>
                    </Alert>
                )}
                <FormError error={update.error} />
            </div>
        </Section>
    );
}

// What becomes of a ready pull request; merging at once is an admin's, as merging is.
function MergesSection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const me = useMe();
    const update = useUpdateSpace(space.id);
    const admin = !me || me.role === "admin";
    return (
        <Section title={t("spaces.settings.merges")} description={t("spaces.settings.mergesHint")}>
            <div className="space-y-3">
                {!admin && (
                    <Alert variant="info">
                        <LockIcon />
                        <AlertDescription>{t("spaces.settings.mergesAdminOnly")}</AlertDescription>
                    </Alert>
                )}
                <ChoiceTiles
                    name="space-merges"
                    label={t("spaces.settings.merges")}
                    value={space.merges}
                    disabled={update.isPending}
                    onChange={(merges) => update.mutate({ merges })}
                    options={(["off", "card", "auto"] as const).map((value) => ({
                        value,
                        label: t(`spaces.settings.mergesOptions.${value}`),
                        hint: t(`spaces.settings.mergesOptions.${value}Hint`),
                        disabled: value === "auto" && !admin && space.merges !== "auto",
                    }))}
                />
                <FormError error={update.error} />
            </div>
        </Section>
    );
}

// What the manager runs on: the first agent with its login, the backups that take over when it
// runs out of its limits or credits, and whether it switches back by itself.
function AgentSection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const form = useDraft(space, [
        "agent",
        "model",
        "effort",
        "login",
        "backups",
        "failback",
    ] as const);
    const { draft } = form;
    const switchBack = useUpdateSpace(space.id);
    return (
        <Section
            title={t("spaces.settings.agent")}
            description={t("spaces.settings.agentHint")}
            action={
                <Link
                    to="/settings/general/agents"
                    className="text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                    {t("spaces.agentChain.manageLogins")}
                </Link>
            }
        >
            <form
                className="space-y-6"
                onSubmit={(event) => {
                    event.preventDefault();
                    form.save();
                }}
            >
                {space.agentSlot > 0 && (
                    <Alert variant="info">
                        <RotateCcwIcon />
                        <AlertDescription className="space-y-2">
                            <p>{t("spaces.agentChain.activeNow", { slot: space.agentSlot })}</p>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={switchBack.isPending}
                                onClick={() => switchBack.mutate({ agentSlot: 0 })}
                            >
                                {switchBack.isPending ? <Spinner /> : <RotateCcwIcon />}
                                {t("spaces.agentChain.switchBack")}
                            </Button>
                            <FormError error={switchBack.error} />
                        </AlertDescription>
                    </Alert>
                )}
                <div className="space-y-4">
                    <AgentFields
                        value={draft}
                        onChange={(agent) =>
                            form.set({
                                ...agent,
                                ...(agent.agent !== draft.agent && { login: null }),
                            })
                        }
                    />
                    <div className="space-y-2">
                        <Label htmlFor="space-login">
                            {t("spaces.agentChain.login")}
                            {space.agentSlot === 0 && (
                                <Badge variant="outline" className="ml-2 font-normal">
                                    {t("spaces.agentChain.inUse")}
                                </Badge>
                            )}
                        </Label>
                        <div className="sm:max-w-xs">
                            <LoginSelect
                                id="space-login"
                                agent={draft.agent}
                                value={draft.login}
                                onChange={(login) => form.set({ login })}
                            />
                        </div>
                    </div>
                </div>
                <BackupsEditor
                    value={draft.backups}
                    active={space.agentSlot}
                    onChange={(backups) => form.set({ backups })}
                />
                {draft.backups.length > 0 && (
                    <div className="space-y-2">
                        <p className="text-sm font-medium" id="space-failback">
                            {t("spaces.agentChain.failback")}
                        </p>
                        <ToggleGroup
                            type="single"
                            variant="outline"
                            value={draft.failback}
                            onValueChange={(failback) =>
                                failback &&
                                form.set({ failback: failback as SpaceFields["failback"] })
                            }
                            aria-labelledby="space-failback"
                            className="flex-wrap"
                        >
                            <ToggleGroupItem value="auto">
                                {t("spaces.agentChain.failbackAuto")}
                            </ToggleGroupItem>
                            <ToggleGroupItem value="manual">
                                {t("spaces.agentChain.failbackManual")}
                            </ToggleGroupItem>
                        </ToggleGroup>
                    </div>
                )}
                <FormActions error={form.update.error}>
                    <SaveButton pending={form.update.isPending} disabled={!form.changed} />
                    <Saved show={form.update.isSuccess && !form.changed} />
                </FormActions>
            </form>
        </Section>
    );
}

// Facts every goal of the workspace keeps in mind.
function MemorySection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const memory = useSpaceMemory(space.id);
    return (
        <Section title={t("spaces.settings.memory")} description={t("spaces.settings.memoryHint")}>
            {memory.list.isPending ? (
                <Loading className="space-y-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-4 w-56" />
                </Loading>
            ) : memory.list.isError ? (
                <ErrorState error={memory.list.error} onRetry={() => void memory.list.refetch()} />
            ) : (
                <MemoryEditor
                    entries={memory.list.data}
                    memory={memory}
                    open
                    empty={t("spaces.settings.memoryEmpty")}
                    frame={(action, body) => (
                        <div className="space-y-3">
                            {body}
                            {action}
                        </div>
                    )}
                />
            )}
        </Section>
    );
}

// The workflows of the workspace's projects, which its routines and tasks run.
function WorkflowsSection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const workflows = useWorkflows();
    const repos = new Set(space.projects.map((p) => p.repo));
    const list = (workflows.data ?? [])
        .filter((w) => repos.has(w.repo))
        .sort((a, b) => a.repo.localeCompare(b.repo) || a.name.localeCompare(b.name));
    return (
        <Section
            title={t("spaces.settings.workflows")}
            description={t("spaces.settings.workflowsHint")}
        >
            <div className="space-y-3">
                {workflows.isPending ? (
                    <Loading className="space-y-2">
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                    </Loading>
                ) : list.length ? (
                    <ul className="divide-y rounded-lg border">
                        {list.map((workflow) => (
                            <li key={workflow.id}>
                                <Link
                                    to={`/workflows/${workflow.id}`}
                                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-muted/60"
                                >
                                    <WorkflowIcon className="size-4 shrink-0 text-muted-foreground" />
                                    <span className="min-w-0 flex-1 font-medium wrap-anywhere">
                                        {workflow.name}
                                    </span>
                                    <span className="font-mono text-xs break-all text-muted-foreground">
                                        {workflow.repo}
                                    </span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">
                        {t("spaces.settings.workflowsEmpty")}
                    </p>
                )}
                <Button asChild variant="outline" size="sm">
                    <Link to="/workflows">
                        <PlusIcon />
                        {t("spaces.settings.newWorkflow")}
                    </Link>
                </Button>
            </div>
        </Section>
    );
}

// Pausing or resuming the workspace, and deleting it.
function LifecycleSection({ space }: { space: Space }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateSpace(space.id);
    const remove = useDeleteSpace();
    return (
        <Section
            title={t("spaces.settings.lifecycle")}
            description={t("spaces.settings.lifecycleHint")}
        >
            <div className="space-y-4">
                {space.state !== "active" && (
                    <Alert variant="info">
                        <PauseIcon />
                        <AlertDescription>
                            {t(`spaces.lifecycle.${space.state}Title`)}
                        </AlertDescription>
                    </Alert>
                )}
                <div className="flex flex-wrap items-center gap-2">
                    {space.state === "active" ? (
                        <Button
                            variant="outline"
                            disabled={update.isPending}
                            onClick={() => update.mutate({ state: "paused" })}
                        >
                            <PauseIcon />
                            {t("spaces.lifecycle.pause")}
                        </Button>
                    ) : (
                        <Button
                            variant="outline"
                            disabled={update.isPending}
                            onClick={() => update.mutate({ state: "active" })}
                        >
                            <PlayIcon />
                            {t("spaces.lifecycle.resume")}
                        </Button>
                    )}
                    {update.isPending && <Spinner />}
                </div>
                <FormError error={update.error} />
                <ConfirmDelete
                    label={t("spaces.settings.delete")}
                    question={t("spaces.settings.deleteQuestion", { name: space.name })}
                    pending={remove.isPending}
                    onConfirm={() =>
                        remove.mutate(space.id, { onSuccess: () => navigate(MANAGER_HOME) })
                    }
                />
                <p className="text-xs text-muted-foreground">{t("spaces.settings.deleteHint")}</p>
            </div>
        </Section>
    );
}

// A manager's own settings, all of what its gear opens in Cezar: its persona (name, instructions
// and face), the projects with their access, how much it does alone, notifications, merges, the
// workflows of its projects, the agent and the accounts it falls back on, its memory, and
// deactivating or deleting it. `#projects` and `#agent` open on their cards.
export function ManagerOwnSettingsPage() {
    const t = useTranslations("web");
    const { id = "" } = useParams();
    const { hash } = useLocation();
    const list = useSpaces();
    const known = list.data?.some((m) => m.id === id);
    const space = useSpace(known === false ? null : id);
    const loaded = space.isSuccess;
    useEffect(() => {
        if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView();
    }, [loaded, hash]);
    // An id of the Manager mode before workspaces is a goal's: its workspace's settings open.
    if (list.isSuccess && !known && !list.isFetching)
        return <ManagerNotFound id={id} to={managerSettingsPath} />;
    if (space.isPending)
        return (
            <Loading className="mx-auto max-w-4xl space-y-6">
                <PageHeaderSkeleton actions={1} />
                <CardSkeleton />
                <CardSkeleton />
            </Loading>
        );
    if (space.isError)
        return <ErrorState error={space.error} onRetry={() => void space.refetch()} />;
    const data = space.data;
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={
                    <span className="flex items-center gap-3">
                        <CharacterAvatar
                            id={data.character}
                            size="lg"
                            resting={data.state !== "active"}
                        />
                        <span className="wrap-anywhere">
                            {t("spaces.settings.title", { name: data.name })}
                        </span>
                    </span>
                }
                description={t("spaces.settings.description")}
                actions={
                    <Button asChild variant="outline">
                        <Link to={managerPath(id)}>
                            <MessageSquareIcon />
                            {t("spaces.settings.openChat")}
                        </Link>
                    </Button>
                }
            />
            {/* Each card keeps its own draft; another manager starts them over. */}
            <div key={data.id} className="space-y-6">
                <IdentitySection space={data} />
                <div id="projects" className="scroll-mt-4">
                    <ProjectsSection space={data} />
                </div>
                <AutonomySection space={data} />
                <NotifySection space={data} />
                <MergesSection space={data} />
                <WorkflowsSection space={data} />
                <div id="agent" className="scroll-mt-4">
                    <AgentSection space={data} />
                </div>
                <MemorySection space={data} />
                <LifecycleSection space={data} />
            </div>
        </div>
    );
}
