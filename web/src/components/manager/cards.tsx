import {
    AlertTriangleIcon,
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
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { ExternalLink } from "@/components/external-link";
import { FormError } from "@/components/page";
import { RefChip } from "@/components/ref-chip";
import { STATUS_DOT } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import { type CardDecision, useAnswerQuestion, useDecideCard } from "@/lib/manager-queries";
import { managerPath, type TrackedTask, toolCall } from "@/lib/managers";
import type { ManagerCard, ManagerMessage, ManagerQuestion, ManagerView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MANAGER_OPTION_MAX } from "../../../../src/limits.ts";

const CARD_BADGE: Record<
    ManagerCard["status"],
    "info" | "progress" | "secondary" | "constructive" | "destructive" | "outline"
> = {
    pending: "info",
    approved: "progress",
    rejected: "secondary",
    dismissed: "outline",
    done: "constructive",
    failed: "destructive",
};

// Whose card or question it is, on the pages across managers.
function Owner({ manager }: { manager: ManagerView }) {
    return (
        <Link
            to={managerPath(manager.id)}
            className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
            <CharacterAvatar id={manager.character} size="sm" className="size-4" />
            <span className="wrap-anywhere">{manager.name}</span>
        </Link>
    );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-sm break-all">{children}</dd>
        </div>
    );
}

// A proposal only a person's approval carries out: a merge pinned to the head the manager looked
// at, or turning an automation on pinned to its settings. Decided, it stays without buttons.
export function ApprovalCard({
    card,
    owner,
    anchor = true,
}: {
    card: ManagerCard;
    owner?: ManagerView;
    anchor?: boolean;
}) {
    const t = useTranslations("web");
    const format = useFormat();
    const decide = useDecideCard();
    const pending = card.status === "pending";
    const busy = decide.isPending ? decide.variables?.decision : null;
    const act = (decision: CardDecision) => decide.mutate({ card, decision });
    const Icon = card.kind === "merge" ? GitMergeIcon : ZapIcon;
    return (
        <article
            id={anchor ? `card-${card.id}` : undefined}
            tabIndex={-1}
            aria-label={t(`managers.card.${card.kind}`)}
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
                    {owner && <Owner manager={owner} />}
                    <p className="text-xs text-muted-foreground">
                        {t(`managers.card.${card.kind}`)}
                    </p>
                    <h3 className="font-medium wrap-anywhere">{card.title || card.target}</h3>
                </div>
                <Badge variant={CARD_BADGE[card.status]}>
                    {card.status === "approved" && <Spinner />}
                    {t(`managers.cardStatus.${card.status}`)}
                </Badge>
            </header>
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
                        <Fact label={t("managers.card.method")}>
                            {card.method ? t(`managers.card.methods.${card.method}`) : "–"}
                        </Fact>
                        <Fact label={t("managers.card.head")}>
                            <code className="font-mono text-xs" title={card.sha ?? undefined}>
                                {card.sha?.slice(0, 12)}
                            </code>
                        </Fact>
                    </>
                ) : (
                    <>
                        <Fact label={t("managers.card.automation")}>{card.title}</Fact>
                        <Fact label={t("managers.card.version")}>
                            <code className="font-mono text-xs">{card.version}</code>
                        </Fact>
                    </>
                )}
                <Fact label={t("managers.card.proposed")}>{format.dateTime(card.createdAt)}</Fact>
            </dl>
            {card.reason && (
                <p className="text-sm whitespace-pre-wrap wrap-anywhere">{card.reason}</p>
            )}
            {card.closed && (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <CircleSlashIcon className="size-4 shrink-0" />
                    {t(`managers.closed.${card.closed}`)}
                </p>
            )}
            {card.error && <p className="text-sm text-destructive wrap-anywhere">{card.error}</p>}
            {pending && (
                <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" disabled={!!busy} onClick={() => act("approve")}>
                        {busy === "approve" ? <Spinner /> : <Icon />}
                        {t(`managers.card.approve.${card.kind}`)}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() => act("reject")}
                    >
                        {busy === "reject" ? <Spinner /> : <XIcon />}
                        {t("managers.card.reject")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={!!busy}
                        onClick={() => act("dismiss")}
                        className="text-muted-foreground"
                    >
                        {t("managers.card.dismiss")}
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
    owner,
    anchor = true,
}: {
    question: ManagerQuestion;
    owner?: ManagerView;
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
            id={anchor ? `question-${question.id}` : undefined}
            tabIndex={-1}
            aria-label={t("managers.question.title")}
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
                    {owner && <Owner manager={owner} />}
                    <p className="text-xs text-muted-foreground">{t("managers.question.title")}</p>
                    <h3 className="font-medium whitespace-pre-wrap wrap-anywhere">
                        {question.question}
                    </h3>
                </div>
                <Badge variant={open ? "info" : "secondary"}>
                    {t(open ? "managers.question.open" : "managers.question.answered")}
                </Badge>
            </header>
            {!open ? (
                <p className="text-sm">
                    <span className="text-muted-foreground">{t("managers.question.answer")}: </span>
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
                        aria-label={t("managers.question.answer")}
                        placeholder={t("managers.question.placeholder")}
                    />
                    <Button type="submit" disabled={!text.trim() || !!busy}>
                        {busy ? <Spinner /> : <SendIcon />}
                        {t("managers.question.send")}
                    </Button>
                </form>
            )}
            <FormError error={answer.error} />
        </article>
    );
}

// A task the manager started or follows, as it is now; the card opens it.
export function TaskCard({ task, owner }: { task: TrackedTask; owner?: ManagerView }) {
    const t = useTranslations("web");
    return (
        <div className="space-y-1">
            {owner && <Owner manager={owner} />}
            <Link
                to={`/tasks/${task.task}`}
                className="group flex items-center gap-3 rounded-xl border bg-card px-4 py-3 transition-colors outline-none hover:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            >
                <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="text-xs text-muted-foreground">
                        {t(task.started ? "managers.task.started" : "managers.task.followed")}
                    </span>
                    <span className="text-sm font-medium wrap-anywhere">{task.title}</span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                            <span
                                className={cn("size-1.5 rounded-full", STATUS_DOT[task.status])}
                            />
                            {t(`status.${task.status}`)}
                        </span>
                        <code className="font-mono">{task.repo}</code>
                        {task.pr && <RefChip reference={task.pr} />}
                    </span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </Link>
        </div>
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
                {t("managers.chat.tools", { count: tools.length })}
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

// What OLIMP says of a turn: it failed (with the agent's own output), stopped, was cut off by a
// restart, or a look asked for found nothing.
export function NoticeLine({ message }: { message: ManagerMessage }) {
    const t = useTranslations("web");
    const format = useFormat();
    const [open, setOpen] = useState(false);
    const kind = message.notice ?? "failed";
    const failed = kind === "failed";
    return (
        <div className="flex flex-col items-center gap-1 text-center text-xs">
            <p
                className={cn(
                    "inline-flex items-center gap-1.5",
                    failed ? "text-destructive" : "text-muted-foreground",
                )}
            >
                {failed && <AlertTriangleIcon className="size-3.5" />}
                {t(`managers.notice.${kind}`)}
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
                        {t(open ? "managers.chat.hideError" : "managers.chat.showError")}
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
