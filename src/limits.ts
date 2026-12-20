// Input limits in characters. The API enforces them and the MCP tool schemas declare the same ones,
// so this module imports nothing: the MCP process must not load the store.
export const NAME_MAX = 100;
export const TITLE_MAX = 200;
// A goal the manager names: short, as Cezar's (`cez-manager goal create --title`); the rest of the
// request goes into its purpose.
export const GOAL_TITLE_MAX = 160;
// A search: the skills.sh directory, a project's memory.
export const SEARCH_MIN = 2;
export const TASK_BODY_MAX = 20_000;
// A repository id, a skill reference or a workflow id.
export const REF_MAX = 200;
export const CRON_MAX = 100;
export const NOTE_MAX = 2000;
export const CONDITION_TEXT_MAX = 1000;
// A workflow: its description, a check's shell command, and the request the builder plans from.
export const WORKFLOW_DESCRIPTION_MAX = 500;
export const CHECK_COMMAND_MAX = 2000;
export const BUILD_REQUEST_MAX = 4000;
// MCP integrations of a repository: a name, every string of a configuration, the number of
// arguments, variables or headers, and how many integrations one step may choose.
export const INTEGRATION_NAME_MAX = 50;
export const INTEGRATION_VALUE_MAX = 2000;
export const INTEGRATION_ENTRIES_MAX = 50;
export const STEP_INTEGRATIONS_MAX = 20;
// Commands a repository lets agents run to check their work: one command and how many.
export const COMMAND_MAX = 200;
export const COMMANDS_MAX = 20;
// GitHub allows labels of up to 50 characters and repository descriptions of up to 350.
export const ISSUE_LABEL_MAX = 50;
export const PR_LABELS_MAX = 10;
// Workflows a project's agent steps may queue, and runs one step may queue.
export const AGENT_WORKFLOWS_MAX = 10;
export const STEP_RUNS_MAX = 10;
export const WORKTREE_SCRIPTS_MAX = 20;
export const SCRIPT_MAX = 32 * 1024;
export const SCRIPT_NAME_MAX = 120;
export const SCRIPT_TIMEOUT_MAX_S = 86_400;
export const SCRIPT_TIMEOUT_DEFAULT_S = 1800;
// How long a finished scratch run's folder stays for the Files tab.
export const SCRATCH_KEEP_DAYS = 7;
export const REPO_DESCRIPTION_MAX = 350;
export const PATH_MAX = 4096;
// An account name: a letter or digit, then letters, digits, _ . or -.
export const USER_NAME_MAX = 64;
export const USER_NAME = new RegExp(`^[A-Za-z0-9][\\w.-]{0,${USER_NAME_MAX - 1}}$`);
// Repository memory: a page slug, its one-sentence description, a section's text and the note ids
// it cites, sections per page, pages per repository, and the whole memory of a repository (titles,
// descriptions, headings and texts together).
export const MEMORY_SLUG_MAX = 64;
export const MEMORY_DESCRIPTION_MAX = 300;
export const MEMORY_SECTION_MAX = 10_000;
export const MEMORY_SOURCES_MAX = 50;
export const MEMORY_SECTIONS_MAX = 50;
export const MEMORY_PAGES_MAX = 200;
export const MEMORY_MAX = 1_000_000;
// Hits a search of a memory answers with, the best first.
export const MEMORY_SEARCH_HITS = 20;
// The cost report: how it groups and how many days back it reaches at most.
export const COST_GROUPS = ["day", "repo", "agent", "author", "model"] as const;
export type CostGroup = (typeof COST_GROUPS)[number];
export const COST_DAYS_MAX = 366;
// The changes of a job's branch: characters of the diff and files listed, cut beyond that.
export const DIFF_MAX = 200_000;
export const DIFF_FILES_MAX = 1000;
// A job's branch as the task page browses it: commits listed, files of its tree, characters of a file.
export const COMMITS_MAX = 200;
export const TREE_FILES_MAX = 10_000;
export const FILE_MAX = 200_000;
// Bytes of an image the task page shows; a larger one is only named as binary.
export const IMAGE_MAX = 2 * 1024 * 1024;
export const SKILL_TEXT_MAX = 100_000;
// Files attached to a task: bytes of one, how many, and how long an unused upload is kept.
export const UPLOAD_MAX = 5 * 1024 * 1024;
// An image a question shows from its run's folder, in bytes.
export const RUN_IMAGE_MAX = 10 * 1024 * 1024;
// A job's folder as the panel browses it: files listed, entries read before the walk stops, and
// bytes of one file served.
export const FOLDER_FILES_MAX = 5000;
export const FOLDER_ENTRIES_MAX = 50_000;
export const FOLDER_FILE_MAX = 25 * 1024 * 1024;
// Bytes of a job's .olimp-out/ OLIMP keeps when its folder goes; a file above FOLDER_FILE_MAX is
// never kept.
export const OUTPUTS_MAX = 100 * 1024 * 1024;
export const ATTACHMENTS_MAX = 10;
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const ATTACHMENT_NAME_MAX = 100;
// A memory source fetched from a link: its address and how long the fetch may take.
export const SOURCE_URL_MAX = 1000;
export const SOURCE_FETCH_MS = 30_000;
// The task composer: a model id, variants of one prompt, and the saved prompt templates.
export const MODEL_MAX = 64;
export const VARIANTS_MAX = 3;
export const TEMPLATES_MAX = 50;
export const TEMPLATE_LABEL_MAX = 80;
export const TEMPLATE_TEXT_MAX = 4000;
// The templates are one settings row.
export const TEMPLATES_BYTES_MAX = 60_000;
// A system prompt, global or a project's. The agent's command line caps the whole prompt at
// 128 KiB anyway, which the runner reports by name.
export const INSTRUCTIONS_MAX = 100_000;
// How long the MCP tool that watches the event stream waits at most, and how many events it keeps.
export const EVENT_WATCH_SECONDS_MAX = 60;
export const EVENT_WATCH_MAX = 200;

