import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    KeyboardSensor,
    PointerSensor,
    type UniqueIdentifier,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
    ArchiveIcon,
    CheckIcon,
    ChevronLeftIcon,
    ChevronsUpDownIcon,
    CopyIcon,
    FolderGit2Icon,
    FolderIcon,
    GitPullRequestIcon,
    GripVerticalIcon,
    LayersIcon,
    LayoutDashboardIcon,
    MonitorIcon,
    MoreHorizontalIcon,
    PinIcon,
    PlusIcon,
    SettingsIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useMatch, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { AddRepoMenu } from "@/components/add-repo";
import { EmptyState } from "@/components/empty-state";
import { LanguageSelect } from "@/components/language-select";
import { OlimpLogo } from "@/components/logo";
import { ManagerNav, ModeSwitch } from "@/components/manager/sidebar";
import { PlanUsageMeter } from "@/components/plan-usage";
import { RefChip, RefSummary } from "@/components/ref-chip";
import { SearchMenu } from "@/components/search";
import { STATUS_DOT } from "@/components/status-badge";
import { ThemeToggle } from "@/components/theme-toggle";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
} from "@/components/ui/command";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuBadge,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarSeparator,
    SidebarTrigger,
    useSidebar,
} from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { VersionDialog } from "@/components/version-dialog";
import { useAuth, useMe } from "@/lib/auth";
import { isManagerPath, NEW_MANAGER } from "@/lib/managers";
import {
    lastRepo,
    NEW_TASK,
    REPO_SETTINGS,
    rememberRepo,
    repoPages,
    SETTINGS,
    useCurrentRepo,
} from "@/lib/nav";
import { inOrder } from "@/lib/order";
import {
    useArchive,
    useMachine,
    useNow,
    usePin,
    usePins,
    useRepos,
    useSettings,
    useTasks,
    useVersion,
} from "@/lib/queries";
import { prNumber, threadsOf } from "@/lib/reads";
import { keysOf, triggered, useKeyMap } from "@/lib/shortcuts";
import type { Reference, Repo, Task } from "@/lib/types";
import { cn } from "@/lib/utils";
import symbol from "../../../docs/brand/olimp-symbol.svg";
import symbolReversed from "../../../docs/brand/olimp-symbol-reversed.svg";

const RECENT = 4;

// The level of the menu: the main one or the settings.
const drillOf = (pathname: string) =>
    /^\/project\/[^/]+\/settings\//.test(pathname) || pathname.startsWith("/settings/general/");

// The menu opens on the page's own item: on a phone the settings are longer than the screen.
// Folded to icons it cannot be scrolled back, so it stays at the top.
const showActive = (content: HTMLDivElement | null) => {
    if (content?.closest("[data-collapsible=icon]")) return;
    content?.querySelector("[data-active=true]")?.scrollIntoView({ block: "center" });
};

// shortcut: kept per browser in localStorage, move to the account when one person uses several.
function useStoredList(key: string) {
    const [list, setList] = useState<string[]>(() => {
        try {
            const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
            return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
        } catch {
            return [];
        }
    });
    const save = (next: string[]) => {
        localStorage.setItem(key, JSON.stringify(next));
        setList(next);
    };
    return [list, save] as const;
}

// C by default opens a new task.
function useNewTaskShortcut(to: string) {
    const navigate = useNavigate();
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (triggered(e, "newTask")) navigate(to);
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [navigate, to]);
}

// The lockup when the sidebar is open, the symbol when it is folded; the reversed files on dark.
function Logo() {
    return (
        <>
            <OlimpLogo className="h-12 group-data-[collapsible=icon]:hidden" />
            <img
                src={symbol}
                alt=""
                className="hidden size-9 group-data-[collapsible=icon]:block dark:group-data-[collapsible=icon]:hidden"
            />
            <img
                src={symbolReversed}
                alt=""
                className="hidden size-9 dark:group-data-[collapsible=icon]:block"
            />
        </>
    );
}

