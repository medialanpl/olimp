import { Undo2Icon, XIcon } from "lucide-react";
import {
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";

// How long a toast stays, and with it the chance to undo; hovering or focusing it holds it.
const TOAST_MS = 5000;
const SHOWN_MAX = 3;

export interface ToastSpec {
    message: string;
    // Puts back what the action did; the toast offers Undo only with it.
    undo?: () => void;
    // An action that waits for the toast to go (stopping a job): undoing it means never sending it.
    commit?: () => void;
}

interface Shown extends ToastSpec {
    id: number;
}

type Show = (toast: ToastSpec) => void;

const ToastContext = createContext<Show>(() => {});

export const useToast = () => useContext(ToastContext);

function Toast({ toast, close }: { toast: Shown; close: (undone: boolean) => void }) {
    const t = useTranslations("web");
    const [held, setHeld] = useState(false);
    const left = useRef(TOAST_MS);
    const closeRef = useRef(close);
    closeRef.current = close;
    useEffect(() => {
        if (held) return;
        const started = Date.now();
        const timer = setTimeout(() => closeRef.current(false), left.current);
        return () => {
            clearTimeout(timer);
            left.current -= Date.now() - started;
        };
    }, [held]);
    return (
        <div
            role="status"
            className="pointer-events-auto flex w-full items-center gap-2 rounded-xl border bg-popover py-2 pr-2 pl-4 text-sm text-popover-foreground shadow-lg"
            onMouseEnter={() => setHeld(true)}
            onMouseLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={() => setHeld(false)}
        >
            <p className="min-w-0 flex-1 wrap-anywhere">{toast.message}</p>
            {(toast.undo || toast.commit) && (
                <Button size="sm" variant="outline" onClick={() => close(true)}>
                    <Undo2Icon />
                    {t("now.undo")}
                </Button>
            )}
            <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t("common.close")}
                onClick={() => close(false)}
            >
                <XIcon />
            </Button>
        </div>
    );
}

// Toasts at the foot of the view, above a phone's home bar; the newest last. A toast that goes
// unanswered sends its `commit`, also when the view is left before it went.
export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<Shown[]>([]);
    // What is shown, outside React's updaters, which may run twice: an action runs once.
    const shown = useRef<Shown[]>([]);
    const next = useRef(0);
    const pending = useRef(new Map<number, () => void>());
    const put = useCallback((list: Shown[]) => {
        shown.current = list;
        setToasts(list);
    }, []);
    const close = useCallback(
        (id: number, undone: boolean) => {
            const toast = shown.current.find((entry) => entry.id === id);
            if (!toast) return;
            pending.current.delete(id);
            put(shown.current.filter((entry) => entry.id !== id));
            if (undone) toast.undo?.();
            else toast.commit?.();
        },
        [put],
    );
    const show = useCallback<Show>(
        (toast) => {
            const id = ++next.current;
            if (toast.commit) pending.current.set(id, toast.commit);
            const kept = [...shown.current, { ...toast, id }];
            // The oldest goes as if its time ran out.
            const dropped = kept.slice(0, -SHOWN_MAX);
            put(kept.slice(-SHOWN_MAX));
            for (const old of dropped) {
                pending.current.delete(old.id);
                old.commit?.();
            }
        },
        [put],
    );
    useEffect(() => {
        const left = pending.current;
        return () => {
            for (const commit of left.values()) commit();
            left.clear();
        };
    }, []);
    return (
        <ToastContext.Provider value={show}>
            {children}
            <div
                aria-live="polite"
                className="pointer-events-none fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-md flex-col gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
            >
                {toasts.map((toast) => (
                    <Toast
                        key={toast.id}
                        toast={toast}
                        close={(undone) => close(toast.id, undone)}
                    />
                ))}
            </div>
        </ToastContext.Provider>
    );
}
