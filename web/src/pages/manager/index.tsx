import { BotIcon, PlusIcon } from "lucide-react";
import { Link, Navigate } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { Age, ManagerStateText } from "@/components/manager/labels";
import { ErrorState, PageHeader } from "@/components/page";
import { ManagerCardsSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useManagers, useSeen } from "@/lib/manager-queries";
import {
    activityOf,
    byActivity,
    isUnread,
    managerPath,
    NEW_MANAGER,
    waitingOf,
} from "@/lib/managers";
import { cn } from "@/lib/utils";

// The managers as cards, what needs the person first: on a phone the list apart from the chat,
// on a wide screen beside the sidebar's own list. Without any, the page to make the first one.
export function ManagersPage() {
    const t = useTranslations("web");
    const managers = useManagers();
    const seen = useSeen();
    if (managers.isPending)
        return (
            <>
                <PageHeaderSkeleton actions={1} />
                <ManagerCardsSkeleton />
            </>
        );
    if (managers.isError)
        return <ErrorState error={managers.error} onRetry={() => void managers.refetch()} />;
    if (!managers.data.length) return <Navigate to={NEW_MANAGER} replace />;
    const list = byActivity(managers.data).sort(
        (a, b) => Number(waitingOf(b) > 0) - Number(waitingOf(a) > 0),
    );
    return (
        <>
            <PageHeader
                title={t("managers.title")}
                description={t("managers.description")}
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
            {list.length ? (
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {list.map((manager) => {
                        const waiting = waitingOf(manager);
                        const unread = isUnread(manager, seen[manager.id]);
                        return (
                            <li key={manager.id}>
                                <Link
                                    to={managerPath(manager.id)}
                                    className={cn(
                                        "flex h-full items-start gap-3 rounded-xl border bg-card p-4 transition-colors outline-none hover:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                                        waiting > 0 && "border-info/40",
                                    )}
                                >
                                    <CharacterAvatar id={manager.character} size="lg" />
                                    <span className="grid min-w-0 flex-1 gap-0.5">
                                        <span className="flex items-start justify-between gap-2">
                                            <span
                                                className={cn(
                                                    "wrap-anywhere",
                                                    (waiting > 0 || unread) && "font-semibold",
                                                )}
                                            >
                                                {manager.name}
                                            </span>
                                            <Age
                                                iso={activityOf(manager)}
                                                className="shrink-0 text-xs text-muted-foreground"
                                            />
                                        </span>
                                        <ManagerStateText manager={manager} className="text-sm" />
                                        <span className="mt-1 flex flex-wrap gap-1.5">
                                            {waiting > 0 && (
                                                <Badge variant="info">
                                                    {t("managers.needsYou", { count: waiting })}
                                                </Badge>
                                            )}
                                            {unread && (
                                                <Badge variant="secondary">
                                                    {t("managers.attention.unread")}
                                                </Badge>
                                            )}
                                        </span>
                                    </span>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <EmptyState icon={<BotIcon />} title={t("managers.none")} />
            )}
        </>
    );
}
