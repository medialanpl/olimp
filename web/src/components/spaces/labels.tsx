import { CheckCircle2Icon, CircleDotIcon, PauseCircleIcon } from "lucide-react";
import { useNow, useTranslations } from "use-intl";
import { ageParts } from "@/lib/spaces";
import type { GoalState } from "@/lib/types";
import { cn } from "@/lib/utils";

// A short age beside a name: "now", "5 min", "3 h", "2 d".
export function Age({ iso, className }: { iso: string; className?: string }) {
    const t = useTranslations("web");
    // Re-renders every 30 s, so the age moves on.
    const now = useNow({ updateInterval: 30_000 });
    const { unit, count } = ageParts(iso, Math.max(now.getTime(), Date.now()));
    return (
        <time dateTime={iso} className={cn("tabular-nums", className)}>
            {t(`spaces.age.${unit}`, { count })}
        </time>
    );
}

const GOAL_ICON: Record<GoalState, typeof CircleDotIcon> = {
    open: CircleDotIcon,
    paused: PauseCircleIcon,
    done: CheckCircle2Icon,
};

export function GoalStateIcon({ state, className }: { state: GoalState; className?: string }) {
    const Icon = GOAL_ICON[state];
    return <Icon aria-hidden className={className} />;
}
