import { CheckCheckIcon, PauseIcon } from "lucide-react";
import { useRef } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, FormError, Loading } from "@/components/page";
import { ApprovalCard, SpaceGoals } from "@/components/spaces/cards";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDecisionError, useSpaces, useWaiting } from "@/lib/space-queries";
import { isResting, orderManagers, waitingHref } from "@/lib/spaces";
import type { SpaceView, WaitingView } from "@/lib/types";
import { cn } from "@/lib/utils";

type CardItem = Extract<WaitingView["items"][number], { kind: "card" }>;

// The pending cards of one manager under its face and name, with the way to its chat.
function ManagerApprovals({ manager, items }: { manager: SpaceView; items: CardItem[] }) {
    const t = useTranslations("web");
    const resting = isResting(manager);
    const first = items.find((item) => !item.goal);
    return (
        <section aria-label={manager.name} className="flex flex-col gap-3">
            <div className="flex items-center gap-2.5">
                <CharacterAvatar id={manager.character} resting={resting} className="size-8" />
                <div className="min-w-0 flex-1">
                    <h2
                        className={cn(
                            "font-semibold wrap-anywhere",
                            resting && "text-muted-foreground",
                        )}
                    >
                        {manager.name}
                    </h2>
                    {resting && (
                        <p className="text-xs text-muted-foreground">
                            {t("manager.approvals.inactiveLine")}
                        </p>
                    )}
                </div>
                <Button asChild variant="outline" className="shrink-0 max-md:min-h-11">
                    <Link
                        to={waitingHref(manager.id, null, first ? `card-${first.card.id}` : null)}
                        aria-label={t("manager.approvals.openChatWith", { name: manager.name })}
                    >
                        {t("manager.approvals.openChat")}
                    </Link>
                </Button>
            </div>
            {resting && (
                <p className="inline-flex items-center gap-1.5 self-start rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    <PauseIcon className="size-3.5 shrink-0" aria-hidden />
                    {t("manager.approvals.inactiveFlag")}
                </p>
            )}
            {items.map((item) => (
                <ApprovalCard key={item.card.id} card={item.card} />
            ))}
        </section>
    );
}

function ApprovalsSkeleton() {
    return (
        <Loading className="space-y-6">
            {[0, 1].map((n) => (
                <div key={n} className="space-y-3">
                    <div className="flex items-center gap-2.5">
                        <Skeleton className="size-8 rounded-[22%]" />
                        <Skeleton className="h-4 w-36" />
                    </div>
                    <div className="space-y-3 rounded-xl border bg-card p-4">
                        <Skeleton className="h-4 w-2/3" />
                        <Skeleton className="h-3 w-1/2" />
                        <div className="flex gap-2">
                            <Skeleton className="h-8 w-24" />
                            <Skeleton className="h-8 w-20" />
                        </div>
                    </div>
                </div>
            ))}
        </Loading>
    );
}

// `/manager/approvals`, as Cezar's: every manager's pending cards, decided right here, in the
// sidebar's order of managers; a card a goal's chat holds is here too.
export function ManagerApprovalsPage() {
    const t = useTranslations("web");
    const managers = useSpaces();
    const waiting = useWaiting();
    const decisionError = useDecisionError();
    const heading = useRef<HTMLHeadingElement>(null);
    const cards = (waiting.data?.items ?? []).filter(
        (item): item is CardItem => item.kind === "card",
    );
    const ordered = orderManagers(managers.data ?? []);
    const count = cards.length;
    const loading = waiting.isPending || managers.isPending;
    return (
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
            <header className="flex flex-col gap-1">
                <h1
                    ref={heading}
                    tabIndex={-1}
                    className="text-xl font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                    {t("manager.approvals.title")}
                </h1>
                <p role="status" className="text-sm text-muted-foreground">
                    {loading
                        ? t("manager.approvals.loading")
                        : t("manager.approvals.summary", { count })}
                </p>
            </header>
            <FormError error={decisionError} />
            {waiting.isError || managers.isError ? (
                <ErrorState
                    error={waiting.error ?? managers.error}
                    onRetry={() => {
                        void waiting.refetch();
                        void managers.refetch();
                    }}
                />
            ) : loading ? (
                <ApprovalsSkeleton />
            ) : !count ? (
                <EmptyState
                    icon={<CheckCheckIcon />}
                    title={t("manager.approvals.empty")}
                    description={t("manager.approvals.emptyHint")}
                />
            ) : (
                <SpaceGoals.Provider value={waiting.data?.goals ?? []}>
                    {ordered.map((manager) => {
                        const items = cards.filter((item) => item.space.id === manager.id);
                        return items.length ? (
                            <ManagerApprovals key={manager.id} manager={manager} items={items} />
                        ) : null;
                    })}
                </SpaceGoals.Provider>
            )}
        </div>
    );
}
