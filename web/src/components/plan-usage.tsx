import { ArrowUpRightIcon, TimerResetIcon } from "lucide-react";
import { Fragment } from "react";
import { useFormatter, useNow, useTranslations } from "use-intl";
import { AgentMark } from "@/components/agent-mark";
import { Loading } from "@/components/page";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/lib/format";
import { usePlanUsage } from "@/lib/queries";
import type { UsageWindow } from "@/lib/types";
import { cn } from "@/lib/utils";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const USAGE_PAGE = "https://claude.ai/settings/usage";

const TONES = [
    { bar: "bg-brand", ring: "text-brand" },
    { bar: "bg-warning", ring: "text-warning" },
    { bar: "bg-destructive", ring: "text-destructive" },
];

interface Row extends UsageWindow {
    label: string;
    span: number;
    pace: number | null;
    level: number;
}

// Where even use would stand by now, 0 to 100: the share of the window already gone.
const paceOf = (window: UsageWindow, span: number, now: number) =>
    window.resetsAt === null
        ? null
        : Math.min(100, Math.max(0, 100 - ((Date.parse(window.resetsAt) - now) / span) * 100));

// Amber once past half and ahead of even use, so the limit comes before the reset; red near it.
const levelOf = (used: number, pace: number | null) =>
    used >= 90 ? 2 : used >= 50 && pace !== null && used > pace ? 1 : 0;

function Bar({ row }: { row: Row }) {
    return (
        <div aria-hidden className="relative h-1.5 rounded-full bg-sidebar-foreground/10">
            <div
                className={cn(
                    "h-full rounded-full transition-[width] duration-500",
                    TONES[row.level]?.bar,
                )}
                style={{ width: `${row.used}%` }}
            />
            {row.pace !== null && (
                <div
                    className="absolute -top-0.5 h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-sidebar-foreground/60"
                    style={{ left: `${row.pace}%` }}
                />
            )}
        </div>
    );
}

// How much of the default agent's subscription plan is used, above the search in the sidebar;
// collapsed, a ring around the agent's mark shows the window closest to its limit.
export function PlanUsageMeter() {
    const t = useTranslations("web");
    const format = useFormat();
    const formatter = useFormatter();
    const now = useNow({ updateInterval: 30_000 }).getTime();
    const { data, isPending } = usePlanUsage();
    if (isPending)
        return (
            <Loading className="space-y-2 px-2 py-1.5 group-data-[collapsible=icon]:hidden">
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-1.5 w-full" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-1.5 w-full" />
            </Loading>
        );
    if (!data) return null;
    const windows: [UsageWindow | null, string, number][] = [
        [data.session, t("planUsage.session"), 5 * HOUR],
        [data.week, t("planUsage.week"), 7 * DAY],
        ...data.models.map((m): [UsageWindow, string, number] => [m, m.name, 7 * DAY]),
    ];
    const rows = windows.flatMap(([window, label, span]): Row[] => {
        if (!window) return [];
        const pace = paceOf(window, span, now);
        return [{ ...window, label, span, pace, level: levelOf(window.used, pace) }];
    });
    const worst = rows.reduce<Row | null>(
        (a, b) => (!a || b.level * 1000 + b.used > a.level * 1000 + a.used ? b : a),
        null,
    );
    if (!worst) return null;
    const unit = (value: number, name: "hour" | "minute") =>
        formatter.number(value, { style: "unit", unit: name, unitDisplay: "narrow" });
    const resetsIn = (iso: string) => {
        const minutes = Math.max(0, Math.ceil((Date.parse(iso) - now) / MINUTE));
        if (minutes >= 24 * 60)
            return formatter.dateTime(new Date(iso), {
                weekday: "short",
                hour: "numeric",
                minute: "2-digit",
            });
        return minutes < 60
            ? unit(minutes, "minute")
            : `${unit(Math.floor(minutes / 60), "hour")} ${unit(minutes % 60, "minute")}`;
    };
    const plan = data.plan
        ? t("planUsage.plan", { plan: data.plan.charAt(0).toUpperCase() + data.plan.slice(1) })
        : t("planUsage.title");
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <a
                    href={USAGE_PAGE}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group/usage block rounded-md px-2 py-1.5 outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:p-0"
                >
                    <div className="space-y-2 group-data-[collapsible=icon]:hidden">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <AgentMark agent={data.agent} className="size-3.5" />
                            <span className="font-medium">{plan}</span>
                            <ArrowUpRightIcon
                                aria-hidden
                                className="ml-auto size-3.5 opacity-0 transition-opacity group-hover/usage:opacity-100 group-focus-visible/usage:opacity-100"
                            />
                        </div>
                        {rows.map((row) => (
                            <div key={row.label} className="space-y-1">
                                <div className="flex items-baseline gap-1.5 text-xs">
                                    <span className="font-medium text-sidebar-foreground">
                                        {row.label}
                                    </span>
                                    <span className="tabular-nums text-muted-foreground">
                                        {Math.round(row.used)}%
                                    </span>
                                    {row.resetsAt && (
                                        <span className="ml-auto flex items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
                                            <TimerResetIcon aria-hidden className="size-3" />
                                            {resetsIn(row.resetsAt)}
                                        </span>
                                    )}
                                </div>
                                <Bar row={row} />
                            </div>
                        ))}
                    </div>
                    <span className="relative hidden size-8 items-center justify-center group-data-[collapsible=icon]:flex">
                        <span
                            aria-hidden
                            className={cn(
                                "absolute inset-0 rounded-full [mask:radial-gradient(farthest-side,transparent_calc(100%-3px),#000_calc(100%-2.5px))]",
                                TONES[worst.level]?.ring,
                            )}
                            style={{
                                background: `conic-gradient(currentColor ${worst.used}%, color-mix(in oklab, currentColor 18%, transparent) 0)`,
                            }}
                        />
                        <AgentMark agent={data.agent} className="size-4" />
                        <span className="sr-only">
                            {t("planUsage.label")}: {worst.label} {Math.round(worst.used)}%
                        </span>
                    </span>
                </a>
            </TooltipTrigger>
            <TooltipContent side="right" className="max-w-72 flex-col items-start gap-0">
                <p className="mb-1 font-medium">{plan}</p>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                    {rows.map((row) => (
                        <Fragment key={row.label}>
                            <dt>{row.label}</dt>
                            <dd className="tabular-nums">
                                {Math.round(row.used)}%
                                {row.pace !== null &&
                                    ` · ${t("planUsage.pace", { pace: Math.round(row.pace) })}`}
                            </dd>
                            {row.resetsAt && (
                                <dd className="col-start-2 opacity-70">
                                    {t("planUsage.resets", { when: format.dateTime(row.resetsAt) })}
                                </dd>
                            )}
                        </Fragment>
                    ))}
                </dl>
                <p className="mt-1.5 opacity-70">{t("planUsage.hint")}</p>
            </TooltipContent>
        </Tooltip>
    );
}
