import { useQueryClient } from "@tanstack/react-query";
import {
    BotIcon,
    CheckCheckIcon,
    CircleDotIcon,
    FolderGit2Icon,
    MessageSquareIcon,
    MoreHorizontalIcon,
    PauseIcon,
    PlayIcon,
    PlusIcon,
    SettingsIcon,
    Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { DeleteManagerDialog } from "@/components/manager/actions";
import { Loading } from "@/components/page";
import { Age } from "@/components/spaces/labels";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    SidebarGroup,
    SidebarGroupLabel,
    SidebarMenu,
    SidebarMenuAction,
    SidebarMenuBadge,
    SidebarMenuButton,
    SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { lastRepo } from "@/lib/nav";
import {
    lastSpace,
    rereadSpaces,
    useSpaces,
    useUpdateSpace,
    useWaiting,
} from "@/lib/space-queries";
import {
    isManagerPath,
    isResting,
    isUnread,
    lastActivity,
    MANAGER_APPROVALS,
    MANAGER_HOME,
    MANAGER_NOW,
    MANAGER_SETTINGS,
    managerIdOf,
    managerPath,
    managerSettingsPath,
    NEW_MANAGER,
    needsYouCount,
    orderManagers,
    type SpacePreview,
    spacePreview,
    waitingOf,
} from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";

// Whether any manager needs the person (a card, a question) or wrote something unread.
function useManagersAttention(): "waiting" | "unread" | null {
    const managers = useSpaces().data ?? [];
    if (managers.some((m) => waitingOf(m) > 0)) return "waiting";
    if (managers.some((m) => !isResting(m) && isUnread(m))) return "unread";
    return null;
}

// Projects | Manager under the logo, as Cezar's Classic switch. The mode is the address's; each
// half returns to where that mode was left. Away from Manager, a dot says a manager needs the
// person (blue) or wrote something unread.
export function ModeSwitch({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const managers = useSpaces().data;
    const inManager = isManagerPath(pathname);
    const attention = useManagersAttention();
    const repo = lastRepo();
    const last = lastSpace();
    const managerTo =
        last && managers?.some((m) => m.id === last) ? managerPath(last) : MANAGER_HOME;
    const item =
        "relative flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-sidebar-foreground/70 outline-hidden transition-colors hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-background aria-[current=page]:text-sidebar-foreground aria-[current=page]:shadow-sm group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:px-0 [&_svg]:size-4 [&_svg]:shrink-0";
    return (
        <nav
            aria-label={t("nav.mode")}
            className="flex gap-1 rounded-lg bg-sidebar-accent p-1 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0"
        >
            <Link
                to={repo ? `/project/${repo}` : "/dashboard"}
                onClick={close}
                aria-current={inManager ? undefined : "page"}
                title={t("nav.projectsMode")}
                className={item}
            >
                <FolderGit2Icon />
                <span className="group-data-[collapsible=icon]:sr-only">
                    {t("nav.projectsMode")}
                </span>
            </Link>
            <Link
                to={managerTo}
                onClick={close}
                aria-current={inManager ? "page" : undefined}
                title={t("nav.managerMode")}
                className={item}
            >
                <BotIcon />
                <span className="group-data-[collapsible=icon]:sr-only">
                    {t("nav.managerMode")}
                </span>
                {!inManager && attention && (
                    <span
                        role="img"
                        aria-label={t(`manager.attention.${attention}`)}
                        className={cn(
                            "absolute top-1 right-1 size-2 rounded-full ring-2 ring-sidebar-accent",
                            attention === "waiting" ? "bg-info" : "bg-brand",
                        )}
                    />
                )}
            </Link>
        </nav>
    );
}

// "New manager" at the top of Manager mode, where Projects has "New task".
export function NewManagerButton({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                asChild
                variant="active"
                isActive={pathname === NEW_MANAGER}
                tooltip={t("manager.new")}
                className="relative justify-center font-medium"
            >
                <Link to={NEW_MANAGER} onClick={close}>
                    <PlusIcon />
                    <span className="group-data-[collapsible=icon]:hidden">{t("manager.new")}</span>
                </Link>
            </SidebarMenuButton>
        </SidebarMenuItem>
    );
}

// The line under a manager's name, as Cezar's managerRowPreview: that it is inactive, what waits
// for the person, that it works, else the start of what it wrote last.
export function usePreviewText() {
    const t = useTranslations("web");
    return (preview: SpacePreview) =>
        "text" in preview
            ? preview.text
            : preview.key === "questions" || preview.key === "cards"
              ? t(`manager.row.${preview.key}`, { count: preview.count })
              : t(`manager.row.${preview.key}`);
}

// A manager's own menu, from the row's ⋯ (Cezar's): open, settings, deactivate or reactivate,
// delete.
function ManagerRowMenu({ manager, close }: { manager: SpaceView; close: () => void }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateSpace(manager.id);
    const [deleting, setDeleting] = useState(false);
    const go = (to: string) => {
        close();
        void navigate(to);
    };
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <SidebarMenuAction
                        showOnHover
                        className="top-1/2! -translate-y-1/2"
                        aria-label={t("manager.row.menu", { name: manager.name })}
                    >
                        {update.isPending ? <Spinner /> : <MoreHorizontalIcon />}
                    </SidebarMenuAction>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="right" align="start" className="w-56">
                    <DropdownMenuItem onSelect={() => go(managerPath(manager.id))}>
                        <MessageSquareIcon />
                        {t("manager.row.open")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => go(managerSettingsPath(manager.id))}>
                        <SettingsIcon />
                        {t("manager.gear.settings")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {isResting(manager) ? (
                        <DropdownMenuItem onSelect={() => update.mutate({ state: "active" })}>
                            <PlayIcon />
                            {t("manager.activity.reactivate")}
                        </DropdownMenuItem>
                    ) : (
                        <DropdownMenuItem onSelect={() => update.mutate({ state: "paused" })}>
                            <PauseIcon />
                            {t("manager.activity.deactivate")}
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                        <Trash2Icon />
                        {t("manager.delete.menu")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <DeleteManagerDialog manager={manager} open={deleting} onOpenChange={setDeleting} />
        </>
    );
}

// One manager in the sidebar, as Cezar's: its face (grey while inactive), its name and the latest
// line (blue while it waits on the person), then the dot and the age; its menu on hover.
function ManagerRow({
    manager,
    active,
    close,
}: {
    manager: SpaceView;
    active: boolean;
    close: () => void;
}) {
    const t = useTranslations("web");
    const previewText = usePreviewText();
    const resting = isResting(manager);
    const waiting = waitingOf(manager);
    const unread = !active && !resting && isUnread(manager);
    const attention = waiting > 0 && !resting ? "waiting" : unread ? "unread" : null;
    const preview = previewText(spacePreview(manager));
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                asChild
                isActive={active}
                tooltip={manager.name}
                className="h-auto min-h-12 py-1.5 group-data-[collapsible=icon]:p-0! max-md:min-h-14"
            >
                <Link to={managerPath(manager.id)} onClick={close}>
                    <CharacterAvatar
                        id={manager.character}
                        resting={resting}
                        className="size-[30px]"
                    />
                    <span className="grid min-w-0 flex-1 gap-0.5 group-data-[collapsible=icon]:hidden">
                        <span
                            className={cn(
                                "leading-snug wrap-anywhere",
                                resting
                                    ? "font-medium text-muted-foreground"
                                    : attention
                                      ? "font-semibold"
                                      : "font-medium",
                            )}
                        >
                            {manager.name}
                            {resting && (
                                <span className="sr-only">, {t("manager.row.inactive")}</span>
                            )}
                            {attention && (
                                <span className="sr-only">
                                    , {t(`manager.attention.${attention}`)}
                                </span>
                            )}
                        </span>
                        <span
                            className={cn(
                                "truncate text-xs",
                                attention === "waiting" ? "text-info" : "text-muted-foreground",
                            )}
                        >
                            {preview}
                        </span>
                    </span>
                    {/* Hidden under the ⋯ while the row is hovered (Cezar's design § 02). */}
                    <span className="flex shrink-0 flex-col items-end gap-1 self-center group-hover/menu-item:invisible group-focus-within/menu-item:invisible group-data-[collapsible=icon]:hidden">
                        {attention && (
                            <span
                                aria-hidden
                                className={cn(
                                    "size-1.5 rounded-full",
                                    attention === "waiting" ? "bg-info" : "bg-brand",
                                )}
                            />
                        )}
                        <Age
                            iso={lastActivity(manager)}
                            className="text-[0.7rem] text-muted-foreground"
                        />
                    </span>
                </Link>
            </SidebarMenuButton>
            <ManagerRowMenu manager={manager} close={close} />
        </SidebarMenuItem>
    );
}

// The thin "Inactive · N" line the inactive managers sort under.
export function InactiveDivider({ count, className }: { count: number; className?: string }) {
    const t = useTranslations("web");
    return (
        <div
            role="presentation"
            className={cn(
                "flex items-center gap-2 px-2 pt-2 pb-0.5 text-xs text-muted-foreground after:h-px after:flex-1 after:bg-border group-data-[collapsible=icon]:hidden",
                className,
            )}
        >
            {t("manager.inactiveCount", { count })}
        </div>
    );
}

// The Managers heading's ⋯: every manager off or back on at once.
function BulkMenu({ managers }: { managers: SpaceView[] }) {
    const t = useTranslations("web");
    const client = useQueryClient();
    const [busy, setBusy] = useState(false);
    const active = managers.filter((m) => !isResting(m));
    const inactive = managers.filter(isResting);
    const setAll = async (list: SpaceView[], state: "active" | "paused") => {
        setBusy(true);
        try {
            await Promise.allSettled(
                list.map((m) => api(`/api/spaces/${m.id}`, { method: "PATCH", body: { state } })),
            );
        } finally {
            rereadSpaces(client);
            setBusy(false);
        }
    };
    if (!managers.length) return null;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label={t("manager.bulk.menu")}
                    className="absolute top-3.5 right-3 flex size-5 items-center justify-center rounded-md text-sidebar-foreground/70 outline-hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:hidden [&>svg]:size-4"
                >
                    {busy ? <Spinner /> : <MoreHorizontalIcon />}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    {t("manager.bulk.summary", {
                        active: active.length,
                        inactive: inactive.length,
                    })}
                </DropdownMenuLabel>
                <DropdownMenuItem
                    disabled={!active.length || busy}
                    onSelect={() => void setAll(active, "paused")}
                >
                    <PauseIcon />
                    {t("manager.bulk.deactivate")}
                </DropdownMenuItem>
                <DropdownMenuItem
                    disabled={!inactive.length || busy}
                    onSelect={() => void setAll(inactive, "active")}
                >
                    <PlayIcon />
                    {t("manager.bulk.reactivate")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

// One row of the Workspace group, with its count.
function WorkspaceRow({
    to,
    icon: Icon,
    label,
    count,
    countLabel,
    close,
}: {
    to: string;
    icon: typeof CircleDotIcon;
    label: string;
    count?: number;
    countLabel?: string;
    close: () => void;
}) {
    const { pathname } = useLocation();
    return (
        <SidebarMenuItem>
            <SidebarMenuButton asChild isActive={pathname === to} tooltip={label}>
                <Link to={to} onClick={close}>
                    <Icon />
                    <span>{label}</span>
                </Link>
            </SidebarMenuButton>
            {count !== undefined && (
                <SidebarMenuBadge
                    aria-label={countLabel}
                    className={cn(
                        "rounded-full px-1.5",
                        count > 0 ? "bg-info text-white" : "bg-muted text-muted-foreground",
                    )}
                >
                    {count}
                </SidebarMenuBadge>
            )}
        </SidebarMenuItem>
    );
}

// Manager mode's sidebar body, as Cezar's Classic: the managers with their latest line, the
// inactive ones under a divider, then the Workspace group: Now, Approvals and Manager settings.
export function ManagerNav({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const managers = useSpaces();
    const waiting = useWaiting();
    const here = managerIdOf(pathname);
    const ordered = orderManagers(managers.data ?? []);
    const active = ordered.filter((m) => !isResting(m));
    const inactive = ordered.filter(isResting);
    const approvals = waiting.data?.items.filter((item) => item.kind === "card").length;
    const now = needsYouCount(waiting.data);
    const row = (manager: SpaceView) => (
        <ManagerRow key={manager.id} manager={manager} active={here === manager.id} close={close} />
    );
    return (
        <>
            <SidebarGroup className="relative">
                <SidebarGroupLabel>
                    {managers.data
                        ? t("manager.listCount", { count: ordered.length })
                        : t("manager.list")}
                </SidebarGroupLabel>
                <BulkMenu managers={ordered} />
                <SidebarMenu>
                    {managers.isPending && (
                        <SidebarMenuItem>
                            <Loading className="space-y-1">
                                {[0, 1, 2].map((n) => (
                                    <div key={n} className="flex items-center gap-2.5 p-2">
                                        <Skeleton className="size-[30px] rounded-[22%]" />
                                        <div className="grid flex-1 gap-1.5 group-data-[collapsible=icon]:hidden">
                                            <Skeleton className="h-3.5 w-28" />
                                            <Skeleton className="h-3 w-36" />
                                        </div>
                                    </div>
                                ))}
                            </Loading>
                        </SidebarMenuItem>
                    )}
                    {active.map(row)}
                    {inactive.length > 0 && (
                        <li>
                            <InactiveDivider count={inactive.length} />
                        </li>
                    )}
                    {inactive.map(row)}
                </SidebarMenu>
                {managers.data && !managers.data.length && (
                    <p className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
                        {t("manager.none")}
                    </p>
                )}
            </SidebarGroup>
            <SidebarGroup>
                <SidebarGroupLabel>{t("manager.workspace")}</SidebarGroupLabel>
                <SidebarMenu>
                    <WorkspaceRow
                        to={MANAGER_NOW}
                        icon={CircleDotIcon}
                        label={t("manager.now.nav")}
                        count={now || undefined}
                        countLabel={t("manager.needsYou", { count: now })}
                        close={close}
                    />
                    <WorkspaceRow
                        to={MANAGER_APPROVALS}
                        icon={CheckCheckIcon}
                        label={t("manager.approvals.nav")}
                        count={approvals}
                        countLabel={t("manager.approvals.count", { count: approvals ?? 0 })}
                        close={close}
                    />
                    <WorkspaceRow
                        to={MANAGER_SETTINGS}
                        icon={SettingsIcon}
                        label={t("manager.settings.nav")}
                        close={close}
                    />
                </SidebarMenu>
            </SidebarGroup>
        </>
    );
}
