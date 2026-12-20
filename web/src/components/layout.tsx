import { PlusIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, Outlet, useLocation, useMatch, useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { AppSidebar } from "@/components/app-sidebar";
import { OlimpLogo } from "@/components/logo";
import { ManagerTabBar } from "@/components/manager/tab-bar";
import { useNoticeLine } from "@/components/spaces/cards";
import { Button } from "@/components/ui/button";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { useLiveEvents } from "@/lib/events";
import { NEW_TASK, useCurrentRepo } from "@/lib/nav";
import { notifyEnabled } from "@/lib/notify";
import { useSpaces } from "@/lib/space-queries";
import {
    isChatPage,
    isManagerPath,
    MANAGER_HOME,
    managerPath,
    NEW_MANAGER,
    type SpaceSnapshot,
    spaceAlerts,
} from "@/lib/spaces";
import { cn } from "@/lib/utils";

// The event stream keeps every list live; a finished job notifies only while the tab is in the
// background.
function useLiveNotifications() {
    const t = useTranslations("web");
    const navigate = useNavigate();
    useLiveEvents((job) => {
        if (!notifyEnabled() || document.visibilityState === "visible") return;
        const note = new Notification(t(`settings.notify.${job.status}`), {
            body: job.title,
            tag: job.id,
        });
        note.onclick = () => {
            window.focus();
            void navigate(`/tasks/${job.id}`);
        };
    });
}

// A manager tells of what its setting asks for (decisions, everything or nothing), only while
// the tab is in the background and notifications are on in this browser. The list is the one the
// sidebar reads, kept fresh by the event stream.
function useSpaceNotifications() {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const spaces = useSpaces();
    const last = useRef<SpaceSnapshot | null>(null);
    const noticeLine = useNoticeLine();
    useEffect(() => {
        if (!spaces.data) return;
        const { alerts, snapshot } = spaceAlerts(last.current, spaces.data);
        last.current = snapshot;
        if (!notifyEnabled() || document.visibilityState === "visible") return;
        for (const alert of alerts) {
            const note = new Notification(alert.name, {
                body:
                    alert.kind === "decisions"
                        ? t("spaces.needsYou", { count: alert.count })
                        : alert.kind === "important" && alert.notice
                          ? noticeLine(alert.notice)
                          : (alert.text ?? ""),
                tag: `space-${alert.space}`,
            });
            note.onclick = () => {
                window.focus();
                void navigate(managerPath(alert.space));
            };
        }
    }, [spaces.data, t, navigate, noticeLine]);
}

// Below lg the sidebar is a sheet, so the bar keeps what its header shows: the logo and the new
// task. A phone in Manager mode has the tab bar instead, and a chat its own header, as in Cezar.
function MobileBar() {
    const t = useTranslations("web");
    const repo = useCurrentRepo();
    const { pathname } = useLocation();
    const composing = useMatch(NEW_TASK);
    const manager = isManagerPath(pathname);
    return (
        <header
            className={cn(
                "flex h-14 shrink-0 items-center gap-1 px-2 lg:hidden",
                manager && "max-md:hidden",
            )}
        >
            <SidebarTrigger />
            <Link
                to="/dashboard"
                aria-label="OLIMP"
                className="rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
                <OlimpLogo className="h-10" />
            </Link>
            {!manager && !composing && (
                <Button asChild className="ml-auto">
                    <Link to={repo ? `${NEW_TASK}?repo=${repo}` : NEW_TASK}>
                        <PlusIcon />
                        {t("nav.newTask")}
                    </Link>
                </Button>
            )}
        </header>
    );
}

export function AppLayout() {
    // The task page, the new task's chat, the workflow editor, the memory, the skills, the API
    // reference and Manager mode's own pages fill the window; the settings pages keep the frame.
    const task = useMatch("/tasks/:id");
    const editor = useMatch("/workflows/:id");
    const memory = useMatch("/project/:id/memory/*");
    const skills = useMatch("/project/:id/skills");
    const apiDocs = useMatch("/docs/api");
    const { pathname } = useLocation();
    const manager = isManagerPath(pathname);
    const managerFrame =
        isChatPage(pathname) || pathname === MANAGER_HOME || pathname === NEW_MANAGER;
    const bleed = Boolean(task || editor || memory || skills || apiDocs || managerFrame);
    useLiveNotifications();
    useSpaceNotifications();
    return (
        <SidebarProvider className="h-svh">
            <AppSidebar />
            <SidebarInset>
                <MobileBar />
                <div
                    className={
                        bleed
                            ? "flex min-h-0 flex-1 flex-col"
                            : "flex-1 p-4 [--sticky-top:1rem] md:p-6"
                    }
                >
                    <Outlet />
                </div>
                {manager && <ManagerTabBar />}
            </SidebarInset>
        </SidebarProvider>
    );
}
