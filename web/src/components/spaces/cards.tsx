import {
    AlertTriangleIcon,
    ArrowRightLeftIcon,
    CheckCircle2Icon,
    ChevronRightIcon,
    CircleHelpIcon,
    CircleSlashIcon,
    CombineIcon,
    EyeIcon,
    ForwardIcon,
    GitMergeIcon,
    GitPullRequestIcon,
    ListChecksIcon,
    PauseCircleIcon,
    SendIcon,
    SplitIcon,
    WrenchIcon,
    XIcon,
    ZapIcon,
} from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { agentLabel } from "@/components/agent-mark";
import { useAuthorName } from "@/components/author";
import { ExternalLink } from "@/components/external-link";
import { FormError } from "@/components/page";
import { RefChip } from "@/components/ref-chip";
import { GoalStateIcon } from "@/components/spaces/labels";
import { STATUS_DOT } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import {
    type CardDecision,
    useAnswerQuestion,
    useDecideCard,
    useSpaces,
} from "@/lib/space-queries";
import {
    type CardKindKey,
    cardAnchor,
    cardKindKey,
    managerPath,
    questionAnchor,
    toolCall,
} from "@/lib/spaces";
import type {
    AgentName,
    GoalState,
    GoalView,
    SpaceCard,
    SpaceMessage,
    SpaceQuestion,
    TrackedTask,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { MANAGER_OPTION_MAX } from "../../../../src/limits.ts";

// The goals of the workspace a chat shows, so a card can name a goal by its title.
export const SpaceGoals = createContext<Pick<GoalView, "id" | "title" | "space">[]>([]);

function GoalName({ id }: { id: string | null }) {
    const t = useTranslations("web");
    const goal = useContext(SpaceGoals).find((g) => g.id === id);
    if (!id) return <span>{t("spaces.noGoal")}</span>;
    if (!goal) return <span className="font-mono text-xs">{id}</span>;
    // The panel shows no goal pages: a goal is named, not linked.
    return <span className="font-medium wrap-anywhere">{goal.title}</span>;
}

const CARD_BADGE: Record<
    SpaceCard["status"],
    "info" | "progress" | "secondary" | "constructive" | "destructive" | "outline"
> = {
    pending: "info",
    approved: "progress",
    rejected: "secondary",
    dismissed: "outline",
    done: "constructive",
    failed: "destructive",
};

const CARD_ICON: Record<CardKindKey, typeof GitMergeIcon> = {
    merge: GitMergeIcon,
    automation: ZapIcon,
    "goal.done": CheckCircle2Icon,
    "goal.paused": PauseCircleIcon,
    move: ArrowRightLeftIcon,
    split: SplitIcon,
    cleanup: CombineIcon,
    handoff: ForwardIcon,
};

// A workspace by its name, for a hand-off.
function SpaceName({ id }: { id: string | null }) {
    const spaces = useSpaces();
    const space = spaces.data?.find((s) => s.id === id);
    if (!id) return null;
    if (!space) return <span className="font-mono text-xs">{id}</span>;
    return (
        <Link to={managerPath(space.id)} className="font-medium wrap-anywhere hover:underline">
            {space.name}
        </Link>
    );
}

// Where an approved move or split takes the work: another workspace's own chat, else this one's,
// the manager's. Never a goal: an older card that names one goes to the manager's chat too.
function MoveTarget({ card }: { card: SpaceCard }) {
    const t = useTranslations("web");
    if (card.toSpace) return <SpaceName id={card.toSpace} />;
    return <span>{t("spaces.card.managerChat")}</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-sm wrap-anywhere">{children}</dd>
        </div>
    );
}

