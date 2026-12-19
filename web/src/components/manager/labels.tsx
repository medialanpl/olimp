import { useNow, useTranslations } from "use-intl";
import { ageParts, cadenceParts, type ManagerState, managerState } from "@/lib/managers";
import type { ManagerView } from "@/lib/types";
import { cn } from "@/lib/utils";

// "Every 15 min", "Every 4 h", "Once a day".
export function useCadenceLabel() {
    const t = useTranslations("web");
    return (minutes: number) => {
        const { unit, count } = cadenceParts(minutes);
        return t(`managers.cadence.${unit}`, { count });
    };
}

// A short age beside a name: "now", "5 min", "3 h", "2 d".
export function Age({ iso, className }: { iso: string; className?: string }) {
    const t = useTranslations("web");
    // Re-renders every 30 s, so the age moves on.
    const now = useNow({ updateInterval: 30_000 });
    const { unit, count } = ageParts(iso, Math.max(now.getTime(), Date.now()));
    return (
        <time dateTime={iso} className={cn("tabular-nums", className)}>
            {t(`managers.age.${unit}`, { count })}
        </time>
    );
}

const STATE_TONE: Record<ManagerState, string> = {
    waiting: "text-info",
    working: "text-muted-foreground",
    quiet: "text-muted-foreground",
};

// What the manager does now, in a few words: waiting for the person, at work, or quiet.
export function ManagerStateText({
    manager,
    className,
}: {
    manager: ManagerView;
    className?: string;
}) {
    const t = useTranslations("web");
    const state = managerState(manager);
    return (
        <span className={cn(STATE_TONE[state], className)}>
            {state === "working" && manager.turn
                ? t(`managers.turn.${manager.turn.kind}`)
                : t(`managers.state.${state}`)}
        </span>
    );
}
