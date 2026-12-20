import {
    BoxesIcon,
    CheckCheckIcon,
    ChevronRightIcon,
    CircleDotIcon,
    MessageSquareIcon,
    PlusIcon,
    RepeatIcon,
    SettingsIcon,
} from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { Loading } from "@/components/page";
import { GoalStateIcon, SpaceStateText } from "@/components/spaces/labels";
import { openSay } from "@/components/spaces/say";
import { Skeleton } from "@/components/ui/skeleton";
import { lastSpace, useRoutines, useSpaces, useWaiting } from "@/lib/space-queries";
import {
    activeGoals,
    FOR_YOU,
    finishedGoals,
    finishedGoalsPath,
    forYouCount,
    goalPath,
    isResting,
    isUnread,
    orderSpaces,
    phoneTab,
    routinesPath,
    SPACES_HOME,
    spaceChatPath,
    spaceIdOf,
    spacePath,
    spaceSettingsPath,
    waitingHref,
    waitingItems,
    waitingOf,
} from "@/lib/spaces";
import type { SpaceCard, SpaceDetail, SpaceQuestion, SpaceView } from "@/lib/types";
import { cn } from "@/lib/utils";

// The phone's layout of the workspaces view, as in Cezar: a bottom bar of tabs (For you, the
// workspaces, the routines and Say something), the workspaces as a list and a workspace as its
// goals, with its own chat one row further.

// Tailwind's md breakpoint: below it the panel is a phone.
const PHONE = "(max-width: 767px)";

const subscribe = (onChange: () => void) => {
    const query = window.matchMedia(PHONE);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
};

export function usePhone(): boolean {
    return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches);
}

const TAB =
    "relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[0.7rem] font-medium text-muted-foreground outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=page]:text-foreground [&_svg]:size-5";

function Count({ count, label }: { count: number; label: string }) {
    if (!count) return null;
    return (
        <span
            role="img"
            aria-label={label}
            className="absolute top-1.5 left-[calc(50%+6px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-info px-1 text-[0.65rem] font-semibold text-white tabular-nums"
        >
            {count > 99 ? "99+" : count}
        </span>
    );
}

// The bottom bar of the workspaces view on a phone. The workspaces tab carries the name of the
// workspace open, and the routines are that workspace's (or the one open last).
export function SpacesTabBar() {
    const t = useTranslations("web");
    const { pathname } = useLocation();
    const spaces = useSpaces();
    const waiting = useWaiting();
    const tab = phoneTab(pathname);
    const open = spaceIdOf(pathname);
    const last = lastSpace();
    const current =
        spaces.data?.find((s) => s.id === open) ??
        (open ? undefined : spaces.data?.find((s) => s.id === last));
    const count = forYouCount(waiting.data);
    const here = open ? spaces.data?.find((s) => s.id === open) : undefined;
    return (
        <nav
            aria-label={t("spaces.phone.tabs")}
            className="sticky bottom-0 z-40 flex shrink-0 items-center gap-1 border-t bg-background/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
            <Link to={FOR_YOU} aria-current={tab === "forYou" ? "page" : undefined} className={TAB}>
                <CircleDotIcon aria-hidden />
                {t("spaces.forYou.nav")}
                <Count count={count} label={t("spaces.needsYou", { count })} />
            </Link>
            <Link
                to={here ? spacePath(here.id) : SPACES_HOME}
                aria-current={tab === "spaces" ? "page" : undefined}
                className={TAB}
            >
                <BoxesIcon aria-hidden />
                <span className="line-clamp-2 max-w-full px-1 text-center leading-tight wrap-anywhere">
                    {here?.name ?? t("spaces.phone.spaces")}
                </span>
            </Link>
            {current && (
                <Link
                    to={routinesPath(current.id)}
                    aria-current={tab === "routines" ? "page" : undefined}
                    className={TAB}
                >
                    <RepeatIcon aria-hidden />
                    {t("spaces.routines.nav")}
                </Link>
            )}
            <div className="flex w-18 flex-none items-center justify-center border-l py-2">
                <button
                    type="button"
                    onClick={() => openSay(open)}
                    aria-label={t("spaces.say.title")}
                    className="grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                    <PlusIcon className="size-5" aria-hidden />
                </button>
            </div>
        </nav>
    );
}

const ROW =
    "flex min-h-14 w-full items-center gap-3 border-b py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50";

function Row({
    to,
    icon,
    face,
    title,
    line,
    strong,
    end,
}: {
    to: string;
    icon?: ReactNode;
    // A workspace's manager in place of the icon's tile.
    face?: ReactNode;
    title: ReactNode;
    line?: ReactNode;
    strong?: boolean;
    end?: ReactNode;
}) {
    return (
        <li>
            <Link to={to} className={ROW}>
                {face ?? (
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
                        {icon}
                    </span>
                )}
                <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className={cn("wrap-anywhere", strong ? "font-semibold" : "font-medium")}>
                        {title}
                    </span>
                    {line && <span className="text-xs text-muted-foreground">{line}</span>}
                </span>
                {end}
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
        </li>
    );
}

