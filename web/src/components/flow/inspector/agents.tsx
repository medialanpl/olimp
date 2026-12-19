import { PlugIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { agentLabel } from "@/components/agent-mark";
import { AgentSelect } from "@/components/agent-select";
import {
    Field,
    NONE,
    type NodeFieldsProps,
    NumberField,
    TextField,
    TextList,
    TimeoutField,
} from "@/components/flow/inspector/fields";
import { IntegrationLogo } from "@/components/integrations/integration-logo";
import { ModelChip } from "@/components/model-chip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { choiceLetter } from "@/lib/choice";
import { forkOf, labelOf, OPTION_DESCRIPTION_MAX, OPTIONS_MAX, promptReviewers } from "@/lib/flow";
import { presetOf } from "@/lib/integration-catalog";
import { useAgentDefaults, useIntegrations, useModels, useRepos, useSkills } from "@/lib/queries";
import type { AskOption, Definition, GraphNode, IntegrationView } from "@/lib/types";

// Who runs a step, the same for every node that starts an agent: the agent is the CLI that does
// the work, the model and its effort level are what that agent works with, picked with the
// composer's chip. With nothing picked the step follows the run, then the project.
function RunnerFields({
    node,
    repo,
    readOnly,
    field,
    set,
}: Pick<NodeFieldsProps<"agent" | "dispatch">, "node" | "repo" | "readOnly" | "field" | "set">) {
    const t = useTranslations("web");
    const repos = useRepos();
    const defaults = useAgentDefaults();
    const models = useModels();
    const project = repos.data?.find((r) => r.id === repo)?.agents;
    const fallback = project?.agent ?? defaults.data?.agent ?? "claude";
    const agent = node.agent ?? fallback;
    return (
        // One under the other: side by side a narrow inspector cuts the names.
        <div className="space-y-3 rounded-xl border p-3">
            <Field id={field("agent")} label={t("flow.field.agent")}>
                <AgentSelect
                    id={field("agent")}
                    value={node.agent ?? null}
                    fallback={{
                        agent: fallback,
                        label: t("flow.field.projectAgent", { agent: agentLabel(fallback) }),
                    }}
                    disabled={readOnly}
                    // A model belongs to its agent, so another agent starts from its defaults.
                    onChange={(next) =>
                        set({ agent: next ?? undefined, model: undefined, effort: undefined })
                    }
                />
            </Field>
            <Field id={field("model")} label={t("flow.field.model")}>
                {models.isSuccess &&
                !models.data.some((m) => m.agent === agent && m.value !== "") ? (
                    // A CLI that lists no models still takes one by name.
                    <Input
                        id={field("model")}
                        value={node.model ?? ""}
                        placeholder={t("flow.field.defaultModel")}
                        disabled={readOnly}
                        onChange={(e) => set({ model: e.target.value || undefined })}
                    />
                ) : (
                    <div id={field("model")}>
                        <ModelChip
                            value={{
                                agent,
                                model: node.model ?? null,
                                effort: node.effort ?? null,
                            }}
                            agents={[agent]}
                            disabled={readOnly}
                            onChange={(choice) =>
                                set({
                                    model: choice.model ?? undefined,
                                    effort: choice.effort ?? undefined,
                                })
                            }
                        />
                    </div>
                )}
            </Field>
            <p className="text-xs text-muted-foreground">{t("flow.field.runnerHint")}</p>
        </div>
    );
}

function PromptReviewers({
    definition,
    node,
    onAdd,
}: {
    definition: Definition;
    node: GraphNode;
    onAdd?: (node: string, logins: string[]) => void;
}) {
    const t = useTranslations("web");
    const logins = promptReviewers(definition, node);
    if (!logins.length) return null;
    const update = definition.nodes.find((n) => n.type === "github.pr-update");
    return (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
            <p>
                {t(update ? "flow.reviewersInPrompt" : "flow.reviewersInPromptNoUpdate", {
                    logins: logins.map((login) => `@${login}`).join(", "),
                })}
            </p>
            {update && onAdd ? (
                <Button size="sm" variant="outline" onClick={() => onAdd(update.id, logins)}>
                    {t("flow.addReviewers", { node: update.id })}
                </Button>
            ) : null}
        </div>
    );
}

function IntegrationChips({
    id,
    integrations,
    value,
    readOnly,
    onChange,
    onManage,
}: {
    id: string;
    integrations: IntegrationView[] | undefined;
    value: string[] | undefined;
    readOnly: boolean;
    onChange: (list: string[]) => void;
    onManage?: () => void;
}) {
    const t = useTranslations("web");
    if (!integrations || (!integrations.length && !onManage)) return null;
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
                <Label id={id}>{t("flow.field.integrations")}</Label>
                {onManage && (
                    <Button size="xs" variant="ghost" onClick={onManage}>
                        <PlugIcon />
                        {t("integrations.manage")}
                    </Button>
                )}
            </div>
            {integrations.length ? (
                <ToggleGroup
                    type="multiple"
                    variant="outline"
                    spacing={1.5}
                    aria-labelledby={id}
                    value={value ?? []}
                    disabled={readOnly}
                    onValueChange={onChange}
                    className="w-full flex-wrap"
                >
                    {integrations.map((integration) => {
                        const preset = presetOf(integration.name);
                        return (
                            <ToggleGroupItem
                                key={integration.name}
                                value={integration.name}
                                title={integration.name}
                                className="h-7 gap-1.5 pr-2.5 pl-1 text-xs font-normal text-muted-foreground data-[state=on]:border-primary/50 data-[state=on]:bg-primary/10 data-[state=on]:text-foreground"
                            >
                                <IntegrationLogo preset={preset} size="xs" />
                                <span className={preset ? undefined : "font-mono"}>
                                    {preset?.name ?? integration.name}
                                </span>
                            </ToggleGroupItem>
                        );
                    })}
                </ToggleGroup>
            ) : (
                <p className="text-xs text-muted-foreground">{t("integrations.noneInProject")}</p>
            )}
        </div>
    );
}

