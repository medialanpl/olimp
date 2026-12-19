import { BoxesIcon, ChevronRightIcon, CircleCheckIcon, RepeatIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, Loading, PageHeader } from "@/components/page";
import { PageHeaderSkeleton } from "@/components/skeletons";
import { ApprovalCard, QuestionCard, SpaceGoals } from "@/components/spaces/cards";
import { StatusBadge } from "@/components/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useFormat } from "@/lib/format";
import { useWaiting } from "@/lib/space-queries";
import { forYouCount, jobPath, routinesPath, waitingHref } from "@/lib/spaces";
import type { WaitingView } from "@/lib/types";

// What waits for the person in all their workspaces at once, as Cezar's For you: the cards to
// decide and the questions to answer, right here, the routines that failed, and the chats where
// the manager wrote since they last read them. It took the place of the Manager mode's
// Approvals and Now.

type Where = WaitingView["items"][number]["space"];
type GoalRef = WaitingView["items"][number]["goal"];

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="space-y-3">
            <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {title}
            </h2>
            {children}
        </section>
    );
}

// Where an item is: its workspace and goal, a link to the chat it is in.
function Place({ space, goal, to }: { space: Where; goal: GoalRef; to: string }) {
    const t = useTranslations("web");
    return (
        <Link
            to={to}
            className="flex w-fit max-w-full items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
            {goal ? (
                <CharacterAvatar id={goal.character} className="size-4" />
            ) : (
                <BoxesIcon className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="wrap-anywhere">
                {space.name} · {goal?.title ?? t("spaces.aside.workspaceChat")}
            </span>
        </Link>
    );
}

function ForYouSkeleton() {
    return (
        <Loading className="space-y-3">
            {[0, 1, 2].map((n) => (
                <div key={n} className="space-y-3 rounded-xl border bg-card p-4">
                    <Skeleton className="h-3 w-40" />
                    <Skeleton className="h-5 w-3/4" />
                    <div className="flex gap-2">
                        <Skeleton className="h-8 w-28" />
                        <Skeleton className="h-8 w-20" />
                    </div>
                </div>
            ))}
        </Loading>
    );
}

function ForYou({ view }: { view: WaitingView }) {
    const t = useTranslations("web");
    const format = useFormat();
    if (!view.items.length && !view.failing.length && !view.unread.length)
        return (
            <EmptyState
                icon={<CircleCheckIcon />}
                title={t("spaces.forYou.calm")}
                description={t("spaces.forYou.calmHint")}
            />
        );
    return (
        <SpaceGoals.Provider value={view.goals}>
            <div className="space-y-8">
                {view.items.length > 0 && (
                    <Section title={t("spaces.forYou.decide")}>
                        <ul className="space-y-4">
                            {view.items.map((item) => {
                                const id = item.kind === "card" ? item.card.id : item.question.id;
                                const anchor = `${item.kind}-${id}`;
                                return (
                                    <li key={`${item.kind}:${id}`} className="space-y-1.5">
                                        <Place
                                            space={item.space}
                                            goal={item.goal}
                                            to={waitingHref(
                                                item.space.id,
                                                item.goal?.id ?? null,
                                                anchor,
                                            )}
                                        />
                                        {item.kind === "card" ? (
                                            <ApprovalCard card={item.card} />
                                        ) : (
                                            <QuestionCard question={item.question} anchor={false} />
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </Section>
                )}
                {view.failing.length > 0 && (
                    <Section title={t("spaces.forYou.failing")}>
                        <ul className="divide-y rounded-xl border bg-card">
                            {view.failing.map((routine) => (
                                <li
                                    key={routine.automation.id}
                                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3"
                                >
                                    <RepeatIcon
                                        className="size-4 shrink-0 text-destructive"
                                        aria-hidden
                                    />
                                    <span className="grid min-w-0 flex-1 basis-48 gap-0.5">
                                        <Link
                                            to={routinesPath(routine.space.id)}
                                            className="font-medium wrap-anywhere hover:underline"
                                        >
                                            {routine.automation.name}
                                        </Link>
                                        <span className="text-xs text-muted-foreground wrap-anywhere">
                                            {routine.space.name}
                                            {routine.goal ? ` · ${routine.goal.title}` : ""}
                                        </span>
                                    </span>
                                    <Link
                                        to={jobPath(routine.last)}
                                        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                                    >
                                        <StatusBadge status={routine.last.status} />
                                        {format.relative(routine.last.createdAt)}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </Section>
                )}
                {view.unread.length > 0 && (
                    <Section title={t("spaces.forYou.unread")}>
                        <ul className="divide-y rounded-xl border bg-card">
                            {view.unread.map((chat) => (
                                <li key={`${chat.space.id}:${chat.goal?.id ?? ""}`}>
                                    <Link
                                        to={waitingHref(chat.space.id, chat.goal?.id ?? null)}
                                        className="flex items-start gap-3 px-4 py-3 outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                                    >
                                        <span
                                            aria-hidden
                                            className="mt-1.5 size-2 shrink-0 rounded-full bg-brand"
                                        />
                                        <span className="grid min-w-0 flex-1 gap-0.5">
                                            <span className="text-sm font-medium wrap-anywhere">
                                                {chat.space.name} ·{" "}
                                                {chat.goal?.title ??
                                                    t("spaces.aside.workspaceChat")}
                                            </span>
                                            <span className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
                                                {chat.latest.role === "notice"
                                                    ? t("spaces.forYou.notice")
                                                    : chat.latest.text}
                                            </span>
                                            <span className="text-xs text-muted-foreground">
                                                {format.relative(chat.latest.createdAt)}
                                            </span>
                                        </span>
                                        <ChevronRightIcon
                                            className="mt-1 size-4 shrink-0 text-muted-foreground"
                                            aria-hidden
                                        />
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </Section>
                )}
            </div>
        </SpaceGoals.Provider>
    );
}

export function ForYouPage() {
    const t = useTranslations("web");
    const waiting = useWaiting();
    const count = forYouCount(waiting.data);
    return (
        <div className="mx-auto max-w-3xl">
            {waiting.isPending ? (
                <PageHeaderSkeleton />
            ) : (
                <PageHeader
                    title={t("spaces.forYou.title")}
                    description={
                        count ? t("spaces.forYou.count", { count }) : t("spaces.forYou.description")
                    }
                />
            )}
            {waiting.isError ? (
                <ErrorState error={waiting.error} onRetry={() => void waiting.refetch()} />
            ) : waiting.isPending ? (
                <ForYouSkeleton />
            ) : (
                <ForYou view={waiting.data} />
            )}
        </div>
    );
}