function Waiting({ count }: { count: number }) {
    const t = useTranslations("web");
    if (!count) return null;
    return (
        <span
            role="img"
            aria-label={t("spaces.needsYou", { count })}
            className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-info px-1.5 text-[0.7rem] font-semibold text-white tabular-nums"
        >
            {count}
        </span>
    );
}

function UnreadDot() {
    const t = useTranslations("web");
    return (
        <span
            role="img"
            aria-label={t("spaces.attention.unread")}
            className="size-2 shrink-0 rounded-full bg-brand"
        />
    );
}

// The sidebar's order, the closed ones last.
function ordered(spaces: SpaceView[]): SpaceView[] {
    const { open, closed } = orderSpaces(spaces);
    return [...open, ...closed];
}

// The workspaces on a phone: one row each with its manager's face, bold while it needs the
// person.
export function PhoneSpaceList({ spaces }: { spaces: SpaceView[] }) {
    const t = useTranslations("web");
    return (
        <ul>
            {ordered(spaces).map((space) => {
                const waiting = waitingOf(space);
                return (
                    <Row
                        key={space.id}
                        to={spacePath(space.id)}
                        face={<CharacterAvatar id={space.character} resting={isResting(space)} />}
                        title={space.name}
                        strong={waiting > 0 || isUnread(space)}
                        line={
                            <>
                                {t("spaces.phone.goals", { count: space.openGoals })} ·{" "}
                                <SpaceStateText space={space} />
                            </>
                        }
                        end={
                            waiting ? <Waiting count={waiting} /> : isUnread(space) && <UnreadDot />
                        }
                    />
                );
            })}
        </ul>
    );
}

export function PhoneSpaceListSkeleton() {
    return (
        <Loading>
            <ul>
                {[0, 1, 2].map((n) => (
                    <li key={n} className="flex min-h-14 items-center gap-3 border-b py-2">
                        <Skeleton className="size-8 rounded-lg" />
                        <span className="grid flex-1 gap-1.5">
                            <Skeleton className="h-4 w-40" />
                            <Skeleton className="h-3 w-24" />
                        </span>
                    </li>
                ))}
            </ul>
        </Loading>
    );
}

// A workspace on a phone (Cezar's workspace screen): what waits first, its goals at work, then
// its own chat, the finished goals, the routines and the settings.
export function PhoneSpaceHome({
    space,
    cards,
    questions,
}: {
    space: SpaceDetail;
    cards: SpaceCard[];
    questions: SpaceQuestion[];
}) {
    const t = useTranslations("web");
    const items = waitingItems(cards, questions);
    const first = items[0];
    const routines = useRoutines(space.id);
    const goals = activeGoals(space.goals);
    const finished = finishedGoals(space.goals);
    const firstHref =
        first &&
        (first.kind === "card"
            ? waitingHref(space.id, first.card.goal, `card-${first.card.id}`)
            : waitingHref(space.id, first.question.goal, `question-${first.question.id}`));
    return (
        <div className="space-y-6">
            {firstHref && (
                <Link
                    to={firstHref}
                    className="flex min-h-14 items-center justify-between gap-3 rounded-xl border border-info/40 bg-info/10 px-4 py-2.5 outline-none hover:bg-info/15 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                    <span className="font-medium">
                        {t("spaces.needsYou", { count: items.length })}
                    </span>
                    <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
                </Link>
            )}
            <section>
                <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {t("spaces.aside.goals")}
                </h2>
                <ul>
                    {goals.map((goal) => (
                        <Row
                            key={goal.id}
                            to={goalPath(space.id, goal.id)}
                            icon={<GoalStateIcon state={goal.state} />}
                            title={goal.title}
                            strong={waitingOf(goal) > 0 || isUnread(goal)}
                            line={
                                space.turn?.goal === goal.id
                                    ? t(`spaces.turn.${space.turn.kind}`)
                                    : t(`spaces.goalState.${goal.state}`)
                            }
                            end={
                                waitingOf(goal) ? (
                                    <Waiting count={waitingOf(goal)} />
                                ) : (
                                    isUnread(goal) && <UnreadDot />
                                )
                            }
                        />
                    ))}
                    {!goals.length && (
                        <li className="py-3 text-sm text-muted-foreground">
                            {t("spaces.noGoals")}
                        </li>
                    )}
                </ul>
            </section>
            <ul>
                <Row
                    to={spaceChatPath(space.id)}
                    icon={<MessageSquareIcon />}
                    title={t("spaces.aside.workspaceChat")}
                    strong={isUnread(space)}
                    end={isUnread(space) && <UnreadDot />}
                />
                {finished.length > 0 && (
                    <Row
                        to={finishedGoalsPath(space.id)}
                        icon={<CheckCheckIcon />}
                        title={t("spaces.finished.nav")}
                        line={t("spaces.phone.goals", { count: finished.length })}
                    />
                )}
                <Row
                    to={routinesPath(space.id)}
                    icon={<RepeatIcon />}
                    title={t("spaces.routines.nav")}
                    line={
                        routines.data
                            ? t("spaces.routines.count", { count: routines.data.length })
                            : undefined
                    }
                />
                <Row
                    to={spaceSettingsPath(space.id)}
                    icon={<SettingsIcon />}
                    title={t("spaces.settings.nav")}
                />
            </ul>
        </div>
    );
}
