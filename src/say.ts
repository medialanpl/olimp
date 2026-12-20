// "Say something": where each request of a message written in a workspace's own chat goes, read
// from the message and the workspace's open goals with local rules, no model call (as Cezar's
// workspace chat decides, WORKSPACE-CHAT.md and AI-SORTING.md there). A request lands in an open
// goal only on a clear match: the message says the goal's whole title, or every topic word of
// it with at most one more. Sharing a word or two is no match: task-sized work becomes a quick
// task and anything bigger a new goal, and only a bigger request that shares a title's topic
// word with a goal asks the person. Questions, rules, chatter and what concerns a goal as a
// whole (closing, pausing, finishing it, moving its tasks) stay with the workspace's agent, which
// answers and acts with its own tools. The rules read English and Polish.

// A goal as the router reads it: only open goals take new work. `tasks`: titles of its tasks.
export interface SayGoal {
    id: string;
    title: string;
    purpose: string;
    tasks?: readonly string[];
}

export type SayPlan =
    // The workspace's agent answers it in its own chat; `goal`: the goal it seems to be about.
    | { kind: "talk"; goal: string | null }
    // A task starts in an open goal it clearly means.
    | { kind: "add"; goal: string; title: string; body: string }
    // A note for work a goal already does: into that goal's chat, for its agent.
    | { kind: "pass"; goal: string }
    // One task-sized piece of work no goal owns: a task under no goal.
    | { kind: "task"; title: string; body: string }
    // Bigger than one task: a new goal named after it, whose agent plans the steps.
    | { kind: "goal"; title: string }
    // Bigger than one task and sharing a topic word with `goal`'s title: the person picks.
    | { kind: "ask"; title: string; body: string; goal: string };

export interface SayPart {
    text: string;
    plan: SayPlan;
}

// A message splits into at most this many requests; more is read as one.
export const SAY_PARTS_MAX = 6;
// A quick task is said in at most this many words.
const SMALL_WORDS = 9;
const TITLE_MAX = 100;

const words = (text: string) => text.split(" ");

// Words that tell nothing of a topic: filler and activity words, in English and Polish.
const STOP = new Set(
    words(
        "about address addressed addressing after again also always another answer answers " +
            "approval approve approved assess assessing auto autofix before better branch build " +
            "change changes check checking checks clean cleanup comment comments commit commits " +
            "conflict conflicts continue could daily does done each every faster finding findings " +
            "fixed fixes fixing follow followup from gets goal goals have here hour into just keep " +
            "last less like make making merge merged merging more most much need needs only other " +
            "over ping please polish post really rebase rerun resolve retry review reviewed reviewing " +
            "reviews self separately should some start still take takes task tasks test tested " +
            "testing tests than that their them then there they thing things this today under " +
            "unrelated update updated updating verify very want week what when where which while will " +
            "with within without work would your give pass send hand " +
            "będzie bardzo były było cała cały całe celu cele celem chcę chcemy codziennie czemu daj " +
            "dalej dlaczego dodaj dzięki dzisiaj gdzie gotowe jaka jaki jakie jakiś jeszcze jeśli " +
            "jeżeli jest jutro każdy każdego każdej kiedy która które którego której który lepiej " +
            "mamy może można możesz musimy napraw należy nowa nowe nowy oraz pracy praca pracę popraw " +
            "potem proszę prosze przegląd przez przy również sprawdź szybko szybciej także teraz tego " +
            "temu testy testów trochę trzeba tutaj tylko tych usuń więc wszystko wszystkie zadanie " +
            "zadania zadaniu zadaniem zmiany zmian zmianę zmień zobacz zrób zróbmy zrobić zrobione " +
            "żeby przekaż wrzuć spróbuj",
    ),
);

// Endings cut before words are compared, so "pages" meets "page" and "strony" meets "stronie".
const SUFFIXES = words(
    "ing ami ach owi ego emu ych ymi ich imi ed es om ów ie ia iu ej s y a e u ę ą i o",
);

const stem = (word: string): string => {
    for (const suffix of SUFFIXES)
        if (word.endsWith(suffix) && word.length - suffix.length >= 4)
            return word.slice(0, -suffix.length);
    return word;
};

const WORD = /[\p{L}\p{N}]+/gu;

