import type { CellData, Column } from "@tanstack/react-table";
import { BotIcon, MessageSquareIcon, PlusIcon, SettingsIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { agentLabel } from "@/components/agent-mark";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { useCadenceLabel } from "@/components/manager/labels";
import { ErrorState, FormError, PageHeader } from "@/components/page";
import { PageHeaderSkeleton, TableSkeleton } from "@/components/skeletons";
import { ColumnHead, useTableLabels } from "@/components/table-labels";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { useDeleteManager, useManagers } from "@/lib/manager-queries";
import { managerPath, managerSettingsPath, NEW_MANAGER } from "@/lib/managers";
import type { ManagerView } from "@/lib/types";

const COLUMN_NAMES = ["manager", "projects", "cadence", "model", "nextCheck"] as const;

function Head<TValue extends CellData>({
    column,
    name,
    end,
}: {
    column: Column<DataTableFeatures, ManagerView, TValue>;
    name: (typeof COLUMN_NAMES)[number];
    end?: boolean;
}) {
    const t = useTranslations("web");
    return <ColumnHead column={column} title={t(`managers.all.columns.${name}`)} end={end} />;
}

function CadenceCell({ minutes }: { minutes: number }) {
    const cadence = useCadenceLabel();
    return <span className="text-sm whitespace-nowrap">{cadence(minutes)}</span>;
}

function NextCell({ manager }: { manager: ManagerView }) {
    const t = useTranslations("web");
    const format = useFormat();
    const next = manager.nextCheckAt;
    return (
        <span className="block text-right text-xs whitespace-nowrap text-muted-foreground">
            {next && Date.parse(next) > Date.now()
                ? format.relative(next)
                : t("managers.aside.soon")}
        </span>
    );
}

function ModelCell({ manager }: { manager: ManagerView }) {
    const t = useTranslations("web");
    return (
        <span className="text-sm">
            {agentLabel(manager.agent)}
            <span className="text-muted-foreground">
                {" · "}
                {manager.model ?? t("settings.autoModel")}
            </span>
        </span>
    );
}

function ActionsCell({
    manager,
    onDelete,
}: {
    manager: ManagerView;
    onDelete: (m: ManagerView) => void;
}) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    return (
        <DataTableRowActions label={t("managers.all.actions", { name: manager.name })}>
            <DropdownMenuItem onSelect={() => navigate(managerPath(manager.id))}>
                <MessageSquareIcon />
                {t("managers.settings.openChat")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate(managerSettingsPath(manager.id))}>
                <SettingsIcon />
                {t("managers.chat.settings")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(manager)}>
                <Trash2Icon />
                {t("managers.settings.delete")}
            </DropdownMenuItem>
        </DataTableRowActions>
    );
}

function columns(onDelete: (m: ManagerView) => void): DataTableColumnDef<ManagerView>[] {
    return [
        {
            id: "search",
            accessorFn: (m) => `${m.name} ${m.goal} ${m.projects.map((p) => p.repo).join(" ")}`,
            enableHiding: false,
        },
        {
            id: "manager",
            accessorKey: "name",
            enableHiding: false,
            header: ({ column }) => <Head column={column} name="manager" />,
            cell: ({ row }) => (
                <span className="flex items-center gap-2 py-1">
                    <CharacterAvatar id={row.original.character} />
                    <span className="font-medium wrap-anywhere">{row.original.name}</span>
                </span>
            ),
        },
        {
            id: "projects",
            accessorFn: (m) => m.projects.length,
            header: ({ column }) => <Head column={column} name="projects" />,
            cell: ({ row }) => (
                <span className="font-mono text-xs break-all">
                    {row.original.projects.map((p) => p.repo).join(", ") || "–"}
                </span>
            ),
        },
        {
            id: "cadence",
            accessorKey: "cadence",
            header: ({ column }) => <Head column={column} name="cadence" />,
            cell: ({ row }) => <CadenceCell minutes={row.original.cadence} />,
        },
        {
            id: "model",
            accessorFn: (m) => m.model ?? "",
            header: ({ column }) => <Head column={column} name="model" />,
            cell: ({ row }) => <ModelCell manager={row.original} />,
        },
        {
            id: "nextCheck",
            accessorFn: (m) => m.nextCheckAt ?? "",
            header: ({ column }) => <Head column={column} name="nextCheck" end />,
            cell: ({ row }) => <NextCell manager={row.original} />,
        },
        {
            id: "actions",
            enableHiding: false,
            cell: ({ row }) => <ActionsCell manager={row.original} onDelete={onDelete} />,
        },
    ];
}

// The managers of the account in one table, each row to its settings.
export function ManagersSettingsPage() {
    const t = useTranslations("web");
    const tableLabels = useTableLabels();
    const managers = useManagers();
    const remove = useDeleteManager();
    const [deleting, setDeleting] = useState<ManagerView | null>(null);
    return (
        <>
            {managers.isPending ? (
                <PageHeaderSkeleton actions={1} />
            ) : (
                <PageHeader
                    title={t("managers.all.title")}
                    description={t("managers.all.description")}
                    actions={
                        // Below lg the bar above the page has it.
                        <Button asChild className="max-lg:hidden">
                            <Link to={NEW_MANAGER}>
                                <PlusIcon />
                                {t("managers.new")}
                            </Link>
                        </Button>
                    }
                />
            )}
            <div className="space-y-4">
                <Alert variant="info">
                    <AlertDescription>{t("managers.all.hint")}</AlertDescription>
                </Alert>
                {managers.isError ? (
                    <ErrorState error={managers.error} onRetry={() => void managers.refetch()} />
                ) : managers.isPending ? (
                    <TableSkeleton columns={6} className="rounded-xl bg-card" />
                ) : managers.data.length ? (
                    <DataTable
                        columns={columns(setDeleting)}
                        data={managers.data}
                        labels={{
                            empty: t("table.noResults"),
                            search: t("managers.all.search"),
                            ...tableLabels,
                        }}
                        searchColumn="search"
                        columnLabels={Object.fromEntries(
                            COLUMN_NAMES.map((name) => [name, t(`managers.all.columns.${name}`)]),
                        )}
                        getRowId={(m) => m.id}
                        getRowHref={(m) => managerSettingsPath(m.id)}
                        initialColumnVisibility={{ search: false }}
                    />
                ) : (
                    <EmptyState icon={<BotIcon />} title={t("managers.none")}>
                        <Button asChild>
                            <Link to={NEW_MANAGER}>
                                <PlusIcon />
                                {t("managers.new")}
                            </Link>
                        </Button>
                    </EmptyState>
                )}
            </div>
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
                        <DialogTitle>{t("managers.settings.delete")}</DialogTitle>
                        <DialogDescription>
                            {t("managers.settings.deleteQuestion", { name: deleting?.name ?? "" })}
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
                            {t("managers.settings.delete")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
