import type { CellData, Column } from "@tanstack/react-table";
import {
    BoxesIcon,
    MessageSquareIcon,
    MessageSquarePlusIcon,
    PlusIcon,
    SettingsIcon,
    Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { agentLabel } from "@/components/agent-mark";
import { CharacterAvatar } from "@/components/character-avatar";
import { ErrorState, FormError, Loading, PageHeader } from "@/components/page";
import { PageHeaderSkeleton, TableSkeleton } from "@/components/skeletons";
import { SpaceStateText, useCadenceLabel } from "@/components/spaces/labels";
import { PhoneSpaceList, PhoneSpaceListSkeleton, usePhone } from "@/components/spaces/phone";
import { openSay } from "@/components/spaces/say";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { lastRepo } from "@/lib/nav";
import { useRepos } from "@/lib/queries";
import { useDeleteSpace, useSpaces } from "@/lib/space-queries";
import {
    byCreation,
    isResting,
    NEW_SPACE,
    spacePath,
    spaceSettingsPath,
    waitingOf,
} from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";

const COLUMN_NAMES = ["space", "projects", "goals", "waiting", "cadence", "model"] as const;

function Head<TValue extends CellData>({
    column,
    name,
    end,
}: {
    column: Column<DataTableFeatures, SpaceView, TValue>;
    name: (typeof COLUMN_NAMES)[number];
    end?: boolean;
}) {
    const t = useTranslations("web");
    return <ColumnHead column={column} title={t(`spaces.all.columns.${name}`)} end={end} />;
}

function CadenceCell({ minutes }: { minutes: number }) {
    const cadence = useCadenceLabel();
    return <span className="text-sm whitespace-nowrap">{cadence(minutes)}</span>;
}

function ModelCell({ space }: { space: SpaceView }) {
    const t = useTranslations("web");
    return (
        <span className="text-sm">
            {agentLabel(space.agent)}
            <span className="text-muted-foreground">
                {" · "}
                {space.model ?? t("settings.autoModel")}
            </span>
        </span>
    );
}

function ActionsCell({ space, onDelete }: { space: SpaceView; onDelete: (s: SpaceView) => void }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    return (
        <DataTableRowActions label={t("spaces.all.actions", { name: space.name })}>
            <DropdownMenuItem onSelect={() => navigate(spacePath(space.id))}>
                <MessageSquareIcon />
                {t("spaces.open")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openSay(space.id)}>
                <MessageSquarePlusIcon />
                {t("spaces.say.title")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate(spaceSettingsPath(space.id))}>
                <SettingsIcon />
                {t("spaces.settings.nav")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(space)}>
                <Trash2Icon />
                {t("spaces.settings.delete")}
            </DropdownMenuItem>
        </DataTableRowActions>
    );
}

function columns(onDelete: (s: SpaceView) => void): DataTableColumnDef<SpaceView>[] {
    return [
        {
            id: "search",
            accessorFn: (s) => `${s.name} ${s.projects.map((p) => p.repo).join(" ")}`,
            enableHiding: false,
        },
        {
            id: "space",
            accessorKey: "name",
            enableHiding: false,
            header: ({ column }) => <Head column={column} name="space" />,
            cell: ({ row }) => (
                <span className="flex items-center gap-3 py-1">
                    <CharacterAvatar
                        id={row.original.character}
                        resting={isResting(row.original)}
                    />
                    <span className="grid min-w-0 gap-0.5">
                        <span className="font-medium wrap-anywhere">{row.original.name}</span>
                        <SpaceStateText space={row.original} className="text-xs" />
                    </span>
                </span>
            ),
        },
        {
            id: "projects",
            accessorFn: (s) => s.projects.length,
            header: ({ column }) => <Head column={column} name="projects" />,
            cell: ({ row }) => (
                <span className="font-mono text-xs break-all">
                    {row.original.projects.map((p) => p.repo).join(", ") || "–"}
                </span>
            ),
        },
        {
            id: "goals",
            accessorKey: "openGoals",
            header: ({ column }) => <Head column={column} name="goals" />,
            cell: ({ row }) => (
                <span className="text-sm tabular-nums">{row.original.openGoals}</span>
            ),
        },
        {
            id: "waiting",
            accessorFn: (s) => waitingOf(s),
            header: ({ column }) => <Head column={column} name="waiting" />,
            cell: ({ row }) => (
                <span className="text-sm tabular-nums">{waitingOf(row.original) || "–"}</span>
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
            accessorFn: (s) => s.model ?? "",
            header: ({ column }) => <Head column={column} name="model" end />,
            cell: ({ row }) => <ModelCell space={row.original} />,
        },
        {
            id: "actions",
            enableHiding: false,
            cell: ({ row }) => <ActionsCell space={row.original} onDelete={onDelete} />,
        },
    ];
}

// The first run, as in Cezar: with no workspace yet, one sentence and "Say something", which
// makes the workspace for the project; the setup step by step is one link away.
function FirstRun() {
    const t = useTranslations("web");
    const repos = useRepos();
    const repo = repos.data?.find((r) => r.id === lastRepo())?.id ?? repos.data?.[0]?.id ?? null;
    return (
        <div className="flex min-h-[60dvh] items-center justify-center">
            <div className="flex max-w-md flex-col items-center gap-3 text-center">
                <span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                    <BoxesIcon className="size-6" aria-hidden />
                </span>
                <h1 className="text-xl font-semibold">{t("spaces.firstRun.title")}</h1>
                {repos.isPending ? (
                    <Loading className="w-full space-y-2">
                        <Skeleton className="mx-auto h-4 w-72 max-w-full" />
                        <Skeleton className="mx-auto h-4 w-56 max-w-full" />
                    </Loading>
                ) : (
                    <p className="text-muted-foreground">
                        {repo ? t("spaces.firstRun.say", { repo }) : t("spaces.firstRun.noRepo")}
                    </p>
                )}
                {repo ? (
                    <Button size="lg" className="mt-1 w-56" onClick={() => openSay()}>
                        <MessageSquarePlusIcon />
                        {t("spaces.say.title")}
                    </Button>
                ) : (
                    repos.data && (
                        <Button asChild size="lg" className="mt-1">
                            <Link to="/settings/general/projects">
                                <PlusIcon />
                                {t("spaces.firstRun.addRepo")}
                            </Link>
                        </Button>
                    )
                )}
                <Link
                    to={NEW_SPACE}
                    className="text-sm text-muted-foreground underline decoration-foreground/30 underline-offset-4 hover:text-foreground"
                >
                    {t("spaces.firstRun.steps")}
                </Link>
            </div>
        </div>
    );
}

// The workspaces of the account in one table, each row to its page; on a phone, a list. With
// none yet, the first run.
export function SpacesPage() {
    const t = useTranslations("web");
    const tableLabels = useTableLabels();
    const spaces = useSpaces();
    const remove = useDeleteSpace();
    const phone = usePhone();
    const [deleting, setDeleting] = useState<SpaceView | null>(null);
    if (spaces.isSuccess && !spaces.data.length) return <FirstRun />;
    return (
        <>
            {spaces.isPending ? (
                <PageHeaderSkeleton actions={1} />
            ) : (
                <PageHeader
                    title={t("spaces.title")}
                    description={t("spaces.description")}
                    actions={
                        <Button asChild variant="outline">
                            <Link to={NEW_SPACE}>
                                <PlusIcon />
                                {t("spaces.new")}
                            </Link>
                        </Button>
                    }
                />
            )}
            <div className="space-y-4">
                {!phone && (
                    <Alert variant="info">
                        <AlertDescription>{t("spaces.all.hint")}</AlertDescription>
                    </Alert>
                )}
                {spaces.isError ? (
                    <ErrorState error={spaces.error} onRetry={() => void spaces.refetch()} />
                ) : phone ? (
                    spaces.isPending ? (
                        <PhoneSpaceListSkeleton />
                    ) : (
                        <PhoneSpaceList spaces={spaces.data} />
                    )
                ) : spaces.isPending ? (
                    <TableSkeleton columns={6} className="rounded-xl bg-card" />
                ) : (
                    <DataTable
                        columns={columns(setDeleting)}
                        data={byCreation(spaces.data)}
                        labels={{
                            empty: t("table.noResults"),
                            search: t("spaces.all.search"),
                            ...tableLabels,
                        }}
                        searchColumn="search"
                        columnLabels={Object.fromEntries(
                            COLUMN_NAMES.map((name) => [name, t(`spaces.all.columns.${name}`)]),
                        )}
                        getRowId={(s) => s.id}
                        getRowHref={(s) => spacePath(s.id)}
                        initialColumnVisibility={{ search: false }}
                    />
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
                        <DialogTitle>{t("spaces.settings.delete")}</DialogTitle>
                        <DialogDescription>
                            {t("spaces.settings.deleteQuestion", { name: deleting?.name ?? "" })}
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
                            {t("spaces.settings.delete")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
