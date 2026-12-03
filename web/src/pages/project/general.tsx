import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { CopyButton } from "@/components/copy-button";
import { InitGit } from "@/components/init-git";
import { FormError } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, repoPath } from "@/lib/api";
import { useFormat } from "@/lib/format";
import { keys } from "@/lib/queries";
import type { Repo } from "@/lib/types";
import { Section, useIsAdmin } from "@/pages/project/shared";

function Row({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate">{children}</dd>
        </>
    );
}

// Where the project lives, its entry, and leaving OLIMP without touching the disk.
export function General({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    const format = useFormat();
    const admin = useIsAdmin();
    return (
        <>
            <Section title={t("repo.folderTitle")} description={t("repo.folderHint")}>
                <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1.5 pr-1.5 pl-3">
                    <code className="min-w-0 flex-1 truncate font-mono text-sm" title={repo.folder}>
                        {repo.folder}
                    </code>
                    <CopyButton value={repo.folder} label={t("repo.copyFolder")} />
                </div>
            </Section>
            <Section title={t("repo.projectTitle")} description={t("repo.projectHint")}>
                <dl className="grid grid-cols-[minmax(0,8rem)_1fr] gap-x-4 gap-y-2 text-sm">
                    <Row label={t("repo.name")}>
                        <span className="font-medium">{repo.id}</span>
                    </Row>
                    <Row label={t("repo.status")}>
                        <span className="flex flex-wrap items-center gap-2">
                            <Badge variant={repo.git ? "constructive" : "secondary"}>
                                {t(repo.git ? "repo.statusGit" : "repo.statusFolder")}
                            </Badge>
                            {!repo.git && admin && repo.path && <InitGit repo={repo} />}
                        </span>
                    </Row>
                    <Row label={t("repo.defaultBranch")}>
                        <span className="font-mono">{repo.defaultBranch || "–"}</span>
                    </Row>
                    <Row label="GitHub">
                        {repo.github ? (
                            <a
                                href={`https://github.com/${repo.github}`}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="font-mono hover:underline"
                            >
                                {repo.github}
                            </a>
                        ) : (
                            <span className="text-muted-foreground">{t("repo.noGithub")}</span>
                        )}
                    </Row>
                    <Row label={t("repo.added")}>
                        {format.dateTime(repo.addedAt)}
                        <span className="text-muted-foreground">
                            {" · "}
                            {t(repo.path ? "repo.ownFolder" : "repo.clone")}
                        </span>
                    </Row>
                </dl>
            </Section>
            {admin && <RemoveProject repo={repo} />}
        </>
    );
}

function RemoveProject({ repo }: { repo: Repo }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const client = useQueryClient();
    const [confirming, setConfirming] = useState(false);
    const remove = useMutation({
        mutationFn: () => api<Repo>(`/api/repos/${repoPath(repo.id)}`, { method: "DELETE" }),
        onSuccess: () => {
            void client.invalidateQueries({ queryKey: keys.repos });
            navigate("/");
        },
    });
    return (
        <Section
            title={t("repo.removeTitle")}
            description={t("repo.removeHint")}
            className="border-destructive/30"
        >
            <div className="space-y-3">
                {confirming ? (
                    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-destructive/5 p-3 text-sm">
                        <div className="min-w-0 flex-1 space-y-1">
                            <p>{t("repo.confirmRemove", { repo: repo.id })}</p>
                            <code className="block break-all font-mono text-xs text-muted-foreground">
                                {repo.folder}
                            </code>
                        </div>
                        <Button
                            variant="destructive"
                            size="sm"
                            className="max-w-full"
                            disabled={remove.isPending}
                            onClick={() => remove.mutate()}
                        >
                            <Trash2Icon />
                            <span className="truncate">{t("repo.remove", { repo: repo.id })}</span>
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                            {t("common.cancel")}
                        </Button>
                    </div>
                ) : (
                    <Button variant="destructive" onClick={() => setConfirming(true)}>
                        <Trash2Icon />
                        {t("repo.remove", { repo: repo.id })}
                    </Button>
                )}
                <FormError error={remove.error} />
            </div>
        </Section>
    );
}
