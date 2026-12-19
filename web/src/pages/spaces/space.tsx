import {
    ArrowLeftIcon,
    BoxesIcon,
    PanelRightIcon,
    PencilIcon,
    RefreshCwIcon,
    RepeatIcon,
    SettingsIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { ErrorState, FormError, Loading } from "@/components/page";
import { SpaceChatSkeleton } from "@/components/skeletons";
import { Block, ChangesList, GoalsList, TasksList, WaitingList } from "@/components/spaces/aside";
import { SpaceGoals } from "@/components/spaces/cards";
import { ChatComposer, ChatView } from "@/components/spaces/chat";
import { useCadenceLabel } from "@/components/spaces/labels";
import { PhoneSpaceHome, usePhone } from "@/components/spaces/phone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Sheet,
    SheetBody,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useFormat } from "@/lib/format";
import {
    type ChatPage,
    rememberSpace,
    useChatActions,
    useSpace,
    useSpaceChat,
    useVisit,
} from "@/lib/space-queries";
import {
    changesSince,
    lastCheck,
    routinesPath,
    SPACES_HOME,
    spacePath,
    spaceSettingsPath,
    waitingItems,
} from "@/lib/spaces";
import type { SpaceDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

// A workspace's mark: it has no face of its own, its goals do.
export function SpaceMark({ size = "md" }: { size?: "md" | "lg" }) {
    return (
        <span
            className={cn(
                "flex shrink-0 items-center justify-center rounded-[22%] bg-muted text-muted-foreground",
                size === "lg" ? "size-10 [&_svg]:size-5" : "size-8 [&_svg]:size-4",
            )}
        >
            <BoxesIcon aria-hidden />
        </span>
    );
}

function Header({
    space,
    onDetails,
    back = SPACES_HOME,
}: {
    space: SpaceDetail;
    onDetails: () => void;
    back?: string;
}) {
    const t = useTranslations("web");
    const format = useFormat();
    const cadence = useCadenceLabel();
    const { check } = useChatActions(space.id);
    const looking = space.turn?.kind === "check" || check.isPending;
    const next =
        space.nextCheckAt && Date.parse(space.nextCheckAt) > Date.now()
            ? t("spaces.chat.next", { when: format.relative(space.nextCheckAt) })
            : t("spaces.chat.nextSoon");
    return (
        <header className="shrink-0 border-b px-4 py-3 md:px-6">
            <div className="flex items-center gap-3">
                <Button
                    asChild
                    variant="ghost"
                    size="icon-sm"
                    className="-ml-2 lg:hidden"
                    aria-label={t("spaces.backToList")}
                >
                    <Link to={back}>
                        <ArrowLeftIcon />
                    </Link>
                </Button>
                <SpaceMark size="lg" />
                <div className="min-w-0 flex-1">
                    <h1 className="text-lg font-semibold wrap-anywhere">{space.name}</h1>
                    <p className="hidden flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:flex">
                        {space.projects.length ? (
                            <span className="flex flex-wrap items-center gap-1">
                                {space.projects.map((project) => (
                                    <Badge
                                        key={project.repo}
                                        variant="outline"
                                        title={t(`spaces.access.${project.access}`)}
                                        className="font-mono"
                                    >
                                        {project.repo}
                                        <span className="font-sans text-muted-foreground">
                                            {t(`spaces.accessShort.${project.access}`)}
                                        </span>
                                    </Badge>
                                ))}
                            </span>
                        ) : (
                            <span>{t("spaces.aside.noProjects")}</span>
                        )}
                        <span aria-hidden>·</span>
                        <span>{cadence(space.cadence)}</span>
                        <span aria-hidden>·</span>
                        <span>{next}</span>
                    </p>
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={looking}
                    onClick={() => check.mutate()}
                >
                    {looking ? <Spinner /> : <RefreshCwIcon />}
                    <span className="hidden sm:inline">{t("spaces.chat.checkNow")}</span>
                    <span className="sr-only sm:hidden">{t("spaces.chat.checkNow")}</span>
                </Button>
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
                    aria-label={t("spaces.settings.nav")}
                    title={t("spaces.settings.nav")}
                >
                    <Link to={spaceSettingsPath(space.id)}>
                        <SettingsIcon />
                    </Link>
                </Button>
            </div>
            <FormError error={check.error} />
        </header>
    );
}

// Beside the chat: what waits for the person anywhere in the workspace, what changed since the
// last visit, the goals, the quick tasks under no goal, and how the looks go.
function SpaceAside({
    space,
    chat,
    since,
}: {
    space: SpaceDetail;
    chat: ChatPage | undefined;
    since: string | null | undefined;
}) {
    const t = useTranslations("web");
    const format = useFormat();
    const items = waitingItems(chat?.cards ?? [], chat?.questions ?? []);
    const changes = useMemo(() => changesSince(space, since ?? null), [space, since]);
    const result = lastCheck(space);
    return (
        <div className="space-y-6">
            <Block title={t("spaces.aside.waiting")}>
                <WaitingList space={space.id} items={items} goals={space.goals} />
            </Block>
            <Block
                title={
                    since
                        ? t("spaces.aside.since", { when: format.relative(since) })
                        : t("spaces.aside.changes")
                }
            >
                {since === undefined ? (
                    <Loading className="space-y-2">
                        <Skeleton className="h-4 w-48" />
                        <Skeleton className="h-4 w-36" />
                    </Loading>
                ) : (
                    <ChangesList space={space.id} since={since} changes={changes} />
                )}
            </Block>
            <Block title={t("spaces.aside.goals")}>
                <GoalsList space={space.id} goals={space.goals} />
            </Block>
            <Block
                title={t("spaces.routines.nav")}
                action={
                    <Button asChild variant="ghost" size="xs">
                        <Link to={routinesPath(space.id)}>
                            <RepeatIcon />
                            {t("spaces.routines.open")}
                        </Link>
                    </Button>
                }
            >
                <p className="text-sm text-muted-foreground">{t("spaces.routines.asideHint")}</p>
            </Block>
            <Block title={t("spaces.aside.quickTasks")}>
                <TasksList
                    space={space.id}
                    tasks={space.tasks.filter((task) => task.goal === null)}
                    goals={space.goals}
                    empty={t("spaces.aside.noQuickTasks")}
                />
            </Block>
            <Block
                title={t("spaces.aside.settings")}
                action={
                    <Button asChild variant="ghost" size="xs">
                        <Link to={spaceSettingsPath(space.id)}>
                            <PencilIcon />
                            {t("spaces.aside.edit")}
                        </Link>
                    </Button>
                }
            >
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-muted-foreground">{t("spaces.aside.lastCheck")}</dt>
                    <dd className={cn(result === "failed" && "text-destructive")}>
                        {space.checkedAt ? `${format.relative(space.checkedAt)} · ` : ""}
                        {t(`spaces.check.${result}`, { count: space.failures })}
                    </dd>
                    <dt className="text-muted-foreground">{t("spaces.aside.model")}</dt>
                    <dd className="break-all">{space.model ?? t("settings.autoModel")}</dd>
                </dl>
            </Block>
        </div>
    );
}

function SpaceView({ space }: { space: SpaceDetail }) {
    const t = useTranslations("web");
    const chat = useSpaceChat(space.id);
    const [details, setDetails] = useState(false);
    const phone = usePhone();
    const [params] = useSearchParams();
    // When the person opened it before (kept on the server): what changed since shows until
    // they leave.
    const since = useVisit(space.id);
    useEffect(() => rememberSpace(space.id), [space.id]);
    const turnHere = space.turn && space.turn.goal === null ? space.turn : null;
    const aside = <SpaceAside space={space} chat={chat.data?.pages[0]} since={since} />;
    // On a phone a workspace opens on its goals, as in Cezar; its chat is a row away.
    if (phone && !params.has("chat"))
        return (
            <SpaceGoals.Provider value={space.goals}>
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                    <Header space={space} onDetails={() => setDetails(true)} />
                    <div className="p-4">
                        <PhoneSpaceHome
                            space={space}
                            cards={chat.data?.pages[0]?.cards ?? []}
                            questions={chat.data?.pages[0]?.questions ?? []}
                        />
                    </div>
                    <Sheet open={details} onOpenChange={setDetails}>
                        <SheetContent>
                            <SheetHeader>
                                <SheetTitle>{space.name}</SheetTitle>
                                <SheetDescription>{t("spaces.chat.details")}</SheetDescription>
                            </SheetHeader>
                            <SheetBody>{aside}</SheetBody>
                        </SheetContent>
                    </Sheet>
                </div>
            </SpaceGoals.Provider>
        );
    return (
        <SpaceGoals.Provider value={space.goals}>
            <div className="flex min-h-0 flex-1">
                <div className="flex min-w-0 flex-1 flex-col">
                    <Header
                        space={space}
                        onDetails={() => setDetails(true)}
                        back={phone ? spacePath(space.id) : SPACES_HOME}
                    />
                    <ChatView
                        space={space.id}
                        goal={null}
                        chat={chat}
                        tasks={[]}
                        turn={turnHere}
                        avatar={<SpaceMark />}
                        name={space.name}
                        empty={{
                            title: t("spaces.chat.emptyTitle", { name: space.name }),
                            description: t("spaces.chat.empty"),
                        }}
                        composer={
                            <ChatComposer
                                space={space}
                                goal={null}
                                turnHere={!!turnHere}
                                placeholder={t("spaces.chat.placeholder", { name: space.name })}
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
                            <SheetTitle>{space.name}</SheetTitle>
                            <SheetDescription>{t("spaces.chat.details")}</SheetDescription>
                        </SheetHeader>
                        <SheetBody>{aside}</SheetBody>
                    </SheetContent>
                </Sheet>
            </div>
        </SpaceGoals.Provider>
    );
}

// A workspace: its own chat, where "Say something" lands and the looks report, and beside it
// what waits, what changed since the last visit, its goals and its settings.
export function SpacePage() {
    const { id = "" } = useParams();
    const space = useSpace(id);
    if (space.isPending) return <SpaceChatSkeleton />;
    if (space.isError)
        return (
            <div className="p-4 md:p-6">
                <ErrorState error={space.error} onRetry={() => void space.refetch()} />
            </div>
        );
    return <SpaceView key={space.data.id} space={space.data} />;
}
