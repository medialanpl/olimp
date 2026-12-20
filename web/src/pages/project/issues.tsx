import { CircleDotIcon, SaveIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { FormActions } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRepoWrite } from "@/lib/queries";
import type { Repo } from "@/lib/types";
import { Section } from "@/pages/project/shared";

// The issue tracker, a page of its own as in Cezar: GitHub issues with a label become tasks.
function IssueLabel({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    const [label, setLabel] = useState(repo.issueLabel ?? "olimp");
    const write = useRepoWrite(repo.id);
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (label.trim())
            write.mutate({ method: "PUT", path: "issues", body: { label: label.trim() } });
    };
    return (
        <Section
            title={t("repo.issuesTitle")}
            description={t("repo.issuesHint")}
            action={
                <Badge variant={repo.issueLabel ? "constructive" : "secondary"}>
                    <CircleDotIcon />
                    {repo.issueLabel ? t("repo.on") : t("repo.off")}
                </Badge>
            }
        >
            {repo.github ? (
                <form onSubmit={submit} className="space-y-3">
                    <div className="space-y-2">
                        <Label htmlFor="issue-label">{t("repo.label")}</Label>
                        <Input
                            id="issue-label"
                            value={label}
                            maxLength={50}
                            className="sm:max-w-xs"
                            onChange={(e) => setLabel(e.target.value)}
                        />
                    </div>
                    <FormActions error={write.error}>
                        <Button type="submit" disabled={write.isPending || !label.trim()}>
                            <SaveIcon />
                            {repo.issueLabel ? t("common.save") : t("repo.enable")}
                        </Button>
                        {repo.issueLabel && (
                            <Button
                                type="button"
                                variant="outline"
                                disabled={write.isPending}
                                onClick={() => write.mutate({ method: "DELETE", path: "issues" })}
                            >
                                {t("repo.disable")}
                            </Button>
                        )}
                    </FormActions>
                </form>
            ) : (
                <p className="text-sm text-muted-foreground">{t("repo.issuesGithubOnly")}</p>
            )}
        </Section>
    );
}

export function Issues({ repo }: { repo: Repo }) {
    return <IssueLabel key={repo.issueLabel} repo={repo} />;
}
