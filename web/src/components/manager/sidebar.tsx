import { BotIcon, FolderGit2Icon, InboxIcon, ListTodoIcon, SettingsIcon } from "lucide-react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { Age, ManagerStateText } from "@/components/manager/labels";
import {
    SidebarGroup,
    SidebarGroupLabel,
    SidebarMenu,
    SidebarMenuBadge,
    SidebarMenuButton,
    SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { lastManager, useManagers, useSeen } from "@/lib/manager-queries";
import {
    activityOf,
    byActivity,
    isManagerPath,
    isUnread,
    MANAGER_APPROVALS,
    MANAGER_HOME,
    MANAGER_NOW,
    MANAGER_SETTINGS,
    managerIdOf,
    managerPath,
    waitingOf,
} from "@/lib/managers";
import { lastRepo } from "@/lib/nav";
import type { ManagerView } from "@/lib/types";
import { cn } from "@/lib/utils";

// Whether any manager needs the person (a card, a question) or wrote something unread.
function useManagersAttention(): "waiting" | "unread" | null {
    const managers = useManagers().data ?? [];
    const seen = useSeen();
    if (managers.some((m) => waitingOf(m) > 0)) return "waiting";
    if (managers.some((m) => isUnread(m, seen[m.id]))) return "unread";
    return null;
}

// Projects | Manager under the logo. The mode is the address's; each half returns to where that
// mode was left. Away from the managers, a dot says one of them needs the person or wrote.
export function ModeSwitch({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const managers = useManagers().data;
    const manager = isManagerPath(pathname);
    const attention = useManagersAttention();
    const repo = lastRepo();
    const last = lastManager();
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
                aria-current={manager ? undefined : "page"}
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
                aria-current={manager ? "page" : undefined}
                title={t("nav.managerMode")}
                className={item}
            >
                <BotIcon />
                <span className="group-data-[collapsible=icon]:sr-only">
                    {t("nav.managerMode")}
                </span>
                {!manager && attention && (
                    <span
                        role="img"
                        aria-label={t(`managers.attention.${attention}`)}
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

function ManagerRow({
    manager,
    unread,
    active,
    close,
}: {
    manager: ManagerView;
    unread: boolean;
    active: boolean;
    close: () => void;
}) {
    const t = useTranslations("web");
    const waiting = waitingOf(manager) > 0;
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                asChild
                size="lg"
                isActive={active}
                tooltip={manager.name}
                className="h-auto min-h-12 py-1.5"
            >
                <Link to={managerPath(manager.id)} onClick={close}>
                    <CharacterAvatar id={manager.character} />
                    <span className="grid min-w-0 flex-1 leading-tight">
                        <span
                            className={cn(
                                "wrap-anywhere text-sm",
                                (waiting || unread) && "font-semibold",
                            )}
                        >
                            {manager.name}
                        </span>
                        <ManagerStateText manager={manager} className="text-xs" />
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1 self-start pt-0.5 text-[0.7rem] text-muted-foreground">
                        <Age iso={activityOf(manager)} />
                        {(waiting || unread) && (
                            <span
                                role="img"
                                aria-label={t(
                                    `managers.attention.${waiting ? "waiting" : "unread"}`,
                                )}
                                className={cn(
                                    "size-2 rounded-full",
                                    waiting ? "bg-info" : "bg-brand",
                                )}
                            />
                        )}
                    </span>
                </Link>
            </SidebarMenuButton>
        </SidebarMenuItem>
    );
}

// Manager mode: the managers, the latest activity first, then the pages across them.
export function ManagerNav({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const managers = useManagers();
    const seen = useSeen();
    const open = managerIdOf(pathname);
    const list = byActivity(managers.data ?? []);
    const cards = list.reduce((sum, m) => sum + m.pendingCards, 0);
    const waiting = list.reduce((sum, m) => sum + waitingOf(m), 0);
    const pages = [
        { to: MANAGER_APPROVALS, key: "approvals", Icon: InboxIcon, count: cards },
        { to: MANAGER_NOW, key: "now", Icon: ListTodoIcon, count: waiting },
        { to: MANAGER_SETTINGS, key: "settings", Icon: SettingsIcon, count: 0 },
    ] as const;
    const countLabel = (key: (typeof pages)[number]["key"], count: number) =>
        key === "approvals"
            ? t("managers.nav.approvalsCount", { count })
            : t("managers.nav.nowCount", { count });
    return (
        <>
            <SidebarGroup>
                <SidebarGroupLabel>{t("managers.list")}</SidebarGroupLabel>
                <SidebarMenu>
                    {managers.isPending &&
                        [0, 1].map((n) => (
                            <SidebarMenuItem key={n} className="flex items-center gap-2 p-2">
                                <Skeleton className="size-8 rounded-[22%]" />
                                <span className="grid flex-1 gap-1.5 group-data-[collapsible=icon]:hidden">
                                    <Skeleton className="h-3.5 w-24" />
                                    <Skeleton className="h-3 w-32" />
                                </span>
                            </SidebarMenuItem>
                        ))}
                    {list.map((manager) => (
                        <ManagerRow
                            key={manager.id}
                            manager={manager}
                            unread={open !== manager.id && isUnread(manager, seen[manager.id])}
                            active={open === manager.id}
                            close={close}
                        />
                    ))}
                </SidebarMenu>
                {managers.data && !list.length && (
                    <p className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
                        {t("managers.none")}
                    </p>
                )}
            </SidebarGroup>
            <SidebarGroup>
                <SidebarGroupLabel>{t("nav.workspace")}</SidebarGroupLabel>
                <SidebarMenu>
                    {pages.map(({ to, key, Icon, count }) => (
                        <SidebarMenuItem key={key}>
                            <SidebarMenuButton
                                asChild
                                isActive={pathname === to}
                                tooltip={t(`managers.nav.${key}`)}
                            >
                                <Link to={to} onClick={close}>
                                    <Icon />
                                    <span>{t(`managers.nav.${key}`)}</span>
                                </Link>
                            </SidebarMenuButton>
                            {count > 0 && (
                                <SidebarMenuBadge aria-label={countLabel(key, count)}>
                                    {count}
                                </SidebarMenuBadge>
                            )}
                        </SidebarMenuItem>
                    ))}
                </SidebarMenu>
            </SidebarGroup>
        </>
    );
}
