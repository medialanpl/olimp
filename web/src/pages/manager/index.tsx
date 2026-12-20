import { CheckCheckIcon, ChevronRightIcon, CircleDotIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { InactiveDivider, usePreviewText } from "@/components/manager/sidebar";
import { ErrorState, Loading } from "@/components/page";
import { Age } from "@/components/spaces/labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { usePhone } from "@/lib/phone";
import { useSpaces, useWaiting } from "@/lib/space-queries";
import {
    isResting,
    lastActivity,
    MANAGER_APPROVALS,
    MANAGER_NOW,
    managerPath,
    NEW_MANAGER,
    needsYouCount,
    orderManagers,
    spacePreview,
    waitingOf,
    waitsOnYou,
} from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { NewManagerPage } from "@/pages/manager/new";

// The Workspace block of the phone's list: Now and Approvals with their counts, which a desktop
// reaches from the sidebar.
function WorkspaceRows() {
    const t = useTranslations("web");
    const waiting = useWaiting();
    const approvals = waiting.data?.items.filter((item) => item.kind === "card").length;
    const now = needsYouCount(waiting.data);
    const rows = [
        { to: MANAGER_NOW, icon: CircleDotIcon, label: t("manager.now.nav"), count: now },
        {
            to: MANAGER_APPROVALS,
            icon: CheckCheckIcon,
            label: t("manager.approvals.nav"),
            count: approvals,
        },
    ];
    return (
        <nav
            aria-label={t("manager.workspace")}
            className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card"
        >
            {rows.map(({ to, icon: Icon, label, count }) => (
                <Link
                    key={to}
                    to={to}
                    className="flex min-h-12 items-center gap-3 px-3.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                    <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1">{label}</span>
                    {count !== undefined && (
                        <span
                            className={cn(
                                "rounded-full px-1.5 py-px text-[0.7rem] font-semibold tabular-nums",
                                count > 0 ? "bg-info text-white" : "bg-muted text-muted-foreground",
                            )}
                        >
                            {count}
                        </span>
                    )}
                    <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
                </Link>
            ))}
        </nav>
    );
}

// One manager as a card of the phone's list, as Cezar's directory card.
function ManagerCard({ manager }: { manager: SpaceView }) {
    const t = useTranslations("web");
    const previewText = usePreviewText();
    const resting = isResting(manager);
    const waiting = waitingOf(manager);
    const status = resting
        ? t("manager.row.inactive")
        : manager.turn
          ? t("manager.card.working")
          : t("manager.card.upToDate");
    return (
        <Link
            to={managerPath(manager.id)}
            className={cn(
                "flex min-h-[104px] min-w-0 items-start gap-3 rounded-xl border p-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                resting ? "bg-muted/40" : "bg-card",
            )}
        >
            <CharacterAvatar id={manager.character} resting={resting} className="size-10" />
            <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2">
                    <span
                        className={cn(
                            "min-w-0 flex-auto font-semibold wrap-anywhere",
                            resting && "text-muted-foreground",
                        )}
                    >
                        {manager.name}
                    </span>
                    <Age iso={lastActivity(manager)} className="text-xs text-muted-foreground" />
                </span>
                <span className="block text-xs text-muted-foreground">{status}</span>
                {!resting && (
                    <span className="mt-1 line-clamp-2 block text-sm text-muted-foreground wrap-anywhere">
                        {previewText(spacePreview(manager))}
                    </span>
                )}
                {waiting > 0 && (
                    <span
                        className={cn(
                            "mt-1 block text-sm font-semibold",
                            resting ? "text-muted-foreground" : "text-info",
                        )}
                    >
                        {t("manager.needsYou", { count: waiting })}
                    </span>
                )}
            </span>
        </Link>
    );
}

// The list as a screen of its own (Cezar's phone list, and `?all=1` anywhere): the Workspace
// rows, a search, "Needs you" and the managers, the inactive ones under a divider.
function ManagerListScreen({ managers }: { managers: SpaceView[] }) {
    const t = useTranslations("web");
    const [search, setSearch] = useState("");
    const [needsYou, setNeedsYou] = useState(false);
    // What waits first, in the order the list had when it opened: live news never moves a card.
    const [order] = useState(() =>
        [...managers]
            .sort((a, b) => Number(waitsOnYou(b)) - Number(waitsOnYou(a)))
            .map((m) => m.id),
    );
    const rank = (id: string) => {
        const at = order.indexOf(id);
        return at < 0 ? order.length : at;
    };
    const shown = [...managers]
        .sort((a, b) => rank(a.id) - rank(b.id))
        .filter(
            (m) =>
                (!needsYou || waitsOnYou(m)) &&
                m.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
        );
    const active = shown.filter((m) => !isResting(m));
    const inactive = shown.filter(isResting);
    const grid = "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3";
    return (
        <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-3 p-3 md:p-6">
                <h1 className="text-lg font-semibold">{t("manager.list")}</h1>
                <WorkspaceRows />
                <div className="flex flex-wrap items-center gap-3">
                    <Input
                        aria-label={t("manager.search")}
                        placeholder={t("manager.search")}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        className="min-h-12 min-w-0 flex-[1_1_12rem]"
                    />
                    <label className="flex min-h-12 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-checked:border-info/60 has-checked:bg-info/10 has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
                        <input
                            type="checkbox"
                            className="size-4"
                            checked={needsYou}
                            onChange={(event) => setNeedsYou(event.target.checked)}
                        />
                        {t("manager.needsYouFilter")}
                    </label>
                </div>
                {!shown.length && (
                    <p role="status" className="p-3 text-muted-foreground">
                        {t("manager.noMatch")}
                    </p>
                )}
                <div className={grid}>
                    {active.map((m) => (
                        <ManagerCard key={m.id} manager={m} />
                    ))}
                </div>
                {inactive.length > 0 && (
                    <>
                        <InactiveDivider count={inactive.length} className="px-0.5 pt-1" />
                        <div className={grid}>
                            {inactive.map((m) => (
                                <ManagerCard key={m.id} manager={m} />
                            ))}
                        </div>
                    </>
                )}
                <Button
                    asChild
                    variant="ghost"
                    className="mt-1 justify-start self-start text-muted-foreground pointer-coarse:min-h-11"
                >
                    <Link to={NEW_MANAGER}>
                        <PlusIcon />
                        {t("manager.new")}
                    </Link>
                </Button>
            </div>
        </div>
    );
}

function ManagerListSkeleton() {
    return (
        <Loading className="mx-auto flex w-full max-w-[1200px] flex-col gap-3 p-3 md:p-6">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-12 w-full" />
            {[0, 1, 2].map((n) => (
                <div key={n} className="flex gap-3 rounded-xl border p-3">
                    <Skeleton className="size-10 rounded-[22%]" />
                    <div className="grid flex-1 gap-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-24" />
                        <Skeleton className="h-3 w-48" />
                    </div>
                </div>
            ))}
        </Loading>
    );
}

// `/manager`, as Cezar's: the chat of the manager that did something last, the list with
// `?all=1` or several managers on a phone, or the first manager's setup.
export function ManagerIndexPage() {
    const managers = useSpaces();
    const phone = usePhone();
    const [params] = useSearchParams();
    // The first run's create lands here before its own navigation: it keeps the form.
    const [firstRun, setFirstRun] = useState(false);
    if (managers.data && !managers.data.length && !firstRun) setFirstRun(true);
    if (managers.isError)
        return (
            <div className="p-4 md:p-6">
                <ErrorState error={managers.error} onRetry={() => void managers.refetch()} />
            </div>
        );
    if (!managers.data) return <ManagerListSkeleton />;
    const ordered = orderManagers(managers.data);
    const [latest] = ordered;
    if (!latest || (firstRun && !params.has("all"))) return <NewManagerPage first />;
    if (params.get("all") === "1" || (phone && ordered.length > 1))
        return <ManagerListScreen managers={ordered} />;
    return <Navigate to={managerPath(latest.id)} replace />;
}
