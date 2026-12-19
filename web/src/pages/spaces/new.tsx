import { MessageSquarePlusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { FormActions, PageHeader } from "@/components/page";
import { ProjectsPicker } from "@/components/spaces/form";
import { openSay } from "@/components/spaces/say";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useCreateSpace } from "@/lib/space-queries";
import { spacePath } from "@/lib/spaces";
import type { SpaceProject } from "@/lib/types";
import { NAME_MAX } from "../../../../src/limits.ts";

// A workspace's name when none was given: its projects.
const nameOf = (projects: SpaceProject[]) =>
    projects
        .map((p) => p.repo)
        .join(", ")
        .slice(0, NAME_MAX);

// A new workspace in one step: the projects it looks after, with their access, and a name. Its
// goals come from what the person says in it; the agent, model and cadence wait in its settings.
export function NewSpacePage() {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const create = useCreateSpace();
    const [name, setName] = useState("");
    const [projects, setProjects] = useState<SpaceProject[]>([]);
    const finalName = name.trim() || nameOf(projects);
    return (
        <div className="mx-auto max-w-3xl">
            <PageHeader
                title={t("spaces.newPage.title")}
                description={t("spaces.newPage.description")}
            />
            <div className="space-y-6">
                <Alert variant="info">
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                        <span>{t("spaces.newPage.sayHint")}</span>
                        <Button size="xs" variant="outline" onClick={() => openSay()}>
                            <MessageSquarePlusIcon />
                            {t("spaces.say.title")}
                        </Button>
                    </AlertDescription>
                </Alert>
                <Card>
                    <CardContent>
                        <form
                            className="space-y-6"
                            onSubmit={(event) => {
                                event.preventDefault();
                                if (finalName)
                                    create.mutate(
                                        { name: finalName, projects },
                                        { onSuccess: (space) => navigate(spacePath(space.id)) },
                                    );
                            }}
                        >
                            <ProjectsPicker value={projects} onChange={setProjects} />
                            <div className="space-y-2">
                                <Label htmlFor="new-space-name">{t("spaces.form.name")}</Label>
                                <Input
                                    id="new-space-name"
                                    value={name}
                                    maxLength={NAME_MAX}
                                    placeholder={
                                        nameOf(projects) || t("spaces.newPage.namePlaceholder")
                                    }
                                    onChange={(event) => setName(event.target.value)}
                                    className="sm:max-w-sm"
                                />
                            </div>
                            <FormActions error={create.error}>
                                <Button type="submit" disabled={!finalName || create.isPending}>
                                    {create.isPending ? <Spinner /> : <PlusIcon />}
                                    {t("spaces.newPage.create")}
                                </Button>
                            </FormActions>
                        </form>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
