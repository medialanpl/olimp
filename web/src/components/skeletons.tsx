import type { ReactNode } from "react";
import { Loading } from "@/components/page";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// Keys for repeated placeholders: a number of its own, so no array index becomes a key.
export const times = (count: number) => Array.from({ length: count }, (_, n) => n);

const WIDTHS = ["w-full", "w-11/12", "w-4/5", "w-full", "w-2/3"];

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
    return (
        <div className={cn("space-y-2", className)}>
            {times(lines).map((line) => (
                <Skeleton
                    key={line}
                    className={cn("h-4", line === lines - 1 ? "w-1/2" : WIDTHS[line % 5])}
                />
            ))}
        </div>
    );
}

export function PageHeaderSkeleton({
    description = true,
    actions = 0,
}: {
    description?: boolean;
    actions?: number;
}) {
    return (
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-2">
                <Skeleton className="h-7 w-48 sm:h-8" />
                {description && <Skeleton className="h-4 w-80 max-w-full" />}
            </div>
            {actions > 0 && (
                <div className="flex shrink-0 gap-2">
                    {times(actions).map((action) => (
                        <Skeleton key={action} className="h-9 w-28 rounded-4xl" />
                    ))}
                </div>
            )}
        </div>
    );
}

// The DataTable: its toolbar, the bordered table with a header row, then the rows; className
// goes to the table's frame.
export function TableSkeleton({
    columns = 4,
    rows = 5,
    toolbar = true,
    className,
}: {
    columns?: number;
    rows?: number;
    toolbar?: boolean;
    className?: string;
}) {
    return (
        <div className="flex flex-col gap-4">
            {toolbar && (
                <div className="flex items-center gap-2">
                    <Skeleton className="h-9 w-full rounded-3xl sm:w-56" />
                    <Skeleton className="ml-auto h-9 w-24 rounded-4xl" />
                </div>
            )}
            <div className={cn("overflow-hidden rounded-md border", className)}>
                <div className="flex h-10 items-center gap-6 border-b px-2">
                    {times(columns).map((column) => (
                        <Skeleton key={column} className="h-3 flex-1 first:flex-[2]" />
                    ))}
                </div>
                {times(rows).map((row) => (
                    <div
                        key={row}
                        className="flex h-12 items-center gap-6 border-b px-2 last:border-0"
                    >
                        {times(columns).map((column) => (
                            <Skeleton key={column} className="h-4 flex-1 first:flex-[2]" />
                        ))}
                    </div>
                ))}
            </div>
        </div>
    );
}

// A labelled form control: the label, then an input, select or button of the default height.
export function FieldSkeleton({ className }: { className?: string }) {
    return (
        <div className={cn("space-y-2", className)}>
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-9 w-full rounded-3xl" />
        </div>
    );
}

// The Stat tile of page.tsx, with its note when the tile has one.
export function StatSkeleton({ hint = false }: { hint?: boolean }) {
    return (
        <Card className="gap-1 py-4">
            <CardHeader className="gap-2 px-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-8 w-20" />
            </CardHeader>
            {hint && (
                <CardContent className="px-4">
                    <Skeleton className="h-3 w-32" />
                </CardContent>
            )}
        </Card>
    );
}

// A card with a title, a description and lines of content; children replace the lines.
export function CardSkeleton({
    lines = 3,
    description = true,
    className,
    children,
}: {
    lines?: number;
    description?: boolean;
    className?: string;
    children?: ReactNode;
}) {
    return (
        <Card className={className}>
            <CardHeader className="gap-2">
                <Skeleton className="h-5 w-40" />
                {description && <Skeleton className="h-4 w-64 max-w-full" />}
            </CardHeader>
            <CardContent>{children ?? <SkeletonText lines={lines} />}</CardContent>
        </Card>
    );
}

