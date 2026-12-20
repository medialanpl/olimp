import { BotIcon, CheckCheckIcon, CircleDotIcon, EllipsisIcon } from "lucide-react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { useSidebar } from "@/components/ui/sidebar";
import { useWaiting } from "@/lib/space-queries";
import {
    MANAGER_APPROVALS,
    MANAGER_HOME,
    MANAGER_LIST,
    MANAGER_NOW,
    needsYouCount,
} from "@/lib/spaces";
import { cn } from "@/lib/utils";

const ITEM =
    "relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-medium text-muted-foreground outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=page]:font-semibold aria-[current=page]:text-foreground [&_svg]:size-5";

function Count({ count, label }: { count: number; label: string }) {
    if (!count) return null;
    return (
        <span
            role="img"
            aria-label={label}
            className="absolute top-1.5 left-[calc(50%+6px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-info px-1 text-[0.65rem] font-semibold text-white tabular-nums"
        >
            {count > 99 ? "99+" : count}
        </span>
    );
}

// The phone's bottom bar in Manager mode, as Cezar's: Now with what needs the person, Approvals,
// Manager (the list of managers) and More, which opens the sidebar with the rest of the panel.
export function ManagerTabBar() {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const { setOpenMobile } = useSidebar();
    const waiting = useWaiting();
    const now = needsYouCount(waiting.data);
    const approvals = waiting.data?.items.filter((item) => item.kind === "card").length ?? 0;
    const tab =
        pathname === MANAGER_NOW
            ? "now"
            : pathname === MANAGER_APPROVALS
              ? "approvals"
              : pathname.startsWith(MANAGER_HOME)
                ? "manager"
                : null;
    return (
        <nav
            aria-label={t("manager.tabs")}
            className="sticky bottom-0 z-40 flex shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)] select-none md:hidden"
        >
            <Link
                to={MANAGER_NOW}
                aria-current={tab === "now" ? "page" : undefined}
                className={ITEM}
            >
                <CircleDotIcon aria-hidden />
                {t("manager.now.nav")}
                <Count count={now} label={t("manager.needsYou", { count: now })} />
            </Link>
            <Link
                to={MANAGER_APPROVALS}
                aria-current={tab === "approvals" ? "page" : undefined}
                className={ITEM}
            >
                <CheckCheckIcon aria-hidden />
                {t("manager.approvals.nav")}
                <Count
                    count={approvals}
                    label={t("manager.approvals.count", { count: approvals })}
                />
            </Link>
            <Link
                to={MANAGER_LIST}
                aria-current={tab === "manager" ? "page" : undefined}
                className={cn(ITEM)}
            >
                <BotIcon aria-hidden />
                {t("nav.managerMode")}
            </Link>
            <button type="button" onClick={() => setOpenMobile(true)} className={ITEM}>
                <EllipsisIcon aria-hidden />
                {t("manager.more")}
            </button>
        </nav>
    );
}