function RecentTask({
    task,
    pinned,
    close,
}: {
    task: Task & { earlierPrs?: Reference[] };
    pinned: boolean;
    close: () => void;
}) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const pin = usePin();
    const archive = useArchive();
    const finished = task.status !== "queued" && task.status !== "running";
    const action =
        "flex size-5 items-center justify-center rounded-sm text-sidebar-foreground/60 opacity-0 ring-sidebar-ring outline-hidden group-hover/task:opacity-100 group-focus-within/task:opacity-100 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 [@media(hover:none)]:opacity-100 [&_svg]:size-3.5";
    return (
        <SidebarMenuItem className="group/task">
            <Tooltip>
                <TooltipTrigger asChild className="gap-1">
                    <SidebarMenuButton
                        asChild
                        size="sm"
                        isActive={pathname === `/tasks/${task.id}`}
                        className="group-hover/task:pr-12 group-focus-within/task:pr-12 [@media(hover:none)]:pr-12"
                    >
                        <Link to={`/tasks/${task.id}`} onClick={close}>
                            <span
                                className={cn(
                                    "ml-1.5 size-1.5 shrink-0 rounded-full",
                                    STATUS_DOT[task.status],
                                )}
                            />
                            {pinned && (
                                <PinIcon className="size-3! shrink-0 fill-current opacity-70" />
                            )}
                            <span className="truncate">{task.title}</span>
                            {(task.refs.pr ?? task.refs.issue) ? (
                                <span className="ml-auto flex shrink-0 items-center gap-0.5">
                                    <RefChip
                                        plain
                                        reference={(task.refs.pr ?? task.refs.issue) as Reference}
                                        className="h-4 px-1 text-[0.7rem]"
                                    />
                                    {task.refs.pr && !!task.earlierPrs?.length && (
                                        <span className="text-[0.7rem] text-muted-foreground tabular-nums">
                                            {t("ref.more", { count: task.earlierPrs.length })}
                                        </span>
                                    )}
                                </span>
                            ) : (
                                task.prUrl && (
                                    <span className="ml-auto flex shrink-0 items-center gap-0.5 font-mono text-[0.7rem] text-info">
                                        <GitPullRequestIcon aria-hidden="true" className="size-3" />
                                        <span className="sr-only">{t("fields.pr")}</span>
                                        {prNumber(task.prUrl) && `#${prNumber(task.prUrl)}`}
                                    </span>
                                )
                            )}
                        </Link>
                    </SidebarMenuButton>
                </TooltipTrigger>
                <TooltipContent side="right" className="max-w-80">
                    <p className="wrap-anywhere">{task.title}</p>
                    {(task.refs.pr ?? task.refs.issue) && (
                        <div className="mt-1 border-t border-current/20 pt-1">
                            <RefSummary
                                reference={(task.refs.pr ?? task.refs.issue) as Reference}
                            />
                            {task.refs.pr && !!task.earlierPrs?.length && (
                                <p className="mt-1 opacity-80">
                                    {t("ref.moreLabel", { count: task.earlierPrs.length })}:{" "}
                                    {task.earlierPrs.map((ref) => `#${ref.number}`).join(", ")}
                                </p>
                            )}
                        </div>
                    )}
                </TooltipContent>
            </Tooltip>
            <span className="absolute top-1/2 right-1 flex -translate-y-1/2">
                <button
                    type="button"
                    aria-label={t(pinned ? "task.unpin" : "task.pin")}
                    title={t(pinned ? "task.unpin" : "task.pin")}
                    disabled={pin.isPending}
                    onClick={() => pin.mutate({ id: task.id, pinned: !pinned })}
                    className={cn(action, pinned && "[&_svg]:fill-current")}
                >
                    <PinIcon />
                </button>
                {finished && (
                    <button
                        type="button"
                        aria-label={t("task.archive")}
                        title={t("task.archive")}
                        disabled={archive.isPending}
                        onClick={() => archive.mutate({ id: task.id, archived: true })}
                        className={action}
                    >
                        <ArchiveIcon />
                    </button>
                )}
            </span>
        </SidebarMenuItem>
    );
}

