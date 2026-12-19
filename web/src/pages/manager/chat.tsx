import {
    ArrowDownIcon,
    ArrowLeftIcon,
    MessageSquareIcon,
    PanelRightIcon,
    RefreshCwIcon,
    SettingsIcon,
    SquareIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { ManagerAside } from "@/components/manager/aside";
import {
    ApprovalCard,
    NoticeLine,
    QuestionCard,
    TaskCard,
    ToolRuns,
} from "@/components/manager/cards";
import { useCadenceLabel } from "@/components/manager/labels";
import { Markdown } from "@/components/markdown";
import { ModelChip } from "@/components/model-chip";
import { ErrorState, FormError, Loading } from "@/components/page";
import { PromptBox } from "@/components/prompt-box";
import { ManagerChatSkeleton, ManagerMessagesSkeleton } from "@/components/skeletons";
import { UserTurn } from "@/components/task-chat";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
    markSeen,
    rememberManager,
    useManager,
    useManagerActions,
    useManagerChat,
    useUpdateManager,
} from "@/lib/manager-queries";
import {
    type ChatEntry,
    chatEntries,
    MANAGER_AGENTS,
    MANAGER_HOME,
    managerSettingsPath,
    waitingIn,
} from "@/lib/managers";
import type { ManagerDetail, ManagerMessage } from "@/lib/types";

// How close to the end the reader is still "at the end", so new messages keep it there.
const END_SLACK_PX = 96;

// The element an anchor names gets the reader's eyes and the focus.
function reveal(anchor: string) {
    const target = document.getElementById(anchor);
    if (!target) return false;
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    target.focus({ preventScroll: true });
    return true;
}

function Header({ manager, onDetails }: { manager: ManagerDetail; onDetails: () => void }) {
    const t = useTranslations("web");
    const format = useFormat();
    const cadence = useCadenceLabel();
    const { check } = useManagerActions(manager.id);
    const looking = manager.turn?.kind === "check" || check.isPending;
    const next =
        manager.nextCheckAt && Date.parse(manager.nextCheckAt) > Date.now()
            ? t("managers.chat.next", { when: format.relative(manager.nextCheckAt) })
            : t("managers.chat.nextSoon");
    return (
        <header className="shrink-0 border-b px-4 py-3 md:px-6">
            <div className="flex items-center gap-3">
                <Button
                    asChild
                    variant="ghost"
                    size="icon-sm"
                    className="-ml-2 lg:hidden"
                    aria-label={t("managers.chat.back")}
                >
                    <Link to={MANAGER_HOME}>
                        <ArrowLeftIcon />
                    </Link>
                </Button>
                <CharacterAvatar id={manager.character} size="lg" />
                <div className="min-w-0 flex-1">
                    <h1 className="text-lg font-semibold wrap-anywhere">{manager.name}</h1>
                    <p className="hidden flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:flex">
                        {manager.projects.length ? (
                            <span className="flex flex-wrap items-center gap-1">
                                {t("managers.chat.watching")}
                                {manager.projects.map((project) => (
                                    <Badge
                                        key={project.repo}
                                        variant="outline"
                                        title={t(`managers.access.${project.access}`)}
                                        className="font-mono"
                                    >
                                        {project.repo}
                                        <span className="font-sans text-muted-foreground">
                                            {t(`managers.accessShort.${project.access}`)}
                                        </span>
                                    </Badge>
                                ))}
                            </span>
                        ) : (
                            <span>{t("managers.aside.noProjects")}</span>
                        )}
                        <span aria-hidden>·</span>
                        <span>{cadence(manager.cadence)}</span>
                        <span aria-hidden>·</span>
                        <span>{next}</span>
                    </p>
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={looking}
                    onClick={() => check.mutate()}
                >
                    {looking ? <Spinner /> : <RefreshCwIcon />}
                    <span className="hidden sm:inline">{t("managers.chat.checkNow")}</span>
                    <span className="sr-only sm:hidden">{t("managers.chat.checkNow")}</span>
                </Button>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    className="lg:hidden"
                    aria-label={t("managers.chat.details")}
                    onClick={onDetails}
                >
                    <PanelRightIcon />
                </Button>
                <Button
                    asChild
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("managers.chat.settings")}
                    title={t("managers.chat.settings")}
                >
                    <Link to={managerSettingsPath(manager.id)}>
                        <SettingsIcon />
                    </Link>
                </Button>
            </div>
            <FormError error={check.error} />
        </header>
    );
}

