// A choice an agent leaves to the person: a fenced block `olimp-choice` holding JSON with a
// question and two to six options, which the panel shows as cards to click. The format is
// described in docs/guide.md and in what OLIMP tells every agent step (src/agent-step.ts).

export interface ChoiceOption {
    label: string;
    description?: string;
    recommended?: boolean;
}

export interface Choice {
    question: string;
    options: ChoiceOption[];
}

export type ChoicePart = { kind: "text"; text: string } | { kind: "choice"; choice: Choice };

export const CHOICE_OPTIONS_MIN = 2;
export const CHOICE_OPTIONS_MAX = 6;
const LABEL_MAX = 200;
const DESCRIPTION_MAX = 300;
const QUESTION_MAX = 1000;

// A fenced block of three or more backticks or tildes, its info string starting `olimp-choice`,
// closed by the same fence; at the start of a line, indented by at most three spaces.
const BLOCK = /^ {0,3}(`{3,}|~{3,})[ \t]*olimp-choice[ \t]*\n([\s\S]*?)\n {0,3}\1[ \t]*$/gm;

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

// An option as a question's options and a choice block write it: a label alone, or an object.
export function choiceOption(value: unknown): ChoiceOption | null {
    const given = typeof value === "string" ? { label: value } : value;
    if (!isObject(given) || typeof given.label !== "string") return null;
    const label = given.label.trim();
    if (!label || label.length > LABEL_MAX) return null;
    const description =
        typeof given.description === "string"
            ? given.description.trim().slice(0, DESCRIPTION_MAX)
            : "";
    return {
        label,
        ...(description && { description }),
        ...(given.recommended === true && { recommended: true }),
    };
}

// The choice a block's JSON holds, or null when it is not one: then the block shows as code.
export function parseChoice(json: string): Choice | null {
    let value: unknown;
    try {
        value = JSON.parse(json);
    } catch {
        return null;
    }
    if (!isObject(value) || !Array.isArray(value.options)) return null;
    const question = typeof value.question === "string" ? value.question.trim() : "";
    if (question.length > QUESTION_MAX) return null;
    const options: ChoiceOption[] = [];
    for (const raw of value.options) {
        const option = choiceOption(raw);
        if (!option) return null;
        // A label is the answer: two the same could not be told apart.
        if (options.some((o) => o.label === option.label)) return null;
        options.push(option);
    }
    if (options.length < CHOICE_OPTIONS_MIN || options.length > CHOICE_OPTIONS_MAX) return null;
    // At most one is recommended: the first that says so.
    let recommended = false;
    for (const option of options) {
        if (option.recommended && recommended) delete option.recommended;
        recommended ||= !!option.recommended;
    }
    return { question, options };
}

// Markdown split into its text and the choices among it, in order; a block that holds no valid
// choice stays in the text.
export function splitChoices(markdown: string): ChoicePart[] {
    const parts: ChoicePart[] = [];
    let at = 0;
    for (const match of markdown.matchAll(BLOCK)) {
        const choice = parseChoice(match[2] ?? "");
        if (!choice) continue;
        const before = markdown.slice(at, match.index);
        if (before.trim()) parts.push({ kind: "text", text: before });
        parts.push({ kind: "choice", choice });
        at = (match.index ?? 0) + match[0].length;
    }
    const rest = markdown.slice(at);
    if (rest.trim() || !parts.length) parts.push({ kind: "text", text: rest });
    return parts;
}

// The letter a card shows: A, B, C…
export const choiceLetter = (index: number) => String.fromCharCode(65 + index);

// Which option of a choice an answer picked, -1 for none: the label as the panel sends it, or a
// letter alone ("B", "B)") as a person may type it.
export function pickedOption(choice: Choice, answer: string | null | undefined): number {
    const text = (answer ?? "").trim();
    if (!text) return -1;
    const exact = choice.options.findIndex((o) => o.label === text);
    if (exact >= 0) return exact;
    const lower = text.toLowerCase();
    const byLabel = choice.options.findIndex((o) => o.label.toLowerCase() === lower);
    if (byLabel >= 0) return byLabel;
    const letter = /^([A-F])[).:]?$/i.exec(text)?.[1]?.toUpperCase();
    const index = letter ? letter.charCodeAt(0) - 65 : -1;
    return index < choice.options.length ? index : -1;
}
