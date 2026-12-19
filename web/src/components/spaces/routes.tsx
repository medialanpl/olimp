import {
    ArrowRightLeftIcon,
    CircleHelpIcon,
    CornerDownRightIcon,
    FolderPlusIcon,
    ListChecksIcon,
    MessageSquareIcon,
    SendIcon,
    TargetIcon,
} from "lucide-react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { FormError } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { type MoveTo, useMoveRoute, useSpace } from "@/lib/space-queries";
import { goalPath, movable, questionAnchor, spacePath } from "@/lib/spaces";
import type { RouteView, SpaceRouteKind } from "@/lib/types";
import { cn } from "@/lib/utils";

const ICON: Record<SpaceRouteKind, typeof TargetIcon> = {
    answer: MessageSquareIcon,
    added: TargetIcon,
    task: ListChecksIcon,
    goal: FolderPlusIcon,
    passed: SendIcon,
    asked: CircleHelpIcon,
};

// Where a request's task may go: another open goal, under no goal, or a new goal named after it.
function MoveMenu({ space, route }: { space: string; route: RouteView }) {
    const t = useTranslations("web");
    const detail = useSpace(space);
    const move = useMoveRoute(space);
    const goals = (detail.data?.goals ?? []).filter(
        (g) => g.state === "open" && g.id !== route.goal,
    );
    const to = (target: MoveTo) => move.mutate({ route: route.id, to: target });
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="xs"
                        disabled={move.isPending}
                        className="text-muted-foreground"
                    >
                        {move.isPending ? <Spinner /> : <ArrowRightLeftIcon />}
                        {t("spaces.route.move")}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-w-72">
                    <DropdownMenuLabel>{t("spaces.route.moveTo")}</DropdownMenuLabel>
                    {goals.map((goal) => (
                        <DropdownMenuItem key={goal.id} onSelect={() => to({ goal: goal.id })}>
                            <TargetIcon />
                            <span className="wrap-anywhere">{goal.title}</span>
                        </DropdownMenuItem>
                    ))}
                    {goals.length > 0 && <DropdownMenuSeparator />}
                    {route.goal !== null && (
                        <DropdownMenuItem onSelect={() => to({ goal: null })}>
                            <ListChecksIcon />
                            {t("spaces.route.toQuick")}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => to({ newGoal: true })}>
                        <FolderPlusIcon />
                        {t("spaces.route.toNewGoal")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <FormError error={move.error} />
        </>
    );
}

// What a request became, in one line: the goal it went to (linked), the task it started, and
// Move while its task can still go elsewhere.
function RouteLine({
    space,
    route,
    several,
    onNavigate,
}: {
    space: string;
    route: RouteView;
    several: boolean;
    onNavigate?: () => void;
}) {
    const t = useTranslations("web");
    const detail = useSpace(space);
    const Icon = route.moved ? ArrowRightLeftIcon : ICON[route.kind];
    const what = route.moved
        ? route.kind === "task"
            ? "movedQuick"
            : route.kind === "goal"
              ? "movedNewGoal"
              : "moved"
        : route.kind;
    const goal =
        route.goal && route.kind !== "answer" ? (
            <Link
                to={goalPath(space, route.goal)}
                onClick={onNavigate}
                className="font-medium text-foreground wrap-anywhere hover:underline"
            >
                {route.goalTitle ?? route.goal}
            </Link>
        ) : null;
    return (
        <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {several && (
                <span className="flex w-full items-start gap-1.5">
                    <CornerDownRightIcon className="mt-px size-3.5 shrink-0" aria-hidden />
                    <span className="wrap-anywhere">{route.text}</span>
                </span>
            )}
            <span className="inline-flex flex-wrap items-center gap-1.5">
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span>{t(`spaces.route.${what}`)}</span>
                {goal}
                {route.goalState && route.goalState !== "open" && goal && (
                    <span>({t(`spaces.goalState.${route.goalState}`)})</span>
                )}
            </span>
            {route.kind === "asked" && route.question && (
                <Link
                    to={`${spacePath(space)}#${questionAnchor(route.question)}`}
                    onClick={onNavigate}
                    className="font-medium text-foreground hover:underline"
                >
                    {t("spaces.route.answerIt")}
                </Link>
            )}
            {route.task && route.kind !== "answer" && (
                <Link
                    to={`/tasks/${route.task}`}
                    onClick={onNavigate}
                    className="font-medium text-foreground hover:underline"
                >
                    {t("spaces.route.openTask")}
                </Link>
            )}
            {movable(route, detail.data?.tasks ?? []) && <MoveMenu space={space} route={route} />}
        </li>
    );
}

// What became of each request of one person's message in the workspace's chat.
export function RouteLines({
    space,
    routes,
    onNavigate,
    align = "end",
}: {
    space: string;
    routes: RouteView[];
    onNavigate?: () => void;
    align?: "start" | "end";
}) {
    if (!routes.length) return null;
    return (
        <ul
            className={cn(
                "flex flex-col gap-1.5 [&>li]:justify-start",
                align === "end" && "items-end text-right [&>li]:justify-end",
            )}
        >
            {routes.map((route) => (
                <RouteLine
                    key={route.id}
                    space={space}
                    route={route}
                    several={routes.length > 1}
                    onNavigate={onNavigate}
                />
            ))}
        </ul>
    );
}