function RepoIcon({ repo }: { repo?: Repo }) {
    return repo && !repo.git ? (
        <FolderIcon className="text-brand" />
    ) : (
        <FolderGit2Icon className="text-brand" />
    );
}

// The project the sidebar shows: the page's own, the open task's, else the last one worked on.
function useActiveRepo(ordered: Repo[]): string | null {
    const current = useCurrentRepo();
    const taskId = useMatch("/tasks/:id")?.params.id;
    const tasks = useTasks();
    const here = current ?? tasks.data?.find((task) => task.id === taskId)?.repo ?? null;
    useEffect(() => {
        if (here) rememberRepo(here);
    }, [here]);
    if (here) return here;
    const saved = lastRepo();
    return ordered.find((repo) => repo.id === saved)?.id ?? ordered[0]?.id ?? null;
}

function ProjectOption({
    repo,
    active,
    busy,
    position,
    count,
    sortable: canSort,
    onSelect,
}: {
    repo: Repo;
    active: boolean;
    busy: boolean;
    position: number;
    count: number;
    sortable: boolean;
    onSelect: () => void;
}) {
    const t = useTranslations("web");
    const sortable = useSortable({ id: repo.id, disabled: !canSort });
    const reorder = t("nav.reorder", { repo: repo.id, position: position + 1, count });
    return (
        <CommandItem
            ref={sortable.setNodeRef}
            value={repo.id}
            data-checked={active}
            onSelect={onSelect}
            style={{
                transform: CSS.Translate.toString(sortable.transform),
                transition: sortable.transition,
            }}
            className={cn("pl-1", sortable.isDragging && "z-10 opacity-60")}
        >
            <button
                type="button"
                ref={sortable.setActivatorNodeRef}
                {...sortable.attributes}
                {...sortable.listeners}
                // The item would open the project on the click that ends a drag, cmdk would move
                // the selection on the keys that drag.
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                    sortable.listeners?.onKeyDown?.(e);
                    if (e.key !== "Tab") e.preventDefault();
                }}
                aria-label={reorder}
                title={reorder}
                className={cn(
                    "flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-hidden group-hover/command-item:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing [@media(hover:none)]:opacity-100",
                    !canSort && "invisible",
                )}
            >
                <GripVerticalIcon className="size-3" />
            </button>
            <RepoIcon repo={repo} />
            <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className={cn("truncate", active && "font-medium")}>{repo.id}</span>
                {busy && (
                    <span className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT.running)}>
                        <span className="sr-only">{t("status.running")}</span>
                    </span>
                )}
                <span className="ml-auto font-mono text-[0.7rem] text-muted-foreground">
                    {repo.defaultBranch}
                </span>
            </span>
        </CommandItem>
    );
}