// What a card asks for, as its kind's facts.
function CardFacts({ card }: { card: SpaceCard }) {
    const t = useTranslations("web");
    const format = useFormat();
    const proposed = (
        <Fact label={t("spaces.card.proposed")}>{format.dateTime(card.createdAt)}</Fact>
    );
    if (card.kind === "goal")
        return (
            <dl className="grid gap-1.5 sm:grid-cols-2">
                <Fact label={t("spaces.card.goal")}>
                    <GoalName id={card.goal} />
                </Fact>
                <Fact label={t("spaces.card.newState")}>
                    <span className="inline-flex items-center gap-1 [&_svg]:size-3.5">
                        <GoalStateIcon state={card.state as GoalState} />
                        {t(`spaces.goalState.${card.state as GoalState}`)}
                    </span>
                </Fact>
                {proposed}
            </dl>
        );
    if (card.kind === "move" && card.message)
        return (
            <dl className="grid gap-1.5">
                <Fact label={t("spaces.card.request")}>
                    <span className="whitespace-pre-wrap wrap-anywhere">{card.body}</span>
                </Fact>
                <Fact label={t("spaces.card.to")}>
                    <MoveTarget card={card} />
                </Fact>
                {proposed}
            </dl>
        );
    if (card.kind === "cleanup")
        return (
            <dl className="grid gap-1.5 sm:grid-cols-2">
                <Fact label={t("spaces.card.goals")}>
                    <span className="inline-flex flex-wrap gap-x-2">
                        {card.goals.map((id) => (
                            <GoalName key={id} id={id} />
                        ))}
                    </span>
                </Fact>
                {card.toGoal && (
                    <Fact label={t("spaces.card.into")}>
                        <GoalName id={card.toGoal} />
                    </Fact>
                )}
                {proposed}
            </dl>
        );
    if (card.kind === "handoff")
        return (
            <dl className="grid gap-1.5 sm:grid-cols-2">
                <Fact label={t("spaces.card.workspace")}>
                    <SpaceName id={card.toSpace} />
                </Fact>
                <Fact label={t("fields.project")}>
                    <code className="font-mono text-xs break-all">{card.repo}</code>
                </Fact>
                {card.body && (
                    <div className="sm:col-span-2">
                        <Fact label={t("spaces.card.request")}>
                            <span className="whitespace-pre-wrap wrap-anywhere">{card.body}</span>
                        </Fact>
                    </div>
                )}
                {proposed}
            </dl>
        );
    if (card.kind === "move")
        return (
            <dl className="grid gap-1.5 sm:grid-cols-2">
                <Fact label={t("spaces.card.task")}>
                    <Link to={`/tasks/${card.task}`} className="wrap-anywhere hover:underline">
                        {card.title || card.task}
                    </Link>
                </Fact>
                <Fact label={t("spaces.card.to")}>
                    <MoveTarget card={card} />
                </Fact>
                <Fact label={t("fields.project")}>
                    <code className="font-mono text-xs break-all">{card.repo}</code>
                </Fact>
                {proposed}
            </dl>
        );
    return (
        <dl className="grid gap-1.5 sm:grid-cols-2">
            <Fact label={t("fields.project")}>
                <code className="font-mono text-xs break-all">{card.repo}</code>
            </Fact>
            {card.kind === "merge" ? (
                <>
                    <Fact label={t("fields.pr")}>
                        {card.url ? (
                            <ExternalLink href={card.url}>{card.target}</ExternalLink>
                        ) : (
                            card.target
                        )}
                    </Fact>
                    <Fact label={t("spaces.card.method")}>
                        {card.method ? t(`spaces.card.methods.${card.method}`) : "–"}
                    </Fact>
                    <Fact label={t("spaces.card.head")}>
                        <code className="font-mono text-xs break-all" title={card.sha ?? undefined}>
                            {card.sha?.slice(0, 12)}
                        </code>
                    </Fact>
                </>
            ) : (
                <>
                    <Fact label={t("spaces.card.automation")}>{card.title}</Fact>
                    <Fact label={t("spaces.card.version")}>
                        <code className="font-mono text-xs break-all">{card.version}</code>
                    </Fact>
                </>
            )}
            {proposed}
        </dl>
    );
}

// What approving a card says: a move or split names where the work goes, a clean-up what it does.
function useApproveLabel() {
    const t = useTranslations("web");
    const spaces = useSpaces();
    return (card: SpaceCard, kind: CardKindKey) => {
        if (kind === "split" || kind === "move")
            return card.toSpace
                ? t("spaces.card.approve.split.space", {
                      space: spaces.data?.find((s) => s.id === card.toSpace)?.name ?? "–",
                  })
                : t("spaces.card.approve.split.chat");
        if (kind === "cleanup") return t(`spaces.card.approve.cleanup.${card.mode ?? "merge"}`);
        return t(`spaces.card.approve.${kind}`);
    };
}

