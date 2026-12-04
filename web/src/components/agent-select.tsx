import { useTranslations } from "use-intl";
import { AGENT_NAMES, AgentMark, agentLabel } from "@/components/agent-mark";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { useAgents, useModels } from "@/lib/queries";
import type { AgentName } from "@/lib/types";

const AUTO = "auto";

// An agent is the CLI that does the work (Claude, Codex, ...), picked by its mark and name.
// `fallback` is who runs when none is picked, shown as the first option.
export function AgentSelect({
    id,
    value,
    fallback,
    disabled,
    onChange,
}: {
    id?: string;
    value: AgentName | null;
    fallback: { agent: AgentName; label: string };
    disabled?: boolean;
    onChange: (agent: AgentName | null) => void;
}) {
    return (
        <Select
            value={value ?? AUTO}
            disabled={disabled}
            onValueChange={(agent) => onChange(agent === AUTO ? null : (agent as AgentName))}
        >
            <SelectTrigger id={id} className="w-full">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value={AUTO}>
                    <AgentMark agent={fallback.agent} />
                    {fallback.label}
                </SelectItem>
                {AGENT_NAMES.map((agent) => (
                    <SelectItem key={agent} value={agent}>
                        <AgentMark agent={agent} />
                        {agentLabel(agent)}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

// A model is what one agent works with, so the list is that agent's own, as its CLI gives it.
// The saved model is kept even when the CLI no longer lists it.
export function ModelSelect({
    id,
    agent,
    value,
    disabled,
    onChange,
    autoLabel,
}: {
    id?: string;
    agent: AgentName;
    value: string | null;
    disabled?: boolean;
    onChange: (model: string | null) => void;
    autoLabel?: string;
}) {
    const t = useTranslations("web");
    const models = useModels();
    const agents = useAgents();
    const installed = agents.data?.some((a) => a.agent === agent && a.bin) ?? false;
    const listed = models.data?.filter((m) => m.agent === agent) ?? [];
    const options =
        value && !listed.some((m) => m.value === value)
            ? [...listed, { agent, value, label: value, description: "" }]
            : listed;
    return (
        <Select
            value={value ?? AUTO}
            disabled={disabled}
            onValueChange={(model) => onChange(model === AUTO ? null : model)}
        >
            <SelectTrigger id={id} aria-label={t("settings.modelOf", { agent })} className="w-full">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                <SelectItem value={AUTO}>{autoLabel ?? t("settings.autoModel")}</SelectItem>
                {installed && models.isSuccess && !listed.length && (
                    <SelectItem value="none" disabled>
                        {t("settings.modelsUnavailable")}
                    </SelectItem>
                )}
                {options.map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                        {m.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
