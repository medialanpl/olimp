import {
    ArrowLeftIcon,
    ChevronDownIcon,
    PanelRightIcon,
    PlayIcon,
    SettingsIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { ErrorState, FormError } from "@/components/page";
import { SpaceChatSkeleton } from "@/components/skeletons";
import { AutomationsList, Block, MemoryBlock, TasksList } from "@/components/spaces/aside";
import { SpaceGoals } from "@/components/spaces/cards";
import { ChatComposer, ChatView } from "@/components/spaces/chat";
import { GoalStateDialog, StateIcon, useStateLabel } from "@/components/spaces/goal-state";
import { GoalStateBadge } from "@/components/spaces/labels";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Sheet,
    SheetBody,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { rememberSpace, useGoal, useGoalChat, useSpace, useUpdateGoal } from "@/lib/space-queries";
import { goalSettingsPath, isResting, spacePath } from "@/lib/spaces";
import type { GoalDetail, GoalState, SpaceDetail } from "@/lib/types";

// The changes of state a person makes from each state; the agent pauses by itself and asks
// with a card to finish or close.
const NEXT: Record<GoalState, GoalState[]> = {
    open: ["paused", "done", "closed"],
    paused: ["open", "done", "closed"],
    done: ["open"],
    closed: ["open"],
};

// Changing a goal's state: pausing at once, the rest after a word of what follows.
function StateActions({ goal, space }: { goal: GoalDetail; space: string }) {
    const t = useTranslations("web");
    const label = useStateLabel();
    const pause = useUpdateGoal(space, goal.id);
    const [asked, setAsked] = useState<GoalState | null>(null);
    const pick = (state: GoalState) =>
        state === "paused" ? pause.mutate({ state }) : setAsked(state);
    const [first, ...rest] = NEXT[goal.state];
    if (!first) return null;
    return (
        <>
            <div className="flex items-center">
                <Button
                    variant="outline"
                    size="sm"
                    disabled={pause.isPending}
                    onClick={() => pick(first)}
                    className={rest.length ? "rounded-r-none" : undefined}
                >
                    {pause.isPending ? <Spinner /> : <StateIcon from={goal.state} to={first} />}
                    <span className="hidden sm:inline">{label(goal.state, first)}</span>
                    <span className="sr-only sm:hidden">{label(goal.state, first)}</span>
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
                                <DropdownMenuItem
                                    key={state}
                                    variant={state === "closed" ? "destructive" : "default"}
                                    onSelect={() => pick(state)}
                                >
                                    <StateIcon from={goal.state} to={state} />
                                    {label(goal.state, state)}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>
            <GoalStateDialog
                space={space}
                goal={goal}
                asked={asked}
                onClose={() => setAsked(null)}
            />
            <FormError error={pause.error} />
        </>
    );
}

function Header({
    goal,
    space,
    onDetails,
}: {
    goal: GoalDetail;
    space: SpaceDetail;
    onDetails: () => void;
}) {
    const t = useTranslations("web");
    return (
        <header className="shrink-0 border-b px-4 py-3 md:px-6">
            <div className="flex items-center gap-3">
                <Button
                    asChild
                    variant="ghost"
                    size="icon-sm"
                    className="-ml-2 lg:hidden"
                    aria-label={t("spaces.backTo", { name: space.name })}
                >
                    <Link to={spacePath(space.id)}>
                        <ArrowLeftIcon />
                    </Link>
                </Button>
                <CharacterAvatar id={space.character} size="lg" resting={isResting(space)} />
                <div className="min-w-0 flex-1">
                    <p className="hidden text-xs text-muted-foreground sm:block">
                        <Link to={spacePath(space.id)} className="wrap-anywhere hover:underline">
                            {space.name}
                        </Link>
                    </p>
                    <h1 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold">
                        <span className="wrap-anywhere">{goal.title}</span>
                        <GoalStateBadge state={goal.state} />
                    </h1>
                </div>
                <StateActions goal={goal} space={space.id} />
                <Button
                    variant="ghost"
                    size="icon-sm"
                    className="xl:hidden"
                    aria-label={t("spaces.chat.details")}
                    onClick={onDetails}
                >
                    <PanelRightIcon />
                </Button>
                <Button
                    asChild
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("spaces.goalSettings.nav")}
                    title={t("spaces.goalSettings.nav")}
                >
                    <Link to={goalSettingsPath(space.id, goal.id)}>
                        <SettingsIcon />
                    </Link>
                </Button>
            </div>
        </header>
    );
}

