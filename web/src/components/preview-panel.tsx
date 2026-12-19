import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeftIcon,
    ArrowRightIcon,
    CheckIcon,
    CircleIcon,
    ExternalLinkIcon,
    InfoIcon,
    MonitorIcon,
    MousePointerClickIcon,
    PlayIcon,
    RotateCwIcon,
    SendIcon,
    SmartphoneIcon,
    SquareTerminalIcon,
    TabletIcon,
    XIcon,
} from "lucide-react";
import { type FormEvent, type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { FormError, Loading } from "@/components/page";
import { RunMenu } from "@/components/run-menu";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ApiError, api } from "@/lib/api";
import {
    type KeptPick,
    pickId,
    readPicks,
    rememberCommand,
    rememberedCommand,
    startCommand,
    writePicks,
} from "@/lib/preview-state";
import { keys, useTerminalCommands, useTerminalUrls } from "@/lib/queries";
import { keysOf, triggered, useKeyMap } from "@/lib/shortcuts";
import type { DetectedUrl, TerminalSession } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
    PICK_LIMITS,
    type PickBox,
    type PickLabels,
    parseBox,
    parsePicked,
    picksText,
} from "../../../src/design-pick.ts";

interface Opened {
    origin: string;
    target: string;
    url: string;
}

type Picked = KeptPick;

// A page reached through OLIMP_PUBLIC_HOST cannot load the proxy: it listens on loopback only.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const WIDTHS = { desktop: null, tablet: 768, mobile: 390 } as const;
const POLL_MS = 1000;
const RETRY_MS = 3000;
const INSTALL_LIMIT_MS = 10 * 60_000;
const START_LIMIT_MS = 2 * 60_000;
// How long after a page loads its script may still be heard from.
const LOAD_GRACE_MS = 400;
// The note's bubble: its height as laid out, and its distance from the element and the edges.
const BUBBLE_HEIGHT = 150;
const GAP = 8;
type Device = keyof typeof WIDTHS;

let pickIds = 0;
const storage = () => globalThis.localStorage;

