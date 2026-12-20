import { CheckIcon, MessageSquareIcon, SaveIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { ErrorState, FormActions, FormError, Loading, PageHeader } from "@/components/page";
import { CardSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { MemoryEditor } from "@/components/spaces/aside";
import { StateActions } from "@/components/spaces/goal-state";
import { GoalStateBadge } from "@/components/spaces/labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMe } from "@/lib/auth";
import {
    type GoalFields,
    useDeleteGoal,
    useGoal,
    useGoalMemory,
    useSpace,
    useUpdateGoal,
} from "@/lib/space-queries";
import { goalPath, spacePath, spaceSettingsPath } from "@/lib/spaces";
import type { GoalDetail, SpaceDetail } from "@/lib/types";
import { ConfirmDelete, Section } from "@/pages/project/shared";
import { MANAGER_GOAL_MAX, TITLE_MAX } from "../../../../src/limits.ts";

type Identity = Pick<GoalFields, "title" | "purpose">;

const identityOf = (g: GoalDetail): Identity => ({ title: g.title, purpose: g.purpose });

// What the goal is: its title and purpose, saved with the card's button, and whether it is done
// once or keeps going, saved at once.
function GoalSection({ goal }: { goal: GoalDetail }) {
    const t = useTranslations("web");
    const update = useUpdateGoal(goal.space, goal.id);
    const kind = useUpdateGoal(goal.space, goal.id);
    const [draft, setDraft] = useState(() => identityOf(goal));
    const set = (patch: Partial<Identity>) => {
        update.reset();
        setDraft((current) => ({ ...current, ...patch }));
    };
    const saved = identityOf(goal);
    const patch = Object.fromEntries(
        Object.entries(draft).filter(([key, value]) => value !== saved[key as keyof Identity]),
    ) as Partial<Identity>;
    const changed = Object.keys(patch).length > 0;
    return (
        <Section
            title={t("spaces.goalSettings.general")}
            description={t("spaces.goalSettings.generalHint")}
        >
            <form
                className="space-y-6"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (draft.title.trim())
                        update.mutate({
                            ...patch,
                            ...(patch.title !== undefined && { title: draft.title.trim() }),
                        });
                }}
            >
                <div className="space-y-2">
                    <Label htmlFor="goal-title">{t("spaces.goalSettings.title")}</Label>
                    <Input
                        id="goal-title"
                        value={draft.title}
                        maxLength={TITLE_MAX}
                        onChange={(event) => set({ title: event.target.value })}
                    />
                </div>
                <div className="space-y-2">
                    <Label htmlFor="goal-purpose">{t("spaces.goalSettings.purpose")}</Label>
                    <Textarea
                        id="goal-purpose"
                        value={draft.purpose}
                        maxLength={MANAGER_GOAL_MAX}
                        rows={4}
                        placeholder={t("spaces.goalSettings.purposePlaceholder")}
                        onChange={(event) => set({ purpose: event.target.value })}
                    />
                </div>
                <div className="space-y-2">
                    <p className="text-sm font-medium" id="goal-kind">
                        {t("spaces.goalSettings.kind")}
                    </p>
                    <ToggleGroup
                        type="single"
                        variant="outline"
                        value={goal.kind}
                        disabled={kind.isPending}
                        onValueChange={(value) =>
                            value && kind.mutate({ kind: value as GoalFields["kind"] })
                        }
                        aria-labelledby="goal-kind"
                        className="flex-wrap"
                    >
                        {(["once", "ongoing"] as const).map((value) => (
                            <ToggleGroupItem key={value} value={value}>
                                {t(`spaces.goalKind.${value}`)}
                            </ToggleGroupItem>
                        ))}
                    </ToggleGroup>
                    <FormError error={kind.error} />
                </div>
                <FormActions error={update.error}>
                    <Button
                        type="submit"
                        disabled={!changed || !draft.title.trim() || update.isPending}
                    >
                        {update.isPending ? <Spinner /> : <SaveIcon />}
                        {t("common.save")}
                    </Button>
                    {update.isSuccess && !changed && (
                        <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                            <CheckIcon className="size-4" />
                            {t("spaces.settings.saved")}
                        </span>
                    )}
                </FormActions>
            </form>
        </Section>
    );
}

// The value of a goal's own setting in a select: "follow" for the workspace's.
const FOLLOW = "follow";

