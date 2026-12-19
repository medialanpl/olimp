import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
    ArchiveIcon,
    BellOffIcon,
    CheckIcon,
    ChevronRightIcon,
    CircleCheckIcon,
    CircleXIcon,
    ClockIcon,
    EllipsisIcon,
    ExternalLinkIcon,
    GitMergeIcon,
    HandIcon,
    InboxIcon,
    InfoIcon,
    LinkIcon,
    MessageCircleQuestionIcon,
    SendIcon,
    SquareIcon,
    TimerIcon,
    TriangleAlertIcon,
    Undo2Icon,
    XIcon,
} from "lucide-react";
import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { AgentMark } from "@/components/agent-mark";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, FormError, Loading, PageHeader } from "@/components/page";
import { RefChip } from "@/components/ref-chip";
import { NowSkeleton } from "@/components/skeletons";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToastProvider, useToast } from "@/components/undo-toast";
import { api } from "@/lib/api";
import { useFormat } from "@/lib/format";
import {
    itemHref,
    SNOOZES,
    type Snooze,
    SWIPE_ACTIONS_PX,
    snoozeUntil,
    swipeOffset,
    swipeOpens,
} from "@/lib/now";
import { keys, useArchive, useNow, useNowAction } from "@/lib/queries";
import type { NowItem, NowList } from "@/lib/types";
import { cn } from "@/lib/utils";

const ACTIVE = new Set(["queued", "running", "waiting"]);

// What the item is, by icon and tone: the tile at the card's start.
function ItemIcon({ item }: { item: NowItem }) {
    const tone =
        item.section === "settled"
            ? "bg-muted text-muted-foreground"
            : item.kind === "failed" || item.pr === "failing" || item.pr === "conflict"
              ? "bg-destructive/10 text-destructive"
              : item.kind === "answer"
                ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                : item.kind === "pr" || item.kind === "done"
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                  : "bg-info/10 text-info";
    const icon =
        item.kind === "answer" ? (
            item.wait?.kind === "gate" ? (
                <HandIcon />
            ) : (
                <MessageCircleQuestionIcon />
            )
        ) : item.kind === "failed" ? (
            <CircleXIcon />
        ) : item.kind === "pr" ? (
            item.pr === "ready" ? (
                <GitMergeIcon />
            ) : item.pr === "conflict" ? (
                <TriangleAlertIcon />
            ) : (
                <CircleXIcon />
            )
        ) : item.kind === "done" ? (
            <CircleCheckIcon />
        ) : item.job.status === "running" ? (
            <Spinner />
        ) : item.job.status === "waiting" ? (
            <TimerIcon />
        ) : (
            <ClockIcon />
        );
    return (
        <span
            aria-hidden
            className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4",
                tone,
            )}
        >
            {icon}
        </span>
    );
}

// The item's kind in words: the first fact of its line.
function useKindLabel() {
    const t = useTranslations("web");
    return (item: NowItem) => {
        if (item.kind === "answer") return t(`now.kind.${item.wait?.kind ?? "ask"}`);
        if (item.kind === "pr") return t(`now.pr.${item.pr ?? "ready"}`);
        if (item.kind === "work") return t(`now.work.${item.job.status}`);
        return t(`now.kind.${item.kind}`);
    };
}

