import {
    ArrowRightLeftIcon,
    CheckIcon,
    CircleHelpIcon,
    GitMergeIcon,
    ListChecksIcon,
    PencilIcon,
    PlusIcon,
    TargetIcon,
    Trash2Icon,
    XIcon,
    ZapIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { FormError } from "@/components/page";
import { RefChip } from "@/components/ref-chip";
import { GoalStateIcon } from "@/components/spaces/labels";
import { STATUS_DOT } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import { useFileTask, useGoalMemory } from "@/lib/space-queries";
import {
    activeGoals,
    type Change,
    cardAnchor,
    cardKindKey,
    finishedGoalsPath,
    goalPath,
    questionAnchor,
    spacePath,
    type WaitingItem,
    waitingOf,
} from "@/lib/spaces";
import type { GoalAutomationView, GoalMemoryEntry, GoalView, TrackedTask } from "@/lib/types";
import { cn } from "@/lib/utils";
import { GOAL_MEMORY_KEY, GOAL_MEMORY_TEXT_MAX } from "../../../../src/limits.ts";

export function Block({
    title,
    action,
    children,
}: {
    title: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="space-y-2">
            <div className="flex min-h-7 items-center justify-between gap-2">
                <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {title}
                </h2>
                {action}
            </div>
            {children}
        </section>
    );
}

const Quiet = ({ children }: { children: ReactNode }) => (
    <p className="text-sm text-muted-foreground">{children}</p>
);

const ROW =
    "-mx-1.5 flex items-start gap-2 rounded-md px-1.5 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50";

// What waits for the person anywhere in the workspace: each card and question, with the chat
// it is in, opened at it.
export function WaitingList({
    space,
    items,
    goals,
}: {
    space: string;
    items: WaitingItem[];
    goals: GoalView[];
}) {
    const t = useTranslations("web");
    if (!items.length) return <Quiet>{t("spaces.aside.nothingWaits")}</Quiet>;
    const title = (id: string | null) =>
        id ? (goals.find((g) => g.id === id)?.title ?? id) : t("spaces.aside.workspaceChat");
    return (
        <ul className="space-y-1">
            {items.map((item) => {
                const goal = item.kind === "card" ? item.card.goal : item.question.goal;
                const anchor =
                    item.kind === "card"
                        ? cardAnchor(item.card.id)
                        : questionAnchor(item.question.id);
                const to = `${goal ? goalPath(space, goal) : spacePath(space)}#${anchor}`;
                const Icon =
                    item.kind === "question"
                        ? CircleHelpIcon
                        : item.card.kind === "merge"
                          ? GitMergeIcon
                          : item.card.kind === "automation"
                            ? ZapIcon
                            : item.card.kind === "move"
                              ? ArrowRightLeftIcon
                              : TargetIcon;
                const what =
                    item.kind === "question"
                        ? item.question.question
                        : item.card.title || item.card.target;
                const kind =
                    item.kind === "question"
                        ? t("spaces.question.title")
                        : t(`spaces.card.kind.${cardKindKey(item.card)}`);
                return (
                    <li
                        key={`${item.kind}:${item.kind === "card" ? item.card.id : item.question.id}`}
                    >
                        <Link to={to} className={ROW}>
                            <Icon className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
                            <span className="grid min-w-0 gap-0.5">
                                <span className="line-clamp-2 text-sm wrap-anywhere">{what}</span>
                                <span className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
                                    {kind} · {title(goal)}
                                </span>
                            </span>
                        </Link>
                    </li>
                );
            })}
        </ul>
    );
}

// What changed since the person last opened the workspace.
export function ChangesList({
    space,
    since,
    changes,
}: {
    space: string;
    since: string | null;
    changes: Change[];
}) {
    const t = useTranslations("web");
    const format = useFormat();
    if (!since) return <Quiet>{t("spaces.aside.firstVisit")}</Quiet>;
    if (!changes.length) return <Quiet>{t("spaces.aside.noChanges")}</Quiet>;
    return (
        <ul className="space-y-1">
            {changes.map((change) => {
                if (change.kind === "task")
                    return (
                        <li key={`task:${change.task.task}`}>
                            <Link to={`/tasks/${change.task.task}`} className={ROW}>
                                <span
                                    className={cn(
                                        "mt-1.5 size-1.5 shrink-0 rounded-full",
                                        STATUS_DOT[change.task.status],
                                    )}
                                />
                                <span className="grid min-w-0 gap-0.5">
                                    <span className="text-sm wrap-anywhere">
                                        {change.task.title}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {t(`spaces.change.task.${change.task.status}`)} ·{" "}
                                        {format.relative(change.at)}
                                    </span>
                                </span>
                            </Link>
                        </li>
                    );
                return (
                    <li key={`${change.kind}:${change.goal.id}`}>
                        <Link to={goalPath(space, change.goal.id)} className={ROW}>
                            <GoalStateIcon
                                state={change.goal.state}
                                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                            />
                            <span className="grid min-w-0 gap-0.5">
                                <span className="line-clamp-2 text-sm wrap-anywhere">
                                    {change.goal.title}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {change.kind === "goal"
                                        ? t("spaces.change.newGoal")
                                        : t(`spaces.change.state.${change.goal.state}`)}{" "}
                                    · {format.relative(change.at)}
                                </span>
                            </span>
                        </Link>
                    </li>
                );
            })}
        </ul>
    );
}

// The goals still at work, each with what waits in it, and the finished ones on their page.
export function GoalsList({ space, goals }: { space: string; goals: GoalView[] }) {
    const t = useTranslations("web");
    const active = activeGoals(goals);
    const finished = goals.length - active.length;
    return (
        <div className="space-y-1">
            {active.length ? (
                <ul className="space-y-1">
                    {active.map((goal) => {
                        const waiting = waitingOf(goal);
                        return (
                            <li key={goal.id}>
                                <Link to={goalPath(space, goal.id)} className={ROW}>
                                    <GoalStateIcon
                                        state={goal.state}
                                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                                    />
                                    <span
                                        title={goal.title}
                                        className="line-clamp-2 min-w-0 flex-1 text-sm wrap-anywhere"
                                    >
                                        {goal.title}
                                    </span>
                                    {waiting > 0 && (
                                        <Badge
                                            variant="info"
                                            aria-label={t("spaces.needsYou", { count: waiting })}
                                        >
                                            {waiting}
                                        </Badge>
                                    )}
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <Quiet>{t("spaces.noGoals")}</Quiet>
            )}
            {finished > 0 && (
                <Link
                    to={finishedGoalsPath(space)}
                    className="inline-block text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                    {t("spaces.finished.count", { count: finished })}
                </Link>
            )}
        </div>
    );
}

// Where a task the workspace files may go: another open goal, or under none.
function MoveTask({ space, task, goals }: { space: string; task: TrackedTask; goals: GoalView[] }) {
    const t = useTranslations("web");
    const file = useFileTask(space);
    const targets = goals.filter((g) => g.state === "open" && g.id !== task.goal);
    if (!targets.length && task.goal === null) return null;
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={file.isPending}
                        aria-label={t("spaces.aside.moveTask", { task: task.title })}
                        title={t("spaces.route.move")}
                        className="shrink-0 text-muted-foreground"
                    >
                        {file.isPending ? <Spinner /> : <ArrowRightLeftIcon />}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-w-72">
                    <DropdownMenuLabel>{t("spaces.route.moveTo")}</DropdownMenuLabel>
                    {targets.map((goal) => (
                        <DropdownMenuItem
                            key={goal.id}
                            onSelect={() =>
                                file.mutate({ task: task.task, from: task.goal, to: goal.id })
                            }
                        >
                            <TargetIcon />
                            <span className="wrap-anywhere">{goal.title}</span>
                        </DropdownMenuItem>
                    ))}
                    {task.goal !== null && (
                        <>
                            {targets.length > 0 && <DropdownMenuSeparator />}
                            <DropdownMenuItem
                                onSelect={() =>
                                    file.mutate({ task: task.task, from: task.goal, to: null })
                                }
                            >
                                <ListChecksIcon />
                                {t("spaces.route.toQuick")}
                            </DropdownMenuItem>
                        </>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            {file.error ? (
                <div className="basis-full px-2">
                    <FormError error={file.error} />
                </div>
            ) : null}
        </>
    );
}

const RUNNING = new Set(["queued", "running"]);

// The tasks of a goal (or the quick tasks under none): those at work first, then the latest,
// each with its state, pull request and Move.
export function TasksList({
    space,
    tasks,
    goals,
    empty,
}: {
    space: string;
    tasks: TrackedTask[];
    goals: GoalView[];
    empty: string;
}) {
    const t = useTranslations("web");
    if (!tasks.length) return <Quiet>{empty}</Quiet>;
    const ordered = [...tasks].sort(
        (a, b) =>
            Number(RUNNING.has(b.status)) - Number(RUNNING.has(a.status)) ||
            b.updatedAt.localeCompare(a.updatedAt),
    );
    return (
        <ul className="space-y-1">
            {ordered.map((task) => (
                <li key={task.task} className="flex flex-wrap items-start gap-1">
                    <Link to={`/tasks/${task.task}`} className={cn(ROW, "min-w-0 flex-1")}>
                        <span
                            role="img"
                            aria-label={t(`status.${task.status}`)}
                            className={cn(
                                "mt-1.5 size-1.5 shrink-0 rounded-full",
                                STATUS_DOT[task.status],
                            )}
                        />
                        <span className="grid min-w-0 gap-0.5">
                            <span className="text-sm wrap-anywhere">{task.title}</span>
                            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                                {t(`status.${task.status}`)} ·
                                <span className="font-mono break-all">{task.repo}</span>
                                {task.pr && <RefChip reference={task.pr} />}
                            </span>
                        </span>
                    </Link>
                    <MoveTask space={space} task={task} goals={goals} />
                </li>
            ))}
        </ul>
    );
}

// A goal's memory: the few entries its agent keeps in mind in every turn, by key, which the
// person reads, adds, changes and drops here.
export function MemoryBlock({
    space,
    goal,
    entries,
    open,
}: {
    space: string;
    goal: string;
    entries: GoalMemoryEntry[];
    open: boolean;
}) {
    const t = useTranslations("web");
    return (
        <MemoryEditor
            entries={entries}
            memory={useGoalMemory(space, goal)}
            open={open}
            empty={t("spaces.memory.empty")}
            frame={(action, body) => (
                <Block title={t("spaces.memory.title")} action={action}>
                    {body}
                </Block>
            )}
        />
    );
}

type MemoryActions = Pick<ReturnType<typeof useGoalMemory>, "set" | "remove">;

// Entries of a memory (a goal's, or the one a workspace's chats share) to read, add, change and
// drop; `frame` places the add button and the list.
export function MemoryEditor({
    entries,
    memory,
    open,
    empty,
    frame,
}: {
    entries: GoalMemoryEntry[];
    memory: MemoryActions;
    open: boolean;
    empty: string;
    frame: (action: ReactNode, body: ReactNode) => ReactNode;
}) {
    const t = useTranslations("web");
    const [editing, setEditing] = useState<string | null>(null);
    const [key, setKey] = useState("");
    const [text, setText] = useState("");
    const start = (entry: GoalMemoryEntry | null) => {
        memory.set.reset();
        setEditing(entry ? entry.key : "");
        setKey(entry?.key ?? "");
        setText(entry?.text ?? "");
    };
    const validKey = GOAL_MEMORY_KEY.test(key);
    const save = () =>
        memory.set.mutate({ key, text: text.trim() }, { onSuccess: () => setEditing(null) });
    const form = (
        <form
            className="space-y-2 rounded-lg border bg-card p-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (validKey && text.trim()) save();
            }}
        >
            <Input
                value={key}
                disabled={editing !== ""}
                onChange={(event) => setKey(event.target.value.toLowerCase())}
                aria-label={t("spaces.memory.key")}
                placeholder={t("spaces.memory.keyPlaceholder")}
                className="h-8 font-mono text-xs"
            />
            <Input
                value={text}
                maxLength={GOAL_MEMORY_TEXT_MAX}
                onChange={(event) => setText(event.target.value)}
                aria-label={t("spaces.memory.text")}
                placeholder={t("spaces.memory.textPlaceholder")}
                className="h-8 text-sm"
                autoFocus
            />
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="submit"
                    size="xs"
                    disabled={!validKey || !text.trim() || memory.set.isPending}
                >
                    {memory.set.isPending ? <Spinner /> : <CheckIcon />}
                    {t("common.save")}
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(null)}>
                    <XIcon />
                    {t("common.cancel")}
                </Button>
            </div>
            <FormError error={memory.set.error} />
        </form>
    );
    return frame(
        open && editing === null && (
            <Button variant="ghost" size="xs" onClick={() => start(null)}>
                <PlusIcon />
                {t("spaces.memory.add")}
            </Button>
        ),
        <>
            {editing === "" && form}
            {entries.length ? (
                <ul className="space-y-1.5">
                    {entries.map((entry) =>
                        editing === entry.key ? (
                            <li key={entry.key}>{form}</li>
                        ) : (
                            <li key={entry.key} className="group flex items-start gap-1">
                                <span className="grid min-w-0 flex-1 gap-0.5">
                                    <code className="font-mono text-xs break-all text-muted-foreground">
                                        {entry.key}
                                        {entry.byAgent && ` · ${t("spaces.memory.byAgent")}`}
                                    </code>
                                    <span className="text-sm wrap-anywhere">{entry.text}</span>
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t("spaces.memory.edit", { key: entry.key })}
                                    onClick={() => start(entry)}
                                >
                                    <PencilIcon />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t("spaces.memory.remove", { key: entry.key })}
                                    disabled={memory.remove.isPending}
                                    onClick={() => memory.remove.mutate(entry.key)}
                                >
                                    <Trash2Icon />
                                </Button>
                            </li>
                        ),
                    )}
                </ul>
            ) : (
                editing === null && <Quiet>{empty}</Quiet>
            )}
            <FormError error={memory.remove.error} />
        </>,
    );
}

// The automations that serve a goal, each on or off (a pause turned them off).
export function AutomationsList({ list }: { list: GoalAutomationView[] }) {
    const t = useTranslations("web");
    if (!list.length) return <Quiet>{t("spaces.automations.empty")}</Quiet>;
    return (
        <ul className="space-y-1">
            {list.map((automation) => (
                <li key={automation.automation} className="flex items-center gap-2">
                    <ZapIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 text-sm wrap-anywhere">{automation.name}</span>
                    <Badge variant={automation.enabled ? "constructive" : "secondary"}>
                        {t(
                            automation.enabled
                                ? "spaces.automations.on"
                                : automation.pausedWithGoal
                                  ? "spaces.automations.pausedWithGoal"
                                  : "spaces.automations.off",
                        )}
                    </Badge>
                </li>
            ))}
        </ul>
    );
}
