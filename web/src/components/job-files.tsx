import type { CellData, Column } from "@tanstack/react-table";
import {
    DownloadIcon,
    EyeIcon,
    FileCodeIcon,
    FileIcon,
    FileImageIcon,
    FileTextIcon,
    FolderOpenIcon,
    FolderXIcon,
    GlobeIcon,
    type LucideIcon,
    SquareArrowOutUpRightIcon,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { EmptyState } from "@/components/empty-state";
import { Markdown } from "@/components/markdown";
import { ErrorState, Loading } from "@/components/page";
import { TableSkeleton, times } from "@/components/skeletons";
import { ColumnHead, useTableLabels } from "@/components/table-labels";
import { CodeLines, ImagePreview } from "@/components/task-repo";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef, DataTableFeatures } from "@/components/ui/data-table-features";
import { DataTableRowActions } from "@/components/ui/data-table-row-actions";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { folderUrl, withFolderFiles } from "@/lib/folder-links";
import { useFormat } from "@/lib/format";
import { useFolder, useFolderText } from "@/lib/queries";
import type { FileKind, FolderEntry } from "@/lib/types";

// A file of a job's folder as a link or a list names it: its path, and its kind and when it
// changed when they are known (a link in an answer knows neither).
export interface FolderFileRef {
    path: string;
    kind?: FileKind;
    modified?: string;
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const MARKDOWN = /\.(md|markdown|mdx)$/i;
const HTML = /\.html?$/i;
const TEXT =
    /\.(txt|log|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|sh|[cm]?[jt]sx?|css|scss|py|rb|php|go|rs|java|kt|sql|diff|patch)$/i;

// The kind a link's file is shown as, before the list says it: the API serves a file whose bytes
// do not match its name as a download, so a guess by the name is safe.
export function kindOf(file: FolderFileRef): FileKind {
    if (file.kind) return file.kind;
    const { path } = file;
    if (IMAGE.test(path)) return "image";
    if (/\.svg$/i.test(path)) return "svg";
    if (MARKDOWN.test(path)) return "markdown";
    if (HTML.test(path)) return "html";
    if (/\.pdf$/i.test(path)) return "pdf";
    return TEXT.test(path) ? "text" : "file";
}

const ICONS: Record<FileKind, LucideIcon> = {
    image: FileImageIcon,
    svg: FileImageIcon,
    markdown: FileTextIcon,
    html: GlobeIcon,
    pdf: FileTextIcon,
    text: FileCodeIcon,
    file: FileIcon,
};

// Characters of a text file the preview shows, as the branch's file view does.
const TEXT_SHOWN_MAX = 200_000;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

// The Markdown of a folder file: its own images and links are relative to its folder.
function FileMarkdown({ base, file, text }: { base: string; file: FolderFileRef; text: string }) {
    const dir = dirOf(file.path);
    return (
        <Markdown className="p-1">{withFolderFiles(text, base, file.modified ?? "", dir)}</Markdown>
    );
}

function TextContent({
    base,
    file,
    kind,
}: {
    base: string;
    file: FolderFileRef;
    kind: "markdown" | "text";
}) {
    const t = useTranslations("web");
    const text = useFolderText(base, file.path, file.modified ?? "", true);
    if (text.isPending)
        return (
            <Loading>
                <div className="space-y-2.5">
                    {times(8).map((row) => (
                        <Skeleton key={row} className="h-4 w-full last:w-2/3" />
                    ))}
                </div>
            </Loading>
        );
    if (text.isError) return <ErrorState error={text.error} onRetry={() => text.refetch()} />;
    // A long log would hold the tab: the rest is one download away.
    const cut = text.data.length > TEXT_SHOWN_MAX;
    const shown = cut ? text.data.slice(0, TEXT_SHOWN_MAX) : text.data;
    return (
        <div className="space-y-3">
            {cut && (
                <Alert variant="info">
                    <AlertDescription>{t("folder.cut", { size: TEXT_SHOWN_MAX })}</AlertDescription>
                </Alert>
            )}
            {kind === "markdown" ? (
                <FileMarkdown base={base} file={file} text={shown} />
            ) : (
                <div className="overflow-hidden rounded-xl border">
                    <CodeLines code={shown} path={file.path} />
                </div>
            )}
        </div>
    );
}

function PreviewBody({ base, file }: { base: string; file: FolderFileRef }) {
    const t = useTranslations("web");
    const kind = kindOf(file);
    const url = folderUrl(base, file.path, file.modified);
    switch (kind) {
        case "image":
        case "svg":
            return (
                <ImagePreview
                    src={url}
                    alt={file.path}
                    className="mx-auto max-h-[70svh] max-w-full object-contain"
                />
            );
        case "markdown":
        case "text":
            return <TextContent base={base} file={file} kind={kind} />;
        case "html":
            return (
                <div className="space-y-3">
                    <Alert variant="info">
                        <AlertDescription>{t("folder.htmlHint")}</AlertDescription>
                    </Alert>
                    {/* No scripts, forms or windows; the panel's origin only so the session reaches
                        the report's pictures, as the API's sandbox for it allows too. */}
                    <iframe
                        src={url}
                        title={file.path}
                        sandbox="allow-same-origin"
                        referrerPolicy="no-referrer"
                        className="h-[65svh] w-full rounded-xl border bg-white"
                    />
                </div>
            );
        case "pdf":
            // Browsers show no PDF in a sandboxed frame; their viewer runs none of its scripts here.
            return (
                <iframe
                    src={url}
                    title={file.path}
                    referrerPolicy="no-referrer"
                    className="h-[70svh] w-full rounded-xl border bg-white"
                />
            );
        default:
            return (
                <Alert variant="info">
                    <AlertDescription>{t("folder.noPreview")}</AlertDescription>
                </Alert>
            );
    }
}

// A folder file in a dialog: as an image, a document, a page or code, with a way to download it.
export function FilePreview({
    base,
    file,
    onClose,
}: {
    base: string;
    file: FolderFileRef | null;
    onClose: () => void;
}) {
    const t = useTranslations("web");
    const kind = file ? kindOf(file) : "file";
    const Icon = ICONS[kind];
    return (
        <Dialog open={!!file} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-5xl">
                {file && (
                    <>
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <Icon className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 font-mono text-sm break-all">
                                    {nameOf(file.path)}
                                </span>
                            </DialogTitle>
                            <DialogDescription className="font-mono text-xs break-all">
                                {file.path}
                            </DialogDescription>
                            <div className="flex flex-wrap gap-2 pt-2">
                                <Button asChild size="sm" variant="outline">
                                    <a
                                        href={folderUrl(base, file.path)}
                                        download={nameOf(file.path)}
                                    >
                                        <DownloadIcon />
                                        {t("folder.download")}
                                    </a>
                                </Button>
                                {kind !== "file" && (
                                    <Button asChild size="sm" variant="ghost">
                                        <a
                                            href={folderUrl(base, file.path)}
                                            target="_blank"
                                            rel="noreferrer noopener"
                                        >
                                            <SquareArrowOutUpRightIcon />
                                            {t("folder.openTab")}
                                        </a>
                                    </Button>
                                )}
                            </div>
                        </DialogHeader>
                        <DialogBody>
                            <PreviewBody base={base} file={file} />
                        </DialogBody>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

// Opens a folder file's preview from anywhere on a job's page: a link in an answer, a thumbnail.
const PreviewContext = createContext<((file: FolderFileRef) => void) | null>(null);
export const useOpenPreview = () => useContext(PreviewContext);

export function PreviewProvider({ base, children }: { base: string; children: ReactNode }) {
    const [open, setOpen] = useState<FolderFileRef | null>(null);
    return (
        <PreviewContext.Provider value={setOpen}>
            {children}
            <FilePreview base={base} file={open} onClose={() => setOpen(null)} />
        </PreviewContext.Provider>
    );
}

const COLUMN_NAMES = ["file", "kind", "size", "modified"] as const;

function Head<TValue extends CellData>({
    column,
    name,
    end,
}: {
    column: Column<DataTableFeatures, FolderEntry, TValue>;
    name: (typeof COLUMN_NAMES)[number];
    end?: boolean;
}) {
    const t = useTranslations("web");
    return <ColumnHead column={column} title={t(`fields.${name}`)} end={end} />;
}

const RowContext = createContext<{ base: string; open: (file: FolderEntry) => void }>({
    base: "",
    open: () => {},
});

function FileCell({ file }: { file: FolderEntry }) {
    const Icon = ICONS[file.kind];
    return (
        <span className="flex min-w-0 items-start gap-2">
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 font-mono text-xs break-all">{file.path}</span>
        </span>
    );
}

function KindCell({ kind }: { kind: FileKind }) {
    const t = useTranslations("web");
    return <span className="text-sm whitespace-nowrap">{t(`folder.kind.${kind}`)}</span>;
}

function SizeCell({ size }: { size: number }) {
    const format = useFormat();
    return <span className="text-sm whitespace-nowrap tabular-nums">{format.bytes(size)}</span>;
}

function ModifiedCell({ modified }: { modified: string }) {
    const format = useFormat();
    return (
        <span
            className="block text-right text-sm whitespace-nowrap text-muted-foreground"
            title={format.dateTime(modified)}
        >
            {format.relative(modified)}
        </span>
    );
}

function ActionsCell({ file }: { file: FolderEntry }) {
    const t = useTranslations("web");
    const { base, open } = useContext(RowContext);
    const url = folderUrl(base, file.path);
    return (
        <DataTableRowActions label={t("folder.actions", { path: file.path })}>
            <DropdownMenuItem onSelect={() => open(file)}>
                <EyeIcon />
                {t("folder.preview")}
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
                <a href={url} download={nameOf(file.path)}>
                    <DownloadIcon />
                    {t("folder.download")}
                </a>
            </DropdownMenuItem>
            {file.kind !== "file" && (
                <DropdownMenuItem asChild>
                    <a href={url} target="_blank" rel="noreferrer noopener">
                        <SquareArrowOutUpRightIcon />
                        {t("folder.openTab")}
                    </a>
                </DropdownMenuItem>
            )}
        </DataTableRowActions>
    );
}

const COLUMNS: DataTableColumnDef<FolderEntry>[] = [
    {
        id: "file",
        accessorKey: "path",
        enableHiding: false,
        header: ({ column }) => <Head column={column} name="file" />,
        cell: ({ row }) => <FileCell file={row.original} />,
    },
    {
        id: "kind",
        accessorKey: "kind",
        header: ({ column }) => <Head column={column} name="kind" />,
        cell: ({ row }) => <KindCell kind={row.original.kind} />,
    },
    {
        id: "size",
        accessorKey: "size",
        header: ({ column }) => <Head column={column} name="size" />,
        cell: ({ row }) => <SizeCell size={row.original.size} />,
    },
    {
        id: "modified",
        accessorKey: "modified",
        header: ({ column }) => <Head column={column} name="modified" end />,
        cell: ({ row }) => <ModifiedCell modified={row.original.modified} />,
    },
    {
        id: "actions",
        enableHiding: false,
        cell: ({ row }) => <ActionsCell file={row.original} />,
    },
];

// The images of the folder, newest first, as thumbnails of their top that open large.
const THUMBS_MAX = 48;

function Thumbnails({
    base,
    files,
    onOpen,
}: {
    base: string;
    files: FolderEntry[];
    onOpen: (file: FolderEntry) => void;
}) {
    const t = useTranslations("web");
    return (
        <section className="space-y-3">
            <h2 className="text-sm font-medium">{t("folder.images")}</h2>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {files.slice(0, THUMBS_MAX).map((file) => (
                    <li key={file.path}>
                        <button
                            type="button"
                            onClick={() => onOpen(file)}
                            className="flex w-full flex-col overflow-hidden rounded-xl border bg-card text-left transition-colors hover:border-ring"
                        >
                            <img
                                src={folderUrl(base, file.path, file.modified)}
                                alt={file.path}
                                loading="lazy"
                                className="aspect-[4/3] w-full bg-muted object-cover object-top"
                            />
                            <span className="border-t px-3 py-1.5 font-mono text-xs break-all text-muted-foreground">
                                {file.path}
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function FolderSkeleton() {
    return (
        <div className="space-y-6">
            <div className="space-y-3">
                <Skeleton className="h-4 w-20" />
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {times(4).map((cell) => (
                        <Skeleton key={cell} className="aspect-[4/3] w-full rounded-xl" />
                    ))}
                </div>
            </div>
            <TableSkeleton columns={4} rows={6} />
        </div>
    );
}

// What a task or a run left in its working folder, also what git ignores: the images first, then
// every file in a table; a click opens its preview. `base` is the job's address.
export function FolderView({ base, live }: { base: string; live: boolean }) {
    const t = useTranslations("web");
    const tableLabels = useTableLabels();
    const folder = useFolder(base, live);
    const [open, setOpen] = useState<FolderEntry | null>(null);
    const images = useMemo(
        () =>
            (folder.data?.files ?? [])
                .filter((file) => file.kind === "image" || file.kind === "svg")
                .sort((a, b) => b.modified.localeCompare(a.modified)),
        [folder.data],
    );
    const row = useMemo(() => ({ base, open: setOpen }), [base]);
    if (folder.isPending)
        return (
            <Loading>
                <FolderSkeleton />
            </Loading>
        );
    if (folder.isError) return <ErrorState error={folder.error} onRetry={() => folder.refetch()} />;
    const data = folder.data;
    if (!data.present && !data.archived)
        return (
            <EmptyState
                icon={<FolderXIcon />}
                title={t("folder.goneTitle")}
                description={t("folder.gone")}
            />
        );
    if (!data.files.length)
        return (
            <EmptyState
                icon={<FolderOpenIcon />}
                title={t("folder.emptyTitle")}
                description={t("folder.empty")}
            />
        );
    return (
        <RowContext.Provider value={row}>
            <div className="space-y-6">
                {!data.present && (
                    <Alert variant="info">
                        <AlertDescription>{t("folder.archived")}</AlertDescription>
                    </Alert>
                )}
                {images.length > 0 && <Thumbnails base={base} files={images} onOpen={setOpen} />}
                <section className="space-y-3">
                    <h2 className="text-sm font-medium">{t("folder.files")}</h2>
                    <DataTable
                        columns={COLUMNS}
                        data={data.files}
                        labels={{
                            empty: t("table.noResults"),
                            search: t("folder.search"),
                            ...tableLabels,
                        }}
                        searchColumn="file"
                        columnLabels={Object.fromEntries(
                            COLUMN_NAMES.map((name) => [name, t(`fields.${name}`)]),
                        )}
                        getRowId={(file) => file.path}
                        onRowClick={setOpen}
                        columnsStorageKey="olimp.columns.folder"
                        initialPageSize={50}
                        pageSizeOptions={[25, 50, 100]}
                    />
                    {data.truncated && (
                        <Alert variant="info">
                            <AlertDescription>{t("folder.truncated")}</AlertDescription>
                        </Alert>
                    )}
                </section>
            </div>
            <FilePreview base={base} file={open} onClose={() => setOpen(null)} />
        </RowContext.Provider>
    );
}
