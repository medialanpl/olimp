import { CheckIcon, MessageSquareIcon, SaveIcon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { ErrorState, FormActions, Loading, PageHeader } from "@/components/page";
import { CardSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { AgentFields, CadenceSelect, ProjectsPicker } from "@/components/spaces/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { type SpaceFields, useDeleteSpace, useSpace, useUpdateSpace } from "@/lib/space-queries";
import { SPACES_HOME, spacePath } from "@/lib/spaces";
import type { SpaceDetail } from "@/lib/types";
import { ConfirmDelete } from "@/pages/project/shared";
import { MANAGER_INSTRUCTIONS_MAX, NAME_MAX } from "../../../../src/limits.ts";

const fieldsOf = (s: SpaceDetail): SpaceFields => ({
    name: s.name,
    instructions: s.instructions,
    projects: s.projects,
    cadence: s.cadence,
    agent: s.agent,
    model: s.model,
    effort: s.effort,
});

// Only what the person changed goes to the API, so a project deleted since still lets the rest
// be saved.
function changedFields(draft: SpaceFields, saved: SpaceFields): Partial<SpaceFields> {
    return Object.fromEntries(
        Object.entries(draft).filter(
            ([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(saved[key as keyof SpaceFields]),
        ),
    );
}

function SettingsForm({ space }: { space: SpaceDetail }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateSpace(space.id);
    const remove = useDeleteSpace();
    const [draft, setDraft] = useState(() => fieldsOf(space));
    const set = (patch: Partial<SpaceFields>) => {
        update.reset();
        setDraft((current) => ({ ...current, ...patch }));
    };
    const saved = fieldsOf(space);
    const patch = changedFields(draft, saved);
    const changed = Object.keys(patch).length > 0;
    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <CardTitle>{t("spaces.settings.general")}</CardTitle>
                    <CardDescription>{t("spaces.settings.generalHint")}</CardDescription>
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
                        <div className="space-y-2">
                            <Label htmlFor="space-name">{t("spaces.form.name")}</Label>
                            <Input
                                id="space-name"
                                value={draft.name}
                                maxLength={NAME_MAX}
                                onChange={(event) => set({ name: event.target.value })}
                                className="sm:max-w-sm"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="space-instructions">
                                {t("spaces.form.instructions")}
                            </Label>
                            <Textarea
                                id="space-instructions"
                                value={draft.instructions}
                                maxLength={MANAGER_INSTRUCTIONS_MAX}
                                rows={6}
                                placeholder={t("spaces.form.instructionsPlaceholder")}
                                onChange={(event) => set({ instructions: event.target.value })}
                            />
                            <p className="text-xs text-muted-foreground">
                                {t("spaces.form.instructionsHint")}
                            </p>
                        </div>
                        <ProjectsPicker
                            value={draft.projects}
                            onChange={(projects) => set({ projects })}
                        />
                        <AgentFields value={draft} onChange={(agent) => set(agent)} />
                        <CadenceSelect
                            value={draft.cadence}
                            onChange={(cadence) => set({ cadence })}
                        />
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
                                    {t("spaces.settings.saved")}
                                </span>
                            )}
                        </FormActions>
                    </form>
                </CardContent>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle>{t("spaces.settings.delete")}</CardTitle>
                    <CardDescription>{t("spaces.settings.deleteHint")}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                    <ConfirmDelete
                        label={t("spaces.settings.delete")}
                        question={t("spaces.settings.deleteQuestion", { name: space.name })}
                        pending={remove.isPending}
                        onConfirm={() =>
                            remove.mutate(space.id, { onSuccess: () => navigate(SPACES_HOME) })
                        }
                    />
                </CardContent>
            </Card>
        </div>
    );
}

// A workspace's settings: its name and instructions, the projects with their access, the agent,
// model and level, and how often it looks.
export function SpaceSettingsPage() {
    const t = useTranslations("web");
    const { id = "" } = useParams();
    const space = useSpace(id);
    if (space.isPending)
        return (
            <Loading className="mx-auto max-w-4xl space-y-6">
                <PageHeaderSkeleton actions={1} />
                <CardSkeleton />
            </Loading>
        );
    if (space.isError)
        return <ErrorState error={space.error} onRetry={() => void space.refetch()} />;
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={t("spaces.settings.title", { name: space.data.name })}
                description={t("spaces.settings.description")}
                actions={
                    <Button asChild variant="outline">
                        <Link to={spacePath(id)}>
                            <MessageSquareIcon />
                            {t("spaces.settings.openChat")}
                        </Link>
                    </Button>
                }
            />
            <SettingsForm key={space.data.id} space={space.data} />
        </div>
    );
}
