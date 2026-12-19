import type { NowItem } from "./types.ts";

export const SNOOZES = ["hour", "tomorrow", "week"] as const;
export type Snooze = (typeof SNOOZES)[number];

// A snoozed item comes back at the start of a working morning, in the person's own time zone.
const MORNING_HOUR = 9;

// When a snooze picked at `now` ends: in an hour, the next morning (the coming one when it is
// picked after midnight but before it), or the morning of the same weekday a week later, so
// before the morning too it is seven days, not six.
export function snoozeUntil(choice: Snooze, now: Date): Date {
    if (choice === "hour") return new Date(now.getTime() + 60 * 60_000);
    const at = new Date(now);
    const days = choice === "week" ? 7 : now.getHours() < MORNING_HOUR ? 0 : 1;
    at.setDate(at.getDate() + days);
    at.setHours(MORNING_HOUR, 0, 0, 0);
    return at;
}

// The page an item opens: a task's thread or the run.
export const itemHref = (item: Pick<NowItem, "job">) => `/tasks/${item.job.id}`;

// How far a card's actions show when swiped open, and how far a swipe must go to open them.
export const SWIPE_ACTIONS_PX = 144;
const SWIPE_OPEN_PX = 56;

// Where a card rests while a finger drags it `dx` from where it started (`open` when its actions
// showed already): only to the left, not past its actions but a little, with some give.
export function swipeOffset(dx: number, open: boolean): number {
    const from = open ? -SWIPE_ACTIONS_PX : 0;
    const at = from + dx;
    if (at > 0) return 0;
    if (at < -SWIPE_ACTIONS_PX) return -SWIPE_ACTIONS_PX + (at + SWIPE_ACTIONS_PX) / 4;
    return at;
}

// Whether the actions stay shown when the finger lets go at `offset`.
export const swipeOpens = (offset: number) => offset <= -SWIPE_OPEN_PX;
