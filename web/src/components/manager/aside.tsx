import { PencilIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { STATUS_DOT } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/lib/format";
import { lastCheck, managerSettingsPath } from "@/lib/managers";
import type { ManagerDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

function Block({
    title,
    action,
    children,
}: {
    title: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {title}
                </h2>
                {action}
            </div>
            {children}
        </section>
    );
}

// Beside the chat: what the manager watches and with what access, how its last look went, and
// the tasks it started or follows.
export function ManagerAside({ manager }: { manager: ManagerDetail }) {
    const t = useTranslations("web");
    const format = useFormat();
    const result = lastCheck(manager);
    const due = manager.nextCheckAt && Date.parse(manager.nextCheckAt) > Date.now();
    return (
        <div className="space-y-6">
            <Block
                title={t("managers.aside.watching")}
                action={
                    <Button asChild variant="ghost" size="xs">
                        <Link to={managerSettingsPath(manager.id)}>
                            <PencilIcon />
                            {t("managers.aside.edit")}
                        </Link>
                    </Button>
                }
            >
                {manager.projects.length ? (
                    <ul className="space-y-1.5">
                        {manager.projects.map((project) => (
                            <li
                                key={project.repo}
                                className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
                            >
                                <Link
                                    to={`/project/${project.repo}/now`}
                                    className="min-w-0 font-mono text-sm break-all hover:underline"
                                >
                                    {project.repo}
                                </Link>
                                <Badge variant={project.access === "write" ? "info" : "secondary"}>
                                    {t(`managers.access.${project.access}`)}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">
                        {t("managers.aside.noProjects")}
                    </p>
                )}
            </Block>
            <Block title={t("managers.aside.lastCheck")}>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-muted-foreground">{t("managers.aside.when")}</dt>
                    <dd>
                        {manager.checkedAt
                            ? format.relative(manager.checkedAt)
                            : t("managers.aside.never")}
                    </dd>
                    <dt className="text-muted-foreground">{t("managers.aside.result")}</dt>
                    <dd className={cn(result === "failed" && "text-destructive")}>
                        {t(`managers.check.${result}`, { count: manager.failures })}
                    </dd>
                    <dt className="text-muted-foreground">{t("managers.aside.next")}</dt>
                    <dd>
                        {due && manager.nextCheckAt
                            ? format.relative(manager.nextCheckAt)
                            : t("managers.aside.soon")}
                    </dd>
                </dl>
            </Block>
            <Block title={t("managers.aside.tasks")}>
                {manager.tasks.length ? (
                    <ul className="space-y-1">
                        {manager.tasks.map((task) => (
                            <li key={task.task}>
                                <Link
                                    to={`/tasks/${task.task}`}
                                    className="flex items-start gap-2 rounded-md px-1.5 py-1 -mx-1.5 hover:bg-muted"
                                >
                                    <span
                                        role="img"
                                        aria-label={t(`status.${task.status}`)}
                                        className={cn(
                                            "mt-1.5 size-1.5 shrink-0 rounded-full",
                                            STATUS_DOT[task.status],
                                        )}
                                    />
                                    <span className="grid min-w-0 gap-0.5">
                                        <span className="text-sm wrap-anywhere">{task.title}</span>
                                        <span className="text-xs text-muted-foreground">
                                            {t(
                                                task.started
                                                    ? "managers.task.started"
                                                    : "managers.task.followed",
                                            )}{" "}
                                            · <span className="font-mono">{task.repo}</span>
                                        </span>
                                    </span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-muted-foreground">{t("managers.aside.noTasks")}</p>
                )}
            </Block>
        </div>
    );
}