// The active project and a searchable list to switch to another, opened with its shortcut (P by
// default). The handles reorder the list by mouse, touch and keyboard while nothing is searched.
function ProjectSwitcher({
    ordered,
    active,
    setOrder,
    close,
    hrefOf = (id) => `/project/${id}`,
}: {
    ordered: Repo[];
    active: string;
    setOrder: (ids: string[]) => void;
    close: () => void;
    hrefOf?: (id: string) => string;
}) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const keyMap = useKeyMap();
    const tasks = useTasks();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (!triggered(e, "projects")) return;
            e.preventDefault();
            setOpen((value) => !value);
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, []);
    const repo = ordered.find((r) => r.id === active);
    const busy = new Set(
        (tasks.data ?? []).filter((task) => task.status === "running").map((task) => task.repo),
    );
    const ids = ordered.map((r) => r.id);
    const place = (id: UniqueIdentifier) => ({
        repo: String(id),
        position: ids.indexOf(String(id)) + 1,
        count: ids.length,
    });
    const onDragEnd = ({ active: dragged, over }: DragEndEvent) => {
        if (!over || dragged.id === over.id) return;
        setOrder(arrayMove(ids, ids.indexOf(String(dragged.id)), ids.indexOf(String(over.id))));
    };
    const shortcut = keysOf(keyMap.projects).join("+");
    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setQuery("");
            }}
        >
            <PopoverTrigger asChild>
                <SidebarMenuButton
                    tooltip={`${active} (${shortcut})`}
                    aria-label={t("nav.switchProject", { repo: active })}
                    className="h-10 border border-sidebar-border data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:border-transparent"
                >
                    <RepoIcon repo={repo} />
                    <span className="truncate font-medium">{active}</span>
                    {busy.has(active) && (
                        <span
                            className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT.running)}
                        />
                    )}
                    <span className="ml-auto font-mono text-[0.7rem] text-sidebar-foreground/60">
                        {repo?.defaultBranch}
                    </span>
                    <ChevronsUpDownIcon className="text-sidebar-foreground/60" />
                </SidebarMenuButton>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                collisionPadding={8}
                className="w-(--radix-popover-trigger-width) min-w-64 gap-0 p-0"
            >
                <Command>
                    <CommandInput
                        value={query}
                        onValueChange={setQuery}
                        placeholder={t("nav.searchProjects")}
                        aria-label={t("nav.searchProjects")}
                    />
                    <CommandList>
                        <CommandEmpty>{t("search.empty")}</CommandEmpty>
                        <DndContext
                            sensors={sensors}
                            collisionDetection={closestCenter}
                            modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                            onDragEnd={onDragEnd}
                            accessibility={{
                                screenReaderInstructions: { draggable: t("nav.dragHint") },
                                announcements: {
                                    onDragStart: ({ active: a }) => t("nav.dragStart", place(a.id)),
                                    onDragOver: ({ active: a, over }) =>
                                        over
                                            ? t("nav.dragOver", {
                                                  ...place(over.id),
                                                  repo: String(a.id),
                                              })
                                            : undefined,
                                    onDragEnd: ({ active: a, over }) =>
                                        over
                                            ? t("nav.dragEnd", {
                                                  ...place(over.id),
                                                  repo: String(a.id),
                                              })
                                            : t("nav.dragCancel", { repo: String(a.id) }),
                                    onDragCancel: ({ active: a }) =>
                                        t("nav.dragCancel", { repo: String(a.id) }),
                                },
                            }}
                        >
                            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                                <CommandGroup heading={`${t("nav.projects")} · ${ids.length}`}>
                                    {ordered.map((r, position) => (
                                        <ProjectOption
                                            key={r.id}
                                            repo={r}
                                            active={r.id === active}
                                            busy={busy.has(r.id)}
                                            position={position}
                                            count={ids.length}
                                            sortable={!query}
                                            onSelect={() => {
                                                setOpen(false);
                                                setQuery("");
                                                close();
                                                navigate(hrefOf(r.id));
                                            }}
                                        />
                                    ))}
                                </CommandGroup>
                            </SortableContext>
                        </DndContext>
                    </CommandList>
                </Command>
                <div className="border-t p-2">
                    <AddRepoMenu
                        wide
                        onAdded={() => {
                            setOpen(false);
                            close();
                        }}
                    />
                </div>
            </PopoverContent>
        </Popover>
    );
}