export function AgentFields(p: NodeFieldsProps<"agent">) {
    const { definition, node, repo, readOnly, field, set, onAddReviewers, onManageIntegrations } =
        p;
    const t = useTranslations("web");
    const skills = useSkills();
    const integrations = useIntegrations(repo || null);
    const agents = definition.nodes.filter((n) => n.type === "agent" && n.id !== node.id);
    const branch = Boolean(forkOf(definition, node.id));
    return (
        <>
            <Field
                id={field("prompt")}
                label={t("flow.field.prompt")}
                hint={t("flow.field.templateHint")}
            >
                <TextField {...p} name="prompt" value={node.prompt} rows={8} />
            </Field>
            <PromptReviewers
                definition={definition}
                node={node}
                onAdd={readOnly ? undefined : onAddReviewers}
            />
            <Field id={field("skill")} label={t("flow.field.skill")}>
                <SearchableSelect
                    id={field("skill")}
                    value={node.skill ?? NONE}
                    disabled={readOnly}
                    onValueChange={(v) => set({ skill: v === NONE ? undefined : v })}
                    searchPlaceholder={t("flow.field.searchSkills")}
                    options={[
                        { value: NONE, label: t("flow.field.noSkill") },
                        ...(node.skill && !(skills.data ?? []).some((s) => s.id === node.skill)
                            ? [{ value: node.skill, label: node.skill }]
                            : []),
                        ...(skills.data ?? []).map((s) => ({
                            value: s.id,
                            label: s.name,
                            keywords: `${s.id} ${s.description}`,
                        })),
                    ]}
                />
            </Field>
            <RunnerFields {...p} />
            <IntegrationChips
                id={field("integrations")}
                integrations={integrations.data}
                value={node.integrations}
                readOnly={readOnly}
                onChange={(list) => set({ integrations: list.length ? list : undefined })}
                onManage={readOnly ? undefined : onManageIntegrations}
            />
            {branch ? (
                <>
                    <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
                        <div className="space-y-0.5">
                            <Label htmlFor={field("review")}>{t("flow.field.review")}</Label>
                            <p className="text-xs text-muted-foreground">
                                {t("flow.field.reviewHint")}
                            </p>
                        </div>
                        <Switch
                            id={field("review")}
                            checked={Boolean(node.review)}
                            disabled={readOnly}
                            onCheckedChange={(v) => set({ review: v || undefined })}
                        />
                    </div>
                    <Field
                        id={field("budget")}
                        label={t("flow.field.budget")}
                        hint={t("flow.field.budgetHint")}
                    >
                        <NumberField
                            id={field("budget")}
                            value={node.budgetUsd}
                            min={0}
                            step={0.5}
                            disabled={readOnly}
                            onChange={(v) => set({ budgetUsd: v || undefined })}
                        />
                    </Field>
                </>
            ) : (
                <>
                    <Field
                        id={field("verdicts")}
                        label={t("flow.field.verdicts")}
                        hint={t("flow.field.verdictsHint")}
                    >
                        <TextList
                            id={field("verdicts")}
                            value={node.verdicts}
                            disabled={readOnly}
                            placeholder="approve, changes"
                            onChange={(v) => set({ verdicts: v })}
                        />
                    </Field>
                    <Field
                        id={field("session")}
                        label={t("flow.field.session")}
                        hint={t("flow.field.sessionHint")}
                    >
                        <Select
                            value={node.session?.continue ?? NONE}
                            disabled={readOnly}
                            onValueChange={(v) =>
                                set({ session: v === NONE ? undefined : { continue: v } })
                            }
                        >
                            <SelectTrigger id={field("session")} className="w-full">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NONE}>{t("flow.field.freshSession")}</SelectItem>
                                {agents.map((a) => (
                                    <SelectItem key={a.id} value={a.id}>
                                        {labelOf(a)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </Field>
                </>
            )}
            <details className="group rounded-xl border px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium">
                    {t("flow.field.tools")}
                </summary>
                <div className="mt-3 space-y-3">
                    <Field
                        id={field("tools")}
                        label={t("flow.field.allowedTools")}
                        hint={t("flow.field.allowedToolsHint")}
                    >
                        <TextList
                            id={field("tools")}
                            value={node.allowedTools}
                            disabled={readOnly}
                            placeholder="Read, Edit, Grep"
                            onChange={(v) => set({ allowedTools: v })}
                        />
                    </Field>
                    <Field
                        id={field("bash")}
                        label={t("flow.field.bashAllowlist")}
                        hint={t("flow.field.bashAllowlistHint")}
                    >
                        <TextList
                            id={field("bash")}
                            lines
                            value={node.bashAllowlist}
                            disabled={readOnly}
                            placeholder="pnpm test"
                            onChange={(v) => set({ bashAllowlist: v })}
                        />
                    </Field>
                </div>
            </details>
        </>
    );
}

type Draft = { label: string; description: string; recommended: boolean };

// As TITLE_MAX in src/limits.ts, which the API holds a label to.
const OPTION_LABEL_MAX = 200;

const draftOf = (options: AskOption[] | undefined): Draft[] =>
    (options ?? []).map((option) =>
        typeof option === "string"
            ? { label: option, description: "", recommended: false }
            : {
                  label: option.label,
                  description: option.description ?? "",
                  recommended: !!option.recommended,
              },
    );

// What the node keeps: a label alone stays a string, as options were before they had more.
function optionsOf(drafts: Draft[]): AskOption[] | undefined {
    const options = drafts
        .filter((draft) => draft.label.trim())
        .map(({ label, description, recommended }) =>
            description.trim() || recommended
                ? {
                      label: label.trim(),
                      ...(description.trim() && { description: description.trim() }),
                      ...(recommended && { recommended: true }),
                  }
                : label.trim(),
        );
    return options.length ? options : undefined;
}

// A question's options as the cards it shows: a label, one sentence on what it leads to, and the
// recommended one.
function OptionsField({
    id,
    value,
    disabled,
    onChange,
}: {
    id: string;
    value: AskOption[] | undefined;
    disabled?: boolean;
    onChange: (options: AskOption[] | undefined) => void;
}) {
    const t = useTranslations("web");
    const stored = JSON.stringify(value ?? []);
    const [drafts, setDrafts] = useState(() => draftOf(value));
    // biome-ignore lint/correctness/useExhaustiveDependencies: the stored list as text, not its identity
    useEffect(() => setDrafts(draftOf(value)), [stored]);
    const commit = (next: Draft[]) => {
        setDrafts(next);
        onChange(optionsOf(next));
    };
    const edit = (index: number, change: Partial<Draft>) =>
        setDrafts(drafts.map((draft, i) => (i === index ? { ...draft, ...change } : draft)));
    return (
        <div className="space-y-2">
            {drafts.map((draft, index) => {
                const letter = choiceLetter(index);
                return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: options are edited in place, by position
                    <div key={index} className="space-y-2 rounded-xl border p-2">
                        <div className="flex items-center gap-2">
                            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold">
                                {letter}
                            </span>
                            <Input
                                id={index === 0 ? id : undefined}
                                value={draft.label}
                                disabled={disabled}
                                maxLength={OPTION_LABEL_MAX}
                                aria-label={t("flow.field.optionLabel", { letter })}
                                onChange={(e) => edit(index, { label: e.target.value })}
                                onBlur={() => commit(drafts)}
                            />
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                disabled={disabled}
                                onClick={() => commit(drafts.filter((_, i) => i !== index))}
                            >
                                <XIcon />
                                <span className="sr-only">
                                    {t("flow.field.removeOption", { letter })}
                                </span>
                            </Button>
                        </div>
                        <Input
                            value={draft.description}
                            disabled={disabled}
                            maxLength={OPTION_DESCRIPTION_MAX}
                            placeholder={t("flow.field.optionDescription", { letter })}
                            aria-label={t("flow.field.optionDescription", { letter })}
                            onChange={(e) => edit(index, { description: e.target.value })}
                            onBlur={() => commit(drafts)}
                        />
                        <Label className="flex items-center gap-2 text-xs font-normal">
                            <Switch
                                checked={draft.recommended}
                                disabled={disabled}
                                onCheckedChange={(on) =>
                                    commit(
                                        drafts.map((d, i) => ({
                                            ...d,
                                            recommended:
                                                i === index ? on : on ? false : d.recommended,
                                        })),
                                    )
                                }
                            />
                            {t("flow.field.optionRecommended")}
                        </Label>
                    </div>
                );
            })}
            {drafts.length < OPTIONS_MAX && (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() =>
                        setDrafts([...drafts, { label: "", description: "", recommended: false }])
                    }
                >
                    <PlusIcon />
                    {t("flow.field.addOption")}
                </Button>
            )}
        </div>
    );
}

export function AskFields(p: NodeFieldsProps<"ask-user">) {
    const { node, readOnly, field, set } = p;
    const t = useTranslations("web");
    return (
        <>
            <Field
                id={field("question")}
                label={t("flow.field.question")}
                hint={t("flow.field.templateHint")}
            >
                <TextField {...p} name="question" value={node.question} rows={3} />
            </Field>
            <Field
                id={field("options")}
                label={t("flow.field.options")}
                hint={t("flow.field.optionsHint", { max: OPTIONS_MAX })}
            >
                <OptionsField
                    id={field("options")}
                    value={node.options}
                    disabled={readOnly}
                    onChange={(options) => set({ options })}
                />
            </Field>
            <TimeoutField {...p} />
        </>
    );
}

export function DispatchFields(p: NodeFieldsProps<"dispatch">) {
    const { node, readOnly, field, set } = p;
    const t = useTranslations("web");
    return (
        <>
            <Field
                id={field("prompt")}
                label={t("flow.field.prompt")}
                hint={t("flow.field.templateHint")}
            >
                <TextField {...p} name="prompt" value={node.prompt} rows={6} />
            </Field>
            <RunnerFields {...p} />
            <Field
                id={field("budget")}
                label={t("flow.field.budget")}
                hint={t("flow.field.budgetHint")}
            >
                <NumberField
                    id={field("budget")}
                    value={node.budgetUsd}
                    min={0}
                    step={0.5}
                    disabled={readOnly}
                    onChange={(v) => set({ budgetUsd: v || undefined })}
                />
            </Field>
        </>
    );
}