function ManagerAnswer({ message, manager }: { message: ManagerMessage; manager: ManagerDetail }) {
    const format = useFormat();
    return (
        <div className="flex gap-3">
            <CharacterAvatar id={manager.character} className="mt-0.5" />
            <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{manager.name}</span> ·{" "}
                    {format.dateTime(message.createdAt)}
                </p>
                <ToolRuns tools={message.tools} />
                <Markdown>{message.text}</Markdown>
            </div>
        </div>
    );
}

function Entry({ entry, manager }: { entry: ChatEntry; manager: ManagerDetail }) {
    const t = useTranslations("web");
    if (entry.kind === "card") return <ApprovalCard card={entry.card} />;
    if (entry.kind === "question") return <QuestionCard question={entry.question} />;
    if (entry.kind === "task") return <TaskCard task={entry.task} />;
    const { message } = entry;
    if (message.role === "manager") return <ManagerAnswer message={message} manager={manager} />;
    if (message.role === "notice") return <NoticeLine message={message} />;
    return (
        <UserTurn text={message.text} author={message.author} createdAt={message.createdAt}>
            {message.status === "queued" && (
                <Badge variant="secondary">{t("managers.chat.queued")}</Badge>
            )}
        </UserTurn>
    );
}

function Composer({ manager }: { manager: ManagerDetail }) {
    const t = useTranslations("web");
    const [body, setBody] = useState("");
    const { send, stop } = useManagerActions(manager.id);
    const update = useUpdateManager(manager.id);
    const working = !!manager.turn;
    return (
        <div className="mx-auto w-full max-w-3xl shrink-0 space-y-2 px-4 pt-2 pb-4 md:px-6">
            <PromptBox
                value={body}
                onChange={setBody}
                onSubmit={(text) =>
                    send.mutate(text.trim(), {
                        onSuccess: () => setBody(""),
                    })
                }
                label={t("managers.chat.message")}
                placeholder={
                    working
                        ? t("managers.chat.busy")
                        : t("managers.chat.placeholder", { name: manager.name })
                }
                pending={send.isPending}
                canSend={!!body.trim()}
                toolbar={
                    <>
                        <ModelChip
                            value={{
                                agent: manager.agent,
                                model: manager.model,
                                effort: manager.effort,
                            }}
                            onChange={(choice) =>
                                update.mutate({
                                    agent: choice.agent,
                                    model: choice.model,
                                    effort: choice.effort,
                                })
                            }
                            agents={[...MANAGER_AGENTS]}
                            disabled={update.isPending}
                        />
                        {working && (
                            <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={stop.isPending}
                                onClick={() => stop.mutate()}
                            >
                                {stop.isPending ? <Spinner /> : <SquareIcon />}
                                {t("managers.chat.stop")}
                            </Button>
                        )}
                    </>
                }
            />
            <FormError error={send.error ?? update.error ?? stop.error} />
        </div>
    );
}