// The active project's pages, then its pinned and latest tasks.
function ProjectNav({ repo, close }: { repo: string; close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const current = useCurrentRepo();
    const tasks = useTasks();
    const pins = usePins();
    const waiting = useNow(repo).data?.needs.length ?? 0;
    const threads = threadsOf(tasks.data ?? []).filter(
        (task) => task.repo === repo && !task.archivedAt,
    );
    // Pinned tasks on top, in the order they were pinned, then the latest few.
    const pinned = (pins.data ?? []).flatMap((id) => threads.filter((task) => task.id === id));
    const rest = threads.filter((task) => !pinned.includes(task));
    return (
        <>
            <SidebarGroup>
                <SidebarMenu>
                    {repoPages(repo).map(({ to, key, Icon }) => (
                        <SidebarMenuItem key={key}>
                            <SidebarMenuButton
                                asChild
                                tooltip={t(`nav.${key}`)}
                                isActive={
                                    current === repo &&
                                    (pathname === to.split("?")[0] ||
                                        (key !== "tasks" && pathname.startsWith(`${to}/`)))
                                }
                            >
                                <Link to={to} onClick={close}>
                                    <Icon />
                                    <span>{t(`nav.${key}`)}</span>
                                </Link>
                            </SidebarMenuButton>
                            {key === "now" && waiting > 0 && (
                                <SidebarMenuBadge
                                    aria-label={t("nav.nowCount", { count: waiting })}
                                >
                                    {waiting}
                                </SidebarMenuBadge>
                            )}
                        </SidebarMenuItem>
                    ))}
                </SidebarMenu>
            </SidebarGroup>
            {pinned.length > 0 && (
                <SidebarGroup className="group-data-[collapsible=icon]:hidden">
                    <SidebarGroupLabel>{t("nav.pinned")}</SidebarGroupLabel>
                    <SidebarMenu>
                        {pinned.map((task) => (
                            <RecentTask key={task.id} task={task} pinned close={close} />
                        ))}
                    </SidebarMenu>
                </SidebarGroup>
            )}
            {rest.length > 0 && (
                <SidebarGroup className="group-data-[collapsible=icon]:hidden">
                    <SidebarGroupLabel>{t("nav.recent")}</SidebarGroupLabel>
                    <SidebarMenu>
                        {rest.slice(0, RECENT).map((task) => (
                            <RecentTask key={task.id} task={task} pinned={false} close={close} />
                        ))}
                        {rest.length > RECENT && (
                            <SidebarMenuItem>
                                <SidebarMenuButton asChild size="sm">
                                    <Link
                                        to={`/project/${repo}`}
                                        onClick={close}
                                        className="pl-6 text-sidebar-foreground/70"
                                    >
                                        <span>{t("nav.more")}</span>
                                    </Link>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        )}
                    </SidebarMenu>
                </SidebarGroup>
            )}
        </>
    );
}

// The installation's data folder, on a line of its own; a click copies it.
function StoredIn({ home }: { home: string }) {
    const t = useTranslations("web");
    const [copied, setCopied] = useState(false);
    const copy = () =>
        void navigator.clipboard.writeText(home).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        });
    return (
        <div className="px-2 pt-2 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
            <p>{t("nav.storedIn")}</p>
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        onClick={copy}
                        className="flex w-full min-w-0 items-center gap-1 rounded-sm text-left font-mono outline-hidden hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                    >
                        <span className="truncate">{home}</span>
                        {copied ? (
                            <CheckIcon className="size-3 shrink-0" />
                        ) : (
                            <CopyIcon className="size-3 shrink-0 opacity-60" />
                        )}
                    </button>
                </TooltipTrigger>
                <TooltipContent side="right" className="max-w-96 break-all">
                    <p className="font-mono">{home}</p>
                    <p className="opacity-70">{t(copied ? "nav.pathCopied" : "nav.copyPath")}</p>
                </TooltipContent>
            </Tooltip>
        </div>
    );
}