// The Now page: a section heading with its count, then cards with an icon tile, a title, a line
// of facts and the card's buttons.
export function NowSkeleton() {
    return (
        <div className="mx-auto w-full max-w-3xl space-y-8">
            {[3, 2].map((cards) => (
                <div key={cards} className="space-y-3">
                    <div className="flex items-center gap-2">
                        <Skeleton className="h-4 w-28" />
                        <Skeleton className="h-5 w-7 rounded-full" />
                    </div>
                    {times(cards).map((n) => (
                        <div key={n} className="flex gap-3 rounded-xl border bg-card p-3 sm:p-4">
                            <Skeleton className="size-9 shrink-0 rounded-lg" />
                            <div className="min-w-0 flex-1 space-y-2">
                                <Skeleton className="h-4 w-3/5" />
                                <Skeleton className="h-3 w-2/5" />
                            </div>
                            <Skeleton className="size-8 shrink-0 rounded-full" />
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}

// The JobPage shell of a task or a run: the header, the underlined tabs, then the first tab.
export function JobPageSkeleton() {
    return (
        <Loading className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 space-y-3 border-b px-4 pt-3 md:px-6">
                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                        <Skeleton className="h-7 w-72 max-w-full" />
                        <Skeleton className="h-5 w-20" />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                        <div className="flex gap-2">
                            <Skeleton className="h-5 w-24" />
                            <Skeleton className="h-5 w-32" />
                        </div>
                        <Skeleton className="h-4 w-40" />
                    </div>
                </div>
                <div className="flex gap-5 pb-2">
                    {times(4).map((tab) => (
                        <Skeleton key={tab} className="h-5 w-16" />
                    ))}
                </div>
            </div>
            <div className="space-y-4 px-4 py-5 md:px-6">
                <SkeletonText lines={4} />
                <SkeletonText lines={3} />
            </div>
        </Loading>
    );
}

// The compare page: the header, then a card per variant; in its own chunk, so it lives here.
export function CompareSkeleton() {
    return (
        <Loading>
            <PageHeaderSkeleton />
            <div className="grid gap-4 lg:grid-cols-2">
                <CardSkeleton lines={6} />
                <CardSkeleton lines={6} />
            </div>
        </Loading>
    );
}

// A task's terminal: its tab strip over the shell; the panel's chunk shows it before xterm loads.
export function TerminalSkeleton({ className }: { className?: string }) {
    return (
        <Loading
            className={cn(
                "flex h-[calc(100dvh-13rem)] min-h-[24rem] flex-col overflow-hidden rounded-xl border bg-card",
                className,
            )}
        >
            <div className="flex items-center gap-2 border-b px-3 py-1.5">
                <Skeleton className="size-4" />
                <Skeleton className="h-6 w-28 rounded-md" />
                <Skeleton className="size-6 rounded-4xl" />
                <Skeleton className="ml-auto h-4 w-64" />
                <Skeleton className="h-6 w-16 rounded-4xl" />
            </div>
            <div className="space-y-2 p-3">
                <Skeleton className="h-4 w-96 max-w-full" />
                <Skeleton className="h-4 w-48" />
            </div>
        </Loading>
    );
}

// A manager's chat: its header, answers and cards in the chat, the composer, and the side panel.
export function ManagerChatSkeleton() {
    return (
        <Loading className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3 md:px-6">
                    <Skeleton className="size-10 rounded-[22%]" />
                    <div className="flex-1 space-y-2">
                        <Skeleton className="h-5 w-40" />
                        <Skeleton className="h-3.5 w-64 max-w-full" />
                    </div>
                    <Skeleton className="h-8 w-28 rounded-4xl" />
                </div>
                <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 md:px-6">
                    <ManagerMessagesSkeleton />
                </div>
                <div className="mx-auto w-full max-w-3xl px-4 pb-4 md:px-6">
                    <Skeleton className="h-24 w-full rounded-2xl" />
                </div>
            </div>
            <div className="hidden w-80 shrink-0 space-y-6 border-l p-5 lg:block">
                {times(3).map((block) => (
                    <div key={block} className="space-y-2">
                        <Skeleton className="h-3 w-24" />
                        <SkeletonText lines={2} />
                    </div>
                ))}
            </div>
        </Loading>
    );
}

// The messages of a manager's chat: a person's bubble, an answer beside the avatar, a card.
export function ManagerMessagesSkeleton() {
    return (
        <div className="space-y-8">
            <div className="flex justify-end">
                <Skeleton className="h-12 w-2/3 rounded-2xl" />
            </div>
            <div className="flex gap-3">
                <Skeleton className="size-8 shrink-0 rounded-[22%]" />
                <SkeletonText lines={3} className="flex-1" />
            </div>
            <Skeleton className="h-36 w-full rounded-xl" />
        </div>
    );
}

// A list of manager cards: the avatar, the name and its state.
export function ManagerCardsSkeleton({ count = 3 }: { count?: number }) {
    return (
        <Loading className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {times(count).map((card) => (
                <div key={card} className="flex items-center gap-3 rounded-xl border bg-card p-4">
                    <Skeleton className="size-10 rounded-[22%]" />
                    <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-40" />
                    </div>
                </div>
            ))}
        </Loading>
    );
}

// Cards in a column, as on the managers' Now.
export function ManagerItemsSkeleton({ count = 2 }: { count?: number }) {
    return (
        <Loading className="space-y-3">
            {times(count).map((card) => (
                <div key={card} className="space-y-3 rounded-xl border bg-card p-4">
                    <div className="flex items-center gap-3">
                        <Skeleton className="size-7 rounded-md" />
                        <Skeleton className="h-4 w-56 max-w-full" />
                    </div>
                    <SkeletonText lines={2} />
                    <div className="flex gap-2">
                        <Skeleton className="h-8 w-24 rounded-4xl" />
                        <Skeleton className="h-8 w-20 rounded-4xl" />
                    </div>
                </div>
            ))}
        </Loading>
    );
}
