import { SquareTerminalIcon } from "lucide-react";
import {
    type KeyboardEvent,
    lazy,
    type PointerEvent,
    Suspense,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";
import { useTranslations } from "use-intl";
import { TerminalSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { keysOf, triggered, useKeyMap } from "@/lib/shortcuts";
import { clampHeight, type DockLayout, readDock, writeDock } from "@/lib/terminal-dock";
import { cn } from "@/lib/utils";

const TerminalPanel = lazy(() => import("@/components/terminal-panel"));

// A step of the separator's keys, in pixels.
const KEY_STEP = 24;

export interface TerminalDockState {
    layout: DockLayout;
    // The saved height fitted to this window, as the panel is drawn and the page makes room for it.
    height: number;
    max: number;
    toggle: () => void;
    update: (patch: Partial<DockLayout>) => void;
    resize: (height: number) => void;
}

const storage = () => globalThis.localStorage;

// The layout of a thread's terminal panel, kept in this browser; the terminal shortcut opens and
// closes it.
export function useTerminalDock(key: string): TerminalDockState {
    const [layout, setLayout] = useState<DockLayout>(() => readDock(storage(), key));
    const current = useRef({ key, layout });
    current.current = { key, layout };
    useEffect(() => setLayout(readDock(storage(), key)), [key]);
    const update = useCallback((patch: Partial<DockLayout>) => {
        const next = { ...current.current.layout, ...patch };
        current.current.layout = next;
        setLayout(next);
        writeDock(storage(), current.current.key, next);
    }, []);
    const toggle = useCallback(() => update({ open: !current.current.layout.open }), [update]);
    const [viewport, setViewport] = useState(() => window.innerHeight);
    useEffect(() => {
        const onResize = () => setViewport(window.innerHeight);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    const resize = useCallback(
        (next: number) => update({ height: clampHeight(next, viewport) }),
        [update, viewport],
    );
    useEffect(() => {
        const onKey = (e: globalThis.KeyboardEvent) => {
            if (!triggered(e, "terminal")) return;
            e.preventDefault();
            toggle();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [toggle]);
    const height = clampHeight(layout.height, viewport);
    const max = clampHeight(Number.POSITIVE_INFINITY, viewport);
    return { layout, height, max, toggle, update, resize };
}

// The button beside the page's tabs that opens and closes the terminal panel.
export function TerminalToggle({ dock }: { dock: TerminalDockState }) {
    const t = useTranslations("web");
    const combo = useKeyMap().terminal;
    const label = dock.layout.open ? t("terminal.hide") : t("terminal.show");
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    variant={dock.layout.open ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={dock.layout.open}
                    aria-label={t("terminal.title")}
                    onClick={dock.toggle}
                    className="mb-1 shrink-0"
                >
                    <SquareTerminalIcon />
                    <span className="hidden sm:inline">{t("terminal.title")}</span>
                </Button>
            </TooltipTrigger>
            <TooltipContent className="flex items-center gap-2">
                {label}
                <KbdGroup>
                    {keysOf(combo).map((key) => (
                        <Kbd key={key}>{key}</Kbd>
                    ))}
                </KbdGroup>
            </TooltipContent>
        </Tooltip>
    );
}

// The terminal panel docked under the page, its height dragged from the separator on its top.
export function TerminalDock({
    dock,
    owner,
    repo,
    onPreview,
}: {
    dock: TerminalDockState;
    owner: string;
    repo: string;
    onPreview?: (url: string) => void;
}) {
    const t = useTranslations("web");
    const drag = useRef<{ y: number; height: number } | null>(null);
    if (!dock.layout.open) return null;
    const { height, resize } = dock;
    const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, height };
    };
    const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
        if (drag.current) resize(drag.current.height + drag.current.y - e.clientY);
    };
    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "ArrowUp") resize(height + KEY_STEP);
        else if (e.key === "ArrowDown") resize(height - KEY_STEP);
        else return;
        e.preventDefault();
    };
    return (
        <section
            aria-label={t("terminal.title")}
            className="flex shrink-0 flex-col border-t bg-background"
            style={{ height }}
        >
            {/* biome-ignore lint/a11y/useSemanticElements: an <hr> cannot be dragged or focused. */}
            <div
                role="separator"
                aria-orientation="horizontal"
                aria-label={t("terminal.resize")}
                aria-valuenow={height}
                aria-valuemin={0}
                aria-valuemax={dock.max}
                tabIndex={0}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={() => {
                    drag.current = null;
                }}
                onKeyDown={onKeyDown}
                className={cn(
                    "group flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center outline-none",
                    "focus-visible:bg-muted",
                )}
            >
                <span className="h-1 w-10 rounded-full bg-border group-hover:bg-muted-foreground/40" />
            </div>
            <div className="min-h-0 flex-1 px-2 pb-2 md:px-4">
                <Suspense fallback={<TerminalSkeleton className="h-full min-h-0" />}>
                    <TerminalPanel
                        owner={owner}
                        repo={repo}
                        className="h-full min-h-0"
                        active={dock.layout.active}
                        onActive={(active) => dock.update({ active })}
                        onPreview={onPreview}
                        onLastClosed={() => dock.update({ open: false, active: null })}
                    />
                </Suspense>
            </div>
        </section>
    );
}