// One project under the settings: a row that folds its own sections out in place.
// The settings level replaces the menu, Back in the header returns to it. Under the general
// settings one project's sections, with the switcher to another that keeps the open section.
function SettingsNav({
    ordered,
    active,
    setOrder,
    close,
}: {
    ordered: Repo[];
    active: string | null;
    setOrder: (ids: string[]) => void;
    close: () => void;
}) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const home = useSettings().data?.home;
    const section = pathname.match(/^\/project\/[^/]+\/settings\/([^/]+)/)?.[1] ?? "general";
    return (
        <>
            <SidebarGroup>
                <SidebarGroupLabel>{t("nav.generalSettings")}</SidebarGroupLabel>
                <SidebarMenu>
                    {SETTINGS.map(({ key, Icon }) => {
                        const to = `/settings/general/${key}`;
                        return (
                            <SidebarMenuItem key={key}>
                                <SidebarMenuButton
                                    asChild
                                    isActive={pathname === to}
                                    tooltip={t(`settings.${key}`)}
                                >
                                    <Link to={to} onClick={close}>
                                        <Icon />
                                        <span>{t(`settings.${key}`)}</span>
                                    </Link>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        );
                    })}
                </SidebarMenu>
                {home && <StoredIn home={home} />}
            </SidebarGroup>
            {active && (
                <SidebarGroup>
                    <SidebarGroupLabel>{t("nav.projectSettings")}</SidebarGroupLabel>
                    <SidebarMenu>
                        <SidebarMenuItem>
                            <ProjectSwitcher
                                ordered={ordered}
                                active={active}
                                setOrder={setOrder}
                                close={close}
                                hrefOf={(id) => `/project/${id}/settings/${section}`}
                            />
                        </SidebarMenuItem>
                    </SidebarMenu>
                    <SidebarMenu
                        aria-label={t("nav.settingsOf", { repo: active })}
                        className="mt-2"
                    >
                        {REPO_SETTINGS.map(({ key, path, Icon }) => {
                            const to = `/project/${active}/settings/${path}`;
                            return (
                                <SidebarMenuItem key={key}>
                                    <SidebarMenuButton
                                        asChild
                                        isActive={pathname === to}
                                        tooltip={`${active}: ${t(`projectSettings.${key}`)}`}
                                    >
                                        <Link to={to} onClick={close}>
                                            <Icon />
                                            <span>{t(`projectSettings.${key}`)}</span>
                                        </Link>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            );
                        })}
                    </SidebarMenu>
                </SidebarGroup>
            )}
        </>
    );
}

const initials = (name: string) =>
    name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join("");

// Corivo's user menu: the account (without accounts, the machine OLIMP trusts), the version, the
// language and theme, signing out.
function AccountMenu({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const me = useMe();
    const { signOut } = useAuth();
    const { isMobile } = useSidebar();
    const machine = useMachine(false).data;
    const version = useVersion().data;
    const [versionOpen, setVersionOpen] = useState(false);
    const name = me ? me.name : (machine?.user ?? t("header.machine"));
    const updates = (version?.update?.behind ?? 0) > 0;
    return (
        <>
            <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                    <SidebarMenuButton
                        size="lg"
                        tooltip={name}
                        className="min-w-0 flex-1 data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                    >
                        <Avatar className="relative overflow-visible">
                            <AvatarFallback>
                                {me ? initials(me.name) : <MonitorIcon className="size-4" />}
                            </AvatarFallback>
                            {updates && (
                                <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-brand ring-2 ring-sidebar" />
                            )}
                        </Avatar>
                        <span className="grid flex-1 text-left text-sm leading-tight">
                            <span className="truncate font-medium">{name}</span>
                            <span className="truncate text-xs text-muted-foreground">
                                {me
                                    ? t(`header.role.${me.role}`)
                                    : machine
                                      ? t("header.onMachine", { host: machine.hostname })
                                      : t("header.open")}
                            </span>
                        </span>
                        <MoreHorizontalIcon className="ml-auto" />
                    </SidebarMenuButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
                    side={isMobile ? "bottom" : "top"}
                    align="start"
                    sideOffset={4}
                    collisionPadding={8}
                >
                    <DropdownMenuItem asChild className="text-muted-foreground">
                        <Link to="/settings/general/accounts" onClick={close}>
                            {me ? t("header.account") : t("header.accounts")}
                        </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild className="text-muted-foreground">
                        <Link to="/settings/general/resources" onClick={close}>
                            {t("header.machineSettings")}
                        </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild className="text-muted-foreground">
                        <Link to="/docs/api" onClick={close}>
                            {t("nav.apiDocs")}
                        </Link>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setVersionOpen(true)}>
                        <span className="flex-1">
                            OLIMP {version ? `v${version.version}` : ""}
                            {version?.git && (
                                <span className="ml-1.5 font-mono text-xs text-muted-foreground">
                                    {version.git.commit}
                                </span>
                            )}
                        </span>
                        {updates && (
                            <Badge variant="info" className="ml-2">
                                {t("header.update")}
                            </Badge>
                        )}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <div className="space-y-2 px-1 py-1.5">
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-sm text-muted-foreground">
                                {t("header.language")}
                            </span>
                            <LanguageSelect className="w-32" />
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-sm text-muted-foreground">
                                {t("header.theme")}
                            </span>
                            <ThemeToggle />
                        </div>
                    </div>
                    {me && (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={signOut}>
                                {t("header.signOut")}
                            </DropdownMenuItem>
                        </>
                    )}
                </DropdownMenuContent>
            </DropdownMenu>
            <VersionDialog open={versionOpen} onOpenChange={setVersionOpen} />
        </>
    );
}