// A setting the goal may take over from its workspace, as Cezar's: "Follow <workspace> (<its
// choice>)" first, then the choices; it saves at once.
function OverrideSection<K extends "autonomy" | "merges" | "notify">({
    goal,
    space,
    field,
    values,
    disabled,
}: {
    goal: GoalDetail;
    space: SpaceDetail;
    field: K;
    values: readonly NonNullable<GoalFields[K]>[];
    disabled?: (value: NonNullable<GoalFields[K]>) => boolean;
}) {
    const t = useTranslations("web");
    const update = useUpdateGoal(goal.space, goal.id);
    const option = (value: string) =>
        t(`spaces.settings.${field}Options.${value}` as Parameters<typeof t>[0]);
    const current = goal[field];
    const name: "autonomy" | "merges" | "notify" = field;
    return (
        <Section
            title={t(`spaces.goalSettings.${name}`)}
            description={t(`spaces.goalSettings.${name}Hint`)}
        >
            <div className="space-y-2">
                <Select
                    value={current ?? FOLLOW}
                    disabled={update.isPending}
                    onValueChange={(value) =>
                        update.mutate({
                            [field]: value === FOLLOW ? null : value,
                        } as Partial<GoalFields>)
                    }
                >
                    <SelectTrigger
                        aria-label={t(`spaces.goalSettings.${name}`)}
                        className="w-full sm:w-96"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={FOLLOW}>
                            {t("spaces.goalSettings.follow", {
                                name: space.name,
                                choice: option(space[field]),
                            })}
                        </SelectItem>
                        {values.map((value) => (
                            <SelectItem
                                key={value}
                                value={value}
                                disabled={value !== current && disabled?.(value)}
                            >
                                {option(value)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <FormError error={update.error} />
            </div>
        </Section>
    );
}

// What the goal's agent keeps in mind, the goal's own entries.
function MemorySection({ goal }: { goal: GoalDetail }) {
    const t = useTranslations("web");
    const memory = useGoalMemory(goal.space, goal.id);
    return (
        <Section
            title={t("spaces.goalSettings.memory")}
            description={t("spaces.goalSettings.memoryHint")}
        >
            <MemoryEditor
                entries={goal.memory}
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
        </Section>
    );
}

// Its state, with pausing, finishing and reopening, and deleting it.
function StatusSection({ goal }: { goal: GoalDetail }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const remove = useDeleteGoal(goal.space);
    return (
        <Section
            title={t("spaces.goalSettings.status")}
            description={t("spaces.goalSettings.deleteHint")}
            action={<GoalStateBadge state={goal.state} />}
        >
            <div className="flex flex-wrap items-center gap-2">
                <StateActions goal={goal} space={goal.space} />
                <ConfirmDelete
                    label={t("spaces.goalSettings.delete")}
                    question={t("spaces.goalSettings.deleteQuestion", { title: goal.title })}
                    pending={remove.isPending}
                    onConfirm={() =>
                        remove.mutate(goal.id, {
                            onSuccess: () => navigate(spacePath(goal.space)),
                        })
                    }
                />
            </div>
        </Section>
    );
}

// A goal's settings, as Cezar's: the goal, how much it does alone, its merges and notifications
// (each the workspace's unless the goal says otherwise), its memory and its state, and the way
// to the workspace's settings.
export function GoalSettingsPage() {
    const t = useTranslations("web");
    const me = useMe();
    const { id = "", goal: goalId = "" } = useParams();
    const goal = useGoal(id, goalId);
    const space = useSpace(id);
    if (goal.isPending || space.isPending)
        return (
            <Loading className="mx-auto max-w-4xl space-y-6">
                <PageHeaderSkeleton actions={1} />
                <CardSkeleton />
                <CardSkeleton />
            </Loading>
        );
    if (goal.isError) return <ErrorState error={goal.error} onRetry={() => void goal.refetch()} />;
    if (space.isError)
        return <ErrorState error={space.error} onRetry={() => void space.refetch()} />;
    const admin = !me || me.role === "admin";
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={
                    <span className="line-clamp-2 wrap-anywhere" title={goal.data.title}>
                        {t("spaces.goalSettings.pageTitle", { title: goal.data.title })}
                    </span>
                }
                description={t("spaces.goalSettings.description")}
                actions={
                    <Button asChild variant="outline">
                        <Link to={goalPath(id, goalId)}>
                            <MessageSquareIcon />
                            {t("spaces.settings.openChat")}
                        </Link>
                    </Button>
                }
            />
            <div key={goal.data.id} className="space-y-6">
                <GoalSection goal={goal.data} />
                <OverrideSection
                    goal={goal.data}
                    space={space.data}
                    field="autonomy"
                    values={["ask", "routine", "all"]}
                />
                <OverrideSection
                    goal={goal.data}
                    space={space.data}
                    field="merges"
                    values={["off", "card", "auto"]}
                    disabled={(value) => value === "auto" && !admin}
                />
                <OverrideSection
                    goal={goal.data}
                    space={space.data}
                    field="notify"
                    values={["decisions", "everything", "off"]}
                />
                <MemorySection goal={goal.data} />
                <StatusSection goal={goal.data} />
                <Button asChild variant="outline">
                    <Link to={spaceSettingsPath(id)}>
                        <SettingsIcon />
                        {t("spaces.goalSettings.workspace", { name: space.data.name })}
                    </Link>
                </Button>
            </div>
        </div>
    );
}
