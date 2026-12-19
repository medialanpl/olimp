import { CheckIcon, MessageSquareIcon, SaveIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { ErrorState, FormActions, Loading, PageHeader } from "@/components/page";
import { CardSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { CharacterGallery } from "@/components/spaces/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { type GoalFields, useDeleteGoal, useGoal, useUpdateGoal } from "@/lib/space-queries";
import { goalPath, spacePath } from "@/lib/spaces";
import type { GoalDetail } from "@/lib/types";
import { ConfirmDelete } from "@/pages/project/shared";
import { MANAGER_GOAL_MAX, MANAGER_INSTRUCTIONS_MAX, TITLE_MAX } from "../../../../src/limits.ts";

const fieldsOf = (g: GoalDetail): GoalFields => ({
    title: g.title,
    purpose: g.purpose,
    instructions: g.instructions,
    character: g.character,
});

function SettingsForm({ goal }: { goal: GoalDetail }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateGoal(goal.space, goal.id);
    const remove = useDeleteGoal(goal.space);
    const [draft, setDraft] = useState(() => fieldsOf(goal));
    const set = (patch: Partial<GoalFields>) => {
        update.reset();
        setDraft((current) => ({ ...current, ...patch }));
    };
    const saved = fieldsOf(goal);
    const patch = Object.fromEntries(
        Object.entries(draft).filter(([key, value]) => value !== saved[key as keyof GoalFields]),
    ) as Partial<GoalFields>;
    const changed = Object.keys(patch).length > 0;
    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <CardTitle>{t("spaces.goalSettings.general")}</CardTitle>
                    <CardDescription>{t("spaces.goalSettings.generalHint")}</CardDescription>
                </CardHeader>
                <CardContent>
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
                            <Label htmlFor="goal-instructions">
                                {t("spaces.form.instructions")}
                            </Label>
                            <Textarea
                                id="goal-instructions"
                                value={draft.instructions}
                                maxLength={MANAGER_INSTRUCTIONS_MAX}
                                rows={5}
                                placeholder={t("spaces.goalSettings.instructionsPlaceholder")}
                                onChange={(event) => set({ instructions: event.target.value })}
                            />
                            <p className="text-xs text-muted-foreground">
                                {t("spaces.goalSettings.instructionsHint")}
                            </p>
                        </div>
                        <CharacterGallery
                            value={draft.character}
                            onChange={(character) => set({ character })}
                        />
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
                </CardContent>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle>{t("spaces.goalSettings.delete")}</CardTitle>
                    <CardDescription>{t("spaces.goalSettings.deleteHint")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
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
                </CardContent>
            </Card>
        </div>
    );
}

// A goal's settings: its title, what it should achieve, how to work on it and its look.
export function GoalSettingsPage() {
    const t = useTranslations("web");
    const { id = "", goal: goalId = "" } = useParams();
    const goal = useGoal(id, goalId);
    if (goal.isPending)
        return (
            <Loading className="mx-auto max-w-4xl space-y-6">
                <PageHeaderSkeleton actions={1} />
                <CardSkeleton />
            </Loading>
        );
    if (goal.isError) return <ErrorState error={goal.error} onRetry={() => void goal.refetch()} />;
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={t("spaces.goalSettings.pageTitle", { title: goal.data.title })}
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
            <SettingsForm key={goal.data.id} goal={goal.data} />
        </div>
    );
}