// A gate's approval with a comment, or a question's options and its own answer, on the card.
function Answer({ item, repo }: { item: NowItem; repo: string }) {
    const t = useTranslations("web");
    const client = useQueryClient();
    const [comment, setComment] = useState("");
    const [answer, setAnswer] = useState("");
    const wait = item.wait;
    const send = useMutation({
        mutationFn: (body: { answer: string; comment?: string }) =>
            api(`/api/workflow-runs/${item.job.id}/answer`, { method: "POST", body }),
        onSuccess: () => client.invalidateQueries({ queryKey: keys.now(repo) }),
    });
    if (!wait) return null;
    const options = wait.options.map((option) =>
        typeof option === "string" ? { label: option, recommended: false } : option,
    );
    return (
        <div className="space-y-2">
            {wait.question && (
                <p className="text-sm whitespace-pre-wrap wrap-anywhere">{wait.question}</p>
            )}
            {wait.kind === "gate" ? (
                <>
                    <Textarea
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        placeholder={t("runs.wait.commentPlaceholder")}
                        aria-label={t("runs.wait.comment")}
                        className="min-h-14 bg-background"
                    />
                    <div className="flex flex-wrap gap-2">
                        {(["approve", "reject"] as const).map((choice) => (
                            <Button
                                key={choice}
                                size="sm"
                                variant={choice === "approve" ? "default" : "outline"}
                                className={cn(choice === "reject" && "text-destructive")}
                                disabled={send.isPending}
                                onClick={() =>
                                    send.mutate({
                                        answer: choice,
                                        ...(comment.trim() && { comment }),
                                    })
                                }
                            >
                                {choice === "approve" ? <CheckIcon /> : <XIcon />}
                                {t(`runs.wait.${choice}`)}
                            </Button>
                        ))}
                    </div>
                </>
            ) : (
                <>
                    {options.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {options.map((option) => (
                                <Button
                                    key={option.label}
                                    size="sm"
                                    variant={option.recommended ? "default" : "outline"}
                                    className="h-auto min-h-8 py-1 whitespace-normal wrap-anywhere"
                                    disabled={send.isPending}
                                    title={option.description}
                                    onClick={() => send.mutate({ answer: option.label })}
                                >
                                    {option.label}
                                </Button>
                            ))}
                        </div>
                    )}
                    <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (answer.trim()) send.mutate({ answer: answer.trim() });
                        }}
                    >
                        <Input
                            value={answer}
                            onChange={(e) => setAnswer(e.target.value)}
                            placeholder={t("runs.wait.answerPlaceholder")}
                            aria-label={t("runs.wait.answer")}
                            className="bg-background"
                        />
                        <Button
                            type="submit"
                            size="sm"
                            className="h-9"
                            disabled={!answer.trim() || send.isPending}
                        >
                            <SendIcon />
                            <span className="sr-only sm:not-sr-only">{t("runs.wait.send")}</span>
                        </Button>
                    </form>
                </>
            )}
            <FormError error={send.error} />
        </div>
    );
}

interface Actions {
    open: string;
    dismiss: () => void;
    snooze: (choice: Snooze) => void;
    restore?: () => void;
    copy: () => void;
    archive?: () => void;
    stop?: () => void;
}

function SnoozeItems({ snooze }: { snooze: (choice: Snooze) => void }) {
    const t = useTranslations("web");
    return SNOOZES.map((choice) => (
        <DropdownMenuItem key={choice} onSelect={() => snooze(choice)}>
            {t(`now.snooze.${choice}`)}
        </DropdownMenuItem>
    ));
}

