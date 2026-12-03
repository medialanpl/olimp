import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
    AlertCircleIcon,
    CheckIcon,
    GitBranchIcon,
    StepForwardIcon,
    WorkflowIcon,
    XIcon,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslations } from "use-intl";
import { AgentAvatar, agentLabel } from "@/components/agent-mark";
import { useNodeTitle, usePortLabel } from "@/components/flow/graph";
import { Markdown } from "@/components/markdown";
import { FormError } from "@/components/page";
import { PromptBox } from "@/components/prompt-box";
import { ChildLink, StepState } from "@/components/run/steps";
import { WaitCard } from "@/components/run/wait-card";
import { Activity, UserTurn } from "@/components/task-chat";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { labelOf, nodeById } from "@/lib/flow";
import { elapsed, useFormat } from "@/lib/format";
import { keys, useTrace } from "@/lib/queries";
import type { AgentEvent, AgentName, Step, WorkflowRun } from "@/lib/types";
import { cn } from "@/lib/utils";

const isBusy = (run: WorkflowRun) =>
    run.status === "queued" || run.status === "running" || run.status === "waiting";

function StepFacts({ step }: { step: Step }) {
    const t = useTranslations("web");
    const format = useFormat();
    const portLabel = usePortLabel();
    return (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <StepState step={step} />
            <span className="tabular-nums">
                {format.duration(step.durationMs ?? elapsed(step.startedAt, step.finishedAt))}
            </span>
            {step.costUsd !== undefined && (
                <span className="tabular-nums">{format.cost(step.costUsd)}</span>
            )}
            {step.port && <span>{t("runs.leftBy", { port: portLabel(step.port) })}</span>}
        </p>
    );
}

function Children({ step }: { step: Step }) {
    if (!step.children?.length) return null;
    return (
        <ul className="grid gap-2">
            {step.children.map((child) => (
                <li key={child.id}>
                    <ChildLink child={child} />
                </li>
            ))}
        </ul>
    );
}

function AgentStep({
    run,
    step,
    agent,
    events,
}: {
    run: WorkflowRun;
    step: Step;
    agent: AgentName;
    events: AgentEvent[];
}) {
    const t = useTranslations("web");
    const node = nodeById(run.definition, step.node);
    const running = step.status === "running";
    return (
        <div className="flex gap-3">
            <AgentAvatar agent={agent} />
            <div className="min-w-0 flex-1 space-y-3 pt-1">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="text-sm font-semibold text-foreground">
                        {agentLabel(agent)}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5">
                        {node ? labelOf(node) : step.node}
                    </span>
                </p>
                <Activity events={events} error={step.error} />
                {running && (
                    <p className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Spinner className="text-brand" />
                        <span className="animate-pulse motion-reduce:animate-none">
                            {t("task.chat.working")}
                        </span>
                    </p>
                )}
                {step.error && (
                    <Alert variant={step.status === "cancelled" ? "default" : "destructive"}>
                        <AlertCircleIcon />
                        <AlertTitle>
                            {t(step.status === "cancelled" ? "status.cancelled" : "task.error")}
                        </AlertTitle>
                        <AlertDescription>
                            <p className="whitespace-pre-wrap break-words font-mono text-xs">
                                {step.error}
                            </p>
                        </AlertDescription>
                    </Alert>
                )}
                {step.log.trim() ? (
                    <Markdown>{step.log}</Markdown>
                ) : (
                    !running &&
                    !step.error && (
                        <p className="text-sm text-muted-foreground">{t("task.noAnswer")}</p>
                    )
                )}
                <StepFacts step={step} />
                <Children step={step} />
            </div>
        </div>
    );
}

const isAnswered = (step: Step) =>
    (step.type === "gate.human" && (step.port === "approve" || step.port === "reject")) ||
    (step.type === "ask-user" && step.port === "answered");

// The answer that let the run go on, as the person's own turn; a gate logs "<answer>: <comment>".
function AnswerTurn({ run, step }: { run: WorkflowRun; step: Step }) {
    const t = useTranslations("web");
    const gate = step.type === "gate.human";
    const approved = step.port === "approve";
    return (
        <UserTurn
            text={gate ? step.log.replace(/^(approve|reject)(: )?/, "") : step.log}
            author={step.answeredBy ?? run.author}
            createdAt={step.finishedAt ?? step.startedAt}
            lead={
                gate && (
                    <p
                        className={cn(
                            "mb-1 flex items-center gap-1.5 text-sm font-medium",
                            approved ? "text-constructive" : "text-destructive",
                        )}
                    >
                        {approved ? <CheckIcon className="size-4" /> : <XIcon className="size-4" />}
                        {t(approved ? "runs.answer.approved" : "runs.answer.rejected")}
                    </p>
                )
            }
        />
    );
}

// Checks, conditions, gates and git steps read as one line between the agents' turns.
function NodeStep({ run, step }: { run: WorkflowRun; step: Step }) {
    const nodeTitle = useNodeTitle();
    const node = nodeById(run.definition, step.node);
    const answered = isAnswered(step);
    return (
        <div className="space-y-2 pl-11">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">
                    {node ? labelOf(node) : step.node}
                </span>
                {node && <span>{nodeTitle(node.type)}</span>}
                <StepFacts step={step} />
            </div>
            {answered && <AnswerTurn run={run} step={step} />}
            {!answered && step.log.trim() && (
                <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                    {step.log}
                </p>
            )}
            {!answered && step.error && (
                <p className="whitespace-pre-wrap break-words font-mono text-xs text-destructive">
                    {step.error}
                </p>
            )}
            <Children step={step} />
        </div>
    );
}

