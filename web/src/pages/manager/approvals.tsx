import type { CellData, Column } from "@tanstack/react-table";
import { CheckIcon, InboxIcon, MessageSquareIcon, MinusCircleIcon, XIcon } from "lucide-react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, FormError, PageHeader } from "@/components/page";
import { PageHeaderSkeleton, TableSkeleton } from "@/components/skeletons";
import { ColumnHead, useTableLabels } from "@/components/table-labels";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef, DataTableFeatures } from "@/components/ui/data-table-features";
import { DataTableRowActions } from "@/components/ui/data-table-row-actions";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useFormat } from "@/lib/format";
import {
    useDecideCard,
    useDecisionError,
    useManagers,
    useManagersItems,
} from "@/lib/manager-queries";
import { managerPath } from "@/lib/managers";
import type { ManagerCard, ManagerView } from "@/lib/types";

interface Row {
    card: ManagerCard;
    manager: ManagerView;
}

const COLUMN_NAMES = ["proposal", "manager", "project", "details", "proposed"] as const;

const hrefOf = (row: Row) => `${managerPath(row.manager.id)}#card-${row.card.id}`;

function Head<TValue extends CellData>({
    column,
    name,
    end,
}: {
    column: Column<DataTableFeatures, Row, TValue>;
    name: (typeof COLUMN_NAMES)[number];
    end?: boolean;
}) {
    const t = useTranslations("web");
    return <ColumnHead column={column} title={t(`managers.approvals.columns.${name}`)} end={end} />;
}

function ProposalCell({ card }: { card: ManagerCard }) {
    const t = useTranslations("web");
    return (
        <div className="min-w-48 space-y-0.5 py-1">
            <p className="text-xs text-muted-foreground">{t(`managers.card.${card.kind}`)}</p>
            <p className="font-medium wrap-anywhere">{card.title || card.target}</p>
            {card.reason && (
                <p className="line-clamp-2 text-xs text-muted-foreground">{card.reason}</p>
            )}
        </div>
    );
}

function DetailsCell({ card }: { card: ManagerCard }) {
    const t = useTranslations("web");
    return card.kind === "merge" ? (
        <div className="space-y-0.5 text-xs">
            <p className="font-mono break-all">{card.target}</p>
            <p className="text-muted-foreground">
                {card.method && t(`managers.card.methods.${card.method}`)} ·{" "}
                <code className="font-mono" title={card.sha ?? undefined}>
                    {card.sha?.slice(0, 12)}
                </code>
            </p>
        </div>
    ) : (
        <p className="text-xs text-muted-foreground">
            {t("managers.card.version")} <code className="font-mono">{card.version}</code>
        </p>
    );
}

function ProposedCell({ card }: { card: ManagerCard }) {
    const format = useFormat();
    return (
        <span className="block text-right text-xs whitespace-nowrap text-muted-foreground">
            {format.relative(card.createdAt)}
        </span>
    );
}

function ActionsCell({ row }: { row: Row }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const decide = useDecideCard();
    const { card } = row;
    return (
        <DataTableRowActions
            label={t("managers.approvals.actions", { title: card.title || card.target })}
            busy={decide.isPending}
        >
            <DropdownMenuItem onSelect={() => decide.mutate({ card, decision: "approve" })}>
                <CheckIcon />
                {t(`managers.card.approve.${card.kind}`)}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => decide.mutate({ card, decision: "reject" })}>
                <XIcon />
                {t("managers.card.reject")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => decide.mutate({ card, decision: "dismiss" })}>
                <MinusCircleIcon />
                {t("managers.card.dismiss")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate(hrefOf(row))}>
                <MessageSquareIcon />
                {t("managers.approvals.openChat")}
            </DropdownMenuItem>
        </DataTableRowActions>
    );
}

const COLUMNS: DataTableColumnDef<Row>[] = [
    {
        id: "search",
        accessorFn: (r) =>
            `${r.card.title} ${r.card.target} ${r.card.reason} ${r.card.repo} ${r.manager.name}`,
        enableHiding: false,
    },
    {
        id: "proposal",
        accessorFn: (r) => r.card.title,
        enableHiding: false,
        header: ({ column }) => <Head column={column} name="proposal" />,
        cell: ({ row }) => <ProposalCell card={row.original.card} />,
    },
    {
        id: "manager",
        accessorFn: (r) => r.manager.name,
        header: ({ column }) => <Head column={column} name="manager" />,
        cell: ({ row }) => (
            <span className="flex items-center gap-2">
                <CharacterAvatar id={row.original.manager.character} size="sm" />
                <span className="wrap-anywhere">{row.original.manager.name}</span>
            </span>
        ),
    },
    {
        id: "project",
        accessorFn: (r) => r.card.repo,
        header: ({ column }) => <Head column={column} name="project" />,
        cell: ({ row }) => (
            <code className="font-mono text-xs break-all">{row.original.card.repo}</code>
        ),
    },
    {
        id: "details",
        accessorFn: (r) => r.card.target,
        header: ({ column }) => <Head column={column} name="details" />,
        cell: ({ row }) => <DetailsCell card={row.original.card} />,
    },
    {
        id: "proposed",
        accessorFn: (r) => r.card.createdAt,
        header: ({ column }) => <Head column={column} name="proposed" end />,
        cell: ({ row }) => <ProposedCell card={row.original.card} />,
    },
    {
        id: "actions",
        enableHiding: false,
        cell: ({ row }) => <ActionsCell row={row.original} />,
    },
];

// The cards of every manager that wait for a decision, in one table: the row opens the card in
// its chat, the menu decides it.
export function ManagerApprovalsPage() {
    const t = useTranslations("web");
    const tableLabels = useTableLabels();
    const managers = useManagers();
    const { items, pending, error, retry } = useManagersItems(managers.data);
    const decisionError = useDecisionError();
    const rows: Row[] = items
        .flatMap(({ manager, cards }) =>
            cards.filter((card) => card.status === "pending").map((card) => ({ card, manager })),
        )
        .sort((a, b) => a.card.createdAt.localeCompare(b.card.createdAt));
    const loading = managers.isPending || pending;
    return (
        <>
            {loading ? (
                <PageHeaderSkeleton />
            ) : (
                <PageHeader
                    title={t("managers.approvals.title")}
                    description={t("managers.approvals.description", { count: rows.length })}
                />
            )}
            <div className="space-y-4">
                <Alert variant="info">
                    <AlertDescription>{t("managers.approvals.hint")}</AlertDescription>
                </Alert>
                {managers.isError || error ? (
                    <ErrorState
                        error={managers.error ?? error}
                        onRetry={() => {
                            void managers.refetch();
                            retry();
                        }}
                    />
                ) : loading ? (
                    <TableSkeleton columns={6} className="rounded-xl bg-card" />
                ) : rows.length ? (
                    <DataTable
                        columns={COLUMNS}
                        data={rows}
                        labels={{
                            empty: t("table.noResults"),
                            search: t("managers.approvals.search"),
                            ...tableLabels,
                        }}
                        searchColumn="search"
                        columnLabels={Object.fromEntries(
                            COLUMN_NAMES.map((name) => [
                                name,
                                t(`managers.approvals.columns.${name}`),
                            ]),
                        )}
                        getRowId={(row) => row.card.id}
                        getRowHref={hrefOf}
                        initialColumnVisibility={{ search: false }}
                    />
                ) : (
                    <EmptyState
                        icon={<InboxIcon />}
                        title={t("managers.approvals.emptyTitle")}
                        description={t("managers.approvals.empty")}
                    />
                )}
                <FormError error={decisionError} />
            </div>
        </>
    );
}
