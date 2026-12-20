import {
    CheckCircle2Icon,
    ChevronDownIcon,
    PauseIcon,
    PlayIcon,
    RotateCcwIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { FormError, Loading } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useGoal, useUpdateGoal } from "@/lib/space-queries";
import type { GoalDetail, GoalState, GoalView } from "@/lib/types";

const STATE_ICON: Record<GoalState, typeof PauseIcon> = {
    open: PlayIcon,
    paused: PauseIcon,
    done: CheckCircle2Icon,
};

// What moving a goal from `from` to `to` is called: back to open is Resume after a pause and
// Reopen after the end.
export function useStateLabel() {
    const t = useTranslations("web");
    return (from: GoalState, to: GoalState) =>
        t(
            `spaces.goalAction.${from !== "open" && to === "open" ? (from === "paused" ? "resume" : "reopen") : to}`,
        );
}

export function StateIcon({ from, to }: { from: GoalState; to: GoalState }) {
    const Icon =
        from !== "open" && to === "open"
            ? from === "paused"
                ? PlayIcon
                : RotateCcwIcon
            : STATE_ICON[to];
    return <Icon />;
}

// A change of a goal's state after a word of what follows: its tasks go on, and coming back offers
// to turn on again the automations its pause or end turned off. The goal's detail is read only
// while the dialog is open, for that count.
export function GoalStateDialog({
    space,
    goal,
    asked,
    onClose,
}: {
    space: string;
    goal: Pick<GoalView, "id" | "title" | "state">;
    asked: GoalState | null;
    onClose: () => void;
}) {
    const t = useTranslations("web");
    const label = useStateLabel();
    const detail = useGoal(space, goal.id, asked !== null);
    const counting = detail.isPending;
    const update = useUpdateGoal(space, goal.id);
    const [resume, setResume] = useState(true);
    const paused = detail.data?.automations.filter((a) => a.pausedWithGoal).length ?? 0;
    const close = () => {
        update.reset();
        onClose();
    };
    const confirm = () => {
        if (!asked) return;
        update.mutate(
            { state: asked, ...(asked === "open" && paused > 0 && { resumeAutomations: resume }) },
            { onSuccess: close },
        );
    };
    return (
        <Dialog open={asked !== null} onOpenChange={(open) => !open && close()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{asked && label(goal.state, asked)}</DialogTitle>
                    {counting ? (
                        <Loading className="space-y-2">
                            <Skeleton className="h-4 w-full" />
                            <Skeleton className="h-4 w-2/3" />
                        </Loading>
                    ) : (
                        <DialogDescription>
                            {asked && t(`spaces.goalConfirm.${asked}`, { title: goal.title })}
                        </DialogDescription>
                    )}
                </DialogHeader>
                {asked === "open" && paused > 0 && (
                    <div className="flex items-center gap-2">
                        <Checkbox
                            id="goal-resume-automations"
                            checked={resume}
                            onCheckedChange={(on) => setResume(on === true)}
                        />
                        <Label htmlFor="goal-resume-automations">
                            {t("spaces.goalConfirm.resumeAutomations", { count: paused })}
                        </Label>
                    </div>
                )}
                <FormError error={update.error ?? detail.error} />
                <DialogFooter>
                    <Button variant="outline" onClick={close}>
                        {t("common.cancel")}
                    </Button>
                    <Button disabled={update.isPending || counting} onClick={confirm}>
                        {update.isPending ? (
                            <Spinner />
                        ) : (
                            asked && <StateIcon from={goal.state} to={asked} />
                        )}
                        {asked && label(goal.state, asked)}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

// The changes of state a person makes from each state, as Cezar's; the agent only proposes to
// finish a goal, with a card.
const NEXT: Record<GoalState, GoalState[]> = {
    open: ["paused", "done"],
    paused: ["open", "done"],
    done: ["open"],
};

// The changes of state a person makes from the goal's own: pausing at once, the rest after a word
// of what follows, in the dialog it gives to render.
export function useGoalStates(goal: GoalDetail, space: string) {
    const stateLabel = useStateLabel();
    const pause = useUpdateGoal(space, goal.id);
    const [asked, setAsked] = useState<GoalState | null>(null);
    return {
        next: NEXT[goal.state],
        label: (to: GoalState) => stateLabel(goal.state, to),
        pick: (state: GoalState) =>
            state === "paused" ? pause.mutate({ state }) : setAsked(state),
        pending: pause.isPending,
        dialog: (
            <>
                <GoalStateDialog
                    space={space}
                    goal={goal}
                    asked={asked}
                    onClose={() => setAsked(null)}
                />
                <FormError error={pause.error} />
            </>
        ),
    };
}

// Changing a goal's state: its next state as a button, the others in its menu.
export function StateActions({ goal, space }: { goal: GoalDetail; space: string }) {
    const t = useTranslations("web");
    const { next, label, pick, pending, dialog } = useGoalStates(goal, space);
    const [first, ...rest] = next;
    if (!first) return null;
    return (
        <>
            <div className="flex items-center">
                <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => pick(first)}
                    className={rest.length ? "rounded-r-none" : undefined}
                >
                    {pending ? <Spinner /> : <StateIcon from={goal.state} to={first} />}
                    <span className="hidden sm:inline">{label(first)}</span>
                    <span className="sr-only sm:hidden">{label(first)}</span>
                </Button>
                {rest.length > 0 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="outline"
                                size="icon-sm"
                                aria-label={t("spaces.goalAction.more")}
                                className="-ml-px rounded-l-none"
                            >
                                <ChevronDownIcon />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {rest.map((state) => (
                                <DropdownMenuItem key={state} onSelect={() => pick(state)}>
                                    <StateIcon from={goal.state} to={state} />
                                    {label(state)}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>
            {dialog}
        </>
    );
}
