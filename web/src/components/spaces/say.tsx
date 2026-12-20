import { ArrowRightIcon, MessageSquarePlusIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router";
import { useTranslations } from "use-intl";
import { FormError, Loading } from "@/components/page";
import { PromptBox } from "@/components/prompt-box";
import { QuestionCard } from "@/components/spaces/cards";
import { RouteLines } from "@/components/spaces/routes";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { lastRepo } from "@/lib/nav";
import { useRepos } from "@/lib/queries";
import { triggered } from "@/lib/shortcuts";
import {
    lastSpace,
    type Said,
    useChatActions,
    useSayNew,
    useSpaceChat,
    useSpaces,
} from "@/lib/space-queries";
import { byCreation, spaceIdOf, spacePath } from "@/lib/spaces";
import { MANAGER_MESSAGE_MAX } from "../../../../src/limits.ts";

// "Say something", as Cezar's Do something: one box on every page of the workspaces view that
// sends a message to a workspace's own chat, where OLIMP routes each request at once into a
// goal, a quick task or a new goal, and the answer shows what became of it, with Move.

let state: { open: boolean; space: string | null } = { open: false, space: null };
const listeners = new Set<() => void>();
const emit = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

// Opens the box, for the workspace `space` when given.
export const openSay = (space: string | null = null) => emit({ open: true, space });
const closeSay = () => emit({ ...state, open: false });

// The shortcut (S by default) opens it anywhere in the panel, for the workspace on screen.
export function useSayShortcut() {
    const { pathname } = useLocation();
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (!triggered(e, "say")) return;
            e.preventDefault();
            openSay(spaceIdOf(pathname));
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [pathname]);
}

// OLIMP's question of where an unclear request goes, answered right in the box.
function AskedHere({ space, said }: { space: string; said: Said }) {
    const chat = useSpaceChat(space);
    const asked = new Set((said.routes ?? []).map((r) => r.question).filter(Boolean));
    if (!asked.size) return null;
    const questions = chat.data?.pages[0]?.questions.filter((q) => asked.has(q.id)) ?? [];
    if (chat.isPending)
        return (
            <Loading>
                <Skeleton className="h-28 w-full rounded-xl" />
            </Loading>
        );
    return (
        <div className="space-y-2">
            {questions.map((question) => (
                <QuestionCard key={question.id} question={question} anchor={false} />
            ))}
        </div>
    );
}

function Answer({
    space,
    name,
    said,
    created,
    onAgain,
}: {
    space: string;
    name: string;
    said: Said;
    created: boolean;
    onAgain: () => void;
}) {
    const t = useTranslations("web");
    const routes = said.routes ?? [];
    const left = said.status === "queued" && !said.held;
    return (
        <>
            <DialogBody className="space-y-4">
                <div className="rounded-xl bg-muted px-4 py-3 text-sm whitespace-pre-wrap wrap-anywhere">
                    {said.text}
                </div>
                {created && (
                    <Alert variant="info">
                        <AlertDescription>{t("spaces.say.created", { name })}</AlertDescription>
                    </Alert>
                )}
                {said.held && (
                    <Alert variant="info">
                        <AlertDescription>{t("spaces.say.held", { name })}</AlertDescription>
                    </Alert>
                )}
                <RouteLines space={space} routes={routes} onNavigate={closeSay} align="start" />
                {left && (
                    <p className="text-xs text-muted-foreground">
                        {t("spaces.say.left", { name })}
                    </p>
                )}
                <AskedHere space={space} said={said} />
            </DialogBody>
            <DialogFooter>
                <Button variant="outline" onClick={onAgain}>
                    <RotateCcwIcon />
                    {t("spaces.say.again")}
                </Button>
                <Button asChild>
                    <Link to={spacePath(space)} onClick={closeSay}>
                        {t("spaces.say.open", { name })}
                        <ArrowRightIcon />
                    </Link>
                </Button>
            </DialogFooter>
        </>
    );
}

