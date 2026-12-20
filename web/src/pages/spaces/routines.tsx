import { ArrowLeftIcon, PlayIcon, RepeatIcon, TargetIcon } from "lucide-react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, FormError, Loading, PageHeader } from "@/components/page";
import { PageHeaderSkeleton } from "@/components/skeletons";
import { GoalStateBadge } from "@/components/spaces/labels";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useFormat } from "@/lib/format";
import { useRoutineActions, useRoutines, useSpace } from "@/lib/space-queries";
import {
    activeGoals,
    goalPath,
    groupRoutines,
    jobPath,
    type RoutineGroup,
    routineState,
    routinesWeek,
    spacePath,
} from "@/lib/spaces";
import type { GoalView, RoutineView, SpaceDetail } from "@/lib/types";
import { useDescribe } from "@/pages/automation";

// A workspace's routines, as in Cezar: the automations of its projects as one list by the goals
// they serve, each with how its latest run went, what the week cost, Run now and the goal it
// serves (a routine under none can be added to one).

const NONE = "none";

function RoutineRow({
    space,
    routine,
    goals,
}: {
    space: SpaceDetail;
    routine: RoutineView;
    goals: GoalView[];
}) {
    const t = useTranslations("web");
    const format = useFormat();
    const describe = useDescribe();
    const actions = useRoutineActions(space.id);
    const state = routineState(routine);
    const goal = goals.find((g) => g.id === routine.goal) ?? null;
    // Turning one on while its goal rests would undo the pause: the goal's resume does that.
    const resting = !!goal && goal.state !== "open";
    const running = actions.run.isPending && actions.run.variables === routine.id;
    const filing = actions.file.isPending && actions.file.variables?.id === routine.id;
    const open = activeGoals(goals).filter((g) => g.state === "open");
    const error =
        (actions.run.variables === routine.id && actions.run.error) ||
        (actions.toggle.variables?.id === routine.id && actions.toggle.error) ||
        (actions.file.variables?.id === routine.id && actions.file.error) ||
        null;
    return (
        <li className="space-y-2 py-3">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <Switch
                    checked={routine.enabled}
                    disabled={resting || actions.toggle.isPending}
                    aria-label={t("spaces.routines.toggle", { name: routine.name })}
                    onCheckedChange={(enabled) =>
                        actions.toggle.mutate({ id: routine.id, enabled })
                    }
                    className="mt-0.5"
                />
                <div className="grid min-w-0 flex-1 basis-52 gap-0.5">
                    <Link
                        to={
                            routine.repo
                                ? `/project/${routine.repo}/automations/${routine.id}`
                                : `/tasks`
                        }
                        className="font-medium wrap-anywhere hover:underline"
                    >
                        {routine.name}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                        {describe.schedule(routine.cron)}
                        {routine.nextRunAt &&
                            ` · ${t("spaces.routines.next", { when: format.relative(routine.nextRunAt) })}`}
                        {routine.repo && (
                            <>
                                {" · "}
                                <span className="inline-block max-w-full font-mono break-all">
                                    {routine.repo}
                                </span>
                            </>
                        )}
                    </span>
                    {resting && (
                        <span className="text-xs text-muted-foreground">
                            {t("spaces.routines.resting")}
                        </span>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {routine.last ? (
                        <Link
                            to={jobPath(routine.last)}
                            className="flex items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                            title={routine.last.error ?? undefined}
                        >
                            <StatusBadge status={routine.last.status} />
                            {format.relative(routine.last.createdAt)}
                        </Link>
                    ) : (
                        <Badge variant="secondary">{t(`spaces.routines.state.${state}`)}</Badge>
                    )}
                    <span
                        className="text-xs text-muted-foreground tabular-nums"
                        title={t("spaces.routines.weekCost")}
                    >
                        {t("spaces.routines.week", {
                            runs: routine.week.runs,
                            cost: format.cost(routine.week.costUsd),
                        })}
                    </span>
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:pl-11">
                <Button
                    size="xs"
                    variant="outline"
                    disabled={running}
                    onClick={() => actions.run.mutate(routine.id)}
                >
                    {running ? <Spinner /> : <PlayIcon />}
                    {t("spaces.routines.runNow")}
                </Button>
                <Select
                    value={routine.goal ?? NONE}
                    disabled={filing}
                    onValueChange={(to) =>
                        actions.file.mutate({
                            id: routine.id,
                            from: routine.goal,
                            to: to === NONE ? null : to,
                        })
                    }
                >
                    <SelectTrigger
                        size="sm"
                        aria-label={t("spaces.routines.goalOf", { name: routine.name })}
                        className="h-7 max-w-64 text-xs [&_[data-slot=select-value]>span]:truncate"
                    >
                        {filing ? <Spinner /> : <TargetIcon />}
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value={NONE}>
                            {routine.goal ? t("spaces.routines.noGoal") : t("spaces.routines.add")}
                        </SelectItem>
                        {goal && goal.state !== "open" && (
                            <SelectItem value={goal.id} disabled>
                                <span className="wrap-anywhere">{goal.title}</span>
                            </SelectItem>
                        )}
                        {open.map((g) => (
                            <SelectItem key={g.id} value={g.id}>
                                <span className="wrap-anywhere">{g.title}</span>
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            {routine.last?.status === "failed" && routine.last.error && (
                <p className="line-clamp-2 text-xs text-destructive wrap-anywhere sm:pl-11">
                    {routine.last.error}
                </p>
            )}
            <FormError error={error} />
        </li>
    );
}

function Group({ space, group }: { space: SpaceDetail; group: RoutineGroup }) {
    const t = useTranslations("web");
    return (
        <Card className="gap-0 py-0">
            <CardHeader className="flex flex-wrap items-center gap-2 border-b py-3">
                <CardTitle className="min-w-0 flex-1 text-base wrap-anywhere">
                    {group.goal ? (
                        <Link
                            to={goalPath(space.id, group.goal.id)}
                            title={group.goal.title}
                            className="line-clamp-2 hover:underline"
                        >
                            {group.goal.title}
                        </Link>
                    ) : (
                        t("spaces.routines.none")
                    )}
                </CardTitle>
                {group.goal && <GoalStateBadge state={group.goal.state} />}
            </CardHeader>
            <CardContent className="px-4">
                {!group.goal && (
                    <p className="pt-3 text-xs text-muted-foreground">
                        {t("spaces.routines.noneHint")}
                    </p>
                )}
                <ul className="divide-y">
                    {group.routines.map((routine) => (
                        <RoutineRow
                            key={routine.id}
                            space={space}
                            routine={routine}
                            goals={space.goals}
                        />
                    ))}
                </ul>
            </CardContent>
        </Card>
    );
}

function RoutinesSkeleton() {
    return (
        <Loading className="space-y-4">
            {[0, 1].map((n) => (
                <div key={n} className="rounded-xl border bg-card">
                    <div className="border-b px-4 py-3">
                        <Skeleton className="h-5 w-48" />
                    </div>
                    <div className="space-y-4 px-4 py-4">
                        {[0, 1].map((m) => (
                            <div key={m} className="flex items-start gap-3">
                                <Skeleton className="h-5 w-8 rounded-full" />
                                <div className="flex-1 space-y-1.5">
                                    <Skeleton className="h-4 w-40" />
                                    <Skeleton className="h-3 w-56" />
                                </div>
                                <Skeleton className="h-5 w-24" />
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </Loading>
    );
}

function Routines({ space }: { space: SpaceDetail }) {
    const t = useTranslations("web");
    const format = useFormat();
    const routines = useRoutines(space.id);
    const groups = routines.data ? groupRoutines(routines.data, space.goals) : [];
    const week = routinesWeek(routines.data ?? []);
    const failing = (routines.data ?? []).filter((r) => routineState(r) === "failed").length;
    const project = space.projects.find((p) => p.access === "write") ?? space.projects[0];
    return (
        <div className="mx-auto max-w-4xl">
            <PageHeader
                title={t("spaces.routines.title")}
                description={t("spaces.routines.description", { name: space.name })}
                actions={
                    <Button asChild variant="ghost">
                        <Link to={spacePath(space.id)}>
                            <ArrowLeftIcon />
                            {t("spaces.backTo", { name: space.name })}
                        </Link>
                    </Button>
                }
            />
            <div className="space-y-4">
                {routines.isError ? (
                    <ErrorState error={routines.error} onRetry={() => void routines.refetch()} />
                ) : routines.isPending ? (
                    <RoutinesSkeleton />
                ) : routines.data.length ? (
                    <>
                        <Alert variant={failing ? "warning" : "info"}>
                            <AlertDescription>
                                {t("spaces.routines.summary", {
                                    failing,
                                    runs: week.runs,
                                    failed: week.failed,
                                    cost: format.cost(week.costUsd),
                                })}
                            </AlertDescription>
                        </Alert>
                        {groups.map((group) => (
                            <Group key={group.goal?.id ?? "none"} space={space} group={group} />
                        ))}
                    </>
                ) : (
                    <EmptyState
                        icon={<RepeatIcon />}
                        title={t("spaces.routines.empty")}
                        description={t("spaces.routines.emptyHint")}
                    >
                        {project && (
                            <Button asChild variant="outline">
                                <Link to={`/project/${project.repo}/automations`}>
                                    {t("spaces.routines.newIn", { repo: project.repo })}
                                </Link>
                            </Button>
                        )}
                    </EmptyState>
                )}
            </div>
        </div>
    );
}

export function RoutinesPage() {
    const { id = "" } = useParams();
    const space = useSpace(id);
    if (space.isPending)
        return (
            <div className="mx-auto max-w-4xl">
                <PageHeaderSkeleton actions={1} />
                <RoutinesSkeleton />
            </div>
        );
    if (space.isError)
        return <ErrorState error={space.error} onRetry={() => void space.refetch()} />;
    return <Routines space={space.data} />;
}
