import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
    CheckIcon,
    ExternalLinkIcon,
    HandIcon,
    MessageCircleQuestionIcon,
    SendIcon,
    SquareStackIcon,
    TimerIcon,
    XIcon,
} from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";
import { CATEGORY_TONE, toneOf } from "@/components/flow/graph";
import { Markdown } from "@/components/markdown";
import { FormError } from "@/components/page";
import { ChildLink } from "@/components/run/steps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { labelOf, nodeById, ownWords } from "@/lib/flow";
import { useFormat } from "@/lib/format";
import { keys } from "@/lib/queries";
import { withRunImages } from "@/lib/run-images";
import type { NodeType, RunWait, WorkflowRun } from "@/lib/types";
import { cn } from "@/lib/utils";

// A step a person decides on, framed as its node is in the workflow editor.
export function NodeCard({
    type,
    icon,
    title,
    meta,
    aside,
    live,
    children,
}: {
    type: NodeType | undefined;
    icon: ReactNode;
    title: ReactNode;
    meta: ReactNode;
    aside?: ReactNode;
    live?: boolean;
    children?: ReactNode;
}) {
    const tone = type ? toneOf(type) : CATEGORY_TONE.flow;
    return (
        <section
            aria-live={live ? "polite" : undefined}
            className={cn(
                "relative space-y-4 overflow-hidden rounded-2xl border bg-card p-4 pt-5 shadow-sm sm:p-5 sm:pt-6",
                tone.card,
            )}
        >
            <span aria-hidden className={cn("absolute inset-x-0 top-0 h-1", tone.bar)} />
            <div className="flex items-center gap-3">
                <span
                    className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-xl [&_svg]:size-4",
                        tone.tile,
                    )}
                >
                    {icon}
                </span>
                <div className="min-w-0 flex-1">
                    <h2 className="font-semibold">{title}</h2>
                    <p className="truncate text-xs text-muted-foreground">{meta}</p>
                </div>
                {aside}
            </div>
            {children}
        </section>
    );
}

// An image of a gate's message or a question: a thumbnail of its top, the whole in a new tab.
function Shot({ src, alt }: ComponentProps<"img">) {
    if (typeof src !== "string" || !src) return null;
    return (
        <a
            href={src}
            target="_blank"
            rel="noreferrer"
            className="mr-2 mb-2 inline-flex w-72 max-w-full flex-col overflow-hidden rounded-xl border bg-background align-top no-underline transition-colors hover:border-ring"
        >
            <img
                src={src}
                alt={alt ?? ""}
                loading="lazy"
                className="max-h-56 w-full object-cover object-top"
            />
            {alt ? (
                <span className="border-t px-3 py-1.5 text-xs wrap-anywhere text-muted-foreground">
                    {alt}
                </span>
            ) : null}
        </a>
    );
}

const SHOTS = { img: Shot };

export function WaitCard({ run, wait }: { run: WorkflowRun; wait: RunWait }) {
    const t = useTranslations("web");
    const format = useFormat();
    const client = useQueryClient();
    const [comment, setComment] = useState("");
    const [answer, setAnswer] = useState("");
    const node = nodeById(run.definition, wait.node);
    const send = useMutation({
        mutationFn: (body: { answer: string; comment?: string }) =>
            api<WorkflowRun>(`/api/workflow-runs/${run.id}/answer`, { method: "POST", body }),
        onSuccess: (updated) => client.setQueryData(keys.run(run.id), updated),
    });
    const until = wait.until ? (
        <p className="text-xs text-muted-foreground">
            {t("runs.wait.until", { when: format.dateTime(wait.until) })}
        </p>
    ) : null;
    const question = wait.question
        ? withRunImages(
              ownWords(run.definition, run.state?.outputs ?? {}, wait.question),
              run.id,
              wait.since,
          )
        : "";
    const [icon, title] =
        wait.kind === "gate"
            ? [<HandIcon key="icon" />, t("runs.wait.gate")]
            : wait.kind === "ask"
              ? [<MessageCircleQuestionIcon key="icon" />, t("runs.wait.ask")]
              : wait.kind === "ci"
                ? [<TimerIcon key="icon" />, t("runs.wait.ci", { pr: wait.pr ?? "" })]
                : [
                      <SquareStackIcon key="icon" />,
                      t(wait.mode === "any" ? "runs.wait.childrenAny" : "runs.wait.childrenAll", {
                          count: wait.children?.length ?? 0,
                      }),
                  ];
    return (
        <NodeCard
            type={node?.type}
            icon={icon}
            title={title}
            meta={`${node ? labelOf(node) : wait.node} · ${t("runs.wait.since", { when: format.relative(wait.since) })}`}
            live
        >
            {wait.kind === "gate" ? (
                <>
                    {question ? <Markdown components={SHOTS}>{question}</Markdown> : null}
                    <Textarea
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        placeholder={t("runs.wait.commentPlaceholder")}
                        aria-label={t("runs.wait.comment")}
                        className="min-h-16 bg-background"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            disabled={send.isPending}
                            onClick={() =>
                                send.mutate({
                                    answer: "approve",
                                    ...(comment.trim() && { comment }),
                                })
                            }
                        >
                            <CheckIcon />
                            {t("runs.wait.approve")}
                        </Button>
                        <Button
                            variant="outline"
                            className="text-destructive"
                            disabled={send.isPending}
                            onClick={() =>
                                send.mutate({
                                    answer: "reject",
                                    ...(comment.trim() && { comment }),
                                })
                            }
                        >
                            <XIcon />
                            {t("runs.wait.reject")}
                        </Button>
                    </div>
                    {until}
                </>
            ) : wait.kind === "ask" ? (
                <>
                    {question ? <Markdown components={SHOTS}>{question}</Markdown> : null}
                    {wait.options?.length ? (
                        <div className="flex flex-wrap gap-2">
                            {wait.options.map((option) => (
                                <Button
                                    key={option}
                                    variant="outline"
                                    className="bg-background"
                                    disabled={send.isPending}
                                    onClick={() => send.mutate({ answer: option })}
                                >
                                    {option}
                                </Button>
                            ))}
                        </div>
                    ) : null}
                    <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (answer.trim()) send.mutate({ answer: answer.trim() });
                        }}
                    >
                        <Input
                            value={answer}
                            onChange={(e) => setAnswer(e.target.value)}
                            placeholder={t("runs.wait.answerPlaceholder")}
                            aria-label={t("runs.wait.answer")}
                            className="bg-background"
                        />
                        <Button type="submit" disabled={!answer.trim() || send.isPending}>
                            <SendIcon />
                            {t("runs.wait.send")}
                        </Button>
                    </form>
                    {until}
                </>
            ) : wait.kind === "ci" ? (
                <>
                    {run.prUrl ? (
                        <a
                            href={run.prUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="inline-flex items-center gap-1 text-sm text-info underline-offset-4 hover:underline"
                        >
                            <ExternalLinkIcon className="size-3.5" />
                            {run.prUrl}
                        </a>
                    ) : null}
                    {until}
                </>
            ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                    {(wait.children ?? []).map((child) => (
                        <li key={child.id}>
                            <ChildLink child={child} />
                        </li>
                    ))}
                </ul>
            )}
            <FormError error={send.error} />
        </NodeCard>
    );
}