function ItemMenu({ actions, title }: { actions: Actions; title: string }) {
    const t = useTranslations("web");
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={t("now.more", { title })}>
                    <EllipsisIcon />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
                <DropdownMenuItem asChild>
                    <Link to={actions.open}>
                        <ExternalLinkIcon />
                        {t("now.open")}
                    </Link>
                </DropdownMenuItem>
                {actions.restore ? (
                    <DropdownMenuItem onSelect={actions.restore}>
                        <Undo2Icon />
                        {t("now.restore")}
                    </DropdownMenuItem>
                ) : (
                    <>
                        <DropdownMenuItem onSelect={actions.dismiss}>
                            <XIcon />
                            {t("now.dismiss")}
                        </DropdownMenuItem>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>
                                <BellOffIcon />
                                {t("now.snoozeLabel")}
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent>
                                <SnoozeItems snooze={actions.snooze} />
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    </>
                )}
                <DropdownMenuItem onSelect={actions.copy}>
                    <LinkIcon />
                    {t("now.copyLink")}
                </DropdownMenuItem>
                {(actions.archive || actions.stop) && <DropdownMenuSeparator />}
                {actions.archive && (
                    <DropdownMenuItem onSelect={actions.archive}>
                        <ArchiveIcon />
                        {t("now.archive")}
                    </DropdownMenuItem>
                )}
                {actions.stop && (
                    <DropdownMenuItem variant="destructive" onSelect={actions.stop}>
                        <SquareIcon />
                        {t("now.stop")}
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

// On a phone a card slides left to show Snooze and Dismiss behind it; a tap elsewhere on it, or
// a slide back, hides them. A mouse never slides it: it has the ✕ and the menu.
function Swipe({
    actions,
    children,
}: {
    actions: Pick<Actions, "dismiss" | "snooze"> | null;
    children: ReactNode;
}) {
    const t = useTranslations("web");
    const [offset, setOffset] = useState(0);
    const [open, setOpen] = useState(false);
    // The finger's start, and where it moved the card last: a fast swipe lets go before a render.
    const drag = useRef<{ x: number; y: number; id: number; sliding: boolean; at: number } | null>(
        null,
    );
    if (!actions) return <>{children}</>;
    const down = (e: PointerEvent) => {
        if (e.pointerType === "mouse") return;
        drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, sliding: false, at: 0 };
    };
    const move = (e: PointerEvent) => {
        const at = drag.current;
        if (!at || at.id !== e.pointerId) return;
        const dx = e.clientX - at.x;
        if (!at.sliding) {
            // A vertical move scrolls the page; only a mostly horizontal one slides the card.
            if (Math.abs(e.clientY - at.y) > 10) {
                drag.current = null;
                return;
            }
            if (Math.abs(dx) < 8) return;
            at.sliding = true;
            // Keeps the slide when the finger leaves the card; a pointer already gone refuses it.
            try {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            } catch {}
        }
        at.at = swipeOffset(dx, open);
        setOffset(at.at);
    };
    const up = () => {
        const at = drag.current;
        drag.current = null;
        if (!at?.sliding) return;
        const opens = swipeOpens(at.at);
        setOpen(opens);
        setOffset(opens ? -SWIPE_ACTIONS_PX : 0);
    };
    const close = () => {
        setOpen(false);
        setOffset(0);
    };
    const dragging = drag.current?.sliding;
    return (
        <div className="relative overflow-hidden rounded-xl">
            <div
                className={cn("absolute inset-y-0 right-0 flex", offset === 0 && "invisible")}
                style={{ width: SWIPE_ACTIONS_PX }}
                aria-hidden={!open}
            >
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            tabIndex={open ? 0 : -1}
                            className="flex flex-1 flex-col items-center justify-center gap-1 bg-amber-500 text-xs font-medium text-white [&_svg]:size-4"
                        >
                            <BellOffIcon />
                            {t("now.snoozeLabel")}
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <SnoozeItems
                            snooze={(choice) => {
                                close();
                                actions.snooze(choice);
                            }}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
                <button
                    type="button"
                    tabIndex={open ? 0 : -1}
                    onClick={() => {
                        close();
                        actions.dismiss();
                    }}
                    className="flex flex-1 flex-col items-center justify-center gap-1 bg-destructive text-xs font-medium text-white [&_svg]:size-4"
                >
                    <XIcon />
                    {t("now.dismiss")}
                </button>
            </div>
            <div
                className={cn(
                    "relative touch-pan-y",
                    !dragging && "transition-transform duration-200 motion-reduce:transition-none",
                )}
                style={{ transform: `translateX(${offset}px)` }}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onClickCapture={(e) => {
                    if (!open) return;
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                }}
            >
                {children}
            </div>
        </div>
    );
}

function NowCard({ item, repo, actions }: { item: NowItem; repo: string; actions: Actions }) {
    const t = useTranslations("web");
    const format = useFormat();
    const kindLabel = useKindLabel();
    const { job } = item;
    const settled = item.section === "settled";
    const facts = [
        kindLabel(item),
        job.kind === "run" && job.node && item.kind !== "answer" ? job.node : null,
        item.kind === "answer" ? item.wait?.label : null,
        t("now.since", { when: format.relative(item.since) }),
    ].filter((fact): fact is string => !!fact);
    return (
        <Swipe actions={actions.restore ? null : actions}>
            <article
                className={cn(
                    "group flex gap-3 rounded-xl border bg-card p-3 shadow-xs sm:p-4",
                    settled && "border-dashed bg-card/60",
                )}
            >
                <ItemIcon item={item} />
                <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                            <h3
                                className={cn(
                                    "text-sm wrap-anywhere",
                                    job.unread && !settled ? "font-semibold" : "font-medium",
                                )}
                            >
                                <Link
                                    to={actions.open}
                                    className="underline-offset-4 outline-none hover:underline focus-visible:underline"
                                >
                                    {job.title}
                                </Link>
                            </h3>
                            <p className="text-xs text-muted-foreground">
                                {job.agent && (
                                    <AgentMark
                                        agent={job.agent}
                                        className="mr-1.5 inline size-3 align-[-2px]"
                                    />
                                )}
                                {facts.join(" · ")}
                            </p>
                        </div>
                        <div className="-mt-1 -mr-1 flex shrink-0 items-center">
                            {!actions.restore && (
                                <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t("now.dismissItem", { title: job.title })}
                                    className="pointer-coarse:hidden"
                                    onClick={actions.dismiss}
                                >
                                    <XIcon />
                                </Button>
                            )}
                            <ItemMenu actions={actions} title={job.title} />
                        </div>
                    </div>
                    {settled && item.settled && (
                        <Badge variant="secondary">{t(`now.settled.${item.settled}`)}</Badge>
                    )}
                    {item.kind === "answer" && !settled && <Answer item={item} repo={repo} />}
                    {job.error && (
                        <p className="font-mono text-xs break-all text-destructive">{job.error}</p>
                    )}
                    {item.kind === "work" && job.activity && (
                        <p
                            aria-live="off"
                            className="truncate font-mono text-xs text-muted-foreground"
                        >
                            {job.activity}
                        </p>
                    )}
                    {job.pr && item.kind !== "answer" && <RefChip reference={job.pr} label />}
                </div>
            </article>
        </Swipe>
    );
}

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
        <section className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
                {title}
                <Badge variant="secondary" className="tabular-nums">
                    {count}
                </Badge>
            </h2>
            {children}
        </section>
    );
}

