import { ArrowDownIcon, BellRingIcon, MessageSquareIcon, SquareIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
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
import { UserTurn } from "@/components/task-chat";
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
import { type ChatEntry, chatEntries, MANAGER_AGENTS, MANAGER_NOW, waitingIn } from "@/lib/spaces";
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
    waitingTotal = 0,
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
    // Every card and question of the workspace, its goals' included: those beyond this chat are
    // answered in Now.
    waitingTotal?: number;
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
    const waiting = waitingIn(entries);
    const elsewhere = goal ? 0 : Math.max(0, waitingTotal - waiting.cards - waiting.questions);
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
            {(waiting.first || elsewhere > 0) && (
                // Cezar's Needs you strip under the header: what waits, and the jump to the first.
                <section
                    aria-label={t("manager.chat.needsYou")}
                    className="flex shrink-0 items-center gap-2.5 border-b bg-info/10 px-3 py-2 text-sm md:px-5"
                >
                    <span aria-hidden className="size-2 shrink-0 rounded-full bg-info" />
                    <span className="shrink-0 font-semibold">{t("manager.chat.needsYou")}</span>
                    <span className="min-w-0 truncate text-muted-foreground">
                        {[
                            waiting.cards && t("manager.chat.approvals", { count: waiting.cards }),
                            waiting.questions &&
                                t("manager.chat.questions", { count: waiting.questions }),
                        ]
                            .filter(Boolean)
                            .join(" · ")}
                    </span>
                    {elsewhere > 0 && (
                        <Link
                            to={`${MANAGER_NOW}?manager=${space}`}
                            className="shrink-0 text-info underline-offset-4 hover:underline"
                        >
                            {t("manager.chat.elsewhere", { count: elsewhere })}
                        </Link>
                    )}
                    {waiting.first && (
                        <Button
                            size="sm"
                            variant="outline"
                            className="ml-auto shrink-0"
                            onClick={() => {
                                atEnd.current = false;
                                if (waiting.first) reveal(waiting.first);
                            }}
                        >
                            {t("manager.chat.jump")}
                        </Button>
                    )}
                </section>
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

// The message box of a manager's chat: its model and effort beside it, and Stop while a turn of
// this chat runs. An inactive manager takes a message too, as in Cezar: sending reactivates it.
export function ChatComposer({
    space,
    goal,
    turnHere,
    placeholder,
}: {
    space: Pick<SpaceView, "id" | "name" | "agent" | "model" | "effort" | "state">;
    goal: string | null;
    turnHere: boolean;
    placeholder: string;
}) {
    const t = useTranslations("web");
    const [body, setBody] = useState("");
    const { send, stop } = useChatActions(space.id, goal);
    const update = useUpdateSpace(space.id);
    const resting = space.state !== "active";
    const submit = (text: string) => {
        const said = text.trim();
        const go = () => send.mutate(said, { onSuccess: () => setBody("") });
        if (resting) update.mutate({ state: "active" }, { onSuccess: go });
        else go();
    };
    return (
        <div className="mx-auto w-full max-w-3xl shrink-0 space-y-2 px-3 pt-2 pb-3 md:px-6 md:pb-4">
            <PromptBox
                value={body}
                onChange={setBody}
                onSubmit={submit}
                label={t("manager.chat.message", { name: space.name })}
                placeholder={
                    resting
                        ? t("manager.chat.inactivePlaceholder", { name: space.name })
                        : turnHere
                          ? t("spaces.chat.busy")
                          : placeholder
                }
                pending={send.isPending || update.isPending}
                canSend={!!body.trim()}
                sendLabel={resting ? t("manager.chat.reactivateAndSend") : undefined}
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