// A run whose last step failed goes on from that step, as the API allows.
export function ResumeCard({ run }: { run: WorkflowRun }) {
    const t = useTranslations("web");
    const client = useQueryClient();
    const resume = useMutation({
        mutationFn: () =>
            api<WorkflowRun>(`/api/workflow-runs/${run.id}/resume`, { method: "POST" }),
        onSuccess: (updated) => client.setQueryData(keys.run(run.id), updated),
    });
    const last = run.steps.at(-1);
    if (run.status !== "failed" || last?.status !== "failed") return null;
    const node = nodeById(run.definition, last.node);
    return (
        <Alert variant="warning">
            <StepForwardIcon />
            <AlertTitle>
                {t("runs.resume.title", { node: node ? labelOf(node) : last.node })}
            </AlertTitle>
            <AlertDescription className="space-y-3">
                <p>{t("runs.resume.hint")}</p>
                <Button size="sm" onClick={() => resume.mutate()} disabled={resume.isPending}>
                    {resume.isPending ? <Spinner /> : <StepForwardIcon />}
                    {t("runs.resume.action")}
                </Button>
                <FormError error={resume.error} />
            </AlertDescription>
        </Alert>
    );
}

// One run of the thread: its request, each agent's work and answer, and what waits for you.
function RunTurns({ run, last }: { run: WorkflowRun; last: boolean }) {
    const t = useTranslations("web");
    const trace = useTrace("run", run.id);
    const events = trace.data?.events ?? [];
    const wait = run.status === "waiting" ? run.state?.wait : null;
    // A loop visits a node again, so a visit's events are the node's within its time.
    const visit = (step: Step) =>
        events.filter(
            (event) =>
                event.node === step.node &&
                event.createdAt >= step.startedAt &&
                (!step.finishedAt || event.createdAt <= step.finishedAt),
        );
    return (
        <>
            <UserTurn
                text={run.input?.trim() || run.name}
                author={run.author}
                createdAt={run.createdAt}
            />
            {run.steps.map((step) =>
                step.type === "agent" && step.agent ? (
                    <AgentStep
                        key={`${step.node}-${step.startedAt}`}
                        run={run}
                        step={step}
                        agent={step.agent}
                        events={visit(step)}
                    />
                ) : (
                    <NodeStep key={`${step.node}-${step.startedAt}`} run={run} step={step} />
                ),
            )}
            {wait && <WaitCard run={run} wait={wait} />}
            {run.error && run.error !== run.steps.at(-1)?.error && (
                <Alert variant="destructive">
                    <AlertTitle>{t("task.error")}</AlertTitle>
                    <AlertDescription>
                        <p className="whitespace-pre-wrap break-words font-mono text-xs">
                            {run.error}
                        </p>
                    </AlertDescription>
                </Alert>
            )}
            {last && <ResumeCard run={run} />}
        </>
    );
}

// The thread as one conversation, its first run and every continuation in order.
export function RunChat({ runs }: { runs: WorkflowRun[] }) {
    const t = useTranslations("web");
    return (
        <div>
            <div className="mb-8 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                {t("task.chat.start")}
                <span className="h-px flex-1 bg-border" />
            </div>
            <div className="space-y-8">
                {runs.map((run, index) => (
                    <RunTurns key={run.id} run={run} last={index === runs.length - 1} />
                ))}
            </div>
        </div>
    );
}

// The next run of the thread: the workflow again, on the thread's branch, with this request.
export function RunComposer({ last }: { last: WorkflowRun }) {
    const t = useTranslations("web");
    const navigate = useNavigate();
    const client = useQueryClient();
    const [input, setInput] = useState("");
    const busy = isBusy(last);
    const send = useMutation({
        mutationFn: (text: string) =>
            api<WorkflowRun>(`/api/workflow-runs/${last.id}/continue`, {
                method: "POST",
                body: { input: text.trim() },
            }),
        onSuccess: (created) => {
            setInput("");
            void client.invalidateQueries({ queryKey: keys.runThread(last.thread ?? last.id) });
            navigate(`/tasks/${created.id}`);
        },
    });
    const context =
        "inline-flex h-7 items-center gap-1.5 rounded-full bg-muted/60 px-2.5 text-xs text-muted-foreground [&_svg]:size-3.5";
    return (
        <div className="shrink-0 px-4 pt-2 pb-4 md:px-6">
            <div className="space-y-2">
                <PromptBox
                    value={input}
                    onChange={setInput}
                    onSubmit={(text) => send.mutate(text)}
                    label={t("task.chat.reply")}
                    placeholder={busy ? t("runs.chat.busy") : t("runs.chat.replyHint")}
                    disabled={busy}
                    pending={send.isPending}
                    canSend={!!input.trim()}
                    toolbar={
                        <>
                            <span className={context}>
                                <WorkflowIcon />
                                <span className="max-w-48 truncate">{last.name}</span>
                            </span>
                            {last.branch && (
                                <span className={cn(context, "font-mono")}>
                                    <GitBranchIcon />
                                    <span className="max-w-48 truncate">{last.branch}</span>
                                </span>
                            )}
                        </>
                    }
                />
                <FormError error={send.error} />
            </div>
        </div>
    );
}