// What rejecting a card says, as in Cezar: keep the work here, keep the goal open, not now.
const DECLINE: Partial<Record<CardKindKey, "keep" | "keepOpen" | "notNow">> = {
    move: "keep",
    split: "keep",
    "goal.done": "keepOpen",
    handoff: "notNow",
};

// The approval of what only a person decides: a merge pinned to the head the agent looked at,
// turning an automation on pinned to its settings, finishing a goal, moving a task to another
// goal, splitting work off a goal, cleaning goals up or handing work to another workspace.
// Decided, it stays without buttons.
export function ApprovalCard({ card }: { card: SpaceCard }) {
    const t = useTranslations("web");
    const decide = useDecideCard();
    const pending = card.status === "pending";
    const busy = decide.isPending ? decide.variables?.decision : null;
    const act = (decision: CardDecision) => decide.mutate({ card, decision });
    const kind = cardKindKey(card);
    const Icon = CARD_ICON[kind];
    const approveLabel = useApproveLabel();
    const decline = DECLINE[kind];
    return (
        <article
            id={cardAnchor(card.id)}
            tabIndex={-1}
            aria-label={t(`spaces.card.kind.${kind}`)}
            className={cn(
                "scroll-mt-24 space-y-3 rounded-xl border bg-card p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                pending && "border-info/40 bg-info/5",
            )}
        >
            {/* The status beside the kind, so the title has the card's whole width on a phone. */}
            <header className="flex items-start gap-3">
                <span className="mt-0.5 rounded-md bg-muted p-1.5 [&_svg]:size-4">
                    <Icon aria-hidden />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <p className="text-xs text-muted-foreground">
                            {t(`spaces.card.kind.${kind}`)}
                        </p>
                        <Badge variant={CARD_BADGE[card.status]}>
                            {card.status === "approved" && <Spinner />}
                            {t(`spaces.cardStatus.${card.status}`)}
                        </Badge>
                    </div>
                    {/* A goal card's title is the goal's own: two lines, the goal's page has it whole. */}
                    <h3
                        title={card.title}
                        className={cn(
                            "font-medium wrap-anywhere",
                            (card.kind === "goal" || card.kind === "cleanup") && "line-clamp-2",
                        )}
                    >
                        {card.title || card.target}
                    </h3>
                </div>
            </header>
            <CardFacts card={card} />
            {card.kind === "goal" && card.state === "paused" && pending && (
                <p className="text-xs text-muted-foreground">{t("spaces.card.pauseNote")}</p>
            )}
            {card.reason && (
                <p className="text-sm whitespace-pre-wrap wrap-anywhere">{card.reason}</p>
            )}
            {card.closed && (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <CircleSlashIcon className="size-4 shrink-0" />
                    {t(`spaces.closed.${card.closed}`)}
                </p>
            )}
            {card.error && <p className="text-sm text-destructive wrap-anywhere">{card.error}</p>}
            {pending && (
                <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" disabled={!!busy} onClick={() => act("approve")}>
                        {busy === "approve" ? <Spinner /> : <Icon />}
                        {approveLabel(card, kind)}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() => act("reject")}
                    >
                        {busy === "reject" ? <Spinner /> : <XIcon />}
                        {t(decline ? `spaces.card.decline.${decline}` : "spaces.card.reject")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={() => act("dismiss")}
                        className="text-muted-foreground"
                    >
                        {t("spaces.card.dismiss")}
                    </Button>
                </div>
            )}
            <FormError error={decide.error} />
        </article>
    );
}