function Hint({ label, children }: { label: string; children: ReactElement }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>{children}</TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

type Start =
    | { kind: "idle" }
    | { kind: "installing" | "starting" | "silent"; command: string }
    | { kind: "exited"; command: string; code: number }
    | { kind: "failed" };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Starts the app in a new terminal of the owner, its dependencies installed first when the
// worktree has none, and hands over the first address it prints that answers.
function RunApp({
    owner,
    project,
    onUp,
    onShowTerminal,
}: {
    owner: string;
    project?: string;
    onUp: (url: string) => void;
    onShowTerminal?: () => void;
}) {
    const t = useTranslations("web");
    const client = useQueryClient();
    const found = useTerminalCommands(owner, true);
    const [state, setState] = useState<Start>({ kind: "idle" });
    const attempt = useRef(0);
    useEffect(
        () => () => {
            attempt.current++;
        },
        [],
    );

    const shell = async (input: string) => {
        const session = await api<TerminalSession>(`${owner}/terminals`, {
            method: "POST",
            body: { input: `${input}\r` },
        });
        void client.invalidateQueries({ queryKey: keys.terminals(owner) });
        return session.id;
    };
    const exitOf = async (id: string) =>
        (await api<{ sessions: TerminalSession[] }>(`${owner}/terminals`)).sessions.find(
            (session) => session.id === id,
        )?.exitCode ?? null;
    const run = async (command: string) => {
        if (project) rememberCommand(storage(), project, command);
        const mine = ++attempt.current;
        const live = () => attempt.current === mine;
        try {
            const install = found.data?.install;
            if (install) {
                setState({ kind: "installing", command: install });
                const id = await shell(`${install} && exit 0 || exit 1`);
                const until = Date.now() + INSTALL_LIMIT_MS;
                let code: number | null = null;
                while (live() && code === null && Date.now() < until) {
                    await wait(POLL_MS);
                    code = await exitOf(id);
                }
                if (!live()) return;
                if (code !== 0) {
                    setState(
                        code === null
                            ? { kind: "silent", command: install }
                            : { kind: "exited", command: install, code },
                    );
                    return;
                }
                void client.invalidateQueries({ queryKey: keys.terminalCommands(owner) });
            }
            setState({ kind: "starting", command });
            // The API's clock is this machine's: the preview works only on OLIMP's own.
            const since = Date.now() - 1000;
            const id = await shell(command);
            const until = Date.now() + START_LIMIT_MS;
            while (live() && Date.now() < until) {
                await wait(POLL_MS);
                const { urls } = await api<{ urls: DetectedUrl[] }>(`${owner}/terminals/urls`);
                const up = urls.find((url) => url.running && Date.parse(url.lastSeenAt) >= since);
                if (up && live()) {
                    setState({ kind: "idle" });
                    onUp(up.url);
                    return;
                }
                const code = await exitOf(id);
                if (code !== null && live()) {
                    setState({ kind: "exited", command, code });
                    return;
                }
            }
            if (live()) setState({ kind: "silent", command });
        } catch {
            if (live()) setState({ kind: "failed" });
        }
    };

    if (state.kind === "installing" || state.kind === "starting")
        return (
            <div
                role="status"
                className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
            >
                <Spinner className="size-5 text-muted-foreground" />
                <p className="text-sm font-medium">
                    {t(`preview.${state.kind}`, { command: state.command })}
                </p>
                <p className="max-w-md text-xs text-muted-foreground">
                    {t(`preview.${state.kind}Hint`)}
                </p>
            </div>
        );
    const command = startCommand(
        found.data?.commands ?? [],
        project ? rememberedCommand(storage(), project) : null,
    );
    const install = found.data?.install;
    const problem =
        state.kind === "exited"
            ? t("preview.exited", { command: state.command, code: state.code })
            : state.kind === "silent"
              ? t("preview.silent", { command: state.command })
              : state.kind === "failed"
                ? t("preview.failed")
                : null;
    return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="max-w-md space-y-1">
                <p className="text-sm font-medium">{t("preview.runTitle")}</p>
                <p className="text-xs text-muted-foreground">
                    {t("preview.runHint")}
                    {install && ` ${t("preview.runInstall", { command: install })}`}
                </p>
            </div>
            {problem && (
                <Alert variant="warning" role="status" className="max-w-md text-left">
                    <InfoIcon />
                    <AlertDescription>
                        {problem}
                        {onShowTerminal && state.kind !== "failed" && (
                            <Button
                                variant="outline"
                                size="xs"
                                className="mt-2"
                                onClick={onShowTerminal}
                            >
                                <SquareTerminalIcon />
                                {t("preview.showTerminal")}
                            </Button>
                        )}
                    </AlertDescription>
                </Alert>
            )}
            {found.isPending ? (
                <Loading>
                    <Skeleton className="h-8 w-44" />
                </Loading>
            ) : (
                <div className="flex flex-wrap items-center justify-center gap-2">
                    {command && (
                        <Button size="sm" onClick={() => void run(command)}>
                            <PlayIcon />
                            {t("preview.run", { command })}
                        </Button>
                    )}
                    <RunMenu
                        owner={owner}
                        label={command ? t("preview.otherCommand") : undefined}
                        onRun={(other) => void run(other)}
                    />
                </div>
            )}
        </div>
    );
}

