import { CheckIcon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { FormError } from "@/components/page";
import { RefChip } from "@/components/ref-chip";
import { STATUS_DOT } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { useSpaceMemory } from "@/lib/space-queries";
import type { GoalMemoryEntry, TrackedTask } from "@/lib/types";
import { cn } from "@/lib/utils";
import { GOAL_MEMORY_KEY, GOAL_MEMORY_TEXT_MAX } from "../../../../src/limits.ts";

// The pieces of a manager's Watching panel and settings: a titled block, the tasks it started or
// follows, and the memory it keeps in mind in every turn.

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

const RUNNING = new Set(["queued", "running"]);

// The tasks a manager started or follows: those at work first, then the latest, each with its
// state, project and pull request.
export function TasksList({ tasks, empty }: { tasks: TrackedTask[]; empty: string }) {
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
                <li key={task.task}>
                    <Link to={`/tasks/${task.task}`} className={ROW}>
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
                </li>
            ))}
        </ul>
    );
}

type MemoryActions = Pick<ReturnType<typeof useSpaceMemory>, "set" | "remove">;

// The entries of a manager's memory to read, add, change and drop; `frame` places the add button
// and the list.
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
