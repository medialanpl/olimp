import {
    CheckIcon,
    CircleCheckIcon,
    CircleDashedIcon,
    CircleDotIcon,
    FileDiffIcon,
    GitMergeIcon,
    GitPullRequestClosedIcon,
    GitPullRequestDraftIcon,
    GitPullRequestIcon,
    type LucideIcon,
    TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "use-intl";
import { PrChip } from "@/components/job-page";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/lib/format";
import type { Reference, RefState } from "@/lib/types";
import { cn } from "@/lib/utils";

// GitHub's own colours: open green, a draft grey, merged violet, a closed pull request red and a
// closed issue violet (done); grey too while nothing is known.
const TONE: Record<"pr" | "issue", Record<RefState, string>> = {
    pr: {
        open: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        draft: "border-border bg-muted/60 text-muted-foreground",
        merged: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-400",
        closed: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400",
    },
    issue: {
        open: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        draft: "border-border bg-muted/60 text-muted-foreground",
        merged: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-400",
        closed: "border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-400",
    },
};
const UNKNOWN = "border-dashed border-border text-muted-foreground";

const ICON: Record<"pr" | "issue", Record<RefState, LucideIcon>> = {
    pr: {
        open: GitPullRequestIcon,
        draft: GitPullRequestDraftIcon,
        merged: GitMergeIcon,
        closed: GitPullRequestClosedIcon,
    },
    issue: {
        open: CircleDotIcon,
        draft: CircleDotIcon,
        merged: CircleCheckIcon,
        closed: CircleCheckIcon,
    },
};

const DOT = {
    passing: "bg-emerald-500",
    failing: "bg-red-500",
    pending: "bg-amber-500 animate-pulse motion-reduce:animate-none",
} as const;

// What the chip says of a reference: its name, its state and, for an open pull request, its
// checks, review and whether it merges.
function useRefFacts(reference: Reference) {
    const t = useTranslations("web");
    const { kind, state, number } = reference;
    const live = kind === "pr" && (state === "open" || state === "draft");
    const stateText = state ? t(`ref.state.${kind}.${state}`) : t("ref.notChecked");
    const facts = [
        stateText,
        live && reference.checks ? t(`ref.checks.${reference.checks}`) : null,
        live && reference.review && reference.review !== "none"
            ? t(`ref.review.${reference.review}`)
            : null,
        live && reference.merge ? t(`ref.merge.${reference.merge}`) : null,
    ].filter((fact): fact is string => !!fact);
    return { live, stateText, facts, name: t(`ref.kind.${kind}`, { number }) };
}

// The lines a reference's tooltip shows: name and title, the facts and when OLIMP read it.
export function RefSummary({ reference }: { reference: Reference }) {
    const t = useTranslations("web");
    const format = useFormat();
    const { name, facts } = useRefFacts(reference);
    return (
        <div className="space-y-0.5">
            <p className="font-medium wrap-anywhere">
                {name}
                {reference.title ? `: ${reference.title}` : ""}
            </p>
            <p>{facts.join(" · ")}</p>
            <p className="opacity-80">
                {reference.checkedAt
                    ? t("ref.checked", { when: format.relative(reference.checkedAt) })
                    : t("ref.neverChecked")}
            </p>
        </div>
    );
}

// A pull request or an issue of a task or run: its number, its state on GitHub by icon and
// colour, a dot for its checks and a sign for its review or a conflict while it is open; the
// rest on hover, a click opens it on GitHub. `label` also writes the state out, for a page's
// header. What OLIMP has not read yet says so instead of guessing. Inside a link of its own (a
// sidebar row) it is `plain`: no link and no tooltip, the row's tooltip shows `RefSummary`.
export function RefChip({
    reference,
    label = false,
    plain = false,
    className,
}: {
    reference: Reference;
    label?: boolean;
    plain?: boolean;
    className?: string;
}) {
    const { kind, state, number } = reference;
    const { live, stateText, facts, name } = useRefFacts(reference);
    const Icon = state ? ICON[kind][state] : CircleDashedIcon;
    const checks =
        live && reference.checks && reference.checks !== "none" ? reference.checks : null;
    const review = live ? reference.review : null;
    const conflict = live && reference.merge === "conflicting";
    const look = cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-md border px-1.5 text-xs font-medium tabular-nums whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0",
        state ? TONE[kind][state] : UNKNOWN,
        className,
    );
    const body = (
        <>
            <Icon aria-hidden />#{number}
            {label && <span>{stateText}</span>}
            {checks && <span aria-hidden className={cn("size-1.5 rounded-full", DOT[checks])} />}
            {review === "approved" && (
                <CheckIcon aria-hidden className="text-emerald-600 dark:text-emerald-400" />
            )}
            {review === "changes_requested" && (
                <FileDiffIcon aria-hidden className="text-red-600 dark:text-red-400" />
            )}
            {conflict && (
                <TriangleAlertIcon aria-hidden className="text-amber-600 dark:text-amber-400" />
            )}
        </>
    );
    if (plain)
        return (
            <span className={look}>
                <span className="sr-only">{`${name}: ${facts.join(", ")}`}</span>
                <span aria-hidden className="contents">
                    {body}
                </span>
            </span>
        );
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <a
                    href={reference.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={`${name}: ${facts.join(", ")}`}
                    onClick={(event) => event.stopPropagation()}
                    className={cn(look, "hover:brightness-95 dark:hover:brightness-125")}
                >
                    {body}
                </a>
            </TooltipTrigger>
            <TooltipContent className="max-w-72">
                <RefSummary reference={reference} />
            </TooltipContent>
        </Tooltip>
    );
}

// A job's pull request and issue, the ones it has. A pull request at an address OLIMP cannot read
// the state of (not github.com) keeps a plain link.
export function JobRefChips({
    refs,
    prUrl,
    label,
}: {
    refs: { pr: Reference | null; issue: Reference | null } | undefined;
    prUrl?: string | null;
    label?: boolean;
}) {
    const pr = refs?.pr ?? null;
    const issue = refs?.issue ?? null;
    if (!pr && !issue && !prUrl) return null;
    return (
        <>
            {pr ? <RefChip reference={pr} label={label} /> : prUrl && <PrChip url={prUrl} />}
            {issue && <RefChip reference={issue} label={label} />}
        </>
    );
}