// A list that starts folded: the probably handled and the snoozed.
function Folded({
    title,
    hint,
    count,
    action,
    children,
}: {
    title: string;
    hint: string;
    count: number;
    action?: ReactNode;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(false);
    if (!count) return null;
    return (
        <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    variant="ghost"
                    size="sm"
                    className="-ml-2"
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                >
                    <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
                    {title}
                    <Badge variant="outline" className="tabular-nums">
                        {count}
                    </Badge>
                </Button>
                {open && action}
            </div>
            {open && (
                <>
                    <Alert variant="info" role="note">
                        <InfoIcon />
                        <AlertDescription>{hint}</AlertDescription>
                    </Alert>
                    {children}
                </>
            )}
        </section>
    );
}

function NowView({ repo, list }: { repo: string; list: NowList }) {
    const t = useTranslations("web");
    const format = useFormat();
    const toast = useToast();
    const client = useQueryClient();
    const act = useNowAction(repo);
    const archive = useArchive();
    const stop = useMutation({
        mutationFn: (item: NowItem) =>
            api(
                item.job.kind === "task"
                    ? `/api/tasks/${item.job.step}/cancel`
                    : `/api/workflow-runs/${item.job.id}/cancel`,
                { method: "POST" },
            ),
        onSettled: () => client.invalidateQueries({ queryKey: keys.now(repo) }),
    });
    const failed = act.error ?? archive.error ?? stop.error;
    const restore = (key: string) => act.mutate({ action: "restore", key });
    const actionsOf = (item: NowItem, snoozed = false): Actions => {
        const title = item.job.title;
        const href = itemHref(item);
        const finished = !ACTIVE.has(item.job.status);
        return {
            open: href,
            dismiss: () =>
                act.mutate(
                    { action: "dismiss", key: item.key },
                    {
                        onSuccess: () =>
                            toast({
                                message: t("now.toast.dismissed", { title }),
                                undo: () => restore(item.key),
                            }),
                    },
                ),
            snooze: (choice) => {
                const until = snoozeUntil(choice, new Date()).toISOString();
                act.mutate(
                    { action: "snooze", key: item.key, until },
                    {
                        onSuccess: () =>
                            toast({
                                message: t("now.toast.snoozed", {
                                    title,
                                    when: format.dateTime(until),
                                }),
                                undo: () => restore(item.key),
                            }),
                    },
                );
            },
            ...(snoozed && {
                restore: () =>
                    act.mutate(
                        { action: "restore", key: item.key },
                        {
                            onSuccess: () => toast({ message: t("now.toast.restored", { title }) }),
                        },
                    ),
            }),
            copy: () =>
                void navigator.clipboard
                    .writeText(new URL(href, window.location.origin).toString())
                    .then(() => toast({ message: t("now.toast.copied") })),
            ...(item.job.kind === "task" &&
                finished && {
                    archive: () =>
                        archive.mutate(
                            { id: item.job.id, archived: true },
                            {
                                onSuccess: () => {
                                    void client.invalidateQueries({ queryKey: keys.now(repo) });
                                    toast({
                                        message: t("now.toast.archived", { title }),
                                        undo: () =>
                                            archive.mutate(
                                                { id: item.job.id, archived: false },
                                                {
                                                    onSuccess: () =>
                                                        client.invalidateQueries({
                                                            queryKey: keys.now(repo),
                                                        }),
                                                },
                                            ),
                                    });
                                },
                            },
                        ),
                }),
            // Stopping cannot be taken back once sent: it waits for its toast to go.
            ...(!finished && {
                stop: () =>
                    toast({
                        message: t("now.toast.stopping", { title }),
                        commit: () => stop.mutate(item),
                    }),
            }),
        };
    };
    const card = (item: NowItem, snoozed = false) => (
        <li key={item.key}>
            <NowCard item={item} repo={repo} actions={actionsOf(item, snoozed)} />
        </li>
    );
    // One by one, so a failure stops the rest; what was dismissed by then can still be undone.
    // The mutation keeps the error, which the page shows.
    const each = async (action: "dismiss" | "restore", keys: string[]) => {
        const done: string[] = [];
        for (const key of keys) {
            try {
                await act.mutateAsync({ action, key });
            } catch {
                break;
            }
            done.push(key);
        }
        return done;
    };
    const dismissAll = async () => {
        const dismissed = await each(
            "dismiss",
            list.settled.map((item) => item.key),
        );
        if (dismissed.length)
            toast({
                message: t("now.toast.dismissedAll", { count: dismissed.length }),
                undo: () => void each("restore", dismissed),
            });
    };
    return (
        <div className="mx-auto w-full max-w-3xl space-y-8 pb-24">
            <FormError error={failed} />
            <Section title={t("now.needs")} count={list.needs.length}>
                {list.needs.length ? (
                    <ul className="space-y-2">{list.needs.map((item) => card(item))}</ul>
                ) : (
                    <EmptyState
                        icon={<InboxIcon />}
                        title={t("now.emptyNeeds")}
                        description={t("now.emptyNeedsHint")}
                    />
                )}
            </Section>
            <Folded
                title={t("now.settledTitle")}
                hint={t("now.settledHint")}
                count={list.settled.length}
                action={
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={act.isPending}
                        onClick={() => void dismissAll()}
                    >
                        <XIcon />
                        {t("now.dismissAll")}
                    </Button>
                }
            >
                <ul className="space-y-2">{list.settled.map((item) => card(item))}</ul>
            </Folded>
            <Section title={t("now.progress")} count={list.progress.length}>
                {list.progress.length ? (
                    <ul className="space-y-2">{list.progress.map((item) => card(item))}</ul>
                ) : (
                    <EmptyState icon={<CircleCheckIcon />} title={t("now.emptyProgress")} />
                )}
            </Section>
            <Folded
                title={t("now.snoozedTitle")}
                hint={t("now.snoozedHint")}
                count={list.snoozed.length}
            >
                <ul className="space-y-2">
                    {list.snoozed.map((item) => (
                        <li key={item.key} className="space-y-1">
                            <NowCard item={item} repo={repo} actions={actionsOf(item, true)} />
                            <p className="px-1 text-xs text-muted-foreground">
                                {t("now.backAt", { when: format.dateTime(item.until) })}
                            </p>
                        </li>
                    ))}
                </ul>
            </Folded>
        </div>
    );
}

export function NowPage() {
    const t = useTranslations("web");
    const { id = "" } = useParams();
    const now = useNow(id);
    return (
        <ToastProvider>
            <PageHeader title={t("now.title")} description={t("now.description", { repo: id })} />
            {now.isError ? (
                <ErrorState error={now.error} onRetry={() => now.refetch()} />
            ) : !now.data ? (
                <Loading>
                    <NowSkeleton />
                </Loading>
            ) : (
                <NowView repo={id} list={now.data} />
            )}
        </ToastProvider>
    );
}