// Pull request numbers and commit hashes say nothing of a topic.
const noise = (text: string) =>
    text
        .replace(/\b(?=[0-9a-f]{7,40}\b)(?=[^\s]*\d)(?=[^\s]*[a-f])[0-9a-f]{7,40}\b/gi, " ")
        .replace(/\/pull\/\d+|\bpr\s*#?\s*\d+\b|#\d+\b/gi, " ");

// Lowercase topic words of four letters or more, their endings cut; filler and activity words
// are left out.
export function topicWords(text: string): Set<string> {
    const words = new Set<string>();
    for (const raw of noise(text).normalize("NFKC").toLowerCase().match(WORD) ?? []) {
        if (/^\d+$/.test(raw) || raw.length < 4 || STOP.has(raw)) continue;
        const word = stem(raw);
        if (!STOP.has(word)) words.add(word);
    }
    return words;
}

const normalize = (text: string) =>
    text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();

// The text says the goal's whole title (two words or more), or is it.
export function namesGoal(text: string, title: string): boolean {
    const said = normalize(text);
    const name = normalize(title);
    if (!name) return false;
    return said === name || (name.includes(" ") && ` ${said} `.includes(` ${name} `));
}

// The goal is clearly what the text means: it names the goal, or says every topic word of a
// title of two or more, with at most one word of its own.
export function clearGoalMatch(text: string, title: string): boolean {
    if (namesGoal(text, title)) return true;
    const titleWords = topicWords(title);
    if (titleWords.size < 2) return false;
    const said = topicWords(text);
    if (![...titleWords].every((word) => said.has(word))) return false;
    return [...said].filter((word) => !titleWords.has(word)).length <= 1;
}

// The goal the text clearly means, the longest title first.
export function clearGoal<T extends { title: string }>(
    text: string,
    goals: readonly T[],
): T | undefined {
    return [...goals]
        .sort((a, b) => b.title.length - a.title.length)
        .find((goal) => clearGoalMatch(text, goal.title));
}

// Two points per topic word of the title, one per word of the purpose or a task's title.
function goalScore(goal: SayGoal, text: string): number {
    const title = topicWords(goal.title);
    const rest = topicWords(`${goal.purpose} ${(goal.tasks ?? []).join(" ")}`);
    let score = 0;
    for (const word of topicWords(text)) {
        if (title.has(word)) score += 2;
        else if (rest.has(word)) score += 1;
    }
    return score;
}

// `\b` knows no Polish letters: a word ends where no letter or digit follows.
const END = "(?=$|[^\\p{L}\\p{N}])";
const lead = (words: string) => new RegExp(`^(?:${words})${END}`, "iu");
const anywhere = (words: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words})${END}`, "iu");

const CHATTER = new RegExp(
    "^(?:hi|hey|hello|thanks|thank you|ok|okay|sounds good|got it|cool|nice|great|yes|no|sure|" +
        "cześć|hej|dzięki|dziękuję|okej|super|spoko|jasne|tak|nie|dobrze|zgoda|świetnie|" +
        "fajnie)[.!]*$",
    "iu",
);
// A reply to what the agent said: it reads the context.
const REPLY = lead("yes|no|yeah|nope|sure|ok|okay|tak|nie|jasne|dobrze|okej|zgoda");
const QUESTION = lead(
    "where|find|show me|which|what|look for|how|status of|any news on|who|why|did|does|do|is|" +
        "are|can|could|would|tell me|when|gdzie|znajdź|pokaż|który|która|które|jaki|jaka|" +
        "jakie|co|jak|ile|kto|dlaczego|czemu|czy|kiedy|status|stan|powiedz|opowiedz",
);
// Asking the agent to look, explain or judge: it answers.
const INSPECT = lead(
    "check|look at|look into|see|explain|summari[sz]e|review|sprawdź|zobacz|wyjaśnij|" +
        "podsumuj|przejrzyj|oceń|przeanalizuj",
);
const RULE = lead(
    "always|never|don['’]?t|do not|when|whenever|from now on|zawsze|nigdy|nie|gdy|kiedy|" +
        "jeśli|jeżeli|ilekroć|od teraz|odtąd",
);
const CONNECT_REPO = new RegExp(
    `(?:add|connect|watch|include|dodaj|podłącz|obserwuj)${END}.*(?:repo|repository|project|` +
        `repozytorium|projekt)`,
    "iu",
);
const ROUTINE = anywhere(
    "every|each|nightly|daily|weekly|hourly|weekdays?|codziennie|co noc|co tydzień|" +
        "co godzinę|co rano|co dzień|każdego|każdej|każdy|cotygodniowo|regularnie",
);
const CLOSE = anywhere(
    "drop|cancel|abandon|forget about|no longer|not needed|postponed?|shelve|kill|porzuć|" +
        "porzucamy|anuluj|odpuść|odpuszczamy|zrezygnuj|rezygnujemy|niepotrzebn\\p{L}*|" +
        "przełożon\\p{L}*|odłóż|odkładamy|zamknij|skasuj|wyrzuć",
);
const PAUSE = anywhere(
    "pause|hold off|on hold|wstrzymaj|wstrzymujemy|zawieś|zawieszamy|pauza|wstrzyman\\p{L}*",
);
const DONE = anywhere(
    "shipped|is done|are done|we['’]?re done|we are done|done with|finished|completed|" +
        "wrapped up|gotowe|zrobione|skończone|skończyliśmy|zakończone|wdrożone|wypuszczone|" +
        "wydane|mamy to|domknięte",
);
const MOVE = lead("move|reassign|shift|przenieś|przesuń|przypisz");
// Verbs that steer a goal as a whole: closing, finishing, stopping, archiving, resuming or
// reopening it is the agent's, with its tools, never a task. Deleting and removing are work as
// often as not, so they steer a goal only when nothing but the goal's name is beside them.
const STEER_FORMS =
    "clos(?:e|es|ed|ing)|finish(?:es|ed|ing)?|stop(?:s|ped|ping)?|archiv(?:e|es|ed|ing)|" +
    "resum(?:e|es|ed|ing)|reopen(?:s|ed|ing)?|" +
    "zamknij(?:my|cie)?|zamkn\\p{L}*|zamyk\\p{L}*|zakończ\\p{L}*|kończ\\p{L}*|" +
    "zatrzymaj(?:my|cie)?|zatrzym\\p{L}*|wstrzym\\p{L}*|wznów(?:my|cie)?|wznow\\p{L}*|" +
    "wznaw\\p{L}*|zarchiwizuj\\p{L}*|zarchiwizow\\p{L}*|archiwizuj\\p{L}*|przywróć\\p{L}*";
// At the start of a request only: in a sentence ("make the modal close on Escape") they are work.
const STEER = lead(STEER_FORMS);
const STEER_WORD = new RegExp(
    `^(?:${STEER_FORMS}|delet(?:e|es|ed|ing)|remov(?:e|es|ed|ing)|usuń(?:my|cie)?|usun\\p{L}*|` +
        "skasuj\\p{L}*|open(?:s|ed|ing)?|otwórz|otwórzmy)$",
    "iu",
);
// What may stand beside a goal's name and a steering verb without being work of its own.
const STEER_FILLER = new Set(
    words(
        "the a an this that it its goal please now again whole entire let lets s we " +
            "cel celu celem ten tę ta to proszę ponownie teraz cały całą",
    ),
);

// `text` names every topic word of the goal `title` and its other words are only verbs that
// steer a goal ("Close the checkout redesign", "Zakończ przebudowę koszyka"): it is about the
// goal, not work in it.
export function steersGoal(text: string, title: string): boolean {
    const titleWords = topicWords(title);
    const said = topicWords(text);
    if (titleWords.size === 0 || [...titleWords].some((w) => !said.has(w))) return false;
    const named = new Set(normalize(title).split(" ").map(stem));
    const rest = normalize(text)
        .split(" ")
        .filter((w) => w && !named.has(stem(w)) && !STEER_FILLER.has(w));
    return rest.length > 0 && rest.every((w) => STEER_WORD.test(w));
}
// "For search, try…": a note for a goal named at the start, or "also" or "try" for a clear one.
const ADDRESS = lead("for|on|about|regarding|dla|w sprawie|co do|odnośnie|przy|w");
const FOLLOW = anywhere("also|try|instead|też|także|również|spróbuj|zamiast");
const SMALL_TASK = lead(
    "fix|bump|rename|update|upgrade|remove|delete|add|revert|backport|rebase|napraw|popraw|" +
        "podbij|zmień|zaktualizuj|usuń|skasuj|dodaj|cofnij|przemianuj|podnieś",
);
// A pasted test failure or stack trace: only the shape of one makes it, never a word in a
// sentence ("Exception messages should name the file" is work, not a log).
const LOG =
    /^\s*(?:FAIL|FAILED|Traceback)\b|\b\w*(?:Error|Exception):\s|\bpanicked at\b|[✕✗×]\s|^\s+at\s.+:\d+/m;

// The test or error a pasted log names.
export function failureName(text: string): string {
    const named =
        /›\s*([^\n›]+)/.exec(text)?.[1] ??
        /\b(?:FAIL|FAILED)\s+([^\n]+)/.exec(text)?.[1] ??
        /\b(?:\w*Error|\w*Exception):\s*([^\n]+)/.exec(text)?.[1];
    const name = named?.trim() || "the failure";
    return name.length > 120 ? `${name.slice(0, 119).trimEnd()}…` : name;
}

const HANDOFF =
    /[.,]?\s*(?:give|hand|pass|send|put|add|daj|przekaż|wrzuć|dodaj)\s+(?:it|this|that|to)\s+(?:to|do)\b.*$/iu;
const POLITE = new RegExp(
    "^(?:please|we should|we need to|i want to|i'd like to|can you|could you|let['’]?s|" +
        "proszę|musimy|trzeba|możesz|czy możesz|zróbmy|" +
        "(?:chcę|chcemy|chciałbym|chciałabym)(?:,?\\s+(?:żeby|aby))?)\\s+",
    "iu",
);

// A title from what the person said: its first line without the handoff and the politeness.
export function sayTitle(raw: string): string {
    // The title keeps at most TITLE_MAX characters of the line: the rest never reaches the regexes,
    // whose backtracking on a 20,000-character line would block the API for a while.
    const cleaned = (raw.trim().split(/\r?\n/, 1)[0] ?? "")
        .slice(0, TITLE_MAX * 4)
        .replace(HANDOFF, "")
        .replace(POLITE, "")
        .trim()
        .replace(/[.!?]+$/, "");
    if (!cleaned) return "New work";
    const capped = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    return capped.length > TITLE_MAX ? `${capped.slice(0, TITLE_MAX - 1).trimEnd()}…` : capped;
}

// A goal's name is short, as Cezar's (tidyTitle there): its first sentence, cut at a word.
export const GOAL_TITLE_SHORT = 70;

// A goal's title from what the person said: `shortTitle` of the first line without the handoff
// and the politeness. The whole request stays in the goal's purpose and its chat.
export function goalTitle(raw: string): string {
    return shortTitle(sayTitle(raw));
}

// A line's first sentence (a stop after a word of three letters or more and a capital; "e.g. EUR"
// and "np. Allegro" go on) without its closing stop, at most GOAL_TITLE_SHORT characters and never
// cut inside a word; a line of stops alone stays as it is.
export function shortTitle(line: string): string {
    const sentence = (line.split(/(?<=[\p{L}\d]{3}[.!?])\s+(?=\p{Lu})/u)[0] ?? line)
        .replace(/[.!?…]+$/u, "")
        .trimEnd();
    if (!sentence.trim()) return line;
    if (sentence.length <= GOAL_TITLE_SHORT) return sentence;
    const cut = sentence.slice(0, GOAL_TITLE_SHORT);
    const word = cut.lastIndexOf(" ");
    const kept = word > GOAL_TITLE_SHORT / 2 ? cut.slice(0, word) : cut.slice(0, -1);
    return `${kept.replace(/[\s,;:(-]+$/u, "")}…`;
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

// A message's requests: sentences (a capital after the stop, so "e.g. the" stays), "; ", "…, and
// fix…" and "…, and the…" can each make one, while "Give it to checkout." and fragments stay with
// the sentence before; text of several lines (pasted chats, lists, logs) stays one request.
export function saySegments(raw: string): string[] {
    const text = raw.trim();
    if (!text || LOG.test(text) || /\r?\n/.test(text)) return [text];
    const verbs =
        "bump|fix|add|update|write|release|make|move|drop|close|napraw|popraw|podbij|dodaj|" +
        "zaktualizuj|usuń|napisz|przygotuj|zmień|zrób|wydaj|przenieś|zamknij";
    // "and the" splits only after a comma: "the header and the footer" is one request.
    const split = new RegExp(
        `(?<=[.!?])\\s+(?=\\p{Lu})|;\\s+|,\\s+and\\s+(?=the${END})|` +
            `,?\\s+(?:and|i|oraz|a także)\\s+(?=(?:also\\s+|też\\s+)?(?:${verbs})${END})`,
        "u",
    );
    const out: string[] = [];
    for (const piece of text.split(split)) {
        const part = piece.trim();
        if (!part) continue;
        const tail =
            /^(?:give|hand|send|pass|put|add|daj|przekaż|wrzuć|dodaj)\s+(?:it|this|that|to)\s/iu.test(
                part,
            ) ||
            wordCount(part) < 3 ||
            topicWords(part).size === 0;
        if (out.length > 0 && tail) out[out.length - 1] += ` ${part}`;
        else out.push(part);
    }
    return out.length > 1
        ? out.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        : [text];
}

// One plan per request of the message. One message never starts several goals: a description of
// one piece of work in several sentences stays whole.
export function planSay(goals: readonly SayGoal[], raw: string): SayPart[] {
    const text = raw.trim();
    const parts = saySegments(text);
    const whole = [{ text, plan: planOne(goals, text) }];
    if (parts.length < 2 || parts.length > SAY_PARTS_MAX) return whole;
    const planned = parts.map((part) => ({ text: part, plan: planOne(goals, part) }));
    const bigger = planned.filter((p) => p.plan.kind === "goal" || p.plan.kind === "ask").length;
    return bigger > 1 ? whole : planned;
}

// Where one request goes.
export function planOne(goals: readonly SayGoal[], raw: string): SayPlan {
    const text = raw.trim();
    const ranked = goals
        .map((goal) => ({ goal, score: goalScore(goal, text) }))
        .filter((entry) => entry.score >= 1)
        .sort((a, b) => b.score - a.score);
    const near = ranked[0]?.goal.id ?? null;
    const talk = (goal: string | null = near): SayPlan => ({ kind: "talk", goal });
    if (!text || CHATTER.test(text) || REPLY.test(text)) return talk(null);
    if (LOG.test(text)) {
        // A pasted failure: a goal that works on what it names takes it, else a quick task.
        const failure = failureName(text);
        const file = /\S+\.(?:spec|test)\.\w+/.exec(text)?.[0] ?? "";
        const owner = goals
            .map((goal) => ({ goal, score: goalScore(goal, `${failure} ${file}`) }))
            .filter((entry) => entry.score >= 2)
            .sort((a, b) => b.score - a.score)[0]?.goal;
        const title = sayTitle(`Investigate: ${failure}`);
        const body = `Investigate this failure and fix it:\n\n${text}`;
        return owner ? { kind: "add", goal: owner.id, title, body } : { kind: "task", title, body };
    }
    // Too little to be work of its own, a goal's bare name included: a reply, a correction, a
    // word for the agent.
    const clear = clearGoal(text, goals);
    if (
        topicWords(text).size === 0 ||
        wordCount(text) < 3 ||
        (clear && normalize(text) === normalize(clear.title))
    )
        return talk(clear?.id ?? near);
    // Steering a goal by its name alone is never work in it.
    const steered = goals
        .filter((goal) => steersGoal(text, goal.title))
        .sort((a, b) => topicWords(b.title).size - topicWords(a.title).size)[0];
    if (steered) return talk(steered.id);
    if (
        QUESTION.test(text) ||
        /\?\s*$/.test(text) ||
        INSPECT.test(text) ||
        RULE.test(text) ||
        CONNECT_REPO.test(text) ||
        ROUTINE.test(text) ||
        MOVE.test(text)
    )
        return talk();
    // A topic word of a goal's title: enough for the agent to close, pause, finish or resume it.
    const hit = ranked.find((entry) => entry.score >= 2)?.goal;
    if (
        hit &&
        (CLOSE.test(text) ||
            PAUSE.test(text) ||
            DONE.test(text) ||
            STEER.test(text.replace(POLITE, "")))
    )
        return talk(hit.id);
    const addressed = ADDRESS.test(text) ? hit : clear;
    if (addressed && (ADDRESS.test(text) || FOLLOW.test(text)))
        return { kind: "pass", goal: addressed.id };
    const title = sayTitle(text);
    if (clear) return { kind: "add", goal: clear.id, title, body: text };
    if (SMALL_TASK.test(text) && wordCount(text) <= SMALL_WORDS)
        return { kind: "task", title, body: text };
    return hit
        ? { kind: "ask", title, body: text, goal: hit.id }
        : { kind: "goal", title: goalTitle(text) };
}
