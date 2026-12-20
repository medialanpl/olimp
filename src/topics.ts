// The topic words of a text, read with local rules and no model call, in English and Polish: a
// goal's turn uses them to tell whether the person's message may belong to another goal.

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
