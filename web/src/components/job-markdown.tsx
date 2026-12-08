import { CheckIcon, StarIcon } from "lucide-react";
import { type ComponentProps, type MouseEvent, useMemo } from "react";
import type { Components } from "streamdown";
import { useTranslations } from "use-intl";
import { useOpenPreview } from "@/components/job-files";
import { Markdown } from "@/components/markdown";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { type Choice, type ChoiceOption, choiceLetter, splitChoices } from "@/lib/choice";
import { folderPathOf, withFolderFiles } from "@/lib/folder-links";
import { cn } from "@/lib/utils";

// A click that opens the preview; one with a modifier key opens the file in a tab as a link does.
const plainClick = (event: MouseEvent) =>
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// Images and links of a job's Markdown: a file of the job's folder opens in its preview, an image
// shows as a thumbnail of its top.
function useFolderComponents(base: string): Components {
    const open = useOpenPreview();
    return useMemo(() => {
        const preview = (href: string, event: MouseEvent) => {
            const path = folderPathOf(base, href);
            if (!path || !open || !plainClick(event)) return;
            event.preventDefault();
            open({ path });
        };
        function Shot({ src, alt }: ComponentProps<"img">) {
            if (typeof src !== "string" || !src) return null;
            return (
                <a
                    href={src}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(event) => preview(src, event)}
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
        function FileLink({ href, children, title }: ComponentProps<"a">) {
            const inFolder = typeof href === "string" && folderPathOf(base, href) !== null;
            return (
                <a
                    href={href}
                    title={title}
                    target="_blank"
                    rel="noreferrer noopener"
                    onClick={inFolder ? (event) => preview(href, event) : undefined}
                    className="wrap-anywhere text-info underline underline-offset-2"
                >
                    {children}
                </a>
            );
        }
        return { img: Shot, a: FileLink };
    }, [base, open]);
}

// A choice as cards: a letter, the label, one sentence on what it leads to, the recommended one
// marked. `picked` is the option already chosen (-1 for none); a card sends its label once
// `onChoose` is given and nothing was picked yet.
export function ChoiceCards({
    choice,
    picked,
    onChoose,
    pending,
    hint,
}: {
    choice: Choice;
    picked: number;
    onChoose?: (label: string) => void;
    pending?: string | null;
    hint?: string;
}) {
    const t = useTranslations("web");
    const open = !!onChoose && picked < 0 && !pending;
    return (
        <div className="space-y-2">
            {choice.question && <p className="text-sm font-medium">{choice.question}</p>}
            <ul className="grid gap-2 sm:grid-cols-2">
                {choice.options.map((option: ChoiceOption, index) => {
                    const chosen = index === picked || option.label === pending;
                    return (
                        <li key={option.label}>
                            <button
                                type="button"
                                disabled={!open}
                                aria-pressed={chosen}
                                onClick={() => onChoose?.(option.label)}
                                className={cn(
                                    "flex h-full w-full items-start gap-3 rounded-xl border bg-background p-3 text-left transition-colors",
                                    open && "hover:border-ring hover:bg-muted/40",
                                    chosen && "border-primary ring-1 ring-primary",
                                    !open && !chosen && "opacity-70",
                                )}
                            >
                                <span
                                    className={cn(
                                        "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                                        chosen &&
                                            "border-primary bg-primary text-primary-foreground",
                                    )}
                                >
                                    {option.label === pending ? (
                                        <Spinner className="size-3.5" />
                                    ) : chosen ? (
                                        <CheckIcon className="size-3.5" />
                                    ) : (
                                        choiceLetter(index)
                                    )}
                                </span>
                                <span className="min-w-0 flex-1 space-y-1">
                                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                        <span className="text-sm font-medium wrap-anywhere">
                                            {option.label}
                                        </span>
                                        {option.recommended && (
                                            <Badge variant="secondary">
                                                <StarIcon />
                                                {t("choice.recommended")}
                                            </Badge>
                                        )}
                                        {index === picked && (
                                            <Badge variant="constructive">
                                                {t("choice.picked")}
                                            </Badge>
                                        )}
                                    </span>
                                    {option.description && (
                                        <span className="block text-xs text-muted-foreground wrap-anywhere">
                                            {option.description}
                                        </span>
                                    )}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {open && hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
    );
}

export interface ChoiceHandling {
    // The option an earlier answer picked, -1 for none.
    picked: (choice: Choice) => number;
    // Sends a label; absent where nothing can be sent any more.
    onChoose?: (label: string) => void;
    // The label being sent.
    pending?: string | null;
    hint?: string;
}

// An agent's answer, a question or a gate's message: Markdown whose images and links to files of
// the job's folder show from it, and whose `olimp-choice` blocks are cards. `base` is the job's
// address; `version` changes when the text does, so an image written again is read again.
export function JobMarkdown({
    children,
    base,
    version,
    choices,
    className,
}: {
    children: string;
    base: string;
    version: string;
    choices?: ChoiceHandling;
    className?: string;
}) {
    const components = useFolderComponents(base);
    const parts = useMemo(() => splitChoices(children), [children]);
    return (
        <div className={cn("space-y-3", className)}>
            {parts.map((part, index) =>
                part.kind === "text" ? (
                    // biome-ignore lint/suspicious/noArrayIndexKey: parts of a fixed text, in order
                    <Markdown key={index} components={components}>
                        {withFolderFiles(part.text, base, version)}
                    </Markdown>
                ) : (
                    <ChoiceCards
                        // biome-ignore lint/suspicious/noArrayIndexKey: parts of a fixed text, in order
                        key={index}
                        choice={part.choice}
                        picked={choices?.picked(part.choice) ?? -1}
                        onChoose={choices?.onChoose}
                        pending={choices?.pending}
                        hint={choices?.hint}
                    />
                ),
            )}
        </div>
    );
}
