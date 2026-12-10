// Which branch a task thread works on, and which pull request a continuation pushes to. No Node
// imports: the panel reads it too.

export const branchOf = (id: string) => `olimp/${id}`;

interface Step {
    id: string;
    branch: string | null;
    prUrl: string | null;
}

// The branch a thread works on now: the newest one a step moved it to once its pull request was
// merged or closed (named after that step, and stored only once the step's worktree was open), or
// else the first task's. A step cancelled or failed before its worktree keeps the branch it was
// claimed on and moves nothing.
export const threadBranch = (thread: string, steps: Step[]): string =>
    steps.findLast((step) => step.id !== thread && step.branch === branchOf(step.id))?.branch ??
    branchOf(thread);

// The pull request of the thread's branch, which a continuation pushes to while it is open.
export const branchPr = (thread: string, steps: Step[]): string | null => {
    const branch = threadBranch(thread, steps);
    return steps.findLast((step) => step.prUrl && step.branch === branch)?.prUrl ?? null;
};
