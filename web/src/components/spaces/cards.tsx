import {
    AlertTriangleIcon,
    ArrowRightLeftIcon,
    CheckCircle2Icon,
    ChevronRightIcon,
    CircleHelpIcon,
    CircleSlashIcon,
    GitMergeIcon,
    ListChecksIcon,
    SendIcon,
    WrenchIcon,
    XIcon,
    ZapIcon,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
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
import { type CardDecision, useAnswerQuestion, useDecideCard } from "@/lib/space-queries";
import { cardAnchor, cardKindKey, goalPath, questionAnchor, toolCall } from "@/lib/spaces";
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
    return (
        <Link
            to={goalPath(goal.space, goal.id)}
            className="font-medium wrap-anywhere hover:underline"
        >
            {goal.title}
        </Link>
    );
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

const CARD_ICON: Record<SpaceCard["kind"], typeof GitMergeIcon> = {
    merge: GitMergeIcon,
    automation: ZapIcon,
    goal: CheckCircle2Icon,
    move: ArrowRightLeftIcon,
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-sm break-all">{children}</dd>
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
    if (card.kind === "move")
        return (
            <dl className="grid gap-1.5 sm:grid-cols-2">
                <Fact label={t("spaces.card.task")}>
                    <Link to={`/tasks/${card.task}`} className="wrap-anywhere hover:underline">
                        {card.title || card.task}
                    </Link>
                </Fact>
                <Fact label={t("spaces.card.to")}>
                    <GoalName id={card.toGoal} />
                </Fact>
                <Fact label={t("fields.project")}>
                    <code className="font-mono text-xs">{card.repo}</code>
                </Fact>
                {proposed}
            </dl>
        );
    return (
        <dl className="grid gap-1.5 sm:grid-cols-2">
            <Fact label={t("fields.project")}>
                <code className="font-mono text-xs">{card.repo}</code>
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
                        <code className="font-mono text-xs" title={card.sha ?? undefined}>
                            {card.sha?.slice(0, 12)}
                        </code>
                    </Fact>
                </>
            ) : (
                <>
                    <Fact label={t("spaces.card.automation")}>{card.title}</Fact>
                    <Fact label={t("spaces.card.version")}>
                        <code className="font-mono text-xs">{card.version}</code>
                    </Fact>
                </>
            )}
            {proposed}
        </dl>
    );
}

// The approval of what only a person decides: a merge pinned to the head the agent looked at,
// turning an automation on pinned to its settings, pausing, finishing or closing a goal, or moving a
// task to another goal. Decided, it stays without buttons.
export function ApprovalCard({ card }: { card: SpaceCard }) {
    const t = useTranslations("web");
    const decide = useDecideCard();
    const pending = card.status === "pending";
    const busy = decide.isPending ? decide.variables?.decision : null;
    const act = (decision: CardDecision) => decide.mutate({ card, decision });
    const Icon = CARD_ICON[card.kind];
    const kind = cardKindKey(card);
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
            <header className="flex flex-wrap items-start gap-x-3 gap-y-1">
                <span className="mt-0.5 rounded-md bg-muted p-1.5 [&_svg]:size-4">
                    <Icon aria-hidden />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-xs text-muted-foreground">{t(`spaces.card.kind.${kind}`)}</p>
                    <h3 className="font-medium wrap-anywhere">{card.title || card.target}</h3>
                </div>
                <Badge variant={CARD_BADGE[card.status]}>
                    {card.status === "approved" && <Spinner />}
                    {t(`spaces.cardStatus.${card.status}`)}
                </Badge>
            </header>
            <CardFacts card={card} />
            {card.kind === "goal" && card.state === "closed" && pending && (
                <p className="text-xs text-muted-foreground">{t("spaces.card.closeNote")}</p>
            )}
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
                        {t(`spaces.card.approve.${kind}`)}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() => act("reject")}
                    >
                        {busy === "reject" ? <Spinner /> : <XIcon />}
                        {t("spaces.card.reject")}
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
            <header className="flex flex-wrap items-start gap-x-3 gap-y-1">
                <span className="mt-0.5 rounded-md bg-muted p-1.5 [&_svg]:size-4">
                    <CircleHelpIcon aria-hidden />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-xs text-muted-foreground">{t("spaces.question.title")}</p>
                    <h3 className="font-medium whitespace-pre-wrap wrap-anywhere">
                        {question.question}
                    </h3>
                </div>
                <Badge variant={open ? "info" : "secondary"}>
                    {t(open ? "spaces.question.open" : "spaces.question.answered")}
                </Badge>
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
                    <code className="font-mono">{task.repo}</code>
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

const SPACE_STATE_NOTICE: Record<string, "active" | "paused" | "closed"> = {
    active: "active",
    paused: "paused",
    closed: "closed",
};

// What OLIMP says of a turn: it failed (with the agent's own output), stopped, was cut off by a
// restart, a look asked for found nothing, the goal's state changed, the workspace was paused,
// closed or resumed, or another of its agents answers now.
export function NoticeLine({ message }: { message: SpaceMessage }) {
    const t = useTranslations("web");
    const format = useFormat();
    const [open, setOpen] = useState(false);
    const kind = message.notice ?? "failed";
    const failed = kind === "failed";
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
