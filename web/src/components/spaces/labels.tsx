import { CheckCircle2Icon, CircleDotIcon, PauseCircleIcon } from "lucide-react";
import { useState } from "react";
import { useNow, useTranslations } from "use-intl";
import { Badge } from "@/components/ui/badge";
import { ageParts, type SpaceState, spaceState } from "@/lib/spaces";
import type { GoalState, SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";

// A goal's title where it heads a page: two lines at most, as Cezar's phone header, and the whole
// title one tap away. It wraps between words; only a word wider than the line breaks.
export function ClampedTitle({ text, className }: { text: string; className?: string }) {
    const [open, setOpen] = useState(false);
    return (
        <button
            type="button"
            aria-expanded={open}
            title={open ? undefined : text}
            onClick={() => setOpen((was) => !was)}
            className={cn(
                "block w-full cursor-pointer text-left wrap-anywhere outline-none focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50",
                !open && "line-clamp-2",
                className,
            )}
        >
            {text}
        </button>
    );
}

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

const STATE_TONE: Record<SpaceState, string> = {
    waiting: "text-info",
    working: "text-muted-foreground",
    quiet: "text-muted-foreground",
};

// What the workspace's agent does now, in a few words: waiting for the person, at work, or quiet.
export function SpaceStateText({
    space,
    className,
}: {
    space: Pick<SpaceView, "pendingCards" | "openQuestions" | "turn" | "queued" | "state">;
    className?: string;
}) {
    const t = useTranslations("web");
    const state = spaceState(space);
    // A paused workspace says so unless something waits: it takes no turns until resumed.
    if (space.state !== "active" && state !== "waiting")
        return (
            <span className={cn("text-muted-foreground", className)}>
                {t(`spaces.row.${space.state}`)}
            </span>
        );
    return (
        <span className={cn(STATE_TONE[state], className)}>
            {state === "working" && space.turn
                ? t(`spaces.turn.${space.turn.kind}`)
                : t(`spaces.state.${state}`)}
        </span>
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

const GOAL_BADGE: Record<GoalState, "info" | "secondary" | "constructive" | "outline"> = {
    open: "info",
    paused: "secondary",
    done: "constructive",
};

export function GoalStateBadge({ state }: { state: GoalState }) {
    const t = useTranslations("web");
    return (
        <Badge variant={GOAL_BADGE[state]}>
            <GoalStateIcon state={state} />
            {t(`spaces.goalState.${state}`)}
        </Badge>
    );
}