function Chat({ manager }: { manager: ManagerDetail }) {
    const t = useTranslations("web");
    const format = useFormat();
    const { hash } = useLocation();
    const chat = useManagerChat(manager.id);
    const scroller = useRef<HTMLDivElement>(null);
    const atEnd = useRef(true);
    const [away, setAway] = useState(false);
    // The height above the reader before older messages came in, to keep their place.
    const before = useRef<number | null>(null);
    const pages = chat.data?.pages;
    const latest = pages?.[0];
    const entries = useMemo(
        () =>
            pages && latest
                ? chatEntries({
                      messages: [...pages].reverse().flatMap((page) => page.messages),
                      cards: latest.cards,
                      questions: latest.questions,
                      tasks: manager.tasks,
                      complete: !chat.hasNextPage,
                  })
                : [],
        [pages, latest, manager.tasks, chat.hasNextPage],
    );
    const waiting = waitingIn(entries);
    const newest = latest?.messages.at(-1)?.seq ?? 0;

    // What the person has seen, while the tab is in view.
    useEffect(() => {
        const see = () => {
            if (newest && document.visibilityState === "visible") markSeen(manager.id, newest);
        };
        see();
        document.addEventListener("visibilitychange", see);
        return () => document.removeEventListener("visibilitychange", see);
    }, [manager.id, newest]);

    // New entries keep the reader at the end, unless they scrolled up; older ones keep their place.
    // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat grows or a turn starts.
    useLayoutEffect(() => {
        const node = scroller.current;
        if (!node) return;
        if (before.current !== null) {
            node.scrollTop = node.scrollHeight - before.current;
            before.current = null;
        } else if (atEnd.current) node.scrollTop = node.scrollHeight;
    }, [entries.length, manager.turn?.kind]);

    // A link to a card or question opens the chat on it.
    const [jumped, setJumped] = useState("");
    useEffect(() => {
        const anchor = hash.slice(1);
        if (!anchor || anchor === jumped || !entries.length) return;
        if (reveal(anchor)) {
            atEnd.current = false;
            setJumped(anchor);
        }
    }, [hash, jumped, entries.length]);

    const loadEarlier = () => {
        const node = scroller.current;
        if (node) before.current = node.scrollHeight - node.scrollTop;
        void chat.fetchNextPage();
    };
    const toEnd = () => {
        const node = scroller.current;
        node?.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
    };

    if (chat.isError) return <ErrorState error={chat.error} onRetry={() => void chat.refetch()} />;
    return (
        <>
            {waiting.first && (
                <div className="shrink-0 px-4 pt-3 md:px-6">
                    <Alert variant="info" className="mx-auto max-w-3xl">
                        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                                {t("managers.chat.waiting", {
                                    cards: waiting.cards,
                                    questions: waiting.questions,
                                })}
                            </span>
                            <Button
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                    atEnd.current = false;
                                    if (waiting.first) reveal(waiting.first);
                                }}
                            >
                                {t("managers.chat.jump")}
                            </Button>
                        </AlertDescription>
                    </Alert>
                </div>
            )}
            <div className="relative min-h-0 flex-1">
                <div
                    ref={scroller}
                    onScroll={(event) => {
                        const node = event.currentTarget;
                        atEnd.current =
                            node.scrollHeight - node.scrollTop - node.clientHeight < END_SLACK_PX;
                        setAway(!atEnd.current);
                    }}
                    className="h-full overflow-y-auto"
                >
                    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:px-6">
                        {chat.hasNextPage && (
                            <div className="flex justify-center">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={chat.isFetchingNextPage}
                                    onClick={loadEarlier}
                                >
                                    {chat.isFetchingNextPage && <Spinner />}
                                    {t("managers.chat.earlier")}
                                </Button>
                            </div>
                        )}
                        {chat.isPending ? (
                            <Loading>
                                <ManagerMessagesSkeleton />
                            </Loading>
                        ) : entries.length ? (
                            entries.map((entry) => (
                                <Entry
                                    key={`${entry.kind}:${entry.kind === "message" ? entry.message.id : entry.kind === "card" ? entry.card.id : entry.kind === "question" ? entry.question.id : entry.task.task}`}
                                    entry={entry}
                                    manager={manager}
                                />
                            ))
                        ) : (
                            <EmptyState
                                variant="plain"
                                icon={<MessageSquareIcon />}
                                title={t("managers.chat.emptyTitle", { name: manager.name })}
                                description={t("managers.chat.empty")}
                            />
                        )}
                        {manager.turn && (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                                <Spinner />
                                {t(`managers.turn.${manager.turn.kind}`)}
                                <span className="text-xs">
                                    · {format.relative(manager.turn.startedAt)}
                                </span>
                            </p>
                        )}
                    </div>
                </div>
                {away && (
                    <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label={t("managers.chat.toEnd")}
                        onClick={toEnd}
                        className="absolute right-4 bottom-3 rounded-full bg-background shadow-sm"
                    >
                        <ArrowDownIcon />
                    </Button>
                )}
            </div>
            <Composer manager={manager} />
        </>
    );
}

export function ManagerChatPage() {
    const t = useTranslations("web");
    const { id = "" } = useParams();
    const manager = useManager(id);
    const [details, setDetails] = useState(false);
    useEffect(() => {
        if (manager.data) rememberManager(manager.data.id);
    }, [manager.data]);
    if (manager.isPending) return <ManagerChatSkeleton />;
    if (manager.isError)
        return (
            <div className="p-4 md:p-6">
                <ErrorState error={manager.error} onRetry={() => void manager.refetch()} />
            </div>
        );
    const data = manager.data;
    return (
        <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
                <Header manager={data} onDetails={() => setDetails(true)} />
                <Chat key={data.id} manager={data} />
            </div>
            <aside
                aria-label={t("managers.chat.details")}
                className="hidden w-80 shrink-0 overflow-y-auto border-l p-5 lg:block"
            >
                <ManagerAside manager={data} />
            </aside>
            <Sheet open={details} onOpenChange={setDetails}>
                <SheetContent className="lg:hidden">
                    <SheetHeader>
                        <SheetTitle>{data.name}</SheetTitle>
                        <SheetDescription>{t("managers.chat.details")}</SheetDescription>
                    </SheetHeader>
                    <SheetBody>
                        <ManagerAside manager={data} />
                    </SheetBody>
                </SheetContent>
            </Sheet>
        </div>
    );
}
