// What a task's error says when its push was refused because the branch on GitHub has commits the
// task lacks. No Node imports: the panel reads it too.
export const PUSH_REJECTED_PREFIX = "push rejected:";

// The runner's own message, or git's last line of a refused push (tasks failed before the runner
// merged on its own).
const REJECTED = /^push rejected:|Note about fast-forwards|\((?:non-fast-forward|fetch first)\)/m;

export const isPushRejected = (error: string | null | undefined): boolean =>
    !!error && REJECTED.test(error);
