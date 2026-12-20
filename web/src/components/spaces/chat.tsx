import {
    ArrowDownIcon,
    BellRingIcon,
    MessageSquareIcon,
    PauseCircleIcon,
    PlayIcon,
    SquareIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { EmptyState } from "@/components/empty-state";
import { Markdown } from "@/components/markdown";
import { ModelChip } from "@/components/model-chip";
import { ErrorState, FormError, Loading } from "@/components/page";
import { PromptBox } from "@/components/prompt-box";
import { SpaceMessagesSkeleton } from "@/components/skeletons";
import {
    ApprovalCard,
    NoticeLine,
    QuestionCard,
    TaskCard,
    TaskUpdateCard,
    ToolRuns,
} from "@/components/spaces/cards";
import { RouteLines } from "@/components/spaces/routes";
import { UserTurn } from "@/components/task-chat";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import {
    useChatActions,
    useMarkSeen,
    type useSpaceChat,
    useUpdateSpace,
} from "@/lib/space-queries";
import {
    type ChatEntry,
    chatEntries,
    MANAGER_AGENTS,
    routesByMessage,
    waitingIn,
} from "@/lib/spaces";
import type { SpaceMessage, SpaceView, TrackedTask } from "@/lib/types";

// How close to the end the reader is still "at the end", so new messages keep it there.
const END_SLACK_PX = 96;

// The element an anchor names gets the reader's eyes and the focus.
export function reveal(anchor: string) {
    const target = document.getElementById(anchor);
    if (!target) return false;
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    target.focus({ preventScroll: true });
    return true;
}

function AgentAnswer({
    message,
    avatar,
    name,
}: {
    message: SpaceMessage;
    avatar: ReactNode;
    name: string;
}) {
    const t = useTranslations("web");
    const format = useFormat();
    return (
        <div className="flex gap-3">
            <span className="mt-0.5 shrink-0">{avatar}</span>
            <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{name}</span> ·{" "}
                    {format.dateTime(message.createdAt)}
                </p>
                {message.important && (
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                        <Badge variant="destructive">
                            <BellRingIcon />
                            {t("spaces.chat.important")}
                        </Badge>
                        {message.headline && (
                            <span className="font-medium wrap-anywhere">{message.headline}</span>
                        )}
                    </p>
                )}
                <ToolRuns tools={message.tools} />
                <Markdown>{message.text}</Markdown>
            </div>
        </div>
    );
}

type ChatQuery = ReturnType<typeof useSpaceChat>;

// One chat of a workspace, its own (`goal` null) or a goal's: the messages, cards, questions and
// tasks in time, with "Load earlier", the jump to what waits, the turn at work and the composer.
export function ChatView({
    space,
    goal,
    chat,
    tasks,
    turn,
    avatar,
    name,
    empty,
    composer,
}: {
    space: string;
    goal: string | null;
    chat: ChatQuery;
    tasks: TrackedTask[];
    // The turn at work in this chat, if any.
    turn: SpaceView["turn"];
    avatar: ReactNode;
    name: string;
    empty: { title: string; description: string };
    composer: ReactNode;
}) {
    const t = useTranslations("web");
    const format = useFormat();
    const { hash } = useLocation();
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
                      goal,
                      messages: [...pages].reverse().flatMap((page) => page.messages),
                      cards: latest.cards,
                      questions: latest.questions,
                      tasks,
                      complete: !chat.hasNextPage,
                  })
                : [],
        [pages, latest, tasks, chat.hasNextPage, goal],
    );
    const routes = useMemo(
        () => routesByMessage((pages ?? []).flatMap((page) => page.routes ?? [])),
        [pages],
    );
    const waiting = waitingIn(entries);
    const newest = latest?.messages.at(-1)?.seq ?? 0;
    const markSeen = useMarkSeen(space, goal);

    // What the person has seen, while the tab is in view.
    useEffect(() => {
        const see = () => {
            if (newest && document.visibilityState === "visible") markSeen(newest);
        };
        see();
        document.addEventListener("visibilitychange", see);
        return () => document.removeEventListener("visibilitychange", see);
    }, [markSeen, newest]);

    // New entries keep the reader at the end, unless they scrolled up; older ones keep their place.
    // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat grows or a turn starts.
    useLayoutEffect(() => {
        const node = scroller.current;
        if (!node) return;
        if (before.current !== null) {
            node.scrollTop = node.scrollHeight - before.current;
            before.current = null;
        } else if (atEnd.current) node.scrollTop = node.scrollHeight;
    }, [entries.length, turn?.kind]);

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

    const entry = (item: ChatEntry) => {
        if (item.kind === "card") return <ApprovalCard card={item.card} />;
        if (item.kind === "question") return <QuestionCard question={item.question} />;
        if (item.kind === "task") return <TaskCard task={item.task} />;
        const { message } = item;
        if (message.role === "manager")
            return <AgentAnswer message={message} avatar={avatar} name={name} />;
        if (message.notice === "task")
            return (
                <TaskUpdateCard
                    message={message}
                    task={tasks.find((t) => t.task === message.ref)}
                />
            );
        if (message.role === "notice") return <NoticeLine message={message} />;
        return (
            <UserTurn text={message.text} author={message.author} createdAt={message.createdAt}>
                {message.status === "queued" && (
                    <Badge variant="secondary">{t("spaces.chat.queued")}</Badge>
                )}
                <RouteLines space={space} routes={routes.get(message.id) ?? []} />
            </UserTurn>
        );
    };
    const keyOf = (item: ChatEntry) =>
        `${item.kind}:${item.kind === "message" ? item.message.id : item.kind === "card" ? item.card.id : item.kind === "question" ? item.question.id : item.task.task}`;

    if (chat.isError)
        return (
            <div className="p-4 md:p-6">
                <ErrorState error={chat.error} onRetry={() => void chat.refetch()} />
            </div>
        );
    return (
        <>
            {waiting.first && (
                <div className="shrink-0 px-4 pt-3 md:px-6">
                    {/* One line on a phone, where the chat has little height: the jump is an arrow. */}
                    <Alert variant="info" className="mx-auto max-w-3xl max-md:py-2">
                        <AlertDescription className="flex items-center justify-between gap-2 md:flex-wrap">
                            <span className="min-w-0">
                                {t("spaces.chat.waiting", {
                                    cards: waiting.cards,
                                    questions: waiting.questions,
                                })}
                            </span>
                            <Button
                                size="xs"
                                variant="outline"
                                className="shrink-0"
                                aria-label={t("spaces.chat.jump")}
                                onClick={() => {
                                    atEnd.current = false;
                                    if (waiting.first) reveal(waiting.first);
                                }}
                            >
                                <ArrowDownIcon className="md:hidden" />
                                <span className="max-md:hidden">{t("spaces.chat.jump")}</span>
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
                                    {t("spaces.chat.earlier")}
                                </Button>
                            </div>
                        )}
                        {chat.isPending ? (
                            <Loading>
                                <SpaceMessagesSkeleton />
                            </Loading>
                        ) : entries.length ? (
                            entries.map((item) => <div key={keyOf(item)}>{entry(item)}</div>)
                        ) : (
                            <EmptyState
                                variant="plain"
                                icon={<MessageSquareIcon />}
                                title={empty.title}
                                description={empty.description}
                            />
                        )}
                        {turn && (
                            <p className="flex items-center gap-2 text-sm text-muted-foreground">
                                <Spinner />
                                {t(`spaces.turn.${turn.kind}`)}
                                <span className="text-xs">· {format.relative(turn.startedAt)}</span>
                            </p>
                        )}
                    </div>
                </div>
                {away && (
                    <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label={t("spaces.chat.toEnd")}
                        onClick={toEnd}
                        className="absolute right-4 bottom-3 rounded-full bg-background shadow-sm"
                    >
                        <ArrowDownIcon />
                    </Button>
                )}
            </div>
            {composer}
        </>
    );
}