export const EMAIL_MAX = 254;
export const PARALLEL_MAX = 16;
export const TIMEOUT_MAX_MIN = 24 * 60;
// The free memory a job needs to start beside running ones: up to 1 TiB, 0 turns the check off.
export const MIN_FREE_MAX_MB = 1024 * 1024;
// A project's own settings: its system prompt shares the global one's limit; finished worktrees it
// keeps, secrets (name and value) and webhook receivers.
export const KEEP_WORKTREES_MAX = 50;
export const SECRETS_MAX = 50;
export const SECRET_NAME_MAX = 64;
export const SECRET_VALUE_MAX = 4000;
export const WEBHOOKS_MAX = 20;
export const WEBHOOK_URL_MAX = 2000;
// An agent's config file as the panel edits it.
export const AGENT_CONFIG_MAX = 200_000;

// Managers: what a person sets, and what the manager's own tools send.
export const MANAGER_INSTRUCTIONS_MAX = 20_000;
// A goal's purpose took in its instructions in migration 40, so it holds as much as both did.
export const MANAGER_GOAL_MAX = 4000 + 2 + MANAGER_INSTRUCTIONS_MAX;
export const MANAGER_PROJECTS_MAX = 20;
export const MANAGER_CHARACTER = /^[a-z][a-z0-9-]{0,31}$/;
// What a workspace's agent may watch a pull request for, and how many it watches at once.
export const WATCH_CONDITIONS = [
    "ci-green",
    "ci-failed",
    "mergeable",
    "conflicting",
    "review-submitted",
    "merged-or-closed",
] as const;
export const WATCHES_MAX = 30;
// A goal's opening brief: a few short lines for the plan, what it will ask and when it is done.
export const GOAL_BRIEF_LINES_MAX = 8;
export const GOAL_BRIEF_LINE_MAX = 300;
export const MANAGER_MESSAGE_MAX = 20_000;
export const MANAGER_REASON_MAX = 2000;
export const MANAGER_QUESTION_MAX = 1000;
export const MANAGER_OPTION_MAX = 80;
export const MANAGER_OPTION_NOTE_MAX = 300;
export const MANAGER_OPTIONS_MIN = 2;
export const MANAGER_OPTIONS_MAX = 6;
export const MANAGER_MESSAGES_PAGE = 50;
export const MANAGER_MESSAGES_MAX = 200;
// Tasks one turn of a manager may start or continue, so a text it read cannot fan out.
export const MANAGER_TURN_TASKS_MAX = 5;
// Goals one turn of a manager may create.
export const MANAGER_TURN_GOALS_MAX = 3;
// Goals of a space: what a goal's agent keeps in mind in every turn of the goal, a few short
// entries by key.
export const GOAL_MEMORY_MAX = 40;
export const GOAL_MEMORY_TEXT_MAX = 280;
export const GOAL_MEMORY_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const GOAL_STATES = ["open", "paused", "done"] as const;
// A goal done once (One-off) or kept going (Recurring), as in Cezar.
export const GOAL_KINDS = ["once", "ongoing"] as const;
// A workspace: its state, how much it does alone, what the panel notifies of, what becomes of a
// ready pull request, and the agents it falls back on after the first. Its shared memory takes
// as many entries as a goal's.
export const SPACE_STATES = ["active", "paused"] as const;
export const SPACE_AUTONOMY = ["ask", "routine", "all"] as const;
export const SPACE_NOTIFY = ["decisions", "everything", "off"] as const;
export const SPACE_MERGES = ["off", "card", "auto"] as const;
export const SPACE_FAILBACK = ["auto", "manual"] as const;
export const SPACE_BACKUPS_MAX = 3;
