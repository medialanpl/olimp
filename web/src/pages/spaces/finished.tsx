import type { CellData, Column } from "@tanstack/react-table";
import { CheckCheckIcon, MessageSquareIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, FormError, PageHeader } from "@/components/page";
import { PageHeaderSkeleton, TableSkeleton } from "@/components/skeletons";
import { GoalStateDialog } from "@/components/spaces/goal-state";
import { GoalStateBadge } from "@/components/spaces/labels";
import { ColumnHead, useTableLabels } from "@/components/table-labels";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef, DataTableFeatures } from "@/components/ui/data-table-features";
import { DataTableRowActions } from "@/components/ui/data-table-row-actions";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import { useDeleteGoal, useSpace } from "@/lib/space-queries";
import { finishedGoals, goalPath } from "@/lib/spaces";
import type { GoalView } from "@/lib/types";

const COLUMN_NAMES = ["goal", "state", "finished", "tasks"] as const;

function Head<TValue extends CellData>({
    column,
    name,
    end,
}: {
    column: Column<DataTableFeatures, GoalView, TValue>;
    name: (typeof COLUMN_NAMES)[number];
    end?: boolean;
}) {
    const t = useTranslations("web");
    return <ColumnHead column={column} title={t(`spaces.finished.columns.${name}`)} end={end} />;
}

function WhenCell({ iso }: { iso: string }) {
    const format = useFormat();
    return (
        <span className="block text-right text-xs whitespace-nowrap text-muted-foreground">
            {format.dateTime(iso)}
        </span>
    );
}

interface RowActions {
    onReopen: (goal: GoalView) => void;
    onDelete: (goal: GoalView) => void;
}

function ActionsCell({ goal, onReopen, onDelete }: { goal: GoalView } & RowActions) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    return (
        <DataTableRowActions label={t("spaces.finished.actions", { title: goal.title })}>
            <DropdownMenuItem onSelect={() => navigate(goalPath(goal.space, goal.id))}>
                <MessageSquareIcon />
                {t("spaces.settings.openChat")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onReopen(goal)}>
                <RotateCcwIcon />
                {t("spaces.goalAction.reopen")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(goal)}>
                <Trash2Icon />
                {t("spaces.goalSettings.delete")}
            </DropdownMenuItem>
        </DataTableRowActions>
    );
}

function columns(actions: RowActions): DataTableColumnDef<GoalView>[] {
    return [
        { id: "search", accessorFn: (g) => `${g.title} ${g.purpose}`, enableHiding: false },
        {
            id: "goal",
            accessorKey: "title",
            enableHiding: false,
            header: ({ column }) => <Head column={column} name="goal" />,
            cell: ({ row }) => (
                <span className="block py-1 font-medium wrap-anywhere">{row.original.title}</span>
            ),
        },
        {
            id: "state",
            accessorKey: "state",
            header: ({ column }) => <Head column={column} name="state" />,
            cell: ({ row }) => <GoalStateBadge state={row.original.state} />,
        },
        {
            id: "tasks",
            accessorKey: "tasks",
            header: ({ column }) => <Head column={column} name="tasks" />,
            cell: ({ row }) => <span className="text-sm tabular-nums">{row.original.tasks}</span>,
        },
        {
            id: "finished",
            accessorFn: (g) => g.stateChangedAt ?? g.updatedAt,
            header: ({ column }) => <Head column={column} name="finished" end />,
            cell: ({ row }) => (
                <WhenCell iso={row.original.stateChangedAt ?? row.original.updatedAt} />
            ),
        },
        {
            id: "actions",
            enableHiding: false,
            cell: ({ row }) => <ActionsCell goal={row.original} {...actions} />,
        },
    ];
}

// The goals of a workspace that are done or closed, apart from those still at work.
export function FinishedGoalsPage() {
    const t = useTranslations("web");
    const tableLabels = useTableLabels();
    const { id = "" } = useParams();
    const space = useSpace(id);
    const remove = useDeleteGoal(id);
    const [deleting, setDeleting] = useState<GoalView | null>(null);
    // Reopening asks first, as on the goal's page: it may turn its automations on again.
    const [reopening, setReopening] = useState<GoalView | null>(null);
    const goals = finishedGoals(space.data?.goals ?? []);
    return (
        <>
            {space.isPending ? (
                <PageHeaderSkeleton />
            ) : (
                <PageHeader
                    title={t("spaces.finished.title")}
                    description={t("spaces.finished.description", { name: space.data?.name ?? "" })}
                />
            )}
            {space.isError ? (
                <ErrorState error={space.error} onRetry={() => void space.refetch()} />
            ) : space.isPending ? (
                <TableSkeleton columns={4} className="rounded-xl bg-card" />
            ) : goals.length ? (
                <DataTable
                    columns={columns({ onReopen: setReopening, onDelete: setDeleting })}
                    data={goals}
                    labels={{
                        empty: t("table.noResults"),
                        search: t("spaces.finished.search"),
                        ...tableLabels,
                    }}
                    searchColumn="search"
                    columnLabels={Object.fromEntries(
                        COLUMN_NAMES.map((name) => [name, t(`spaces.finished.columns.${name}`)]),
                    )}
                    getRowId={(g) => g.id}
                    getRowHref={(g) => goalPath(g.space, g.id)}
                    initialColumnVisibility={{ search: false }}
                />
            ) : (
                <EmptyState
                    icon={<CheckCheckIcon />}
                    title={t("spaces.finished.emptyTitle")}
                    description={t("spaces.finished.empty")}
                />
            )}
            {reopening && (
                <GoalStateDialog
                    space={id}
                    goal={reopening}
                    asked="open"
                    onClose={() => setReopening(null)}
                />
            )}
            <Dialog
                open={deleting !== null}
                onOpenChange={(open) => {
                    if (open) return;
                    remove.reset();
                    setDeleting(null);
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("spaces.goalSettings.delete")}</DialogTitle>
                        <DialogDescription>
                            {t("spaces.goalSettings.deleteQuestion", {
                                title: deleting?.title ?? "",
                            })}
                        </DialogDescription>
                    </DialogHeader>
                    <FormError error={remove.error} />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleting(null)}>
                            {t("common.cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={remove.isPending}
                            onClick={() =>
                                deleting &&
                                remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })
                            }
                        >
                            {remove.isPending ? <Spinner /> : <Trash2Icon />}
                            {t("spaces.goalSettings.delete")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
