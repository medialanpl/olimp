import {
    CheckCircle2Icon,
    CircleSlashIcon,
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
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useGoal, useUpdateGoal } from "@/lib/space-queries";
import type { GoalState, GoalView } from "@/lib/types";

const STATE_ICON: Record<GoalState, typeof PauseIcon> = {
    open: PlayIcon,
    paused: PauseIcon,
    done: CheckCircle2Icon,
    closed: CircleSlashIcon,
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

// A change of a goal's state after a word of what follows: closing cancels its tasks at work,
// and coming back offers to turn on again the automations its pause or end turned off. The goal's
// detail is read only while the dialog is open, for the counts.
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
    const update = useUpdateGoal(space, goal.id);
    const [resume, setResume] = useState(true);
    const paused = detail.data?.automations.filter((a) => a.pausedWithGoal).length ?? 0;
    const running =
        detail.data?.tasks.filter(
            (task) => task.started && (task.status === "queued" || task.status === "running"),
        ).length ?? 0;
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
                    {detail.isPending ? (
                        <Loading className="space-y-2">
                            <Skeleton className="h-4 w-full" />
                            <Skeleton className="h-4 w-2/3" />
                        </Loading>
                    ) : (
                        <DialogDescription>
                            {asked &&
                                t(`spaces.goalConfirm.${asked}`, {
                                    title: goal.title,
                                    count: running,
                                })}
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
                    <Button
                        variant={asked === "closed" ? "destructive" : "default"}
                        disabled={update.isPending || detail.isPending}
                        onClick={confirm}
                    >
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
