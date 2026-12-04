const KEEPS_POINTER = "button, a, input, textarea, [role=dialog]";

// React bubbles pointer events from portals (select options, menus) through the canvas. Capturing
// the pointer for such an event steals the pointerup that picks the option, so only the canvas's
// own DOM starts a pan.
export function startsPan<T>(
    canvas: { contains(node: T): boolean },
    target: T & { closest(selector: string): unknown },
): boolean {
    return canvas.contains(target) && !target.closest(KEEPS_POINTER);
}
