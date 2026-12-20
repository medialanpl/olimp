import { useSyncExternalStore } from "react";

// Tailwind's md breakpoint: below it the panel is a phone.
const PHONE = "(max-width: 767px)";

const subscribe = (onChange: () => void) => {
    const query = window.matchMedia(PHONE);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
};

export function usePhone(): boolean {
    return useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches);
}
