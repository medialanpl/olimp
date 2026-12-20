import { useQueries } from "@tanstack/react-query";
import { CheckIcon, ChevronRightIcon, FilterIcon, RepeatIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { ErrorState, Loading } from "@/components/page";
import { ApprovalCard, QuestionCard, SpaceGoals } from "@/components/spaces/cards";
import { STATUS_DOT, StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { useFormat } from "@/lib/format";
import { spaceKeys, useSpaces, useWaiting } from "@/lib/space-queries";
import { jobPath, managerPath, orderManagers, waitingHref } from "@/lib/spaces";
import type { SpaceDetail, SpaceView, WaitingView } from "@/lib/types";
import { cn } from "@/lib/utils";

// The filter's address: a manager's id, or none for all of them.
const FILTER = "manager";

type Where = WaitingView["items"][number]["space"];

function Section({
    title,
    count,
    children,
}: {
    title: string;
    count: number;
    children: ReactNode;
}) {
    return (
        <section className="flex flex-col gap-2">
            <h2 className="mb-1 flex items-center gap-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {title}
                <span className="rounded-full bg-muted px-1.5 font-mono text-[0.7rem] font-medium tracking-normal text-foreground tabular-nums normal-case">
                    {count}
                </span>
            </h2>
            {children}
        </section>
    );
}

const Quiet = ({ children }: { children: ReactNode }) => (
    <p className="px-1 py-2 text-sm text-muted-foreground">{children}</p>
);

// Which manager an item is from, a link to its chat.
function From({ space, to }: { space: Where; to: string }) {
    return (
        <Link
            to={to}
            className="flex w-fit max-w-full items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
            <CharacterAvatar id={space.character} className="size-4" />
            <span className="wrap-anywhere">{space.name}</span>
        </Link>
    );
}

// The filter by manager, as Cezar's: All managers, or one, each with what needs the person.
function Filter({
    managers,
    filter,
    count,
    onFilter,
}: {
    managers: SpaceView[];
    filter: SpaceView | undefined;
    count: (id: string | undefined) => number;
    onFilter: (id: string | undefined) => void;
}) {
    const t = useTranslations("web");
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-auto min-h-8 max-w-full py-1">
                    <FilterIcon />
                    <span className="text-left wrap-anywhere whitespace-normal">
                        {filter?.name ?? t("manager.now.all")}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                        {count(filter?.id)}
                    </span>
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem onSelect={() => onFilter(undefined)}>
                    <span className="flex-1">{t("manager.now.all")}</span>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                        {count(undefined)}
                    </span>
                    {filter ? <span className="size-4" /> : <CheckIcon />}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {managers.map((manager) => (
                    <DropdownMenuItem key={manager.id} onSelect={() => onFilter(manager.id)}>
                        <CharacterAvatar id={manager.character} className="size-5" />
                        <span className="min-w-0 flex-1 wrap-anywhere">{manager.name}</span>
                        <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            {count(manager.id)}
                        </span>
                        {filter?.id === manager.id ? <CheckIcon /> : <span className="size-4" />}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function NowSkeleton() {
    return (
        <Loading className="space-y-3">
            {[0, 1, 2].map((n) => (
                <div key={n} className="space-y-3 rounded-xl border bg-card p-4">
                    <Skeleton className="h-3 w-40" />
                    <Skeleton className="h-5 w-3/4" />
                    <div className="flex gap-2">
                        <Skeleton className="h-8 w-28" />
                        <Skeleton className="h-8 w-20" />
                    </div>
                </div>
            ))}
        </Loading>
    );
}

// `/manager/now`, as Cezar's Manager mode Now: what needs the person from every manager (cards
// and questions answered right here, routines that failed, chats with something unread), and the
// managers' tasks at work. A filter narrows it to one manager.
export function ManagerNowPage() {
    const t = useTranslations("web");
    const format = useFormat();
    const waiting = useWaiting();
    const managers = useSpaces();
    const [params, setParams] = useSearchParams();
    const ordered = orderManagers(managers.data ?? []);
    const filter = ordered.find((m) => m.id === params.get(FILTER));
    const details = useQueries({
        queries: ordered.map((m) => ({
            queryKey: spaceKeys.detail(m.id),
            queryFn: () => api<SpaceDetail>(`/api/spaces/${m.id}`),
        })),
    });
    const onFilter = (id: string | undefined) =>
        setParams(
            (current) => {
                const next = new URLSearchParams(current);
                if (id) next.set(FILTER, id);
                else next.delete(FILTER);
                return next;
            },
            { replace: true },
        );
    const view = waiting.data;
    const mine = <T extends { space: Where }>(list: T[], id = filter?.id) =>
        id ? list.filter((item) => item.space.id === id) : list;
    const count = (id: string | undefined) =>
        view ? mine(view.items, id).length + mine(view.failing, id).length : 0;
    const items = mine(view?.items ?? []);
    const failing = mine(view?.failing ?? []);
    // Only a manager's own chat: a goal's, which the panel does not show, could never be read.
    const unread = mine(view?.unread ?? []).filter((chat) => !chat.goal);
    const running = details
        .flatMap((query) => (query.data ? [query.data] : []))
        .filter((detail) => !filter || detail.id === filter.id)
        .flatMap((detail) =>
            detail.tasks
                .filter((task) => task.status === "queued" || task.status === "running")
                .map((task) => ({ task, manager: detail })),
        );
    const needs = items.length + failing.length;
    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-20 md:pb-0">
            <header className="flex flex-wrap items-center gap-3">
                <h1 className="text-xl font-semibold">{t("manager.now.title")}</h1>
                <span className="text-sm text-muted-foreground">{t("manager.list")}</span>
                <div className="ml-auto">
                    <Filter managers={ordered} filter={filter} count={count} onFilter={onFilter} />
                </div>
            </header>
            {filter && (
                <p className="text-sm text-muted-foreground">
                    {t("manager.now.filtered", { name: filter.name })}{" "}
                    <button
                        type="button"
                        className="font-medium text-foreground underline underline-offset-2"
                        onClick={() => onFilter(undefined)}
                    >
                        {t("manager.now.showAll")}
                    </button>
                </p>
            )}
            {waiting.isError ? (
                <ErrorState error={waiting.error} onRetry={() => void waiting.refetch()} />
            ) : !view ? (
                <NowSkeleton />
            ) : (
                <SpaceGoals.Provider value={view.goals}>
                    <Section title={t("manager.now.needsYou")} count={needs}>
                        {!needs && (
                            <Quiet>
                                {filter
                                    ? t("manager.now.calmOne", { name: filter.name })
                                    : t("manager.now.calm")}
                            </Quiet>
                        )}
                        {items.map((item) => {
                            const id = item.kind === "card" ? item.card.id : item.question.id;
                            return (
                                <div key={`${item.kind}:${id}`} className="space-y-1.5">
                                    <From
                                        space={item.space}
                                        to={waitingHref(
                                            item.space.id,
                                            item.goal?.id ?? null,
                                            `${item.kind}-${id}`,
                                        )}
                                    />
                                    {item.kind === "card" ? (
                                        <ApprovalCard card={item.card} />
                                    ) : (
                                        <QuestionCard question={item.question} anchor={false} />
                                    )}
                                </div>
                            );
                        })}
                        {failing.length > 0 && (
                            <ul className="divide-y rounded-xl border bg-card">
                                {failing.map((routine) => (
                                    <li
                                        key={routine.automation.id}
                                        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
                                    >
                                        <RepeatIcon
                                            className="size-4 shrink-0 text-destructive"
                                            aria-hidden
                                        />
                                        <span className="grid min-w-0 flex-1 basis-48 gap-0.5">
                                            <span className="font-medium wrap-anywhere">
                                                {t("manager.now.failing", {
                                                    name: routine.automation.name,
                                                })}
                                            </span>
                                            <span className="text-xs text-muted-foreground wrap-anywhere">
                                                {routine.space.name}
                                            </span>
                                        </span>
                                        <Link
                                            to={jobPath(routine.last)}
                                            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                                        >
                                            <StatusBadge status={routine.last.status} />
                                            {format.relative(routine.last.createdAt)}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </Section>
                    {unread.length > 0 && (
                        <Section title={t("manager.now.unread")} count={unread.length}>
                            <ul className="divide-y rounded-xl border bg-card">
                                {unread.map((chat) => (
                                    <li key={`${chat.space.id}:${chat.goal?.id ?? ""}`}>
                                        <Link
                                            to={managerPath(chat.space.id)}
                                            className="flex items-start gap-3 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                                        >
                                            <CharacterAvatar
                                                id={chat.space.character}
                                                className="size-6"
                                            />
                                            <span className="grid min-w-0 flex-1 gap-0.5">
                                                <span className="text-sm font-medium wrap-anywhere">
                                                    {chat.space.name}
                                                </span>
                                                <span className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
                                                    {chat.latest.role === "notice"
                                                        ? t("manager.row.notice")
                                                        : chat.latest.text}
                                                </span>
                                                <span className="text-xs text-muted-foreground">
                                                    {format.relative(chat.latest.createdAt)}
                                                </span>
                                            </span>
                                            <ChevronRightIcon
                                                className="mt-1 size-4 shrink-0 text-muted-foreground"
                                                aria-hidden
                                            />
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </Section>
                    )}
                    <Section
                        title={filter ? t("manager.now.runningOne") : t("manager.now.running")}
                        count={running.length}
                    >
                        {!running.length ? (
                            <Quiet>{t("manager.now.nothingRunning")}</Quiet>
                        ) : (
                            running.map(({ task, manager }) => (
                                <Link
                                    key={task.task}
                                    to={`/tasks/${task.task}`}
                                    className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-3 text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                                >
                                    <span
                                        role="img"
                                        aria-label={t(`status.${task.status}`)}
                                        className={cn(
                                            "size-2 shrink-0 animate-pulse rounded-full motion-reduce:animate-none",
                                            STATUS_DOT[task.status],
                                        )}
                                    />
                                    <span className="min-w-0 flex-1 font-medium wrap-anywhere">
                                        {task.title}
                                    </span>
                                    <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden">
                                        {manager.name}
                                    </span>
                                </Link>
                            ))
                        )}
                    </Section>
                </SpaceGoals.Provider>
            )}
            {managers.isError && (
                <ErrorState error={managers.error} onRetry={() => void managers.refetch()} />
            )}
        </div>
    );
}
