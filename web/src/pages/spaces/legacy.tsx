import { useQuery } from "@tanstack/react-query";
import { Navigate, useLocation } from "react-router";
import { ErrorState } from "@/components/page";
import { SpaceChatSkeleton } from "@/components/skeletons";
import { api } from "@/lib/api";
import { goalPath, goalSettingsPath, legacyTarget } from "@/lib/spaces";
import type { GoalView } from "@/lib/types";

function LegacyGoal({ id, settings, hash }: { id: string; settings: boolean; hash: string }) {
    const goal = useQuery({
        queryKey: ["legacy-goal", id],
        queryFn: () => api<GoalView>(`/api/goals/${id}`),
    });
    if (goal.isPending) return <SpaceChatSkeleton />;
    if (goal.isError)
        return (
            <div className="p-4 md:p-6">
                <ErrorState error={goal.error} onRetry={() => void goal.refetch()} />
            </div>
        );
    const to = settings
        ? goalSettingsPath(goal.data.space, goal.data.id)
        : goalPath(goal.data.space, goal.data.id);
    return <Navigate to={`${to}${hash}`} replace />;
}

// An address of the Manager mode before workspaces: a manager is the goal with its id now, the
// pages across managers are the workspaces.
export function LegacyManagerRedirect() {
    const { pathname, hash } = useLocation();
    const target = legacyTarget(pathname);
    if (typeof target === "string") return <Navigate to={target} replace />;
    return <LegacyGoal id={target.goal} settings={target.settings} hash={hash} />;
}
