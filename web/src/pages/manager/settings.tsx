import { CheckIcon, MessageSquareIcon, SaveIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import {
    AgentFields,
    CadenceSelect,
    CharacterGallery,
    ProjectsPicker,
} from "@/components/manager/form";
import { ErrorState, FormActions, Loading, PageHeader } from "@/components/page";
import { CardSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
    type ManagerFields,
    useDeleteManager,
    useManager,
    useUpdateManager,
} from "@/lib/manager-queries";
import { MANAGER_HOME, managerPath } from "@/lib/managers";
import type { ManagerDetail } from "@/lib/types";
import { ConfirmDelete } from "@/pages/project/shared";
import { MANAGER_GOAL_MAX, MANAGER_INSTRUCTIONS_MAX, NAME_MAX } from "../../../../src/limits.ts";

const fieldsOf = (m: ManagerDetail): ManagerFields => ({
    name: m.name,
    character: m.character,
    goal: m.goal,
    instructions: m.instructions,
    projects: m.projects,
    cadence: m.cadence,
    agent: m.agent,
    model: m.model,
    effort: m.effort,
});

// Only what the person changed goes to the API, so a project deleted since still lets the rest
// be saved.
function changedFields(draft: ManagerFields, saved: ManagerFields): Partial<ManagerFields> {
    return Object.fromEntries(
        Object.entries(draft).filter(
            ([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(saved[key as keyof ManagerFields]),
        ),
    );
}

function SettingsForm({ manager }: { manager: ManagerDetail }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateManager(manager.id);
    const remove = useDeleteManager();
    const [draft, setDraft] = useState(() => fieldsOf(manager));
    const set = (patch: Partial<ManagerFields>) => {
        update.reset();
        setDraft((current) => ({ ...current, ...patch }));
    };
    const saved = fieldsOf(manager);
    const patch = changedFields(draft, saved);
    const changed = Object.keys(patch).length > 0;
    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <CardTitle>{t("managers.settings.general")}</CardTitle>
                    <CardDescription>{t("managers.settings.generalHint")}</CardDescription>
                </CardHeader>
                <CardContent>
                    <form
                        className="space-y-6"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (draft.name.trim())
                                update.mutate(
                                    changedFields({ ...draft, name: draft.name.trim() }, saved),
                                );
                        }}
                    >
                        <CharacterGallery
                            value={draft.character}
                            onChange={(character) => set({ character })}
                        />
                        <div className="space-y-2">
                            <Label htmlFor="manager-name">{t("managers.form.name")}</Label>
                            <Input
                                id="manager-name"
                                value={draft.name}
                                maxLength={NAME_MAX}
                                onChange={(event) => set({ name: event.target.value })}
                                className="sm:max-w-sm"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="manager-goal">{t("managers.form.goal")}</Label>
                            <Textarea
                                id="manager-goal"
                                value={draft.goal}
                                maxLength={MANAGER_GOAL_MAX}
                                rows={4}
                                onChange={(event) => set({ goal: event.target.value })}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="manager-instructions">
                                {t("managers.form.instructions")}
                            </Label>
                            <Textarea
                                id="manager-instructions"
                                value={draft.instructions}
                                maxLength={MANAGER_INSTRUCTIONS_MAX}
                                rows={6}
                                placeholder={t("managers.form.instructionsPlaceholder")}
                                onChange={(event) => set({ instructions: event.target.value })}
                            />
                            <p className="text-xs text-muted-foreground">
                                {t("managers.form.instructionsHint")}
                            </p>
                        </div>
                        <ProjectsPicker
                            value={draft.projects}
                            onChange={(projects) => set({ projects })}
                        />
                        <CadenceSelect
                            value={draft.cadence}
                            onChange={(cadence) => set({ cadence })}
                        />
                        <AgentFields value={draft} onChange={(agent) => set(agent)} />
                        <FormActions error={update.error}>
                            <Button
                                type="submit"
                                disabled={!changed || !draft.name.trim() || update.isPending}
                            >
                                {update.isPending ? <Spinner /> : <SaveIcon />}
                                {t("common.save")}
                            </Button>
                            {update.isSuccess && !changed && (
                                <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                                    <CheckIcon className="size-4" />
                                    {t("managers.settings.saved")}
                                </span>
                            )}
                        </FormActions>
                    </form>
                </CardContent>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle>{t("managers.settings.delete")}</CardTitle>
                    <CardDescription>{t("managers.settings.deleteHint")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                    <ConfirmDelete
                        label={t("managers.settings.delete")}
                        question={t("managers.settings.deleteQuestion", { name: manager.name })}
                        pending={remove.isPending}
                        onConfirm={() =>
                            remove.mutate(manager.id, {
                                onSuccess: () => navigate(MANAGER_HOME),
                            })
                        }
                    />
                </CardContent>
            </Card>
        </div>
    );
}

// One manager's settings: its look, name, goal and instructions, projects, cadence and agent.
export function ManagerSettingsPage() {
    const t = useTranslations("web");
    const { id = "" } = useParams();
    const manager = useManager(id);
    if (manager.isPending)
        return (
            <Loading className="mx-auto max-w-4xl space-y-6">
                <PageHeaderSkeleton />
                <CardSkeleton />
            </Loading>
        );
    if (manager.isError)
        return <ErrorState error={manager.error} onRetry={() => void manager.refetch()} />;
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={t("managers.settings.title", { name: manager.data.name })}
                description={t("managers.settings.description")}
                actions={
                    <Button asChild variant="outline">
                        <Link to={managerPath(id)}>
                            <MessageSquareIcon />
                            {t("managers.settings.openChat")}
                        </Link>
                    </Button>
                }
            />
            <SettingsForm key={manager.data.id} manager={manager.data} />
        </div>
    );
}