export function AppSidebar() {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const { setOpenMobile, state } = useSidebar();
    // On a phone the sidebar is a sheet over the page: a click on a link closes it.
    const close = () => setOpenMobile(false);
    const repos = useRepos();
    const [order, setOrder] = useStoredList("olimp.repoOrder");
    const ordered = inOrder(repos.data ?? [], order);
    const active = useActiveRepo(ordered);
    const managerMode = isManagerPath(pathname);
    const newTask = active ? `${NEW_TASK}?repo=${active}` : NEW_TASK;
    useNewTaskShortcut(newTask);
    // The menu opens on the level of the current page and follows navigation, as in the kit.
    const [drill, setDrill] = useState(() => drillOf(pathname));
    const [drillFor, setDrillFor] = useState(pathname);
    if (drillFor !== pathname) {
        setDrillFor(pathname);
        setDrill(drillOf(pathname));
    }
    const header = useRef<HTMLDivElement>(null);
    const drillTo = (next: boolean) => {
        // The clicked button leaves with its level, so focus goes to the first button of the new one.
        flushSync(() => setDrill(next));
        header.current?.querySelector<HTMLElement>("[data-sidebar=menu-button]")?.focus();
    };
    return (
        <Sidebar variant="inset" collapsible="icon" mobileCloseLabel={t("common.close")}>
            <SidebarHeader ref={header}>
                <Link
                    to="/dashboard"
                    onClick={close}
                    aria-label="OLIMP"
                    className="flex h-10 items-center px-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
                >
                    <Logo />
                </Link>
                {!drill && <ModeSwitch close={close} />}
                <SidebarMenu>
                    {drill ? (
                        <SidebarMenuItem>
                            <SidebarMenuButton
                                tooltip={t("nav.back")}
                                onClick={() => drillTo(false)}
                            >
                                <ChevronLeftIcon />
                                <span>{t("nav.back")}</span>
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    ) : managerMode ? (
                        <SidebarMenuItem>
                            <SidebarMenuButton
                                asChild
                                variant="active"
                                isActive={pathname === NEW_MANAGER}
                                tooltip={t("managers.new")}
                                className="relative justify-center font-medium"
                            >
                                <Link to={NEW_MANAGER} onClick={close}>
                                    <PlusIcon />
                                    <span className="group-data-[collapsible=icon]:hidden">
                                        {t("managers.new")}
                                    </span>
                                </Link>
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    ) : (
                        <SidebarMenuItem>
                            <SidebarMenuButton
                                asChild
                                variant="active"
                                isActive={pathname === NEW_TASK}
                                tooltip={`${t("nav.newTask")} (C)`}
                                className="relative justify-center font-medium"
                            >
                                <Link to={newTask} onClick={close}>
                                    <PlusIcon />
                                    <span className="group-data-[collapsible=icon]:hidden">
                                        {t("nav.newTask")}
                                    </span>
                                </Link>
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    )}
                </SidebarMenu>
                {!drill && !managerMode && active && (
                    <SidebarMenu>
                        <SidebarMenuItem>
                            <ProjectSwitcher
                                ordered={ordered}
                                active={active}
                                setOrder={setOrder}
                                close={close}
                            />
                        </SidebarMenuItem>
                    </SidebarMenu>
                )}
            </SidebarHeader>
            {/* Edge to edge: the inset frame pads the sidebar. */}
            {!drill && <SidebarSeparator className="mx-0 group-data-[variant=inset]:-mx-2" />}
            {/* Only the content scrolls. The fade reaches full size within half the scroll, as on the infra panel's
                long list. A new level, project or collapse remounts it, so it opens on the active item with the fade reset. */}
            <SidebarContent
                ref={showActive}
                key={`${state}:${drill}:${managerMode}:${active}`}
                className="[--scroll-fade-reveal:min(calc(var(--spacing)*24),50%)] group-data-[variant=inset]:-mx-2 group-data-[variant=inset]:px-2"
            >
                {drill ? (
                    <SettingsNav
                        ordered={ordered}
                        active={active}
                        setOrder={setOrder}
                        close={close}
                    />
                ) : managerMode ? (
                    <ManagerNav close={close} />
                ) : (
                    <>
                        {repos.data && !repos.data.length && (
                            <SidebarGroup className="group-data-[collapsible=icon]:hidden">
                                <EmptyState
                                    icon={<FolderGit2Icon />}
                                    title={t("repos.emptyTitle")}
                                    description={t("repos.empty")}
                                    className="p-4 [&_.empty-glass-glow]:hidden"
                                >
                                    <AddRepoMenu onAdded={close} />
                                </EmptyState>
                            </SidebarGroup>
                        )}
                        {active && <ProjectNav repo={active} close={close} />}
                        <SidebarGroup>
                            <SidebarGroupLabel>{t("nav.workspace")}</SidebarGroupLabel>
                            <SidebarMenu>
                                <SidebarMenuItem>
                                    <SidebarMenuButton
                                        asChild
                                        isActive={pathname === "/dashboard"}
                                        tooltip={t("nav.dashboard")}
                                    >
                                        <Link to="/dashboard" onClick={close}>
                                            <LayoutDashboardIcon />
                                            <span>{t("nav.dashboard")}</span>
                                        </Link>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                                <SidebarMenuItem>
                                    <SidebarMenuButton
                                        asChild
                                        isActive={pathname === "/tasks"}
                                        tooltip={t("nav.allTasks")}
                                    >
                                        <Link to="/tasks" onClick={close}>
                                            <LayersIcon />
                                            <span>{t("nav.allTasks")}</span>
                                        </Link>
                                    </SidebarMenuButton>
                                </SidebarMenuItem>
                            </SidebarMenu>
                        </SidebarGroup>
                    </>
                )}
            </SidebarContent>
            <SidebarFooter>
                <PlanUsageMeter />
                <SidebarMenu className="space-y-2">
                    <SidebarMenuItem>
                        <SearchMenu close={close} />
                    </SidebarMenuItem>
                    <SidebarMenuItem className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col">
                        <AccountMenu close={close} />
                        <SidebarMenuButton
                            asChild
                            tooltip={t("nav.generalSettings")}
                            isActive={!!drill}
                            className="size-8 shrink-0 justify-center"
                        >
                            {/* setDrill too: on Appearance already, after Back, the path stays the same. */}
                            <Link
                                to="/settings/general/appearance"
                                aria-label={t("nav.generalSettings")}
                                onClick={() => {
                                    setDrill(true);
                                    close();
                                }}
                            >
                                <SettingsIcon />
                            </Link>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                </SidebarMenu>
            </SidebarFooter>
            {/* On the edge between the sidebar and the page; collapsed, the page sits 0.5rem further. */}
            <SidebarTrigger className="absolute top-5 -right-3 z-30 hidden size-6 rounded-full border bg-background shadow-sm hover:bg-muted lg:inline-flex group-data-[collapsible=icon]:-right-4 [&_svg:not([class*='size-'])]:size-3.5" />
        </Sidebar>
    );
}