// The note of a picked element, beside it in the page: below it when there is room, else above.
function NoteBubble({
    n,
    pick,
    box,
    onNote,
    onClose,
    onRemove,
}: {
    n: number;
    pick: Picked;
    box: PickBox;
    onNote: (note: string) => void;
    onClose: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations("web");
    const field = useRef<HTMLTextAreaElement>(null);
    // Keyed by the pick: a new one takes the focus.
    useEffect(() => {
        field.current?.focus({ preventScroll: true });
    }, []);
    // Gone from the page's view: the bubble waits until the element scrolls back.
    if (box.y + box.height < 0 || box.y > box.viewportHeight || box.width + box.height === 0)
        return null;
    const below = box.y + box.height + GAP + BUBBLE_HEIGHT <= box.viewportHeight;
    const top = Math.max(
        GAP,
        Math.min(
            below ? box.y + box.height + GAP : box.y - GAP - BUBBLE_HEIGHT,
            box.viewportHeight - BUBBLE_HEIGHT - GAP,
        ),
    );
    return (
        <section
            aria-label={t("preview.noteFor", { n })}
            className="absolute z-10 w-72 max-w-[calc(100%-1rem)] space-y-2 rounded-lg border bg-popover p-2.5 text-popover-foreground shadow-lg"
            style={{ top, left: `clamp(0.5rem, ${box.x}px, calc(100% - 18.5rem))` }}
            onKeyDown={(e) => {
                if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
                    e.preventDefault();
                    e.stopPropagation();
                    onClose();
                }
            }}
        >
            <div className="flex items-start gap-2">
                <PickNumber n={n} />
                <code className="min-w-0 flex-1 break-all font-mono text-xs text-muted-foreground">
                    {pick.selector}
                </code>
            </div>
            <Textarea
                ref={field}
                value={pick.note}
                maxLength={PICK_LIMITS.note}
                onChange={(e) => onNote(e.target.value)}
                placeholder={t("preview.note")}
                aria-label={t("preview.note")}
                rows={3}
                className="min-h-16 text-xs"
            />
            <div className="flex items-center gap-2">
                <Button size="xs" onClick={onClose}>
                    <CheckIcon />
                    {t("preview.noteDone")}
                </Button>
                <Button variant="ghost" size="xs" onClick={onRemove}>
                    <XIcon />
                    {t("preview.removePick")}
                </Button>
            </div>
        </section>
    );
}

function PickNumber({ n }: { n: number }) {
    return (
        <span className="inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded-full bg-primary px-1 font-semibold text-[0.6875rem] text-primary-foreground tabular-nums">
            {n}
        </span>
    );
}

// Why Design Mode cannot work now, or null when it can.
function designBlock(
    t: ReturnType<typeof useTranslations<"web">>,
    state: { remote: boolean; opened: boolean; down: boolean; agent: boolean | null },
): string | null {
    if (state.remote) return t("preview.designRemote");
    if (!state.opened) return t("preview.designNoPage");
    if (state.down) return t("preview.designDown");
    if (state.agent === false) return t("preview.designNoScript");
    return null;
}

function usePickLabels(): PickLabels {
    const t = useTranslations("web");
    return {
        heading: t("preview.agent.heading"),
        untrusted: t("preview.agent.untrusted"),
        page: t("preview.agent.page"),
        components: t("preview.agent.components"),
        box: (box) => t("preview.agent.box", { ...box }),
        styles: t("preview.agent.styles"),
        html: t("preview.agent.html"),
        note: t("preview.agent.note"),
    };
}

// An address another view asks the Preview to open, e.g. one a terminal printed; `at` tells two
// asks for the same address apart.
export interface PreviewAsk {
    url: string;
    at: number;
}

