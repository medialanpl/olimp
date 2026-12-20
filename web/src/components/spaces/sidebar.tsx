import {
    ArchiveIcon,
    BoxesIcon,
    CheckCheckIcon,
    ChevronRightIcon,
    CircleDotIcon,
    FolderGit2Icon,
    MessageSquarePlusIcon,
    MoreHorizontalIcon,
    PauseIcon,
    PlayIcon,
    PlusIcon,
    RepeatIcon,
    SettingsIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { Loading } from "@/components/page";
import { GoalStateIcon } from "@/components/spaces/labels";
import { openSay } from "@/components/spaces/say";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    SidebarGroup,
    SidebarGroupAction,
    SidebarGroupLabel,
    SidebarMenu,
    SidebarMenuAction,
    SidebarMenuBadge,
    SidebarMenuButton,
    SidebarMenuItem,
    SidebarMenuSub,
    SidebarMenuSubButton,
    SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { lastRepo } from "@/lib/nav";
import { keysOf, useKeyMap } from "@/lib/shortcuts";
import { lastSpace, useSpace, useSpaces, useUpdateSpace, useWaiting } from "@/lib/space-queries";
import {
    activeGoals,
    FOR_YOU,
    finishedGoals,
    finishedGoalsPath,
    forYouCount,
    goalIdOf,
    goalPath,
    isResting,
    isSpacesPath,
    isUnread,
    NEW_SPACE,
    orderSpaces,
    routinesPath,
    SPACES_HOME,
    type SpacePreview,
    spaceIdOf,
    spacePath,
    spacePreview,
    spaceSettingsPath,
    waitingOf,
} from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";

// Whether any workspace needs the person (a card, a question) or wrote something unread.
function useSpacesAttention(): "waiting" | "unread" | null {
    const spaces = useSpaces().data ?? [];
    if (spaces.some((s) => waitingOf(s) > 0)) return "waiting";
    if (spaces.some((s) => isUnread(s))) return "unread";
    return null;
}

// Projects | Workspaces under the logo. The view is the address's; each half returns to where
// that view was left. Away from the workspaces, a dot says one of them needs the person or wrote.
export function ModeSwitch({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const spaces = useSpaces().data;
    const inSpaces = isSpacesPath(pathname);
    const attention = useSpacesAttention();
    const repo = lastRepo();
    const last = lastSpace();
    const spacesTo = last && spaces?.some((s) => s.id === last) ? spacePath(last) : SPACES_HOME;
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
                aria-current={inSpaces ? undefined : "page"}
                title={t("nav.projectsMode")}
                className={item}
            >
                <FolderGit2Icon />
                <span className="group-data-[collapsible=icon]:sr-only">
                    {t("nav.projectsMode")}
                </span>
            </Link>
            <Link
                to={spacesTo}
                onClick={close}
                aria-current={inSpaces ? "page" : undefined}
                title={t("nav.spacesMode")}
                className={item}
            >
                <BoxesIcon />
                <span className="group-data-[collapsible=icon]:sr-only">{t("nav.spacesMode")}</span>
                {!inSpaces && attention && (
                    <span
                        role="img"
                        aria-label={t(`spaces.attention.${attention}`)}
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

// "Say something" at the top of the workspaces view, with its shortcut.
export function SayButton({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const keyMap = useKeyMap();
    const shortcut = keysOf(keyMap.say).join("+");
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                variant="active"
                tooltip={`${t("spaces.say.title")} (${shortcut})`}
                aria-keyshortcuts={keyMap.say.replace(/Key|Digit/g, "")}
                className="relative justify-center font-medium"
                onClick={() => {
                    close();
                    openSay(spaceIdOf(pathname));
                }}
            >
                <MessageSquarePlusIcon />
                <span className="group-data-[collapsible=icon]:hidden">
                    {t("spaces.say.title")}
                </span>
            </SidebarMenuButton>
        </SidebarMenuItem>
    );
}

// A count of what waits for the person, beside a row.
function Waiting({ count }: { count: number }) {
    const t = useTranslations("web");
    if (!count) return null;
    return (
        <span
            role="img"
            aria-label={t("spaces.needsYou", { count })}
            className="ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-info px-1.5 text-[0.7rem] font-semibold text-white tabular-nums"
        >
            {count}
        </span>
    );
}

// The goals of the open workspace: the open and paused ones, then the finished ones as one row.
function GoalsNav({ space, close }: { space: SpaceView; close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const detail = useSpace(space.id);
    const current = goalIdOf(pathname);
    if (detail.isPending)
        return (
            <SidebarMenuSub>
                <SidebarMenuSubItem>
                    <Loading className="space-y-3 px-2 py-1.5">
                        <Skeleton className="h-3.5 w-28" />
                        <Skeleton className="h-3.5 w-24" />
                    </Loading>
                </SidebarMenuSubItem>
            </SidebarMenuSub>
        );
    const goals = activeGoals(detail.data?.goals ?? []);
    const finished = finishedGoals(detail.data?.goals ?? []);
    return (
        <SidebarMenuSub>
            {goals.map((goal) => {
                const waiting = waitingOf(goal);
                const working = space.turn?.goal === goal.id;
                return (
                    <SidebarMenuSubItem key={goal.id}>
                        <SidebarMenuSubButton
                            asChild
                            isActive={current === goal.id}
                            className="h-auto min-h-7 py-1"
                        >
                            <Link to={goalPath(space.id, goal.id)} onClick={close}>
                                <GoalStateIcon
                                    state={goal.state}
                                    className={cn(working && "animate-pulse text-info")}
                                />
                                <span
                                    className={cn(
                                        "wrap-anywhere",
                                        waiting > 0 && "font-semibold",
                                        goal.state === "paused" && "text-muted-foreground",
                                    )}
                                >
                                    {goal.title}
                                </span>
                                <Waiting count={waiting} />
                            </Link>
                        </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                );
            })}
            {!goals.length && (
                <li className="px-2 py-1 text-xs text-muted-foreground">{t("spaces.noGoals")}</li>
            )}
            {finished.length > 0 && (
                <SidebarMenuSubItem>
                    <SidebarMenuSubButton
                        asChild
                        isActive={pathname === finishedGoalsPath(space.id)}
                    >
                        <Link to={finishedGoalsPath(space.id)} onClick={close}>
                            <CheckCheckIcon />
                            <span>{t("spaces.finished.nav")}</span>
                            <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                                {finished.length}
                            </span>
                        </Link>
                    </SidebarMenuSubButton>
                </SidebarMenuSubItem>
            )}
            <SidebarMenuSubItem>
                <SidebarMenuSubButton asChild isActive={pathname === routinesPath(space.id)}>
                    <Link to={routinesPath(space.id)} onClick={close}>
                        <RepeatIcon />
                        <span>{t("spaces.routines.nav")}</span>
                    </Link>
                </SidebarMenuSubButton>
            </SidebarMenuSubItem>
        </SidebarMenuSub>
    );
}

// What waits for the person in every workspace, at the top of the view, with its count.
function ForYouItem({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const count = forYouCount(useWaiting().data);
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                asChild
                isActive={pathname === FOR_YOU}
                tooltip={t("spaces.forYou.nav")}
            >
                <Link to={FOR_YOU} onClick={close}>
                    <CircleDotIcon />
                    <span className={cn(count > 0 && "font-semibold")}>
                        {t("spaces.forYou.nav")}
                    </span>
                </Link>
            </SidebarMenuButton>
            {count > 0 && (
                <SidebarMenuBadge
                    aria-label={t("spaces.needsYou", { count })}
                    className="bg-info text-white"
                >
                    {count}
                </SidebarMenuBadge>
            )}
        </SidebarMenuItem>
    );
}

// The line under a workspace's name: that it rests, what waits, its agent at work, or the start
// of what it wrote last.
export function usePreviewText() {
    const t = useTranslations("web");
    return (preview: SpacePreview) =>
        "text" in preview
            ? preview.text
            : preview.key === "questions" || preview.key === "cards"
              ? t(`spaces.row.${preview.key}`, { count: preview.count })
              : t(`spaces.row.${preview.key}`);
}

// One workspace, as Cezar's sidebar row: the face of its manager (grey while it rests), its name
// and the line under it, what waits for the person, and its menu on hover. A click opens it and
// unfolds its goals.
function SpaceRow({ space, here, close }: { space: SpaceView; here: boolean; close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const previewText = usePreviewText();
    const waiting = waitingOf(space);
    const unread = !here && isUnread(space);
    const preview = previewText(spacePreview(space));
    return (
        <SidebarMenuItem>
            <SidebarMenuButton
                asChild
                isActive={here && pathname === spacePath(space.id)}
                tooltip={space.name}
                className="h-auto min-h-12 py-1.5 group-data-[collapsible=icon]:p-0!"
            >
                <Link to={spacePath(space.id)} onClick={close} title={preview}>
                    <CharacterAvatar id={space.character} resting={isResting(space)} />
                    <div className="grid min-w-0 flex-1 gap-0.5 group-data-[collapsible=icon]:hidden">
                        <span className="flex min-w-0 items-start gap-1.5">
                            <span
                                className={cn(
                                    "min-w-0 flex-1 leading-snug wrap-anywhere",
                                    waiting > 0 || unread ? "font-semibold" : "font-medium",
                                    isResting(space) && "text-muted-foreground",
                                )}
                            >
                                {space.name}
                            </span>
                            {waiting > 0 ? (
                                <span
                                    role="img"
                                    aria-label={t("spaces.needsYou", { count: waiting })}
                                    className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-info px-1.5 text-[0.7rem] font-semibold text-white tabular-nums group-hover/menu-item:invisible group-focus-within/menu-item:invisible"
                                >
                                    {waiting}
                                </span>
                            ) : (
                                unread && (
                                    <span
                                        role="img"
                                        aria-label={t("spaces.attention.unread")}
                                        className="mt-1.5 size-2 shrink-0 rounded-full bg-brand group-hover/menu-item:invisible group-focus-within/menu-item:invisible"
                                    />
                                )
                            )}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">{preview}</span>
                    </div>
                </Link>
            </SidebarMenuButton>
            <SpaceRowMenu space={space} close={close} />
            {here && <GoalsNav space={space} close={close} />}
        </SidebarMenuItem>
    );
}

// The row's ⋯: the workspace's settings, routines and finished goals, and pausing or closing it.
function SpaceRowMenu({ space, close }: { space: SpaceView; close: () => void }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const update = useUpdateSpace(space.id);
    const go = (to: string) => {
        close();
        void navigate(to);
    };
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <SidebarMenuAction
                    showOnHover
                    className="top-2!"
                    aria-label={t("spaces.row.menu", { name: space.name })}
                >
                    {update.isPending ? <Spinner /> : <MoreHorizontalIcon />}
                </SidebarMenuAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-56">
                <DropdownMenuItem onSelect={() => go(spaceSettingsPath(space.id))}>
                    <SettingsIcon />
                    {t("spaces.settings.nav")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go(routinesPath(space.id))}>
                    <RepeatIcon />
                    {t("spaces.routines.nav")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go(finishedGoalsPath(space.id))}>
                    <CheckCheckIcon />
                    {t("spaces.finished.nav")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {space.state === "active" ? (
                    <DropdownMenuItem onSelect={() => update.mutate({ state: "paused" })}>
                        <PauseIcon />
                        {t("spaces.lifecycle.pause")}
                    </DropdownMenuItem>
                ) : (
                    <DropdownMenuItem onSelect={() => update.mutate({ state: "active" })}>
                        <PlayIcon />
                        {t(
                            space.state === "closed"
                                ? "spaces.lifecycle.reopen"
                                : "spaces.lifecycle.resume",
                        )}
                    </DropdownMenuItem>
                )}
                {space.state !== "closed" && (
                    <DropdownMenuItem onSelect={() => update.mutate({ state: "closed" })}>
                        <ArchiveIcon />
                        {t("spaces.lifecycle.close")}
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

// The workspaces view, as Cezar's: For you with its count, then the workspaces at work and the
// paused ones in a fixed order (the open one with its goals under it), and the closed ones under
// a fold with their count.
export function SpacesNav({ close }: { close: () => void }) {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const spaces = useSpaces();
    const here = spaceIdOf(pathname);
    const { open, closed } = orderSpaces(spaces.data ?? []);
    const hereClosed = closed.some((s) => s.id === here);
    const [showClosed, setShowClosed] = useState(hereClosed);
    // Opening a closed workspace elsewhere (a link, For you) unfolds its section.
    useEffect(() => {
        if (hereClosed) setShowClosed(true);
    }, [hereClosed]);
    return (
        <>
            <SidebarGroup>
                <SidebarMenu>
                    <ForYouItem close={close} />
                </SidebarMenu>
            </SidebarGroup>
            <SidebarGroup>
                <SidebarGroupLabel>{t("spaces.list")}</SidebarGroupLabel>
                <SidebarGroupAction asChild title={t("spaces.new")}>
                    <Link to={NEW_SPACE} onClick={close} aria-label={t("spaces.new")}>
                        <PlusIcon />
                    </Link>
                </SidebarGroupAction>
                <SidebarMenu>
                    {spaces.isPending && (
                        <SidebarMenuItem>
                            <Loading className="space-y-1">
                                {[0, 1].map((n) => (
                                    <div key={n} className="flex items-center gap-2 p-2">
                                        <Skeleton className="size-8 rounded-[22%]" />
                                        <div className="grid flex-1 gap-1.5 group-data-[collapsible=icon]:hidden">
                                            <Skeleton className="h-3.5 w-28" />
                                            <Skeleton className="h-3 w-36" />
                                        </div>
                                    </div>
                                ))}
                            </Loading>
                        </SidebarMenuItem>
                    )}
                    {open.map((space) => (
                        <SpaceRow
                            key={space.id}
                            space={space}
                            here={here === space.id}
                            close={close}
                        />
                    ))}
                    {closed.length > 0 && (
                        <SidebarMenuItem>
                            <SidebarMenuButton
                                aria-expanded={showClosed}
                                tooltip={t("spaces.row.closedList")}
                                onClick={() => setShowClosed(!showClosed)}
                                className="text-muted-foreground"
                            >
                                <ChevronRightIcon
                                    className={cn(
                                        "transition-transform",
                                        showClosed && "rotate-90",
                                    )}
                                />
                                <span>{t("spaces.row.closedList")}</span>
                            </SidebarMenuButton>
                            <SidebarMenuBadge className="text-muted-foreground">
                                {closed.length}
                            </SidebarMenuBadge>
                        </SidebarMenuItem>
                    )}
                    {showClosed &&
                        closed.map((space) => (
                            <SpaceRow
                                key={space.id}
                                space={space}
                                here={here === space.id}
                                close={close}
                            />
                        ))}
                </SidebarMenu>
                {spaces.data && !spaces.data.length && (
                    <p className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
                        {t("spaces.none")}
                    </p>
                )}
            </SidebarGroup>
        </>
    );
}
