import { BellIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, FormError, Loading, PageHeader } from "@/components/page";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { notifyEnabled } from "@/lib/notify";
import { useSpaces, useUpdateSpace } from "@/lib/space-queries";
import { isResting, managerSettingsPath, NEW_MANAGER, orderManagers } from "@/lib/spaces";
import type { SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Section } from "@/pages/project/shared";

// One manager: on or off at once, and a line of how it works, which opens its own settings.
function ManagerSwitch({ manager }: { manager: SpaceView }) {
    const t = useTranslations("web");
    const update = useUpdateSpace(manager.id);
    const resting = isResting(manager);
    const field = `manager-active-${manager.id}`;
    return (
        <li className="space-y-1 py-3 first:pt-0 last:pb-0">
            <div className="flex items-center gap-3">
                <CharacterAvatar id={manager.character} resting={resting} className="size-8" />
                <Link
                    to={managerSettingsPath(manager.id)}
                    className="group grid min-w-0 flex-1 gap-0.5 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                    <span
                        className={cn(
                            "flex items-center gap-1 font-medium wrap-anywhere group-hover:underline",
                            resting && "text-muted-foreground",
                        )}
                    >
                        {manager.name}
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                    </span>
                    <span className="text-xs text-muted-foreground">
                        {t("manager.settings.line", {
                            projects: manager.projects.length,
                            merges: t(`manager.settings.merges.${manager.merges}`),
                            notify: t(`manager.settings.notify.${manager.notify}`),
                        })}
                    </span>
                </Link>
                <label htmlFor={field} className="sr-only">
                    {t("manager.settings.active", { name: manager.name })}
                </label>
                <Switch
                    id={field}
                    checked={!resting}
                    disabled={update.isPending}
                    onCheckedChange={(on) => update.mutate({ state: on ? "active" : "paused" })}
                />
            </div>
            <FormError error={update.error} />
        </li>
    );
}

// `/manager/settings`, Cezar's Manager settings: every manager on or off at once (an inactive one
// makes no model calls; its tasks keep running), the way to each one's own settings, and the
// browser notifications its important updates use.
export function ManagerSettingsPage() {
    const t = useTranslations("web");
    const managers = useSpaces();
    const ordered = orderManagers(managers.data ?? []);
    return (
        <div className="mx-auto max-w-3xl">
            <PageHeader
                title={t("manager.settings.title")}
                description={t("manager.settings.description")}
            />
            <div className="space-y-6">
                <Section
                    title={t("manager.list")}
                    description={t("manager.settings.listHint")}
                    action={
                        <Button asChild variant="ghost" size="sm">
                            <Link to={NEW_MANAGER}>
                                <PlusIcon />
                                {t("manager.new")}
                            </Link>
                        </Button>
                    }
                >
                    {managers.isError ? (
                        <ErrorState
                            error={managers.error}
                            onRetry={() => void managers.refetch()}
                        />
                    ) : managers.isPending ? (
                        <Loading className="space-y-4">
                            {[0, 1, 2].map((n) => (
                                <div key={n} className="flex items-center gap-3">
                                    <Skeleton className="size-8 rounded-[22%]" />
                                    <div className="grid flex-1 gap-1.5">
                                        <Skeleton className="h-4 w-32" />
                                        <Skeleton className="h-3 w-56" />
                                    </div>
                                    <Skeleton className="h-5 w-9 rounded-full" />
                                </div>
                            ))}
                        </Loading>
                    ) : ordered.length ? (
                        <ul className="divide-y">
                            {ordered.map((manager) => (
                                <ManagerSwitch key={manager.id} manager={manager} />
                            ))}
                        </ul>
                    ) : (
                        <EmptyState
                            variant="plain"
                            title={t("manager.none")}
                            description={t("manager.settings.noneHint")}
                        />
                    )}
                </Section>
                <Section
                    title={t("manager.settings.notifications")}
                    description={t("manager.settings.notificationsHint")}
                >
                    <Alert variant="info">
                        <BellIcon />
                        <AlertDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            {notifyEnabled()
                                ? t("manager.settings.browserOn")
                                : t("manager.settings.browserOff")}
                            <Link
                                to="/settings/general/notifications"
                                className="font-medium text-foreground underline underline-offset-4"
                            >
                                {t("manager.settings.browserLink")}
                            </Link>
                        </AlertDescription>
                    </Alert>
                </Section>
            </div>
        </div>
    );
}
