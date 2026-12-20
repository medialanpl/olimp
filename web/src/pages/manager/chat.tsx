import {
    ArrowLeftIcon,
    ListChecksIcon,
    PanelRightIcon,
    PauseIcon,
    PlayIcon,
    RefreshCwIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { ManagerGear } from "@/components/manager/gear";
import { ManagerNotFound } from "@/components/manager/not-found";
import { ErrorState, FormError } from "@/components/page";
import { SpaceChatSkeleton } from "@/components/skeletons";
import { Block, TasksList } from "@/components/spaces/aside";
import { SpaceGoals } from "@/components/spaces/cards";
import { ChatComposer, ChatView } from "@/components/spaces/chat";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
    Sheet,
    SheetBody,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import {
    rememberSpace,
    useChatActions,
    useSpace,
    useSpaceChat,
    useSpaces,
    useUpdateSpace,
} from "@/lib/space-queries";
import { isResting, lastCheck, MANAGER_LIST, managerSettingsPath, waitingOf } from "@/lib/spaces";
import type { SpaceDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

// The Watching panel is open or folded in this browser, as Cezar keeps it.
const WATCHING_KEY = "olimp.managerWatching";

function useWatchingOpen(): [boolean, (open: boolean) => void] {
    const [open, setOpen] = useState(() => {
        try {
            return localStorage.getItem(WATCHING_KEY) !== "0";
        } catch {
            return true;
        }
    });
    return [
        open,
        (next) => {
            setOpen(next);
            try {
                localStorage.setItem(WATCHING_KEY, next ? "1" : "0");
            } catch {}
        },
    ];
}

const RUNNING = new Set(["queued", "running"]);

// The header's sub line, as Cezar's watching line: the projects it watches and with what access.
function useWatchingLine(manager: SpaceDetail): string {
    const t = useTranslations("web");
    const names = manager.projects.map((p) => p.repo);
    const accesses = new Set(manager.projects.map((p) => p.access));
    const watching = !names.length
        ? t("manager.chat.watchingNothing")
        : names.length <= 3
          ? t("manager.chat.watching", { names: names.join(", ") })
          : t("manager.chat.watchingCount", { count: names.length });
    if (!names.length) return watching;
    const access = accesses.size === 1 ? [...accesses][0] : "mixed";
    return `${watching} · ${t(`manager.scope.access.${access}`)}`;
}

function Section({
    title,
    action,
    children,
}: {
    title: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <Block title={title} action={action}>
            <div className="rounded-lg border bg-card p-2.5">{children}</div>
        </Block>
    );
}

// What the gear hides, read-only, as Cezar's Watching column: the tasks it started or follows,
// the projects it watches and how the last look went.
function Watching({ manager }: { manager: SpaceDetail }) {
    const t = useTranslations("web");
    const format = useFormat();
    const result = lastCheck(manager);
    const tasks = [...manager.tasks].sort(
        (a, b) =>
            Number(RUNNING.has(b.status)) - Number(RUNNING.has(a.status)) ||
            b.updatedAt.localeCompare(a.updatedAt),
    );
    return (
        <div className="space-y-5">
            <Section title={t("manager.watching.tasks")}>
                <TasksList tasks={tasks} empty={t("manager.watching.noTasks")} />
            </Section>
            <Section
                title={t("manager.watching.title")}
                action={
                    <Button asChild variant="ghost" size="xs">
                        <Link to={`${managerSettingsPath(manager.id)}#projects`}>
                            {t("manager.watching.edit")}
                        </Link>
                    </Button>
                }
            >
                {manager.projects.length ? (
                    <ul className="space-y-1">
                        {manager.projects.map((project) => (
                            <li
                                key={project.repo}
                                className="flex items-baseline justify-between gap-3 text-xs"
                            >
                                <span className="min-w-0 font-mono break-all">{project.repo}</span>
                                <span className="shrink-0 text-muted-foreground">
                                    {t(`manager.scope.access.${project.access}`)}
                                </span>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-xs text-muted-foreground">
                        {t("manager.watching.noProjects")}
                    </p>
                )}
            </Section>
            <Section title={t("manager.watching.lastCheck")}>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">{t("manager.watching.ran")}</dt>
                    <dd className="text-right">
                        {manager.checkedAt
                            ? format.relative(manager.checkedAt)
                            : t("manager.watching.never")}
                    </dd>
                    <dt className="text-muted-foreground">{t("manager.watching.result")}</dt>
                    <dd className={cn("text-right", result === "failed" && "text-destructive")}>
                        {t(`spaces.check.${result}`, { count: manager.failures })}
                    </dd>
                </dl>
            </Section>
        </div>
    );
}

function ManagerChat({ manager }: { manager: SpaceDetail }) {
    const t = useTranslations("web");
    const chat = useSpaceChat(manager.id);
    const { check } = useChatActions(manager.id);
    const update = useUpdateSpace(manager.id);
    const [watchingOpen, setWatchingOpen] = useWatchingOpen();
    const [sheet, setSheet] = useState(false);
    const watchingId = useId();
    const line = useWatchingLine(manager);
    useEffect(() => rememberSpace(manager.id), [manager.id]);
    const resting = isResting(manager);
    const turnHere = manager.turn && manager.turn.goal === null ? manager.turn : null;
    const working = !!manager.turn;
    const looking = manager.turn?.kind === "check" || check.isPending;
    const started = manager.tasks.filter((task) => RUNNING.has(task.status)).length;
    return (
        <SpaceGoals.Provider value={manager.goals}>
            <div className="flex min-h-0 min-w-0 flex-1">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <header className="flex shrink-0 items-center gap-3 border-b bg-card px-3 py-2.5 max-md:gap-1.5 max-md:px-1.5 max-md:py-1 md:px-5">
                        <Button
                            asChild
                            variant="ghost"
                            size="icon"
                            className="size-11 shrink-0 md:hidden"
                        >
                            <Link to={MANAGER_LIST} replace aria-label={t("manager.allManagers")}>
                                <ArrowLeftIcon />
                            </Link>
                        </Button>
                        <CharacterAvatar
                            id={manager.character}
                            resting={resting}
                            className="size-10 md:size-11"
                        />
                        <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-1.5">
                                <h1 className="font-semibold wrap-anywhere md:text-base">
                                    {manager.name}
                                </h1>
                                {working && (
                                    <span
                                        role="status"
                                        aria-label={t("manager.chat.working")}
                                        title={t(`spaces.turn.${manager.turn?.kind ?? "chat"}`)}
                                        className="flex shrink-0 text-info"
                                    >
                                        <Spinner />
                                    </span>
                                )}
                            </div>
                            <p className="truncate text-xs text-muted-foreground max-md:hidden">
                                {resting ? t("manager.chat.inactiveLine") : line}
                            </p>
                            {resting && (
                                <p className="text-xs text-muted-foreground md:hidden">
                                    {t("manager.row.inactive")}
                                </p>
                            )}
                        </div>
                        <Button
                            variant="outline"
                            size="sm"
                            className="max-md:hidden"
                            disabled={resting || looking}
                            title={resting ? t("manager.chat.reactivateToCheck") : undefined}
                            onClick={() => check.mutate()}
                        >
                            {looking ? <Spinner /> : <RefreshCwIcon />}
                            {t("spaces.chat.checkNow")}
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            className="max-lg:hidden"
                            aria-label={t("manager.watching.toggle")}
                            aria-expanded={watchingOpen}
                            aria-controls={watchingId}
                            onClick={() => setWatchingOpen(!watchingOpen)}
                        >
                            <PanelRightIcon />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="relative shrink-0 max-md:size-11 lg:hidden"
                            aria-label={t("manager.watching.sheet", { count: started })}
                            aria-haspopup="dialog"
                            aria-expanded={sheet}
                            onClick={() => setSheet(true)}
                        >
                            <ListChecksIcon />
                            {started > 0 && (
                                <span
                                    aria-hidden
                                    className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full bg-primary text-[0.65rem] font-semibold text-primary-foreground tabular-nums"
                                >
                                    {started}
                                </span>
                            )}
                        </Button>
                        <ManagerGear manager={manager} />
                    </header>
                    <FormError error={check.error} />
                    {resting && (
                        <Alert
                            variant="info"
                            role="status"
                            className="shrink-0 items-center rounded-none border-x-0 border-t-0 px-3 py-2 md:px-5"
                        >
                            <PauseIcon />
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 md:flex-nowrap">
                                <span className="font-semibold">{t("manager.row.inactive")}</span>
                                <span className="min-w-0 basis-full text-muted-foreground max-md:order-last md:basis-auto">
                                    {t("manager.chat.inactiveBanner")}
                                </span>
                                <Button
                                    size="sm"
                                    className="ml-auto shrink-0 pointer-coarse:min-h-11"
                                    disabled={update.isPending}
                                    onClick={() => update.mutate({ state: "active" })}
                                >
                                    {update.isPending ? <Spinner /> : <PlayIcon />}
                                    {t("manager.activity.reactivate")}
                                </Button>
                            </div>
                        </Alert>
                    )}
                    <ChatView
                        space={manager.id}
                        goal={null}
                        chat={chat}
                        tasks={manager.tasks}
                        turn={turnHere}
                        waitingTotal={waitingOf(manager)}
                        avatar={<CharacterAvatar id={manager.character} />}
                        name={manager.name}
                        empty={{
                            title: t("manager.chat.emptyTitle", { name: manager.name }),
                            description: t("manager.chat.empty", { name: manager.name }),
                        }}
                        composer={
                            <ChatComposer
                                space={manager}
                                goal={null}
                                turnHere={!!turnHere}
                                placeholder={t("manager.chat.placeholder", { name: manager.name })}
                            />
                        }
                    />
                </div>
                {watchingOpen && (
                    <aside
                        id={watchingId}
                        aria-label={t("manager.watching.title")}
                        className="w-72 shrink-0 overflow-y-auto overscroll-contain border-l bg-muted/30 p-3.5 max-lg:hidden"
                    >
                        <Watching manager={manager} />
                    </aside>
                )}
                <Sheet open={sheet} onOpenChange={setSheet}>
                    <SheetContent className="lg:hidden">
                        <SheetHeader>
                            <SheetTitle>{manager.name}</SheetTitle>
                            <SheetDescription>{t("manager.watching.title")}</SheetDescription>
                        </SheetHeader>
                        <SheetBody>
                            <Watching manager={manager} />
                        </SheetBody>
                    </SheetContent>
                </Sheet>
            </div>
        </SpaceGoals.Provider>
    );
}

// `/manager/:id`: a manager's chat, as Cezar's Classic: its header with Check now, the Watching
// panel and the gear, what needs the person, the chat and the composer.
export function ManagerChatPage() {
    const { id = "" } = useParams();
    const list = useSpaces();
    const known = list.data?.some((m) => m.id === id);
    const manager = useSpace(known === false ? null : id);
    // A manager made a moment ago may not be in the list yet: it is gone only once the list is
    // read again without it.
    if (list.isSuccess && !known) {
        if (list.isFetching) return <SpaceChatSkeleton />;
        return <ManagerNotFound id={id} />;
    }
    if (manager.isPending) return <SpaceChatSkeleton />;
    if (manager.isError)
        return (
            <div className="p-4 md:p-6">
                <ErrorState error={manager.error} onRetry={() => void manager.refetch()} />
            </div>
        );
    return <ManagerChat key={manager.data.id} manager={manager.data} />;
}
