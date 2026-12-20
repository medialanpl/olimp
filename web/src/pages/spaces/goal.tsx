import { ArrowLeftIcon, EllipsisIcon, PanelRightIcon, PlayIcon, SettingsIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { ErrorState } from "@/components/page";
import { SpaceChatSkeleton } from "@/components/skeletons";
import { AutomationsList, Block, MemoryBlock, TasksList } from "@/components/spaces/aside";
import { SpaceGoals } from "@/components/spaces/cards";
import { ChatComposer, ChatView } from "@/components/spaces/chat";
import {
    GoalStateDialog,
    StateActions,
    StateIcon,
    useGoalStates,
} from "@/components/spaces/goal-state";
import { ClampedTitle, GoalStateBadge } from "@/components/spaces/labels";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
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
import { rememberSpace, useGoal, useGoalChat, useSpace } from "@/lib/space-queries";
import { goalSettingsPath, isResting, spacePath } from "@/lib/spaces";
import type { GoalDetail, SpaceDetail } from "@/lib/types";

// On a phone the goal's actions are one menu, as Cezar's ⋯: its next states, the details beside
// the chat and its settings.
function GoalMenu({
    goal,
    space,
    onDetails,
}: {
    goal: GoalDetail;
    space: string;
    onDetails: () => void;
}) {
    const t = useTranslations("web");
    const states = useGoalStates(goal, space);
    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={t("spaces.goalAction.menu")}>
                        {states.pending ? <Spinner /> : <EllipsisIcon />}
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {states.next.map((state) => (
                        <DropdownMenuItem key={state} onSelect={() => states.pick(state)}>
                            <StateIcon from={goal.state} to={state} />
                            {states.label(state)}
                        </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={onDetails}>
                        <PanelRightIcon />
                        {t("spaces.chat.details")}
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                        <Link to={goalSettingsPath(space, goal.id)}>
                            <SettingsIcon />
                            {t("spaces.goalSettings.nav")}
                        </Link>
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {states.dialog}
        </>
    );
}

// The workspace, the goal's state and its actions on the first line; the title below on the whole
// width, two lines at most and whole one tap away, so a long title never squeezes into a column
// beside the buttons (Cezar's phone header).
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
            <div className="flex items-start gap-3">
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
                <CharacterAvatar
                    id={space.character}
                    size="lg"
                    resting={isResting(space)}
                    className="max-md:hidden"
                />
                <div className="min-w-0 flex-1">
                    <div className="flex min-h-8 items-center gap-2">
                        <CharacterAvatar
                            id={space.character}
                            size="sm"
                            resting={isResting(space)}
                            className="md:hidden"
                        />
                        <Link
                            to={spacePath(space.id)}
                            className="min-w-0 text-xs text-muted-foreground wrap-anywhere hover:underline"
                        >
                            {space.name}
                        </Link>
                        <GoalStateBadge state={goal.state} />
                        <div className="ml-auto flex shrink-0 items-center gap-1">
                            <div className="flex items-center gap-1 max-md:hidden">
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
                            <div className="md:hidden">
                                <GoalMenu goal={goal} space={space.id} onDetails={onDetails} />
                            </div>
                        </div>
                    </div>
                    <h1 className="mt-1 text-base font-semibold md:text-lg">
                        <ClampedTitle text={goal.title} />
                    </h1>
                </div>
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
            <MemoryBlock space={space.id} goal={goal.id} entries={goal.memory} open />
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
                        name={space.name}
                        empty={{
                            title: t("spaces.goalChat.emptyTitle", { title: goal.title }),
                            description: t("spaces.goalChat.empty"),
                        }}
                        composer={
                            <ChatComposer
                                space={space}
                                goal={goal.id}
                                turnHere={!!turnHere}
                                placeholder={t("spaces.goalChat.placeholder")}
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