// Beside the goal's chat: what it is for, its tasks with Move, its memory and its automations.
function GoalAside({ goal, space }: { goal: GoalDetail; space: SpaceDetail }) {
    const t = useTranslations("web");
    return (
        <div className="space-y-6">
            {goal.purpose && (
                <Block title={t("spaces.aside.purpose")}>
                    <p className="text-sm whitespace-pre-wrap wrap-anywhere">{goal.purpose}</p>
                </Block>
            )}
            <Block title={t("spaces.aside.tasks")}>
                <TasksList
                    space={space.id}
                    tasks={goal.tasks}
                    goals={space.goals}
                    empty={t("spaces.aside.noTasks")}
                />
            </Block>
            <MemoryBlock
                space={space.id}
                goal={goal.id}
                entries={goal.memory}
                open={goal.state !== "closed"}
            />
            <Block title={t("spaces.automations.title")}>
                <AutomationsList list={goal.automations} />
            </Block>
        </div>
    );
}

function GoalView({ goal, space }: { goal: GoalDetail; space: SpaceDetail }) {
    const t = useTranslations("web");
    const chat = useGoalChat(space.id, goal.id);
    const [resuming, setResuming] = useState(false);
    const [details, setDetails] = useState(false);
    useEffect(() => rememberSpace(space.id), [space.id]);
    const turnHere = space.turn?.goal === goal.id ? space.turn : null;
    const closed =
        goal.state === "open" ? undefined : (
            <Alert variant="info">
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{t(`spaces.goalClosed.${goal.state}`)}</span>
                    {goal.state === "paused" && (
                        <Button size="xs" variant="outline" onClick={() => setResuming(true)}>
                            <PlayIcon />
                            {t("spaces.goalAction.resume")}
                        </Button>
                    )}
                </AlertDescription>
                <GoalStateDialog
                    space={space.id}
                    goal={goal}
                    asked={resuming ? "open" : null}
                    onClose={() => setResuming(false)}
                />
            </Alert>
        );
    const aside = <GoalAside goal={goal} space={space} />;
    return (
        <SpaceGoals.Provider value={space.goals}>
            <div className="flex min-h-0 flex-1">
                <div className="flex min-w-0 flex-1 flex-col">
                    <Header goal={goal} space={space} onDetails={() => setDetails(true)} />
                    <ChatView
                        space={space.id}
                        goal={goal.id}
                        chat={chat}
                        tasks={goal.tasks}
                        turn={turnHere}
                        avatar={<CharacterAvatar id={space.character} />}
                        name={goal.title}
                        empty={{
                            title: t("spaces.goalChat.emptyTitle", { title: goal.title }),
                            description: t("spaces.goalChat.empty"),
                        }}
                        composer={
                            <ChatComposer
                                space={space}
                                goal={goal.id}
                                turnHere={!!turnHere}
                                placeholder={t("spaces.goalChat.placeholder", {
                                    title: goal.title,
                                })}
                                closed={closed}
                            />
                        }
                    />
                </div>
                <aside
                    aria-label={t("spaces.chat.details")}
                    className="hidden w-80 shrink-0 overflow-y-auto border-l p-5 xl:block"
                >
                    {aside}
                </aside>
                <Sheet open={details} onOpenChange={setDetails}>
                    <SheetContent className="xl:hidden">
                        <SheetHeader>
                            <SheetTitle>{goal.title}</SheetTitle>
                            <SheetDescription>{t("spaces.chat.details")}</SheetDescription>
                        </SheetHeader>
                        <SheetBody>{aside}</SheetBody>
                    </SheetContent>
                </Sheet>
            </div>
        </SpaceGoals.Provider>
    );
}

// A goal: its chat with the cards and questions of its agent, its tasks, state and memory.
export function GoalPage() {
    const { id = "", goal: goalId = "" } = useParams();
    const space = useSpace(id);
    const goal = useGoal(id, goalId);
    if (space.isPending || goal.isPending) return <SpaceChatSkeleton />;
    const failed = space.error ?? goal.error;
    if (failed || !space.data || !goal.data)
        return (
            <div className="p-4 md:p-6">
                <ErrorState
                    error={failed}
                    onRetry={() => {
                        void space.refetch();
                        void goal.refetch();
                    }}
                />
            </div>
        );
    return <GoalView key={goal.data.id} goal={goal.data} space={space.data} />;
}
