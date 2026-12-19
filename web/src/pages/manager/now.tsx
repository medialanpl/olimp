import { CircleCheckIcon, ListTodoIcon } from "lucide-react";
import { useSearchParams } from "react-router";
import { useTranslations } from "use-intl";
import { CharacterAvatar } from "@/components/character-avatar";
import { EmptyState } from "@/components/empty-state";
import { ApprovalCard, QuestionCard, TaskCard } from "@/components/manager/cards";
import { ErrorState, PageHeader } from "@/components/page";
import { ManagerItemsSkeleton, PageHeaderSkeleton } from "@/components/skeletons";
import { Badge } from "@/components/ui/badge";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { useManagers, useManagersItems } from "@/lib/manager-queries";
import { managersNow, type NowEntry, waitingOf } from "@/lib/managers";

const ALL = "all";

function Item({ entry }: { entry: NowEntry }) {
    if (entry.kind === "card")
        return <ApprovalCard card={entry.card} owner={entry.manager} anchor={false} />;
    if (entry.kind === "question")
        return <QuestionCard question={entry.question} owner={entry.manager} anchor={false} />;
    return <TaskCard task={entry.task} owner={entry.manager} />;
}

const keyOf = (entry: NowEntry) =>
    entry.kind === "card"
        ? entry.card.id
        : entry.kind === "question"
          ? entry.question.id
          : `${entry.manager.id}:${entry.task.task}`;

// What every manager waits for (cards and questions, decided right here) and the tasks they
// started or follow that are at work; `?manager=` keeps the view to one.
export function ManagersNowPage() {
    const t = useTranslations("web");
    const [params, setParams] = useSearchParams();
    const managers = useManagers();
    const { items, pending, error, retry } = useManagersItems(managers.data);
    const only = params.get("manager");
    const { needs, running } = managersNow(items, only);
    const loading = managers.isPending || pending;
    const filter = (
        <Select
            value={only ?? ALL}
            onValueChange={(value) =>
                setParams(value === ALL ? {} : { manager: value }, { replace: true })
            }
        >
            <SelectTrigger aria-label={t("managers.now.filter")} className="w-full sm:w-64">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value={ALL}>{t("managers.now.all")}</SelectItem>
                {(managers.data ?? []).map((manager) => (
                    <SelectItem key={manager.id} value={manager.id}>
                        <CharacterAvatar id={manager.character} size="sm" className="size-5" />
                        {manager.name}
                        {waitingOf(manager) > 0 && (
                            <span className="text-xs text-muted-foreground tabular-nums">
                                {waitingOf(manager)}
                            </span>
                        )}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
    return (
        <div className="mx-auto max-w-4xl">
            {loading ? (
                <PageHeaderSkeleton actions={1} />
            ) : (
                <PageHeader
                    title={t("managers.now.title")}
                    description={t("managers.now.description")}
                    actions={filter}
                />
            )}
            {managers.isError || error ? (
                <ErrorState
                    error={managers.error ?? error}
                    onRetry={() => {
                        void managers.refetch();
                        retry();
                    }}
                />
            ) : (
                <div className="space-y-8">
                    <section className="space-y-3">
                        <h2 className="flex items-center gap-2 font-medium">
                            {t("managers.now.needs")}
                            {!loading && <Badge variant="secondary">{needs.length}</Badge>}
                        </h2>
                        {loading ? (
                            <ManagerItemsSkeleton />
                        ) : needs.length ? (
                            <ul className="space-y-3">
                                {needs.map((entry) => (
                                    <li key={keyOf(entry)}>
                                        <Item entry={entry} />
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <EmptyState
                                icon={<CircleCheckIcon />}
                                title={t("managers.now.emptyNeeds")}
                                description={t("managers.now.emptyNeedsHint")}
                            />
                        )}
                    </section>
                    <section className="space-y-3">
                        <h2 className="flex items-center gap-2 font-medium">
                            {t("managers.now.running")}
                            {!loading && <Badge variant="secondary">{running.length}</Badge>}
                        </h2>
                        {loading ? (
                            <ManagerItemsSkeleton count={1} />
                        ) : running.length ? (
                            <ul className="space-y-3">
                                {running.map((entry) => (
                                    <li key={keyOf(entry)}>
                                        <Item entry={entry} />
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <EmptyState
                                variant="plain"
                                icon={<ListTodoIcon />}
                                title={t("managers.now.emptyRunning")}
                            />
                        )}
                    </section>
                </div>
            )}
        </div>
    );
}