// The message box of a chat: the workspace's model and effort beside it, and Stop while a turn
// of this chat runs. `closed` says why it takes no message (a goal that is not open); a paused
// workspace takes none either, and offers to resume it.
export function ChatComposer({
    space,
    goal,
    turnHere,
    placeholder,
    closed,
}: {
    space: Pick<SpaceView, "id" | "agent" | "model" | "effort" | "state">;
    goal: string | null;
    turnHere: boolean;
    placeholder: string;
    closed?: ReactNode;
}) {
    const t = useTranslations("web");
    const [body, setBody] = useState("");
    const { send, stop } = useChatActions(space.id, goal);
    const update = useUpdateSpace(space.id);
    const resting = space.state !== "active" && (
        <Alert variant="info">
            <PauseCircleIcon />
            <AlertTitle>{t(`spaces.lifecycle.${space.state}Title`)}</AlertTitle>
            <AlertDescription className="space-y-2">
                <p>{t("spaces.lifecycle.restingHint")}</p>
                <Button
                    size="sm"
                    variant="outline"
                    disabled={update.isPending}
                    onClick={() => update.mutate({ state: "active" })}
                >
                    {update.isPending ? <Spinner /> : <PlayIcon />}
                    {t("spaces.lifecycle.resume")}
                </Button>
                <FormError error={update.error} />
            </AlertDescription>
        </Alert>
    );
    if (closed || resting)
        return (
            <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-2 pb-4 md:px-6">
                {resting || closed}
            </div>
        );
    return (
        <div className="mx-auto w-full max-w-3xl shrink-0 space-y-2 px-4 pt-2 pb-4 md:px-6">
            <PromptBox
                value={body}
                onChange={setBody}
                onSubmit={(text) => send.mutate(text.trim(), { onSuccess: () => setBody("") })}
                label={t("spaces.chat.message")}
                placeholder={turnHere ? t("spaces.chat.busy") : placeholder}
                pending={send.isPending}
                canSend={!!body.trim()}
                toolbar={
                    <>
                        <ModelChip
                            value={{ agent: space.agent, model: space.model, effort: space.effort }}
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
                        {turnHere && (
                            <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={stop.isPending}
                                onClick={() => stop.mutate()}
                            >
                                {stop.isPending ? <Spinner /> : <SquareIcon />}
                                {t("spaces.chat.stop")}
                            </Button>
                        )}
                    </>
                }
            />
            <FormError error={send.error ?? update.error ?? stop.error} />
        </div>
    );
}