// A question with options, or one answered in the person's own words; answered once.
export function QuestionCard({
    question,
    anchor = true,
}: {
    question: SpaceQuestion;
    anchor?: boolean;
}) {
    const t = useTranslations("web");
    const answer = useAnswerQuestion();
    const [text, setText] = useState("");
    const open = question.answer === null;
    const busy = answer.isPending ? answer.variables?.answer : null;
    const send = (value: string) => answer.mutate({ question, answer: value });
    return (
        <article
            id={anchor ? questionAnchor(question.id) : undefined}
            tabIndex={-1}
            aria-label={t("spaces.question.title")}
            className={cn(
                "scroll-mt-24 space-y-3 rounded-xl border bg-card p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                open && "border-info/40 bg-info/5",
            )}
        >
            <header className="flex items-start gap-3">
                <span className="mt-0.5 rounded-md bg-muted p-1.5 [&_svg]:size-4">
                    <CircleHelpIcon aria-hidden />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <p className="text-xs text-muted-foreground">
                            {t("spaces.question.title")}
                        </p>
                        <Badge variant={open ? "info" : "secondary"}>
                            {t(open ? "spaces.question.open" : "spaces.question.answered")}
                        </Badge>
                    </div>
                    <h3 className="font-medium whitespace-pre-wrap wrap-anywhere">
                        {question.question}
                    </h3>
                </div>
            </header>
            {!open ? (
                <p className="text-sm">
                    <span className="text-muted-foreground">{t("spaces.question.answer")}: </span>
                    <span className="font-medium wrap-anywhere">{question.answer}</span>
                </p>
            ) : question.options.length ? (
                <ul className="grid gap-2 sm:grid-cols-2">
                    {question.options.map((option) => (
                        <li key={option.label}>
                            <button
                                type="button"
                                disabled={!!busy}
                                onClick={() => send(option.label)}
                                className="flex h-full w-full flex-col items-start gap-0.5 rounded-lg border bg-background px-3 py-2 text-left transition-colors outline-none hover:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
                            >
                                <span className="flex items-center gap-1.5 text-sm font-medium wrap-anywhere">
                                    {busy === option.label && <Spinner />}
                                    {option.label}
                                </span>
                                {option.description && (
                                    <span className="text-xs text-muted-foreground wrap-anywhere">
                                        {option.description}
                                    </span>
                                )}
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (text.trim()) send(text.trim());
                    }}
                >
                    <Input
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        maxLength={MANAGER_OPTION_MAX}
                        aria-label={t("spaces.question.answer")}
                        placeholder={t("spaces.question.placeholder")}
                    />
                    <Button type="submit" disabled={!text.trim() || !!busy}>
                        {busy ? <Spinner /> : <SendIcon />}
                        {t("spaces.question.send")}
                    </Button>
                </form>
            )}
            <FormError error={answer.error} />
        </article>
    );
}

// A task the agent started or follows in this chat, as it is now; the card opens it.
export function TaskCard({ task }: { task: TrackedTask }) {
    const t = useTranslations("web");
    return (
        <Link
            to={`/tasks/${task.task}`}
            className="group flex items-center gap-3 rounded-xl border bg-card px-4 py-3 transition-colors outline-none hover:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
            <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-xs text-muted-foreground">
                    {t(task.started ? "spaces.task.started" : "spaces.task.followed")}
                </span>
                <span className="text-sm font-medium wrap-anywhere">{task.title}</span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                        <span className={cn("size-1.5 rounded-full", STATUS_DOT[task.status])} />
                        {t(`status.${task.status}`)}
                    </span>
                    <code className="font-mono break-all">{task.repo}</code>
                    {task.pr && <RefChip reference={task.pr} />}
                </span>
            </span>
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </Link>
    );
}

// The tool calls of a turn, folded into one line above the answer.
export function ToolRuns({ tools }: { tools: string[] }) {
    const t = useTranslations("web");
    const [open, setOpen] = useState(false);
    if (!tools.length) return null;
    return (
        <div className="text-xs">
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="inline-flex items-center gap-1.5 rounded-md py-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <WrenchIcon className="size-3.5" />
                {t("spaces.chat.tools", { count: tools.length })}
                <ChevronRightIcon
                    className={cn("size-3.5 transition-transform", open && "rotate-90")}
                />
            </button>
            {open && (
                <ol className="mt-1.5 divide-y overflow-hidden rounded-lg border bg-card">
                    {tools.map((summary, i) => {
                        const { name, input } = toolCall(summary);
                        return (
                            // biome-ignore lint/suspicious/noArrayIndexKey: the same call may repeat, in order.
                            <li key={i} className="flex min-w-0 gap-2 px-3 py-1.5">
                                <span className="shrink-0 font-medium">{name}</span>
                                <span className="min-w-0 font-mono break-all text-muted-foreground">
                                    {input}
                                </span>
                            </li>
                        );
                    })}
                </ol>
            )}
        </div>
    );
}

// A goal's state changed: by the person (who, when accounts exist), through a card they approved,
// or by the agent (it only pauses by itself).
function StateNotice({ message }: { message: SpaceMessage }) {
    const t = useTranslations("web");
    const format = useFormat();
    const author = useAuthorName();
    const state = message.text as GoalState;
    return (
        <p className="inline-flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-muted-foreground [&_svg]:size-3.5">
            <GoalStateIcon state={state} />
            {t(
                `spaces.stateNotice.${message.notice === "agentState" ? "agent" : "person"}.${state}`,
            )}
            {message.notice === "state" && message.author && (
                <span>· {author(message.author)}</span>
            )}
            <span>· {format.dateTime(message.createdAt)}</span>
        </p>
    );
}

// An agent's name from a notice's text, as it came (an agent this panel does not know keeps it).
const agentName = (agent: string) => agentLabel(agent as AgentName) ?? agent;

const SPACE_STATE_NOTICE: Record<string, "active" | "paused"> = {
    active: "active",
    paused: "paused",
};

const TASK_STATES = ["done", "failed", "cancelled"] as const;
type TaskState = (typeof TASK_STATES)[number];

// A status card OLIMP posts at once when a task the workspace follows settles, before the agent
// follows up on it, as Cezar's task update.
export function TaskUpdateCard({
    message,
    task,
}: {
    message: SpaceMessage;
    task: TrackedTask | undefined;
}) {
    const t = useTranslations("web");
    const format = useFormat();
    const state = (TASK_STATES as readonly string[]).includes(message.text)
        ? (message.text as TaskState)
        : "done";
    return (
        <Link
            to={`/tasks/${message.ref}`}
            className={cn(
                "group flex items-center gap-3 rounded-xl border bg-card px-4 py-3 transition-colors outline-none hover:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                message.important && "border-destructive/40",
            )}
        >
            <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-xs text-muted-foreground">
                    {t("spaces.update.task")} · {format.dateTime(message.createdAt)}
                </span>
                <span className="text-sm font-medium wrap-anywhere">
                    {task?.title ?? message.ref}
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className={cn("size-1.5 rounded-full", STATUS_DOT[state])} />
                    {t(`status.${state}`)}
                    {task?.pr && <RefChip reference={task.pr} />}
                </span>
            </span>
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </Link>
    );
}

const WATCH_CONDITIONS = [
    "ci-green",
    "ci-failed",
    "mergeable",
    "conflicting",
    "review-submitted",
    "merged-or-closed",
] as const;
type WatchCondition = (typeof WATCH_CONDITIONS)[number];

// The line a notification says for a status card OLIMP marked important: a task that ended,
// or a condition of a watched pull request.
export function useNoticeLine() {
    const t = useTranslations("web");
    return useCallback(
        (notice: { kind: string; text: string }): string => {
            if (notice.kind === "task") {
                const state = (TASK_STATES as readonly string[]).includes(notice.text)
                    ? (notice.text as TaskState)
                    : "done";
                return `${t("spaces.update.task")}: ${t(`status.${state}`)}`;
            }
            const [condition = "", repo = "", number = ""] = notice.text.split(" ");
            const known = (WATCH_CONDITIONS as readonly string[]).includes(condition);
            return `${repo}#${number}: ${known ? t(`spaces.update.condition.${condition as WatchCondition}`) : condition}`;
        },
        [t],
    );
}

// A pull request the agent watches met a condition: OLIMP's card, before the agent acts on it.
export function WatchUpdateCard({ message }: { message: SpaceMessage }) {
    const t = useTranslations("web");
    const format = useFormat();
    // "<condition> <repo> <number>"
    const [condition = "", repo = "", number = ""] = message.text.split(" ");
    const known = (WATCH_CONDITIONS as readonly string[]).includes(condition);
    return (
        <div
            className={cn(
                "flex items-center gap-3 rounded-xl border bg-card px-4 py-3",
                message.important && "border-destructive/40",
            )}
        >
            <GitPullRequestIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-xs text-muted-foreground">
                    {t("spaces.update.watch")} · {format.dateTime(message.createdAt)}
                </span>
                <span className="text-sm font-medium break-all">
                    {repo}#{number}
                </span>
                <span className="text-xs text-muted-foreground">
                    {known
                        ? t(`spaces.update.condition.${condition as WatchCondition}`)
                        : condition}
                </span>
            </span>
            <EyeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </div>
    );
}

interface Brief {
    purpose?: string;
    steps?: string[];
    asks?: string[];
    done?: string[];
}

const briefOf = (text: string): Brief => {
    try {
        const parsed = JSON.parse(text) as unknown;
        return parsed && typeof parsed === "object" ? (parsed as Brief) : {};
    } catch {
        return {};
    }
};

// The brief a goal the agent created opens with, as Cezar's: the goal, the plan, what it will ask
// the person and when it is done.
export function BriefCard({ message }: { message: SpaceMessage }) {
    const t = useTranslations("web");
    const brief = briefOf(message.text);
    const list = (items: string[] | undefined, ordered = false) => {
        if (!items?.length) return null;
        const Tag = ordered ? "ol" : "ul";
        return (
            <Tag className={cn("space-y-0.5 pl-5 text-sm", ordered ? "list-decimal" : "list-disc")}>
                {items.map((item, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the same line may repeat, in order.
                    <li key={i} className="wrap-anywhere">
                        {item}
                    </li>
                ))}
            </Tag>
        );
    };
    const section = (label: string, body: ReactNode) =>
        body && (
            <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">{label}</p>
                {body}
            </div>
        );
    return (
        <article
            aria-label={t("spaces.brief.title")}
            className="space-y-3 rounded-xl border bg-card p-4"
        >
            {section(
                t("spaces.brief.goal"),
                brief.purpose ? (
                    <p className="text-sm whitespace-pre-wrap wrap-anywhere">{brief.purpose}</p>
                ) : null,
            )}
            {section(t("spaces.brief.plan"), list(brief.steps, true))}
            {section(t("spaces.brief.asks"), list(brief.asks))}
            {section(t("spaces.brief.done"), list(brief.done))}
        </article>
    );
}

// What OLIMP says of a turn: it failed (with the agent's own output), stopped, was cut off by a
// restart, a look asked for found nothing, the goal's state changed, the workspace was paused or
// resumed, or another of its agents answers now.
export function NoticeLine({ message }: { message: SpaceMessage }) {
    const t = useTranslations("web");
    const format = useFormat();
    const [open, setOpen] = useState(false);
    const kind = message.notice ?? "failed";
    const failed = kind === "failed";
    if (kind === "brief") return <BriefCard message={message} />;
    if (kind === "watch") return <WatchUpdateCard message={message} />;
    if (kind === "task") return <TaskUpdateCard message={message} task={undefined} />;
    if (kind === "state" || kind === "agentState")
        return (
            <div className="flex justify-center text-center text-xs">
                <StateNotice message={message} />
            </div>
        );
    if (kind === "spaceState" || kind === "switched") {
        // spaceState: the new state; switched: "<slot> <agent>[ <login>]".
        const [first = "", agent = "", login] = message.text.split(" ");
        const text =
            kind === "spaceState"
                ? t(`spaces.notice.spaceState.${SPACE_STATE_NOTICE[first] ?? "active"}`)
                : first === "0"
                  ? t("spaces.notice.switchedBack", { agent: agentName(agent) })
                  : t("spaces.notice.switched", {
                        slot: first,
                        agent: login ? `${agentName(agent)} · ${login}` : agentName(agent),
                    });
        return (
            <p className="text-center text-xs text-muted-foreground">
                {text} · {format.dateTime(message.createdAt)}
            </p>
        );
    }
    return (
        <div className="flex flex-col items-center gap-1 text-center text-xs">
            <p
                className={cn(
                    "inline-flex items-center gap-1.5",
                    failed ? "text-destructive" : "text-muted-foreground",
                )}
            >
                {failed && <AlertTriangleIcon className="size-3.5" />}
                {t(`spaces.notice.${kind}`)}
                <span className="text-muted-foreground">
                    · {format.dateTime(message.createdAt)}
                </span>
            </p>
            {failed && message.text && (
                <>
                    <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                        className="font-medium text-muted-foreground hover:text-foreground"
                    >
                        {t(open ? "spaces.chat.hideError" : "spaces.chat.showError")}
                    </button>
                    {open && (
                        <pre className="max-h-64 w-full overflow-auto rounded-lg bg-muted/60 px-3 py-2 text-left font-mono whitespace-pre-wrap break-words">
                            {message.text}
                        </pre>
                    )}
                </>
            )}
        </div>
    );
}