// The app a task, run or project serves, framed through OLIMP's proxy on a port of its own: the
// page tells where it is, and in Design Mode a click picks an element for the agent instead of
// acting on the page. Design Mode starts off each time the Preview opens.
export default function PreviewPanel({
    owner,
    sendLabel,
    onSend,
    ask,
    project,
    onShowTerminal,
}: {
    owner: string;
    sendLabel: string;
    onSend: (text: string) => void;
    ask?: PreviewAsk | null;
    // The project, whose app this browser remembers how it last started.
    project?: string;
    onShowTerminal?: () => void;
}) {
    const t = useTranslations("web");
    const labels = usePickLabels();
    const frame = useRef<HTMLIFrameElement>(null);
    const address = useRef<HTMLInputElement>(null);
    const designKey = useKeyMap().design;
    // Origins whose frame was already asked for again after it loaded without the script.
    const reopened = useRef(new Set<string>());
    const [typed, setTyped] = useState("");
    const [opened, setOpened] = useState<Opened | null>(null);
    const [shown, setShown] = useState("");
    const shownRef = useRef(shown);
    shownRef.current = shown;
    const [reload, setReload] = useState(0);
    const [down, setDown] = useState(false);
    const [design, setDesign] = useState(false);
    // Whether the page's script answered: null until the page has loaded.
    const [agent, setAgent] = useState<boolean | null>(null);
    const loaded = useRef(false);
    // Only the newest load decides: an older load's timer would take the flag the next page set.
    const loadCheck = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(loadCheck.current), []);
    const [device, setDevice] = useState<Device>("desktop");
    const [picks, setPicksState] = useState<Picked[]>(() => readPicks(storage(), owner));
    const [focus, setFocus] = useState<string | null>(null);
    const [focusBox, setFocusBox] = useState<PickBox | null>(null);
    const focusRef = useRef(focus);
    focusRef.current = focus;
    const designRef = useRef(design);
    designRef.current = design;
    const asked = useRef<number | null>(null);
    const urls = useTerminalUrls(owner).data?.urls ?? [];
    const setPicks = useCallback(
        (next: (list: Picked[]) => Picked[]) =>
            setPicksState((list) => {
                const updated = next(list);
                writePicks(storage(), owner, updated);
                return updated;
            }),
        [owner],
    );
    const open = useMutation({
        mutationFn: (url: string) =>
            api<Opened>("/api/preview", {
                method: "POST",
                body: { url, parent: window.location.origin },
            }),
        onSuccess: (next) => {
            setOpened(next);
            setShown(next.url.replace(next.origin, next.target));
            setTyped(next.url.replace(next.origin, next.target));
            setDown(false);
            setDesign(false);
            setAgent(null);
            setReload((n) => n + 1);
        },
    });
    const send = (message: Record<string, unknown>) =>
        frame.current?.contentWindow?.postMessage(
            { source: "olimp-panel", ...message },
            opened?.origin ?? "",
        );

    // The marks the page draws: the same numbers as the list, and the one whose note is open.
    const marks = JSON.stringify(
        picks.map((pick, index) => ({
            id: pick.id,
            n: index + 1,
            selector: pick.selector,
            page: pick.page,
        })),
    );
    const sendMarks = useRef(() => {});
    sendMarks.current = () => {
        send({ type: "keys", design: designKey });
        send({ type: "marks", marks: JSON.parse(marks), focus });
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: the marks and focus are what changed.
    useEffect(() => {
        setFocusBox(null);
        sendMarks.current();
    }, [marks, focus, designKey]);

    useEffect(() => {
        if (!opened) return;
        const onMessage = (e: MessageEvent) => {
            const data = e.data as Record<string, unknown> | null;
            // Only the frame's own page: a window it opened shares its origin.
            if (e.origin !== opened.origin || e.source !== frame.current?.contentWindow) return;
            if (data?.source !== "olimp-preview") return;
            if (data.type === "location" && typeof data.url === "string") {
                // The page's word: only an http address becomes the link to open it.
                if (/^https?:\/\//i.test(data.url)) {
                    const url = data.url.slice(0, PICK_LIMITS.url);
                    setShown(url);
                    // The bar follows the page, unless the person is typing in it.
                    if (document.activeElement !== address.current) setTyped(url);
                }
                setDown(false);
                setAgent(true);
                // A page loaded anew starts without the picker and draws the marks again.
                if (data.how === "load") {
                    loaded.current = true;
                    setDesign(false);
                    sendMarks.current();
                }
            } else if (data.type === "unreachable") setDown(true);
            else if (data.type === "escape") {
                // Esc in the page closes the open note first, then leaves Design Mode.
                if (focusRef.current) setFocus(null);
                else stopDesign.current();
            } else if (data.type === "toggle") {
                // The page may post this itself: from there it only ever switches Design Mode off.
                stopDesign.current();
            } else if (data.type === "markClicked" && typeof data.id === "string") {
                const id = data.id;
                setPicks((list) => {
                    if (list.some((p) => p.id === id)) setFocus(id);
                    return list;
                });
            } else if (data.type === "box" && data.id === focusRef.current)
                setFocusBox(parseBox(data.box));
            else if (data.type === "picked") {
                // A page cannot add picks of its own: only a click while Design Mode is on.
                if (!designRef.current) return;
                const picked = parsePicked(data.pick);
                if (!picked) return;
                const fallback = `p${++pickIds}`;
                setPicks((list) => {
                    const id = pickId(data.id, list, fallback);
                    setFocus(id);
                    return [...list, { ...picked, id, note: "" }];
                });
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [opened, setPicks]);

    // An app still starting answers later: the page is tried again until it does.
    useEffect(() => {
        if (!down) return;
        const timer = setInterval(() => setReload((n) => n + 1), RETRY_MS);
        return () => clearInterval(timer);
    }, [down]);

    // An address another view asked for opens first; else the first one a terminal printed that
    // answers opens by itself.
    const running = urls.find((url) => url.running)?.url;
    useEffect(() => {
        if (ask && asked.current !== ask.at) {
            asked.current = ask.at;
            open.mutate(ask.url);
            return;
        }
        if (running && !opened && !open.isPending && !open.error) open.mutate(running);
    });

    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (typed.trim()) open.mutate(typed.trim());
    };
    const toggleDesign = () => {
        send({ type: "pick", on: !design });
        setDesign(!design);
    };
    // Asks for the app's proxy again: a new one (the old closed after idling, or OLIMP restarted)
    // takes the frame to the page on show; the same one leaves it to `same`.
    const revive = (same: () => void) => {
        if (!opened) return;
        const before = opened.origin;
        void api<Opened>("/api/preview", {
            method: "POST",
            body: { url: opened.target, parent: window.location.origin },
        })
            .then((next) => (next.origin === before ? same() : open.mutate(shownRef.current)))
            .catch(() => same());
    };
    const toggleRef = useRef(toggleDesign);
    toggleRef.current = toggleDesign;
    const stopDesign = useRef(() => {});
    stopDesign.current = () => {
        send({ type: "pick", on: false });
        setDesign(false);
    };
    const remove = (id: string) => {
        setPicks((list) => list.filter((p) => p.id !== id));
        if (focus === id) setFocus(null);
    };
    const setNote = (id: string, note: string) =>
        setPicks((list) =>
            list.map((p) => (p.id === id ? { ...p, note: note.slice(0, PICK_LIMITS.note) } : p)),
        );
    const remoteHost = !LOOPBACK.has(window.location.hostname);
    const remote =
        remoteHost || (open.error instanceof ApiError && open.error.code === "preview.remote");
    const blocked = designBlock(t, { remote, opened: !!opened, down, agent });
    const blockedRef = useRef(blocked);
    blockedRef.current = blocked;
    // The Design Mode key, with the focus anywhere in the panel; inside the page the script passes
    // it on.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!triggered(e, "design")) return;
            e.preventDefault();
            if (designRef.current) stopDesign.current();
            else if (!blockedRef.current) toggleRef.current();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    const width = WIDTHS[device];
    const focused = picks.findIndex((p) => p.id === focus);
    const focusedPick = picks[focused];

    return (
        <div className="flex h-[calc(100dvh-13rem-var(--terminal-dock,0px))] min-h-[24rem] flex-col overflow-hidden rounded-xl border bg-card">
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1.5">
                <Hint label={t("preview.back")}>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("preview.back")}
                        disabled={!opened}
                        onClick={() => send({ type: "go", delta: -1 })}
                    >
                        <ArrowLeftIcon />
                    </Button>
                </Hint>
                <Hint label={t("preview.forward")}>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("preview.forward")}
                        disabled={!opened}
                        onClick={() => send({ type: "go", delta: 1 })}
                    >
                        <ArrowRightIcon />
                    </Button>
                </Hint>
                <Hint label={t("preview.reload")}>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("preview.reload")}
                        disabled={!opened}
                        onClick={() =>
                            // A page without the script (the proxy closed after idling, or OLIMP
                            // restarted) is asked for again, which opens the proxy anew.
                            down || agent === false
                                ? revive(() => setReload((n) => n + 1))
                                : send({ type: "reload" })
                        }
                    >
                        <RotateCwIcon />
                    </Button>
                </Hint>
                <form onSubmit={submit} className="min-w-48 flex-1">
                    <Input
                        ref={address}
                        value={typed}
                        onChange={(e) => setTyped(e.target.value)}
                        placeholder={t("preview.address")}
                        aria-label={t("preview.address")}
                        className="h-8 font-mono text-xs"
                    />
                </form>
                <ToggleGroup
                    type="single"
                    variant="outline"
                    size="sm"
                    value={device}
                    onValueChange={(value) => value && setDevice(value as Device)}
                    aria-label={t("preview.device")}
                >
                    <ToggleGroupItem value="desktop" aria-label={t("preview.desktop")}>
                        <MonitorIcon />
                    </ToggleGroupItem>
                    <ToggleGroupItem value="tablet" aria-label={t("preview.tablet")}>
                        <TabletIcon />
                    </ToggleGroupItem>
                    <ToggleGroupItem value="mobile" aria-label={t("preview.mobile")}>
                        <SmartphoneIcon />
                    </ToggleGroupItem>
                </ToggleGroup>
                <Hint
                    label={`${blocked ?? t("preview.designHint")} (${keysOf(designKey).join("+")})`}
                >
                    {/* A disabled button gets no pointer events: the span keeps its hint. */}
                    <span tabIndex={blocked ? 0 : undefined} className="inline-flex">
                        <Button
                            variant={design ? "default" : "outline"}
                            size="sm"
                            aria-pressed={design}
                            aria-description={blocked ?? undefined}
                            disabled={!!blocked}
                            onClick={toggleDesign}
                        >
                            <MousePointerClickIcon />
                            {t("preview.design")}
                        </Button>
                    </span>
                </Hint>
                {shown && (
                    <Hint label={t("preview.openBrowser")}>
                        <Button asChild variant="ghost" size="icon-sm">
                            <a
                                href={shown}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={t("preview.openBrowser")}
                            >
                                <ExternalLinkIcon />
                            </a>
                        </Button>
                    </Hint>
                )}
            </div>
            {urls.length > 0 && (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5">
                    <span className="text-xs text-muted-foreground">{t("terminal.urls")}</span>
                    {urls.map((url) => (
                        <button
                            key={url.url}
                            type="button"
                            onClick={() => open.mutate(url.url)}
                            className={cn(
                                "flex items-center gap-1.5 rounded-md bg-muted/60 px-2 py-0.5 font-mono text-xs hover:bg-muted",
                                shown.startsWith(url.url) && "ring-1 ring-ring",
                            )}
                        >
                            <CircleIcon
                                aria-hidden="true"
                                className={cn(
                                    "size-2",
                                    url.running
                                        ? "fill-constructive text-constructive"
                                        : "fill-muted text-muted-foreground",
                                )}
                            />
                            {url.url}
                        </button>
                    ))}
                </div>
            )}
            {picks.length > 0 && (
                <div className="shrink-0 space-y-2 border-b bg-muted/20 px-3 py-2">
                    <ul className="scroll-fade max-h-44 space-y-1.5 overflow-y-auto">
                        {picks.map((pick, index) => (
                            <li key={pick.id} className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setFocus(pick.id)}
                                    aria-label={t("preview.noteFor", { n: index + 1 })}
                                    className="flex min-w-0 basis-full items-start gap-2 rounded-md text-left sm:max-w-[45%] sm:basis-auto"
                                >
                                    <PickNumber n={index + 1} />
                                    <span
                                        className="min-w-0 break-all font-mono text-xs"
                                        title={pick.html}
                                    >
                                        {pick.selector}
                                        {pick.text && (
                                            <span className="wrap-anywhere font-sans text-muted-foreground">
                                                {" "}
                                                “{pick.text}”
                                            </span>
                                        )}
                                    </span>
                                </button>
                                <Input
                                    value={pick.note}
                                    maxLength={PICK_LIMITS.note}
                                    onChange={(e) => setNote(pick.id, e.target.value)}
                                    placeholder={t("preview.note")}
                                    aria-label={t("preview.noteFor", { n: index + 1 })}
                                    className="h-7 min-w-40 flex-1 text-xs"
                                />
                                <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t("preview.removePick")}
                                    onClick={() => remove(pick.id)}
                                >
                                    <XIcon />
                                </Button>
                            </li>
                        ))}
                    </ul>
                    <div className="flex items-center gap-2">
                        <Button
                            size="sm"
                            onClick={() => {
                                onSend(picksText(labels, picks));
                                setPicks(() => []);
                                setFocus(null);
                            }}
                        >
                            <SendIcon />
                            {sendLabel}
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                                setPicks(() => []);
                                setFocus(null);
                            }}
                        >
                            {t("preview.clearPicks")}
                        </Button>
                    </div>
                </div>
            )}
            <FormError error={remote ? null : open.error} />
            <div className="relative min-h-0 flex-1 overflow-auto bg-muted/30">
                {remote ? (
                    <Alert variant="info" role="note" className="m-3 w-auto">
                        <InfoIcon />
                        <AlertDescription>{t("preview.remote")}</AlertDescription>
                    </Alert>
                ) : !opened ? (
                    <RunApp
                        owner={owner}
                        project={project}
                        onUp={(url) => open.mutate(url)}
                        onShowTerminal={onShowTerminal}
                    />
                ) : (
                    <>
                        {down && (
                            <Alert variant="info" role="status" className="m-3 w-auto">
                                <InfoIcon />
                                <AlertDescription>
                                    {t("preview.down", { url: opened.target })}
                                </AlertDescription>
                            </Alert>
                        )}
                        <div
                            className={cn("relative mx-auto h-full", !width && "w-full")}
                            style={width ? { width } : undefined}
                        >
                            <iframe
                                key={`${opened.url} ${reload}`}
                                ref={frame}
                                src={opened.url}
                                title={t("preview.frame")}
                                // Same origin is the proxy's own; without top navigation the app
                                // cannot take the panel's place.
                                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
                                onLoad={() => {
                                    // A page without OLIMP's script never says where it is.
                                    const origin = opened.origin;
                                    clearTimeout(loadCheck.current);
                                    loadCheck.current = setTimeout(() => {
                                        const heard = loaded.current;
                                        loaded.current = false;
                                        setAgent(heard);
                                        if (heard) return;
                                        setDesign(false);
                                        // Once per proxy: maybe it closed after idling or OLIMP
                                        // restarted.
                                        if (reopened.current.has(origin)) return;
                                        reopened.current.add(origin);
                                        revive(() => {});
                                    }, LOAD_GRACE_MS);
                                }}
                                className={cn(
                                    "block h-full w-full bg-white",
                                    width && "border-x",
                                    down && "hidden",
                                )}
                            />
                            {focusedPick && focusBox && !down && (
                                <NoteBubble
                                    key={focusedPick.id}
                                    n={focused + 1}
                                    pick={focusedPick}
                                    box={focusBox}
                                    onNote={(note) => setNote(focusedPick.id, note)}
                                    onClose={() => setFocus(null)}
                                    onRemove={() => remove(focusedPick.id)}
                                />
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
