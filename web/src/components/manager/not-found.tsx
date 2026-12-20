import { useQuery } from "@tanstack/react-query";
import { BotIcon } from "lucide-react";
import { Link, Navigate } from "react-router";
import { useTranslations } from "use-intl";
import { EmptyState } from "@/components/empty-state";
import { SpaceChatSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { MANAGER_HOME, managerPath } from "@/lib/spaces";
import type { GoalView } from "@/lib/types";

// An address of a manager that is not one: the Manager mode before workspaces named a manager by
// the id its goal still has, so such a goal opens its workspace's manager (`to` the page of it).
export function ManagerNotFound({
    id,
    to = managerPath,
}: {
    id: string;
    to?: (space: string) => string;
}) {
    const t = useTranslations("web");
    const goal = useQuery({
        queryKey: ["goal-of", id],
        queryFn: () => api<Pick<GoalView, "space">>(`/api/goals/${id}`),
        retry: false,
    });
    if (goal.isPending) return <SpaceChatSkeleton />;
    if (goal.data?.space) return <Navigate to={to(goal.data.space)} replace />;
    return (
        <div className="p-4 md:p-6">
            <EmptyState
                icon={<BotIcon />}
                title={t("manager.chat.gone")}
                description={t("manager.chat.goneHint")}
            >
                <Button asChild variant="outline">
                    <Link to={MANAGER_HOME}>{t("manager.chat.backToManagers")}</Link>
                </Button>
            </EmptyState>
        </div>
    );
}