// The box itself: the workspace it goes to (or, with none yet, the project a new one is for)
// and the message.
function SayForm({
    initial,
    onSaid,
}: {
    initial: string | null;
    onSaid: (result: { space: string; name: string; said: Said; created: boolean }) => void;
}) {
    const t = useTranslations("web");
    const spaces = useSpaces();
    const repos = useRepos();
    // A paused or closed workspace takes no messages until it is resumed.
    const list = byCreation(spaces.data ?? []).filter((s) => s.state === "active");
    const remembered = lastSpace();
    const preferred =
        list.find((s) => s.id === initial)?.id ??
        list.find((s) => s.id === remembered)?.id ??
        list[0]?.id ??
        "";
    const [picked, setPicked] = useState<string | null>(null);
    const space = picked ?? preferred;
    const [repo, setRepo] = useState<string | null>(null);
    const projects = repos.data ?? [];
    const project = repo ?? projects.find((r) => r.id === lastRepo())?.id ?? projects[0]?.id ?? "";
    const [text, setText] = useState("");
    const sendTo = useChatActions(space).send;
    const sayNew = useSayNew();
    const none = spaces.isSuccess && !list.length;
    const pending = sendTo.isPending || sayNew.isPending;
    const disabled = none ? !project : !space;
    // The message first: the dialog opens to be written in, also once the field is enabled after
    // the dialog took the focus.
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (disabled) return;
        const root = box.current;
        root?.querySelector("textarea")?.focus();
    }, [disabled]);
    const submit = (value: string) => {
        const said = value.trim();
        if (!said) return;
        if (none) {
            if (project)
                sayNew.mutate(
                    { text: said, repo: project },
                    {
                        onSuccess: (result) =>
                            onSaid({
                                space: result.space.id,
                                name: result.space.name,
                                said: result.message,
                                created: result.created,
                            }),
                    },
                );
            return;
        }
        const target = list.find((s) => s.id === space);
        if (target)
            sendTo.mutate(said, {
                onSuccess: (result) =>
                    onSaid({ space: target.id, name: target.name, said: result, created: false }),
            });
    };
    return (
        <DialogBody className="space-y-4">
            {spaces.isPending ? (
                <Loading>
                    <Skeleton className="h-9 w-full sm:w-72" />
                </Loading>
            ) : none ? (
                <div className="space-y-2">
                    <Alert variant="info">
                        <AlertDescription>{t("spaces.say.firstHint")}</AlertDescription>
                    </Alert>
                    <Label htmlFor="say-project">{t("spaces.say.project")}</Label>
                    <Select value={project} onValueChange={setRepo}>
                        <SelectTrigger id="say-project" className="w-full sm:w-72">
                            <SelectValue placeholder={t("spaces.say.pickProject")} />
                        </SelectTrigger>
                        <SelectContent>
                            {projects.map((r) => (
                                <SelectItem key={r.id} value={r.id}>
                                    <span className="font-mono break-all">{r.id}</span>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            ) : (
                <div className="space-y-2">
                    <Label htmlFor="say-space">{t("spaces.say.to")}</Label>
                    <Select value={space} onValueChange={setPicked}>
                        <SelectTrigger id="say-space" className="w-full sm:w-72">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {list.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                    <span className="wrap-anywhere">{s.name}</span>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
            <div ref={box}>
                <PromptBox
                    value={text}
                    onChange={(value) => setText(value.slice(0, MANAGER_MESSAGE_MAX))}
                    onSubmit={submit}
                    label={t("spaces.say.message")}
                    placeholder={t("spaces.say.placeholder")}
                    pending={pending}
                    disabled={disabled}
                    canSend={!!text.trim()}
                />
            </div>
            <p className="text-xs text-muted-foreground">{t("spaces.say.hint")}</p>
            <FormError error={sendTo.error ?? sayNew.error} />
        </DialogBody>
    );
}

export function SayDialog() {
    const t = useTranslations("web");
    const current = useSyncExternalStore(subscribe, () => state);
    const [result, setResult] = useState<{
        space: string;
        name: string;
        said: Said;
        created: boolean;
    } | null>(null);
    // A box opened again starts empty.
    useEffect(() => {
        if (current.open) setResult(null);
    }, [current.open]);
    return (
        <Dialog open={current.open} onOpenChange={(open) => !open && closeSay()}>
            {/* On a phone it is a sheet from the bottom, as Cezar's Say. */}
            <DialogContent className="sm:max-w-2xl max-sm:top-auto max-sm:bottom-0 max-sm:max-h-[90dvh] max-sm:w-full max-sm:max-w-none max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-3xl max-sm:pb-[env(safe-area-inset-bottom)] max-sm:data-open:slide-in-from-bottom-10 max-sm:data-open:zoom-in-100">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <MessageSquarePlusIcon className="size-5" />
                        {t("spaces.say.title")}
                    </DialogTitle>
                    <DialogDescription>{t("spaces.say.description")}</DialogDescription>
                </DialogHeader>
                {result ? (
                    <Answer {...result} onAgain={() => setResult(null)} />
                ) : (
                    <SayForm initial={current.space} onSaid={setResult} />
                )}
            </DialogContent>
        </Dialog>
    );
}
