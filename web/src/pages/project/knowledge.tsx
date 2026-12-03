import { useTranslations } from "use-intl";
import { FormError, Loading } from "@/components/page";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useRepos, useRepoWrite, useWorkflows } from "@/lib/queries";
import type { Repo } from "@/lib/types";
import { Section } from "@/pages/project/shared";
import { Toggle } from "@/pages/project/tasks";

// Off, agents know the project from its own files; on, they ask its memory and its areas'.
export function Knowledge({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    return (
        <>
            <Section title={t("repo.memoryTitle")} description={t("repo.memoryHint")}>
                <Toggle repo={repo} field="memory" label={t("repo.memoryTitle")} />
            </Section>
            {repo.settings.memory && (
                <>
                    <Areas repo={repo} />
                    <AgentWorkflows repo={repo} />
                </>
            )}
        </>
    );
}

function Areas({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    const repos = useRepos();
    const write = useRepoWrite(repo.id);
    const others = (repos.data ?? []).filter((r) => r.id !== repo.id);
    const chosen = repo.settings.areas;
    const toggle = (area: string, on: boolean) =>
        write.mutate({
            method: "PATCH",
            path: "settings",
            body: { areas: on ? [...chosen, area] : chosen.filter((a) => a !== area) },
        });
    return (
        <Section title={t("repo.areasTitle")} description={t("repo.areasHint")}>
            <div className="space-y-2">
                {repos.isPending ? (
                    <Loading>
                        <Skeleton className="h-5 w-64 max-w-full" />
                    </Loading>
                ) : others.length ? (
                    <ul className="grid gap-2 sm:grid-cols-2">
                        {others.map((other) => (
                            <li key={other.id}>
                                <Label className="font-normal">
                                    <Checkbox
                                        checked={chosen.includes(other.id)}
                                        disabled={write.isPending}
                                        onCheckedChange={(on) => toggle(other.id, on === true)}
                                    />
                                    {other.id}
                                </Label>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">{t("repo.areasNone")}</p>
                )}
                <FormError error={write.error} />
            </div>
        </Section>
    );
}

// The workflows its agent steps may queue runs of, e.g. one whose gate asks for an approval.
function AgentWorkflows({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    const workflows = useWorkflows();
    const write = useRepoWrite(repo.id);
    const own = (workflows.data ?? []).filter((w) => w.repo === repo.id);
    const chosen = repo.settings.agentWorkflows;
    const toggle = (id: string, on: boolean) =>
        write.mutate({
            method: "PATCH",
            path: "settings",
            body: { agentWorkflows: on ? [...chosen, id] : chosen.filter((w) => w !== id) },
        });
    return (
        <Section title={t("repo.agentWorkflowsTitle")} description={t("repo.agentWorkflowsHint")}>
            <div className="space-y-2">
                {workflows.isPending ? (
                    <Loading>
                        <Skeleton className="h-5 w-64 max-w-full" />
                    </Loading>
                ) : own.length ? (
                    <ul className="grid gap-2 sm:grid-cols-2">
                        {own.map((workflow) => (
                            <li key={workflow.id}>
                                <Label className="font-normal">
                                    <Checkbox
                                        checked={chosen.includes(workflow.id)}
                                        disabled={write.isPending}
                                        onCheckedChange={(on) => toggle(workflow.id, on === true)}
                                    />
                                    {workflow.name}
                                </Label>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">{t("repo.agentWorkflowsNone")}</p>
                )}
                <FormError error={write.error} />
            </div>
        </Section>
    );
}
