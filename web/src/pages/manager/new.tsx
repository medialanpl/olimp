import { PlusIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import {
    AgentFields,
    CadenceSelect,
    CharacterGallery,
    ProjectsPicker,
} from "@/components/manager/form";
import { FormError, PageHeader } from "@/components/page";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { type CharacterId, DEFAULT_CHARACTER } from "@/lib/characters";
import { type ManagerFields, useCreateManager, useManagers } from "@/lib/manager-queries";
import { managerPath, nameFromGoal } from "@/lib/managers";
import { MANAGER_CADENCE_DEFAULT, MANAGER_GOAL_MAX, NAME_MAX } from "../../../../src/limits.ts";

// The goals a manager is often given: each fills the field and names the manager after its role.
const PRESETS = ["repos", "prs", "tasks"] as const;

export function NewManagerPage() {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const managers = useManagers();
    const create = useCreateManager();
    const [character, setCharacter] = useState<CharacterId>(DEFAULT_CHARACTER);
    const [goal, setGoal] = useState("");
    const [name, setName] = useState("");
    // The name a preset gave, kept while the goal stays the preset's.
    const [preset, setPreset] = useState<(typeof PRESETS)[number] | null>(null);
    const [projects, setProjects] = useState<ManagerFields["projects"]>([]);
    const [cadence, setCadence] = useState(MANAGER_CADENCE_DEFAULT);
    const [agent, setAgent] = useState<Pick<ManagerFields, "agent" | "model" | "effort">>({
        agent: "claude",
        model: null,
        effort: null,
    });
    const suggested =
        (preset && goal === t(`managers.preset.${preset}.goal`)
            ? t(`managers.preset.${preset}.name`)
            : nameFromGoal(goal)) || t(`characters.${character}.name`);
    const first = managers.data?.length === 0;
    const submit = () =>
        create.mutate(
            {
                name: name.trim() || suggested,
                character,
                goal: goal.trim(),
                instructions: "",
                projects,
                cadence,
                ...agent,
            },
            { onSuccess: (created) => navigate(managerPath(created.id)) },
        );
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={t(first ? "managers.newPage.firstTitle" : "managers.newPage.title")}
                description={t("managers.newPage.description")}
            />
            <form
                className="space-y-6"
                onSubmit={(event) => {
                    event.preventDefault();
                    if (goal.trim()) submit();
                }}
            >
                <CharacterGallery
                    value={character}
                    onChange={(id) => setCharacter(id as CharacterId)}
                />
                <div className="space-y-2">
                    <Label htmlFor="manager-goal" className="text-base">
                        {t("managers.form.goal")}
                    </Label>
                    <Textarea
                        id="manager-goal"
                        value={goal}
                        maxLength={MANAGER_GOAL_MAX}
                        rows={5}
                        placeholder={t("managers.form.goalPlaceholder")}
                        onChange={(event) => setGoal(event.target.value)}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-muted-foreground">
                            {t("managers.newPage.presets")}
                        </span>
                        {PRESETS.map((key) => (
                            <Button
                                key={key}
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                    setGoal(t(`managers.preset.${key}.goal`));
                                    setPreset(key);
                                }}
                            >
                                <SparklesIcon />
                                {t(`managers.preset.${key}.label`)}
                            </Button>
                        ))}
                    </div>
                </div>
                <Card>
                    <CardHeader>
                        <CardTitle>{t("managers.newPage.options")}</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-6">
                        <div className="space-y-2">
                            <Label htmlFor="manager-name">{t("managers.form.name")}</Label>
                            <Input
                                id="manager-name"
                                value={name}
                                maxLength={NAME_MAX}
                                placeholder={suggested}
                                onChange={(event) => setName(event.target.value)}
                                className="sm:max-w-sm"
                            />
                        </div>
                        <ProjectsPicker value={projects} onChange={setProjects} />
                        <CadenceSelect value={cadence} onChange={setCadence} />
                        <AgentFields value={agent} onChange={setAgent} />
                    </CardContent>
                </Card>
                {!projects.length && (
                    <Alert variant="info">
                        <AlertDescription>{t("managers.newPage.noProjects")}</AlertDescription>
                    </Alert>
                )}
                <FormError error={create.error} />
                <Button type="submit" disabled={!goal.trim() || create.isPending}>
                    {create.isPending ? <Spinner /> : <PlusIcon />}
                    {t("managers.newPage.create")}
                </Button>
            </form>
        </div>
    );
}
