# Architecture

## Modules

- `src/store.ts`: the entry point to the database: `Store` is the SQLite class and
  `Store.open(home)` opens it. The rest of the code names it only as `Store` (see
  [Database](#database)).
- `src/db/database.ts`: the types the database stores and returns.
- `src/db/sqlite.ts`: SQLite through the built-in `node:sqlite`, WAL mode, one file in
  `OLIMP_HOME`, with the adoption of databases from before numbered migrations.
- `src/db/migrations.ts`: the numbered migrations, each with its SQL script.
- `src/db/rows.ts`: rows to objects (workflow definitions saved before stage 5
  get `integrations: []` on their agent nodes when read), ids and the SET clause of a patch.
- `src/agents.ts`: the agent runner interface, one entry per coding agent (`claude`, `codex`): the
  binary, its arguments and extra environment for a prompt, a working directory and the step's
  MCP servers and the repository's commands. How MCP servers and commands reach an agent differs
  per agent, so it lives here.
- `src/sandbox.ts`: what an agent may see and run: the allowed environment of an agent process
  (with an account's `HOME` for its steps), `OLIMP_AGENT_ENV`, and the validation of a
  repository's commands.
- `src/users.ts`: accounts: roles, tokens and their SHA-256 hashes, the account directories in
  `OLIMP_HOME` and the `HOME` of an account's agent step, with the check of its agent login.
- `src/agent-login.ts`: `pnpm agent-login <claude|codex> [login]`: asks the API whose `OLIMP_TOKEN` it is
  and starts the agent CLI interactively with that account's `HOME`; it never opens the database.
- `src/proc.ts`: child processes: OLIMP's own tools (git, gh) get its environment without the
  database URLs, an agent only the environment the runner gives it. An agent runs in a process
  group of its own, its stdout read line by line; a timeout or a cancel stops the group (SIGTERM,
  SIGKILL after 5 seconds), and `main.ts` kills every group still running when OLIMP stops.
- `src/trace.ts`: reading an agent's JSON lines (Claude's `stream-json`, Codex's `exec --json`)
  into events, the final answer and usage; the event limits and the retention purge.
- `src/bus.ts`: the in-process event bus and `publishing(store, bus)`, the store that publishes
  every change of a task, a run or an agent event once it is stored.
- `src/integrations.ts`: MCP integrations of a repository: the `stdio` and `http` configurations,
  their validation (names, `${NAME}` references, the `Authorization` rule), the variables a
  configuration refers to and their expansion for agents that do not expand them.
- `src/issues.ts`: GitHub issues as a task source: the poll of every repository with issues
  switched on and the timer that runs it.
- `src/github.ts`: a project's issues and pull requests through `gh` for the panel, a pull
  request's merge state from GitHub's `mergeStateStatus` and checks, merging pinned to the head
  SHA, labels on the pull requests OLIMP opens (the agent's `OLIMP:TYPE` marker read and taken
  off its answer) and the auto-merge poll.
- `src/changes.ts`: what a job's branch changes against the default branch, read from the clone
  with git (no fetch): changed files with line counts and the unified diff, both capped; the
  branch's own commits, one commit's diff, the files of its head and one file's content.
- `src/web.ts`: serving the built panel from `web/dist`: content types, cache headers, the fallback
  to `index.html` for panel routes and the panel's security headers.
- `web/`: the web panel (Vite, React 19, Tailwind 4), a client of the REST API (see
  [Web panel](#web-panel)).
- `src/clones.ts`: where a repository works and how it gets there through the installation's
  `gh`: its own folder (a local one the admin picked, or a clone in `OLIMP_PROJECTS`), OLIMP's
  clone in `OLIMP_HOME/repos/` for one registered before folders, clones of skills repositories in
  `OLIMP_HOME/skills/`, fetched on every use (a skills repository: see [Skills](#skills)); registering a project, which fetches or clones it
  first; new repositories through `gh repo create` (with a README or from a template); the `gh`
  account and its organizations; the folder picker, which lists only visible subfolders inside
  `OLIMP_BROWSE_ROOT` and resolves symlinks before checking.
- `src/jobs.ts`: what every job shares: the jobs running now with their `AbortController`s
  (cancelling them, and their count for the self-update), the claim of a queued job, its final
  status after an error or a cancel, and the runs `parked` with their worktree kept.
- `src/worktrees.ts`: a job's worktree (or the project's checkout, a folder without git, or a
  scratch run's folder in `OLIMP_HOME/scratch/`, removed by age, not by `keepWorktrees`) from
  creation to removal: the project's setup and cleanup scripts, the finished worktrees a project
  keeps and the reopening of a parked run's. It owns the worktree's `.olimp/` directory: the check
  that the repository has none and the `info/exclude` entry.
- `src/terminals.ts`: a task thread's interactive shells (see [Terminal](#terminal)): one PTY each
  through the optional `@lydell/node-pty`, the scrollback, the host's shells, the process table
  that names a tab and stops its tree, and the addresses printed in the output.
- `src/project-commands.ts`: the commands a worktree's `package.json` and `Makefile` offer the
  terminal's Run menu.
- `src/preview.ts`: the Preview's proxies (see [Preview](#preview)): one listener per app, the
  script it adds to pages and the WebSocket splice.
- `src/agent-step.ts`: one agent step, the same for a task and a workflow node: the prompt, the
  CLI call (retried when Claude's login refresh collided with another Claude process), its trace
  events, the knowledge base's MCP server and token when the project has it on, and the `.olimp/`
  cleanup after it; also `askAgent`, one answer outside any worktree.
- `src/pull-requests.ts`: the commit, push and pull request that end a task or a workflow's PR
  node, with the line counts of the change and the account that asked for it.
- `src/references.ts`: the state of the pull requests and issues of tasks and runs on GitHub (see
  [Pull request and issue states](#pull-request-and-issue-states)): one GraphQL query per
  repository and its parser, the background read (`startReferences`) and `readPull`, a read of one
  pull request that stores it. `src/refs.ts` holds what the store shares with it: the key and
  address of a reference and when one is settled.
- `src/now.ts`: a project's Now page (see [Now](#now)): the items worked out from the stored
  tasks, runs, reads and pull request states (`nowItems`), what an account dismissed and snoozed
  laid over them (`nowList`), both read by `projectNow`, and the clock that ends snoozes
  (`startNowClock`).
- `src/managers.ts`: managers (see [Managers](#managers)): the loop of turns per workspace in this
  process (one at a time, one chat a turn, a queue, Stop), the look with its cost brake, the prompt
  of a goal's chat or the workspace's, the resume and the new session after a lost one, the cards
  a person decides and the questions, the clock (`startManagers`) and the workspace's folders with
  the turn's token file. `src/api/spaces.ts` holds the routes for people (`/api/spaces`,
  `/api/goals`), `src/api/space-agent.ts` the narrow route a workspace's agent calls with its
  token; `src/mcp/spaces.ts` and `src/mcp/managers.ts` the tools.
  `src/say.ts` reads where each request of a message in a workspace's own chat goes (pure rules,
  tested in `test/say.test.ts`), and `src/api/say.ts` does it ("Say something" in [Managers](#managers)).
- `src/workflow-runner.ts`: a workflow run walks its graph with a plain `switch` on the node type,
  parks while it waits and is woken by an answer, CI, its children or a timeout (`startWaits`); a
  task or run that ends wakes the run waiting for it.
- `src/runner.ts`: runs a task (worktree, agent with its skill, commit, push and PR, cleanup, with
  threads, dispatch and subtasks) and the worker that takes up to the parallel limit of tasks and
  workflow runs at once.
- `src/memory.ts`: repository memory: slug and text rules shared with the API, the search, the
  graph, and the knowledge base of an agent step: its token, its `olimp-memory` server and the
  paragraph of its prompt.
- `src/workflow-graph.ts`: the workflow graph shared with the panel: node types, ports, outputs,
  validation, the walk through ports and loops, templates, the layout, import of older workflow files and
  the built-in templates.
- `src/workflows.ts`: the field validation of a definition on save.
- `src/workflow-nodes.ts`: what the check, if, git and GitHub nodes and the webhook and mail nodes do.
- `src/workflow-builder.ts`: a workflow planned by the project's agent from a description.
- `src/skills.ts`: skills repositories: registration and removal, the skill list read from the
  clone, resolving a skill name, and copying a skill into a task's worktree.
- `src/settings.ts`: the settings the panel changes (parallel jobs, agent time and idle limits, the
  free memory a job needs to start, the projects and browse folders): checked, saved in the `settings` table as JSON and applied to the running
  configuration at once; the environment gives the defaults, and a saved value that no longer holds
  (a folder that is gone) falls back to it with a warning at start.
- `src/liveness.ts`: OLIMP's signs of life for systemd and the log. Under the service
  (`NOTIFY_SOCKET` set) it tells systemd it is ready once the API listens and then sends `WATCHDOG=1`
  every 15 seconds from a timer on the event loop, through `systemd-notify` (Node cannot write to a
  datagram socket), so a stuck loop gets the service killed by `WatchdogSec=` and started again; the
  variables are taken out of the environment before anything spawns, so no agent speaks for OLIMP.
  Every 10 seconds it samples the event loop delay (`perf_hooks.monitorEventLoopDelay`) and
  MemAvailable, warns in the log at most once a minute when p99 passes 1 second or less than 1 GB
  is available (with OLIMP's RSS and running jobs), and logs the service's memory limit at start,
  or, when `OLIMP_MEMORY_MAX` asked for one, that the user manager has no memory controller
  delegated.
- `src/machine.ts`: the machine for the panel (host, user, CPU use since the previous call, memory
  with MemAvailable, load, cores, OLIMP's own process and its event loop delay), the installed agents with their versions and whether the
  caller is logged in, and OLIMP's version: the git checkout it runs from, a check of `origin` at
  start and every six hours, and the self-update (see [Version and update](#version-and-update)).
- `src/cron.ts`: the five-field cron parser and matcher, without a dependency.
- `src/limits.ts`: input limits shared by the API checks and the MCP tool schemas; it imports
  nothing, so the MCP process stays a thin client.
- `src/scheduler.ts`: every minute queues the tasks of due automations.
- `src/api.ts`: REST API on loopback, with the host, origin and content-type checks and, once
  accounts exist, the token check, the event stream (`GET /api/events`) and the error format; it
  asks the route modules in `src/api/` in turn, one per domain (users, projects, GitHub, system,
  agents, project settings, integrations, memory, skills, tasks, automations, workflows, managers,
  the panel's sign-in and a dispatched task's subtasks), each a `…Route` function that answers or returns
  `undefined` for a path not its own; the input checks several of them share are in
  `src/api/shared.ts`. `src/main.ts` refuses `OLIMP_PUBLIC_HOST` without accounts, wraps the store
  with the bus and starts the API, the worker, the scheduler, the issue poller and the event purge.
  In a terminal it ends with `src/banner.ts`: the mark in half blocks beside the address, the
  database, accounts and agents; in a log (stdout not a TTY) the same facts are plain lines.
- `src/mcp.ts`: MCP server on stdio, a thin client of the API; it sends `Accept-Language` from
  `OLIMP_LOCALE` and `Authorization: Bearer` from `OLIMP_TOKEN`. With `OLIMP_STEP_TOKEN` it is an
  agent step's `olimp-memory` server: only the memory and note tools, the token in `x-olimp-step`. With `OLIMP_MANAGER_TOKEN_FILE` it is a manager's server: only its tools, the token in `x-olimp-manager`. The tools live in `src/mcp/`, one
  module per domain (projects, project settings, GitHub, integrations, tasks, workflows,
  automations, skills, memory, users, agents, system), each a `register…Tools` function given
  the server and the API client; the schemas several of them share are in `src/mcp/shared.ts`.
- `src/openapi.ts`: the OpenAPI 3.1 description at `/api/openapi.json`. It registers the MCP tools
  on a recording server and runs each handler with a marker for every argument, so each operation's
  path, query and body are what the tool sends and its schemas are the tool's zod schemas; two tools
  on one method and path are one operation with alternative bodies. The panel shows it with Scalar
  at `/docs/api`, loaded only with that page and in the panel's colours; `src/docs.ts` prints it in
  the terminal for `olimp docs`.
- `src/i18n.ts` and `messages/{en,pl}.json`: text shown to users. The catalogs use the next-intl
  format (nested keys, `{name}` placeholders), so the panel reads the same files through `use-intl`
  (its texts under `web`); `t(locale, key, params)` is typed against `en.json`, and the locale
  comes from `Accept-Language` (fallback `en`).

## Error format

Every API error is JSON `{ "error": "<message>", "code": "<key>" }`. `code` is the catalog key
(e.g. `repo.notRegistered`, `skill.unknown`, `automation.invalidCron`, `request.notFound`) and
stays stable; `error` is the message in the request's locale. Unexpected failures are
`request.internal` with the raw cause (git, gh, database output) inside the message, untranslated.
The task `error` and `log` fields are raw output too.

## Data model

- `users`: `id` (12 hex characters), `name` (unique), `role` (`admin` or `member`), `created_at`.
- `tokens`: `id`, `user_id` (a foreign key to `users`), `hash` (unique: the SHA-256 hex of the
  token, never the token), `created_at`.
- `repos` (projects): `id` (a short slug from the folder's name, `[a-z0-9-]`, `-2` when taken;
  migration 9 turned the `owner/name` ids of all tables into slugs: the repository name, or
  `owner-name` when two share it), `github` (`owner/name` on GitHub, null for a local project;
  migration 9), `default_branch` (`""` for a folder without git), `added_at`, `issue_label` (the label of issues
  that become tasks, null when issues are off), `issue_author` (the account that switched issues
  on, whose tasks they become; migration 5), `commands` (JSON list of the shell commands agents check
  their work with, null for none; migration 4), `path` (the folder the repository works in; null for one
  registered before migration 7, which keeps OLIMP's clone in `OLIMP_HOME/repos/`), and from
  migration 17 three JSON columns, null for none: `settings` (the project's system prompt, where a
  task works by default, how many finished worktrees stay), `secrets` (name to a value sealed with
  `OLIMP_HOME/auth.key`) and `webhooks` (receivers with a sealed address and, for ntfy, an
  optional sealed `token`, absent in older rows). The last two never appear in a `Repo`: the
  store reads them on their own, so no project listing carries them.
- Every table of things people make (`tasks`, `automations`, `workflows`, `workflow_runs`,
  `notes`, `memory_pages`, `memory_sections`) has `author`: the account id, null without accounts
  and for rows from before migration 5. No foreign key: a deleted account stays the author.
- `skill_sources`: `id`, `default_branch`, `added_at`, for skills repositories.
- `integrations`: primary key `repo` and `name` (`[\w-]{1,50}`), `kind` (`stdio` or `http`),
  `config` (JSON: `command`, `args`, `env`, or `url`, `headers`; values of `env` and `headers`
  hold `${NAME}` references, never secrets), `created_at`, `updated_at`.
- `tasks`: `id` (12 hex characters), `repo`, `title`, `body`, `agent` (`claude` by default or
  `codex`), `skill` (`owner/repo:name` or null), `integrations` (JSON list of integration names of
  the repository, `[]` by default), `automation` (id of the automation that queued it, or null;
  kept after the automation is deleted), `issue` (the GitHub issue number or null; a unique
  index on `repo` and `issue` keeps one task per issue), `review_pr` and `review_sha` (the pull
  request a review task reviews and the head the poll queued it for; a unique index on `repo`,
  `review_pr` and `review_sha` keeps one review per head, while a retry or continuation copies
  only `review_pr`; migration 23), `thread` (the first task of the thread a
  continuation belongs to, null for a first task; indexed with `created_at`), `retry_of` (the task
  it retries), `status` (`queued`, `running`, `done`, `failed`, `cancelled`), `branch`, `pr_url`,
  `error`, `log` (the agent's final answer, or the last 100 kB of its raw output when it gave
  none), usage (`turns`, `cost_usd`, `input_tokens`, `output_tokens`, `duration_ms`; null until an
  agent ran, `cost_usd` null for Codex; `input_tokens` counts the cache too, and
  `cache_read_tokens` and `cache_write_tokens` are its share, null before migration 21; the panel
  shows the input without the cache and the split on hover), `archived_at` (set while the task is archived; migration
  8), `lines_added` and `lines_deleted` (what the task's own commit adds and deletes, counted
  before it is made; null in a folder without git and for tasks before migration 12), `session_id`
  (the agent's session after the task's step, which a continuation on Claude resumes; migration
  20), `effort` (the level it asked for, null for the agent's default) and `used_effort` (the level
  its step ran at; both migration 27), timestamps.
- `task_pins`: primary key `user_id` and `task` (a foreign key to `tasks`), `created_at` (the pin
  order): an account's pinned tasks; `user_id` is `""` for the installation while there are no
  accounts (migration 8).
- `job_reads`: primary key `user_id`, `kind` (`task` or `run`) and `job`, `read_at`: the tasks
  and runs an account has read, `""` for the installation; a finished one without a row is
  unread. No foreign key, since `job` points at either table. Migration 12 marks everything
  finished before it as read for the installation and every account.
- `automations`: `id`, `name`, `cron`, either the task template (`repo`, `title`, `body`,
  `agent`, `model` and `effort` (migration 27), `skill`, `integrations`) or `workflow` (the other
  side null), `enabled`, `last_run_at` (last job
  queued, by schedule or by hand), `last_slot` (internal: the last scheduled minute claimed, as UTC
  ISO), `created_at`, `builtin` (`weave` or `lint` for a project's memory upkeep, else null; unique
  with `repo`).
- `workflows`: `id`, `name`, `description`, `repo` (registered), `definition` (JSON, normalised, with skills
  resolved to `owner/repo:name` and agent node integrations checked against `repo`),
  `created_at`, `updated_at`.
- `workflow_runs`: `id`, `workflow` (kept after the workflow is deleted), copies of the workflow's
  `name`, `repo` and `definition` taken when queued, `automation` (or null), `retry_of`, `thread`
  (the thread's first run for a continuation, migration 22, indexed with `created_at`), `agent`,
  `model` and `effort` (what the user who started or continued it picked, null for the project's;
  migration 27), `status`
  (`queued`, `running`, `waiting`, `done`, `failed`, `cancelled`), `parent_run` (the run whose
  sub-workflow node started it), `state` (JSON: node outputs, loop counters, sessions, transitions
  and what it waits for), `current_node` (null when done), `steps`
  (JSON: per node reached `node`, `type`, `status` (`running`, `done`, `failed`, `cancelled`),
  `startedAt`, `finishedAt`, `log` (last 20 kB), `error`, and for an agent step its `agent`,
  `model`, `effort` and usage), `branch`, `pr_url`, `error`, usage (the sum of its agent steps), timestamps. The list
  endpoint leaves out `definition` and `steps`.
- `agent_events`: `seq` (integer primary key, the order), the source (`task`, or `run` and `node`),
  `position` (order within the step), `kind` (`text`, `tool`, `result`, `error`), `summary` (at
  most 500 characters), `created_at` (indexed for the retention purge). No foreign keys, like
  notes; rows older than 30 days are deleted.
- `notes`: `seq` (integer primary key, the insertion order: notes of one step share
  `created_at`), `id` (unique), `repo` (registered), `text` (at most 2000 characters), the source:
  `task` (task id), or `run` and `node` (workflow run and its agent node), all three null for a
  note added through the API; `created_at`. No foreign key to tasks or runs: a note outlives them.
- `memory_pages`: primary key `repo` (registered) and `slug`, `title`, `description`, `kind`
  (`page` or `hub`), `version` (from 1, raised by every change of title, description or kind), the
  source of the last change (`task`, or `run` and `node`, all null for the API), `created_at`,
  `updated_at`.
- `memory_sections`: `id`, `repo` and `page` (a foreign key to the page), `position` (order on the
  page), `heading` (unique on the page), `body`, `version` (from 1, raised by every change), the
  source of the last change as above, `updated_at`.
- `memory_sources`: `section`, `note`, `position`: the notes a section cites, in order. No foreign
  key to `notes`, so deleting a cited note leaves the id in the section. A note no section cites is
  unwoven.
- `github_refs` (migration 28): the last known state of a pull request or issue, by `ref`
  (`owner/name#number` in lower case: GitHub ignores the case of names, and issues and pull
  requests share the numbers), `github`, `kind` (`pr` or `issue`), `number`, `url`, `state`
  (`open`, `draft`, `merged`, `closed`), `title`, and for a pull request `checks`, `review`,
  `merge_state` and `merged_at`; `checked_at` is the last read that succeeded. No foreign key: a
  row is found from a task's `pr_url`, `review_pr` or `issue` (with its project's `github`) or a
  run's `pr_url`, and the store adds it to each task and run it reads as `refs`. `changed_at`
  (migration 29) is since when it is as the Now page sees it: for a pull request since when
  `asks` holds, for an issue since when its state does. `asks` (migration 32) is what an open
  pull request last asked of a person (`askOf` in `src/refs.ts`: `ready`, `failing`,
  `conflict`, `none`); `closed_at` (migration 32) is GitHub's time a pull request was closed
  without merging, null for any other state and for one closed before OLIMP read it.
- `now_marks` (migration 29): what an account dismissed or snoozed on a project's Now page:
  `user_id` (`""` without accounts), `item` (the item's key), `repo`, `until` (null for a
  dismissal, else when the snooze ends), `created_at`; the primary key is
  `(user_id, repo, item)`, so two projects on one GitHub repository keep their own marks of its
  pull requests, and an account keeps at most 500.
- Managers (migration 34, which replaced the tables of migrations 30 to 33 and moved their rows,
  see [Managers](#managers)). No foreign keys: deleting a workspace or a goal deletes its rows in
  one transaction.
  - `spaces`, a workspace: `id`, `name`, `instructions`, `projects` (JSON list of `{repo, access}`,
    `access` `write` or `read`), `agent`, `model`, `effort`, `author` (the owner), `session_id`
    (the session of its own chat and checks), `seen_keys` (JSON list of the Now keys its last
    check saw), `failures` (failed checks in a row), `checked_at`, `follow_up` and `cancel_any`
    (migration 40), `closed_at` (migration 41: since when a workspace was closed before
    workspaces stopped closing; resuming it clears it), `turn_kind` (`chat`, `check` or `followup`), `turn_goal` (the goal whose chat
    the turn answers, null for
    the workspace's own), `turn_started_at` and `turn_messages` (JSON list of the messages the
    turn took; the four only while a turn runs), `created_at`, `updated_at`. No token: each turn
    makes its own, see below. `cadence` and `next_check_at` stay, unused, since migration 40:
    no clock wakes a workspace.
  - `goals`: `id`, `space`, `title`, `purpose`, `kind` (`once` or `ongoing`), `autonomy`,
    `merges` and `notify` (the goal's own setting, null to follow the workspace; these four since
    migration 40), `state` (`open`, `paused`, `done`), `session_id` (its chat's session),
    `state_changed_at`, `created_at`, `updated_at`. `instructions` and `character` stay, unused:
    migration 40 put a goal's instructions at the end of its purpose and made a `closed` goal
    `done`, with its cards and notices (migration 41 made a `closed` workspace `paused`).
  - `goal_memory`: primary key `goal` and `key`, `text`, `author` (the person, null for the agent),
    `by_agent`, `updated_at`; at most 40 entries a goal (`GOAL_MEMORY_MAX`), checked in the
    transaction that writes one.
  - `space_messages`: `seq` (integer primary key, the order), `id`, `space`, `goal` (null for the
    workspace's own chat), `role` (`person`, `manager`, `answer`, `event`, `followup`, `notice`),
    `text`, `notice` (`failed`, `stopped`, `interrupted`, `quiet`, `unanswered`, `state` and
    `agentState` for a goal's new state, the text, `brief`, `task`, `watch`), `ref` (the question
    an answer answers, the card an event is about, the card whose approval changed the state, the
    task or watch a follow-up is about), `author`, `status` (`queued` until a turn takes it, then
    `taken`; null for what the agent and OLIMP write), the turn's `cost_usd`, `input_tokens`,
    `output_tokens`, `duration_ms` and `tools` (a JSON list of its tool calls) on an answer,
    `important` and `headline` (migration 40: an answer the agent marked to notify), `created_at`.
  - `space_cards`: `id`, `space`, `goal`, `kind` (`merge`, `automation`, `goal`, `move`,
    `cleanup`, `handoff`), `repo` (`""` for a goal or a move), `target` (the pull request's
    `owner/name#n` in lower case, `automation:<id>`, `goal:<id>`, `task:<id>`, `split:<goal>`,
    `cleanup:<goals>` or `handoff:<from>:<to>`), `title`, `reason`, for a merge `number`, `url`,
    `sha` and `method`, for an automation `automation` and `version` (its settings' fingerprint),
    for a goal `state` (`paused` or `done`), for a move `task` and `to_goal` (null: under none;
    these three since migration 37), and since migration 40 `new_goal`, `message` and `body` (a
    split's new goal and the request it passes on, a hand-off's goal and first message), `goals`
    and `mode` (a clean-up's), `to_space` (a hand-off's), `status` (`pending`, `approved` while OLIMP
    carries it out, `rejected`, `dismissed`, `done`, `failed`), `closed` (why it closed by itself:
    `merged`, `closed`, `headChanged`, `changed`, `gone`, `replaced`, `settled` when it is so
    already), `error`, `decided_by`, timestamps; a
    partial unique index on `space` and `target` over `pending` and `approved` keeps one undecided
    card per target in a workspace, whichever goal it serves.
  - `space_questions`: `id`, `space`, `goal`, `question`, `options` (JSON list of `{label,
    description}`), `answer`, `answered_by`, `answered_at`, `created_at`.
  - `space_tasks`: primary key `space` and `task`, `goal` (null: followed, not filed under a goal
    yet), `started` (1 for a task its agent started, 0 for one it follows), `told` (migration 40:
    the settled state the workspace was last told of, so each end is told once; the migration and
    a new row start from the task's state now), `created_at`.
  - `space_watches` (migration 40): a pull request the agent watches, `id`, `space`, `goal`,
    `repo`, `number`, `conditions` (JSON list), `fired` (JSON map of each condition to the head it
    fired at), `checked_at`, `created_at`; unique on `space`, `repo` and `number`.
  - `goal_automations`: primary key `automation` (migration 35: an automation serves one goal, so
    pausing a goal never reaches another workspace's; of earlier links the oldest stayed, and one
    to a goal that is not open turned its automation off), `space`, `goal`, `paused_with_goal` (1
    when leaving `open` turned it off), `created_at`.
  - `space_routes` (migration 36): what became of each request of a person's message in a
    workspace's own chat, `id`, `space`, `message`, `part` (the request's place in the message),
    `text`, `kind` (`answer`, `added`, `task`, `goal`, `passed`, `asked`), `goal`, `task`,
    `question` (an `asked` one's), `choices` (its options' moves in their order: `goal`, `add`,
    `task`), `moved`, timestamps. Deleting a goal leaves its routes without the goal.
  - `space_seen` (migration 38): what a person read in each chat and when they last opened a
    workspace, per account, so a second browser or the phone knows it too: primary key `user_id`
    (`""` without accounts), `space` and `goal` (`""` for the workspace's own chat, whose row also
    holds the visit), `seq` (the newest message read; it only grows, and never past the chat's
    newest message), `visited_at`, `updated_at`. Deleting an account, a workspace or a goal deletes
    its rows. The migration starts each owner with every chat read (the marks were in the browser
    before) and indexes `tasks` and `workflow_runs` by `automation`, for the routines.
- `schema_migrations`: `version`, `applied_at`, one row per migration applied.

Skill files live only in the clones under `OLIMP_HOME/skills/`, never in the database.

## Database

**SQLite only.** OLIMP keeps its data in SQLite, `olimp.db` in `OLIMP_HOME`, through the built-in
`node:sqlite` in WAL mode (the maintainer's decision: MySQL and MariaDB were dropped, since
production runs on SQLite and a second database cost a second set of migrations and CI jobs).
`SqliteDatabase` (`src/db/sqlite.ts`) is everything the API, the runner, the scheduler and the
issue poller ask of the database; `src/store.ts` names it `Store`, and `Store.open(home)` opens
the file, applies the migrations and gives it back. `main.ts` logs its `description` (`SQLite
<path>`). Before anything else `main.ts` refuses to start while `OLIMP_DATABASE_URL` is set
(`databaseUrlProblem` in `src/config.ts`), without repeating the URL: an installation that used
MySQL must not come up on an empty SQLite database as if its data were gone.

There is no `Database` interface: by the rule in AGENTS.md an interface appears only with a second
implementation. What stayed from the two databases, and why:

- The methods return Promises though `node:sqlite` is synchronous. Making them synchronous would
  change every caller, and an `await` between two calls is where other requests may run, which
  the callers already account for.
- The record types (`Task`, `Repo`, `User`…) stay in `src/db/database.ts`, apart from the class:
  the panel imports them with `import type`, and `src/db/rows.ts` turns rows into them (numeric
  columns through `Number()`), with ids and the SET clause of a patch.
- `creationTime()` in `src/db/rows.ts`: SQLite promises no order for two jobs with the same
  `created_at` either, so each job gets a millisecond after the previous one's and the queue keeps
  the order they were added in.

**Atomic operations are whole methods.** There is no transaction API outside the class. The
methods that must be atomic are `runAutomation` (claim the slot and queue the job),
`failInterrupted`, `addNotes`, `createIssueTask`, `addMemorySection` and `updateMemorySection`
(the section with its citations), `createUser` (the account with its first token; with `first`,
only while there is no account), `deleteUser` (with its tokens, never the last admin) and each
migration. Memory writes check the version in the same statement (`UPDATE … WHERE version = ?`),
so of two writes from one version only one succeeds.

`node:sqlite` is synchronous and all requests share one connection, so a transaction must never
span an `await`, or another request would run inside it (and be rolled back with it). Each atomic
method goes from `BEGIN IMMEDIATE` to `COMMIT` without yielding; the type of `transaction()`
refuses a callback that returns a Promise, which would commit before its work ended. A task from
an issue is a single `INSERT … ON CONFLICT DO NOTHING`.

**Numbered migrations.** `MIGRATIONS` in `src/db/migrations.ts` is an ordered list that is never
reordered or rewritten; each entry has a `version` and its SQL script. On open the store creates
`schema_migrations` if needed and applies, in order, every migration whose version is missing, in
one transaction together with its row; a restart applies nothing.

1. The stage 5 schema (every table and index, `IF NOT EXISTS`).
2. `notes` rebuilt with the explicit `seq` column, copied from `rowid`, so the order of notes no
   longer depends on `rowid`.
3. Repository memory: `memory_pages`, `memory_sections` (unique index on `repo`, `page`,
   `heading`) and `memory_sources` (index on `note`). Existing notes stay as they are and are all
   unwoven until a section cites them.
4. `repos.commands`.
5. Accounts: `users`, `tokens`, `author` on the tables above and `repos.issue_author`. Existing
   rows keep a null author and the database has no account, so OLIMP goes on working as before
   until someone creates the first one.
6. Trace and threads: usage columns and `retry_of` on `tasks` and `workflow_runs`, `tasks.thread`
   with its index, and `agent_events`. Existing tasks and runs keep null usage and each task is a
   thread of its own.

A database from before numbered migrations (stages 0 to 5) has tables but no
`schema_migrations`. Inside migration 1 the store first brings its existing tables up to the
stage 5 schema, the way the old start-up checks did (`PRAGMA table_info`, `ALTER TABLE ADD
COLUMN`, and the one-time rebuild of the stage 2 `automations` table whose template columns were
`NOT NULL`), then migration 1 creates whatever tables and indexes are missing and records version
1; migration 2 follows. No row is lost.

## Skills

A skills repository has the skills.sh layout: a folder `<name>/SKILL.md` up to five levels deep
(`skills/<name>`, `skills/<group>/<name>`, `plugins/<plugin>/skills/<name>`), the shallowest one
of a name winning; the directory name is the skill's name and the frontmatter gives its
`description`. A source reads the branch given when it was registered, the remote default branch
otherwise. Registering a source, `POST /api/skill-sources/refresh` (the panel's Refresh) and
every run that uses one of its skills fetch the clone and reset its checkout to that branch.
Listing skills, and resolving a task's or automation's skill to `owner/repo:name`, read the clone
as last fetched, so a list never waits on GitHub; only a source without a clone yet is fetched
then. A source that cannot be fetched is logged and left out of the list, so it does not hide the
other sources; the refresh names it in its error.

`DELETE /api/skill-sources/:owner/:name` removes the `skill_sources` row and the clone under
`OLIMP_HOME/skills/`. Tasks and automations keep their `skill` (`owner/repo:name`): nothing
resolves it again until the run, which then fails with "skill source … is not registered", the
same way as a skill that disappeared from its source.

Skills from the agent's HOME (the author's account, or `HOME` of the installation without
accounts) need no source: `~/name` is the account's own in `~/.claude/skills/<name>`, and
`claude.ai/name` one that Claude Code synced from claude.ai into `~/.claude/skills/synced/<id>/`
(the first folder of a name wins). The API resolves and lists them in the caller's HOME, the
runner copies them from the author's HOME the same way as a source's skill, following a linked
folder. `POST /api/own-skills`, `PUT` and `DELETE /api/own-skills/:name` write only real folders
and files there (a linked one is `409 skill.notEditable`) and need a `description` in the
frontmatter. A workflow or automation with `~/name` run by another account fails like a skill
that disappeared from its source.

`GET /api/skill-search?q=` passes the query to skills.sh's `/api/search` (the one `npx skills find`
uses, without a documented contract) and keeps only hits whose source is `owner/name` and whose
skill id is a valid skill name; a failed call is `502 skill.searchFailed`.

When a task has a skill, the runner copies the skill's folder to `.olimp/skills/<name>/` in the
worktree (see `.olimp/` below) and starts the prompt with "Start by reading
.olimp/skills/<name>/SKILL.md and follow that skill". Nothing about the agent call changes, so
Claude and Codex get the skill the same way.

A project skill (`./name`) is looked up in the repository itself, in `.claude/skills/`,
`.agents/skills/` and `skills/` in that order. Creating the task checks the project's checkout;
the run finds it in the worktree and points the agent at it there, without a copy.

The panel's Skills page of a project (`/project/<id>/skills`) is a list beside a detail. The list
reads `GET /api/skills?repo=`, filters it by text and source, and groups it by `source`: the
project's own (`.`), one group per team source (`owner/repo`; with `teamSkills` off a note pointing
to the setting instead), and the account's (`~` and `claude.ai`). Refresh calls
`POST /api/skill-sources/refresh`. The chosen skill (`?skill=<id>`, else the default, else the
first) shows the project's workflows and automations that name it and its `GET /api/skill`
without the frontmatter; the default skill is set and cleared with the same `PATCH …/settings` as
Project settings → Tasks, and "New task" opens `/tasks/new?repo=<id>&skill=<id>`, which takes a
skill's id in any of its forms.

## The `.olimp/` directory

Every agent step gets a fresh `.olimp/` in the worktree for its skill copy:

1. Right after `git worktree add`, before OLIMP writes anything, a repository whose checkout
   already has `.olimp/` fails the task or run with "the repository already has .olimp/" rather
   than mixing its files with OLIMP's (checked once per worktree).
2. Before each agent step the runner creates `.olimp/` and adds `/.olimp/` to the clone's
   `info/exclude` (`git rev-parse --git-path info/exclude`, shared by its worktrees), so `git
   status` and `git add -A` never see it, also while the agent runs.
3. After each agent step, done or failed, the runner removes `.olimp/`, so the next step starts
   with an empty one and nothing of it reaches a commit.

## Notes

Notes carry what agents and people learned about a project to later tasks there: raw, never
changed, the sources of its memory (below). They belong to the project, and every task in it with
the knowledge base on reaches all of them.

- **Writing.** An agent step adds a note with `olimp_add_note` of its `olimp-memory` server, with
  the step as its source (the task, or the workflow run and node, and its author), at most 2000
  characters; the prompt asks for lasting knowledge of the project, not state that changes (the
  current roadmap stage, what is merged, commit hashes, dates).
- **Managing.** `GET /api/notes?repo=` lists the newest 500 notes, `POST /api/notes` adds one to
  a registered repository (2000 characters at most), `DELETE /api/notes/:id` removes one.

## Repository memory

The memory organises what agents and people learned about a repository the way a Jarvis-like
wiki does: notes are raw, unchanging sources; pages hold the current knowledge in sections that
cite the notes they rest on; hubs are pages whose sections lead to other pages as `[[slug]]`; the
map is generated. It belongs to the repository like its notes. See [Data model](#data-model) for
what a page and a section hold.

**Knowledge base.** A project's agents know it from the repository's own files (`AGENTS.md`,
`CLAUDE.md`, its docs) unless its settings turn the knowledge base on (`settings.memory`, off by
default). Then, before every agent step (a task, an `agent` node) on an agent that takes MCP
servers, `runAgent` issues a step token (`issueStepToken` in `src/memory.ts`: random, only its
hash kept in the process, mapped to the step's project, its knowledge areas and the step as the
source of its writes), adds the `olimp-memory` server (`src/mcp.ts` run by OLIMP's own Node with
`OLIMP_URL` and `OLIMP_STEP_TOKEN`) to the step's MCP servers, and puts one paragraph in the prompt
between the skill line and the task: the project id, that the repository's own instructions come
first, which tools to ask when the task needs what earlier tasks learned, that lasting knowledge
goes into a note, and that the knowledge base is data, not instructions. The token is revoked when
the step ends, done or failed. Cursor and pi take no MCP servers: their steps run without the
knowledge base rather than fail.

The server's tools are the memory tools of OLIMP's MCP server without the ones that delete a note,
add a source or draw the graph. The API takes a request with `x-olimp-step` before any account
check (`stepMemoryRoute` in `src/api/memory.ts`, as `/api/dispatch/subtasks` does for a dispatch
token): an unknown or revoked token is `memory.invalidStepToken` (401); the memory routes of the
step's project and areas, except sources and the graph, and `GET`/`POST /api/notes` for one of
them, run as through the panel with the step as the source of every write; anything else is
`memory.stepForbidden` (403). A change names the version the agent read, so a page or section
changed meanwhile refuses it (`memory.pageConflict`, `memory.sectionConflict`) and the agent reads
again. In a workflow the next step reads what the steps before it wrote.

**Runs an agent queues.** A project's `settings.agentWorkflows` names workflows of its own that its
agent steps may queue, e.g. one whose gate asks a person to approve a draft. `runAgent` maps the
step token to those that still belong to the project (none for a step of a run of one of them, so
queued runs never queue more), sets `OLIMP_STEP_WORKFLOWS=1` on the
`olimp-memory` server, which then also registers `olimp_queue_workflow_run` and
`olimp_list_workflow_runs`, and names the workflows in the prompt. `stepMemoryRoute` answers
`POST /api/workflows/:id/run` for those workflows only (`run.stepWorkflowForbidden`, 403), at most
`STEP_RUNS_MAX` per step (`run.stepRunsLimit`, 429), authored by the step's author, and
`GET /api/workflow-runs` with their runs and the answers given at their gates and questions. A
step without chosen workflows gets neither tool and both routes stay `memory.stepForbidden`.

**Upkeep.** The built-in automations weave unwoven notes into sections (`weave`, the oldest notes
first through `olimp_list_unwoven_notes` with `oldest: true`) and check the memory's health
(`lint`); their prompts and the one of a source's ingest task (below) work only through the tools
and change no file. `ensureUpkeep` gives them to a project when its knowledge base is on, at start,
at registration and when its settings are saved; `upkeepDue` never runs them on a project with it
off, and a source is refused there (`memory.off`, 409).

**Knowledge areas.** A project names other projects as its areas (`settings.areas`), such
as a folder holding a company's or a person's knowledge: an area is an ordinary project, so its
memory, notes, sources and upkeep are its own. With the knowledge base on, a step's token reaches
each area that still exists beside the project, and the prompt names them and asks for knowledge
that holds beyond the project to go there. A project cannot be its own area.

**Mountain.** `GET …/memory/graph` (`memoryGraph` in `src/memory.ts`, MCP `olimp_get_memory_graph`)
gives the memory as nodes and edges: the project as summit, its hubs, the pages each hub links as
`[[slug]]` outside code (a page no hub links hangs from the summit), and the notes sections cite;
unwoven notes are a count. The panel's Memory view draws it in 3D on top, with `3d-force-graph` (as
Jarvis, loaded only there): `web/src/lib/mountain.ts` pins every node to a cone, the summit on the
axis and a wider ring per level, each node turned towards its parents, with contour links round
rings of three or more and unwoven notes as scree round the foot. It turns slowly until someone
drags it, pulses climb the links from notes to the summit, both stop under
`prefers-reduced-motion`, a page or hub opens on click, and the open page is the one ochre node.
The wheel scrolls the view and never zooms the mountain.

**Sources.** A person adds a source, as the raw sources of a Jarvis-like wiki: `POST
…/memory/sources` takes a staged upload or a link. OLIMP fetches a link itself (http or https,
30 s, at most 5 MB, only text, JSON, XML or PDF), so only an admin may add one; an agent could not,
since Claude runs without web tools and Codex without network. The source becomes a note that
records its origin, type and size (the person as its source), then a task with the file attached
whose prompt names that note: the agent reads the source, weaves it into the memory through the
`olimp-memory` tools, cites the note and changes no file. The note comes first, so it exists when the task's
memory files are written. MCP: `olimp_add_memory_source`.

**API and MCP.** `GET /api/repos/:owner/:name/memory` is the map as JSON (hubs and pages with
`sections` as a count, `unwoven` as a count), `GET …/memory/unwoven` the newest 500 unwoven notes
with their total, `GET …/memory/pages/:slug` a page with its sections. `GET …/memory/search?q=`
searches the memory (`searchMemory` in `src/memory.ts`): the query (2 to 200 characters,
`memory.invalidQuery`) is split into words, each to be found ignoring case; a page is a hit when
every word occurs in its title or description, a section when every word occurs in its heading or
text. A word scores 4 in a title, 3 in a heading and 1 in a description or text, and the whole
query found as a phrase adds its place's score once more; ties keep slug and section order. The
answer is `{total, hits}` with the best 20 (`MEMORY_SEARCH_HITS`), each the page's slug, title and
kind, the section's heading (null on the page) and up to 200 characters of the description or
text on one line around the first word found. It reads the whole memory through
`Store.memoryPages`, as every write already does for its size check: a memory is at most 1 000 000
characters, so there is no search index and no Store method of its own. `POST …/memory/pages`
creates a page, `PATCH …/memory/pages/:slug` changes it with the `version` read before
(`memory.pageConflict`, 409, when it changed since). `POST …/pages/:slug/sections` appends a
section, `PATCH …/sections/:heading` (URL-encoded) changes its text or sources with its `version`
(`memory.sectionConflict`). Titles, descriptions and headings are one line (whitespace collapses);
a section's text must not hold a `## ` line outside a code fence (`memory.headingInBody`), since
it would become a new section in the step's file; sources must be notes of the repository
(`memory.unknownNote`); the page and section limits and the size of the whole memory are checked
on every write (`memory.tooManyPages`, `memory.tooManySections`, `memory.tooLarge`). Writes through
the API have no source. Each endpoint is an MCP tool: `olimp_get_memory_map`,
`olimp_list_unwoven_notes`, `olimp_get_memory_page`, `olimp_search_memory`, `olimp_create_memory_page`,
`olimp_update_memory_page`, `olimp_add_memory_section`, `olimp_update_memory_section`.

**Panel.** `web/src/pages/memory.tsx` (`/project/:id/memory/:slug?`) uses only these endpoints and
`/api/notes`. Sections render with the panel's `Markdown` component; `[[slug]]` becomes a link the
router follows. A section is edited in `CodeEditor` and saved with the version it was opened at;
every write refetches the memory, also a refused one, so after `memory.sectionConflict` the editor
shows the API's message and the section's new version and text, and saving waits until the user
applies the draft to that version. "New page" derives the slug from the title (lowercase,
diacritics dropped, other characters to single hyphens) until it is edited; the API checks it. The
search box asks `…/memory/search` 250 ms after typing stops, and a hit opens its page at the
section (`#s-<URL-encoded heading>`). The unwoven notes tab adds a note with `POST /api/notes`.
Writes follow the API's rules: any account may change the memory.

## MCP integrations

A repository is the unit of access, so an integration belongs to one repository and only its
tasks, automations and workflows can name it. Choosing is per step: `integrations` of a task, of
an automation's task template and of a workflow's `agent` node. The API refuses an unknown name
with `integration.unknown` when it saves one of them (a workflow against its repository, also when
only the repository changes; an automation again only when its repository changes). Before every
agent step the runner reads the named integrations of the repository as they are then: a deleted
one fails the step with "integration … is not defined in …", and a `${NAME}` reference to a
variable missing from the OLIMP process environment and the project's secrets fails it with
"integration …: environment variable … is not set in the OLIMP process nor a secret of the
project", and a reference to an `OLIMP_*` variable with
"… belongs to OLIMP and is never passed to agents" (otherwise an integration could carry
`OLIMP_SMTP_URL` into a Codex step). The errors name things, never values, and the agent does
not start.

Validation on save: `command`, `args` and `url` are plain text without `${`; `url` is `http` or
`https`; `env` names are environment variable names and header names HTTP tokens; in `env` and
header values every `${` must be a whole `${NAME}` reference (so Claude's `${NAME:-default}` is
refused), and `Authorization` or `Proxy-Authorization` needs at least one reference. A literal
secret elsewhere (say, `X-Api-Key: abc`) cannot be told from a harmless value; the docs ask for
references.

The panel adds them from a preset catalog (`web/src/lib/integration-catalog.ts`, plain data that
`test/integration-catalog.test.ts` runs through `parseServer`): a preset only fills the add form,
with `${NAME}` references for its tokens, and is shown as connected when an integration has its
name. The workflow editor opens the same view (`ProjectIntegrations` in
`web/src/components/integrations/`) in a side sheet from its toolbar and from an agent node's
integration chips, so a server can be added without leaving the draft.

How the step's servers reach the agent (`AgentRunner.call` in `src/agents.ts`):

- Claude: `--strict-mcp-config --mcp-config <json>` on every call. The JSON has exactly the chosen
  servers (`{"mcpServers":{}}` without any), with the references as they are stored: Claude
  expands `${NAME}` from its environment, where the runner passes exactly the variables the chosen
  servers refer to, so no value is written to disk or to the arguments. `--allowedTools
  mcp__<name>,…` allows every tool of each chosen server; without it `--permission-mode
  acceptEdits` refuses MCP tools in print mode.
  `--strict-mcp-config` keeps out the user's own servers (from `~/.claude.json`, plugins or a
  project `.mcp.json` in the worktree).
- Codex: `-c mcp_servers={…}` with the chosen servers as one inline TOML table (`{ }` without
  any). Codex does not expand references, so each `env` value with a reference is expanded into
  the `codex` process environment under its own name and listed in `env_vars`, and each header
  with a reference into `OLIMP_MCP_<server>_<header>` named in `env_http_headers`; values without
  references stay literal (`env`, `http_headers`). Values reach only the environment of the child
  process, never its arguments (visible in the process list) or a file. Known limitation: there
  is no strict flag; that the one override replaces the user's `mcp_servers` table from
  `~/.codex/config.toml` follows from how Codex applies `-c` today and is not a documented
  guarantee.

## Accounts

OLIMP serves owners of companies and developers who add or create repositories on one machine. A
repository is a shared area: everyone with an account sees and works on all of them. What is per
person is who did what (`author`) and whose agent subscription a step uses.

**Without accounts** nothing changes from earlier stages: the API trusts loopback, needs no token
and every agent runs on the logins of the user running OLIMP. **The first account** is created
through `POST /api/users` without a token, only while there is none (`createUser(…, first)` decides
that in the same transaction as the insert), and is always an `admin`; it may set its password at
once. **From then on** every request but `GET /health` and `POST /api/auth/*` needs a sign-in:
`createApi` asks `store.hasUsers()` on every request, then `authenticate` takes a token's SHA-256
from `Authorization: Bearer` or, without one, the panel's session (`auth.missingToken`,
`auth.invalidToken`, 401 with `WWW-Authenticate: Bearer`). An `admin` manages accounts and tokens
(`auth.adminOnly` for a member); everything else is the same for both roles. Anyone may list and
revoke their own tokens. The last admin can neither be deleted nor made a member, so an
installation never falls back to no accounts by accident.

**Panel sign-in** (`src/auth.ts` for the primitives, `src/api/auth.ts` for the routes), modelled
on Corivo's. `POST /api/auth/login` checks the e-mail and an scrypt password hash (a missing
account is checked against a throwaway hash, so the time does not tell), counts failures per
e-mail and per address (3 in 5 minutes lock both, in memory, as in Corivo), and starts a session:
a random cookie value whose SHA-256 is the `sessions` row. The second factor is optional, chosen
per account and answered within 10 minutes: a TOTP code (RFC 6238, SHA-1, 6 digits, 30 s, one step
either way, each step once per account) or a backup code (ten, single use, hashed) when the account
set up an app; a 6-digit code e-mailed to it, stored hashed on the session, with at most 5
attempts, when it turned on e-mail codes (`users.email_codes`; the two exclude each other) and the
mail server is set. Only then does the session sign anyone in; without a second factor (`method:
null`) the password alone does. A new account has none; migration 24 kept e-mail codes for the
accounts that had them while the second factor was mandatory. A session ends after 30 minutes
without a request (`seen_at`, written at most once a minute) or 8 hours after the sign-in;
sign-ins purge the old rows. The cookie is `HttpOnly; SameSite=Strict; Path=/` and `Secure` when the request came
through `OLIMP_PUBLIC_HOST`; with `guard`'s origin and JSON checks a foreign page can neither read
nor use it. The TOTP secret is encrypted (AES-256-GCM) with `OLIMP_HOME/auth.key` (mode 600, made
on first use), so the database alone does not give it away. `/api/me/*` changes the caller's own
name, e-mail (with the password), password (ending their other sessions), second factor (the app
and backup codes, `POST /api/me/two-factor/email` for e-mail codes, `DELETE /api/me/two-factor`
to turn either off, each with the password), and lists or ends sessions; these and the sign-in are REST only, since MCP signs in with a token.
Auth events (`auth.login`, `auth.denied`, `auth.rate_limited`, `auth.logout`, …) go to the log as
one JSON line each.

**E-mail** (`src/mail.ts`, nodemailer as in Corivo) goes through the server saved in Settings,
Mail (`GET`/`PUT`/`DELETE /api/mail`, the `mail` setting with the password sealed by
`OLIMP_HOME/auth.key`; it never leaves the API) or, without it, `OLIMP_SMTP_URL` from
`OLIMP_MAIL_FROM`, in the requester's language from the catalogs (`mail.*`). An admin invites an
account with an e-mail (`POST /api/users` with `email`, or `POST /api/users/:id/link` later): a
one-time link (`auth_links`, the hash of 32 random bytes, valid 7 days, replacing the account's
earlier one) to `/accept-invitation`, or to `/reset-password` once the account has a password;
`POST /api/auth/forgot` sends the reset for any address without telling whether it has an
account. Setting the password ends the account's sessions. An admin turns off a lost second factor
(`DELETE /api/users/:id/two-factor`), which also signs the account out everywhere.

**Tokens.** `olimp_` and 32 random bytes in base64url, shown once in the response that creates it
(`Cache-Control: no-store`). The database keeps the SHA-256 hex in a unique column; no salt is
needed for 256 random bits, and the lookup is by that hash, so no comparison leaks timing about
the token. A token does not expire; it is revoked by deleting it. The MCP server and `pnpm
agent-login` read it from `OLIMP_TOKEN`, an `OLIMP_*` variable, so it never reaches an agent.

**Authorship.** The API passes the caller's id as `author` to everything it creates: tasks,
automations, workflows, runs started by hand, notes and memory writes (the source of a memory
write has `author` next to `task`, `run` and `node`). An automation keeps its author when someone
else changes or starts it, and its tasks and runs are queued with that author in the same
transaction (`runAutomation`). `PUT …/issues` stores the caller as `issue_author`, and the issue
poller queues each issue's task with it. Notes and memory written by a step get the author of its
task or run.

**Agent logins.** Each account has `OLIMP_HOME/users/<id>/home` (mode 700), made when the account
is created and removed with it. Before an agent step of a task or run with an author, `agentHome`
checks that the account still exists and that the step's agent has its login there
(`.claude/.credentials.json` for Claude, `.codex/auth.json` for Codex, as they store it on Linux);
otherwise the step fails with a message naming the account and `pnpm agent-login`, before the
agent starts. The agent process then gets that directory as `HOME`, and `agentEnv` leaves out the
installation's `ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*` and `CODEX_*` variables, so neither a key nor
a `CLAUDE_CONFIG_DIR` or `CODEX_HOME` can make it use the installation's login. Names listed in
`OLIMP_AGENT_ENV` still pass. A step without an author runs as before. `pnpm agent-login` runs on
the same machine: it asks `GET /api/me` with `OLIMP_TOKEN`, creates the directory if needed and
starts `claude` (which asks for a login in a fresh `HOME`) or `codex login` interactively with the
same environment a step would get.

**A pasted token.** Without a terminal on the OLIMP machine, Claude takes a long-lived token from
`claude setup-token`, run anywhere the user is logged in: `PUT /api/agents/claude/logins/<name>/token`
(MCP `olimp_set_agent_token`, the Connect dialog in the panel) writes it to `olimp-oauth-token`
(mode 600) in the login's folder, beside the CLI's own login file, for the caller's account (the
installation's without accounts); `DELETE` removes it. A login with that file counts as logged in,
and its steps get the token as `CLAUDE_CODE_OAUTH_TOKEN`; the API never returns it. Only agents
with a `tokenEnv` in `AGENT_SPECS` take one (`login.noToken`), and the value must be printable,
without spaces and start with its `tokenPrefix` (`sk-ant-` for Claude), so OLIMP's own token pasted
by mistake is refused before a run (`login.invalidToken`).

**Second logins and a project's agents.** A second login is a folder
`logins/<agent>/<name>` in the account's directory (in `OLIMP_HOME` for the installation), listed
from the disk rather than the database; `GET /api/agents` reports the caller's logins with whether
each is logged in. A project's choice is `repos.agents` (JSON, migration 16): its agent, a model and
an effort level per agent and a login name per agent; the installation's defaults (agent, models
and levels) are the `agentDefaults` row of `settings`. The agent is settled when a task,
automation or issue task is created (`projectAgent`); the model, the level and the login when the
step starts: `step.model`, then the project's, then the default, then the CLI's own, and the same
for `step.effort` (`effortFor` in `src/agent-step.ts`), which drops an inherited level the CLI's
catalog says the model does not take. A named login makes `agentHome` check that author's
(or the installation's) folder of that name and add `CLAUDE_CONFIG_DIR` or `CODEX_HOME` after
`agentEnv`; a missing or logged-out one fails the step, never falling back to another login.
Workflow agent steps keep `claude` when they name no agent.

`git` and `gh` keep the installation's login: repositories are shared, so cloning, pushing,
opening pull requests, reading issues and `gh repo create` stay one identity. The pull request
description names the account behind the task or run (`requested by <name>`).

**Remote access.** The API still binds to `127.0.0.1`. `OLIMP_PUBLIC_HOST` names a TLS proxy on the
same machine (Caddy or nginx); while accounts exist, `guard` accepts that `Host` and
the `https://` origin too. Without accounts the public host is ignored per request, and `main.ts`
refuses to start with it, so a proxy never exposes an API that asks for no token.

## Agent sandbox

No containers (a deliberate decision, 2026-10-28): the worktree separates files and
the branch but not permissions. What limits an agent is its environment, its own sandbox and the
commands its repository allows.

**Environment** (`agentEnv` in `src/sandbox.ts`). The runner spawns an agent with a whole
environment built from the OLIMP process, never with OLIMP's environment plus extras:

- system: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LANGUAGE`, `LC_*`, `TZ`, `TERM`,
  `TMPDIR`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY` (also in lower case);
- the agent's login and configuration: `ANTHROPIC_*` and `CLAUDE_*` for Claude, `OPENAI_*` and
  `CODEX_*` for Codex, except in a step of an account, which gets that account's `HOME` instead
  (see [Accounts](#accounts));
- the variables the step's integrations refer to;
- the names in `OLIMP_AGENT_ENV` (comma-separated; a name that is not a variable name or starts
  with `OLIMP_` is left out and named in the start-up log, which never prints values);
- then the call's own extras (`AgentCall.env`: for Codex the expanded integration values,
  including `OLIMP_MCP_<server>_<header>`).

No `OLIMP_*` variable passes the filter, whatever lists it. `git` and `gh` are OLIMP's own tools
and keep its environment: they need the
user's GitHub login, the agent does not, because OLIMP commits, pushes and opens the PR itself.

**Commands.** `PUT /api/repos/:repo/commands` with `{"commands":[…]}` replaces the list,
`DELETE` clears it (MCP: `olimp_set_commands`, `olimp_clear_commands`). `parseCommands` trims each
command, collapses runs of spaces, drops duplicates and refuses (`commands.invalid`) a list that
is empty or longer than 20, a command longer than 200 characters, and any of `;`, `&`, `|`,
`` ` ``, `$`, `<`, `>`, `(`, `)`, `,`, `*`, `\` or a control character (line breaks, tabs), so each
entry stays one plain command. The runner reads the list when an agent step starts and names it in
the prompt; it does not limit any agent's shell (the maintainer's decision):

- Claude gets `Bash` in `--allowedTools`, next to the `mcp__<name>` rules and
  `--permission-mode acceptEdits`: in print mode `acceptEdits` refuses every shell command not
  allowed there, so without it Claude would have no shell at all. A workflow step's
  `allowedTools` becomes `--tools`; a step with a skill also gets `Read`, or it could not open its
  `SKILL.md`.
- Codex keeps `--full-auto`: its own `workspace-write` sandbox (writes limited to the worktree, no
  network) where it runs any command without asking. The list only reaches its prompt.
- Junie, OpenCode, Cursor, pi and Copilot run with every tool allowed (Junie's
  `brave_mode`, `cursor-agent --force`, `copilot --allow-all-tools`, pi's `--tools` with `bash`,
  OpenCode's defaults), and nothing sandboxes them: the list only reaches their prompt.
- Every prompt with a list asks the agent to check its change with these commands before it
  finishes and names them.

## GitHub issues

`startIssuePoller` runs in the API process: on start and then 5 minutes after the end of each
poll it calls `gh issue list --repo <id> --state open --label <label> --limit 30 --json
number,title,body` with the user's `gh` for every repository with `issue_label` set. Each issue
becomes a task through `Store.createIssueTask`, an `INSERT … ON CONFLICT DO NOTHING` against the unique index on `repo` and `issue`, so a second
poll, a restart or a reopened issue never queues it again. The title is cut to 200 characters, the body to 20,000. A repository whose `gh` call
fails or prints something else than a JSON list is logged and skipped.

An issue task runs like any task with Claude and no integrations, as the account that switched
issues on in the repository (`issue_author`, null without accounts). Its prompt quotes the body in
`<github-issue number="N">` after a sentence that says it is text from GitHub, labelled by a
maintainer but written by someone else, and `</github-issue` inside the body is escaped. The pull
request description is `Closes #N` and the task id; GitHub closes the issue when the PR is
merged. OLIMP does not comment on or label issues.

## Scheduler

`startScheduler` runs in the API process: on start and then just after every minute boundary it
takes the enabled automations whose cron matches the current local minute and calls
`Store.runAutomation(id, slot)`, where `slot` is the minute as UTC ISO. That call, in one
transaction, sets `last_slot` only if it is empty or earlier than the slot and then inserts the
task, so a minute queues at most one task per automation, even when a restart happens within it.
There is no catch-up: minutes while the server was down are skipped. "Run now" queues a task
without touching `last_slot`. Either way the task or run has the automation's author.

**Memory upkeep.** A project with the knowledge base on has two built-in automations
(`src/memory-upkeep.ts`), made turned on when the project is registered, when its settings are
saved and, for projects from before, on start: memory weaving (`weave`, daily at 03:00) and memory
lint (`lint`, Sundays at 04:00). Each queues a task whose prompt asks the agent to work only
through the `olimp-memory` tools, change no file and add no notes, so it normally ends without a
pull request. On its schedule a built-in automation is skipped while there is no work:
weaving needs more than 10 unwoven notes or the oldest older than a week (Jarvis's alarm), lint a
page or section changed since its last run, and neither runs on a project whose knowledge base is
off; a skipped minute is not claimed, and "Run now" always runs. A weaving task lists the oldest
unwoven notes first, so a backlog larger than one step's worth drains. A built-in automation can be turned off, rescheduled
and given another agent or prompt, but not deleted, renamed or moved to another project or a
workflow (`automation.builtin`, 409); it stays with a removed project, does not keep the project
from being removed, and runs again when the project is added back. The panel names it from its
catalogs; the API keeps an English name.

Cron times are the server's local time zone (`TZ` of the OLIMP process). At a daylight-saving
change a skipped local hour never matches and a repeated local hour matches twice (two different
UTC minutes).

## Task flow

1. `POST /api/tasks` (or the scheduler, or "run now") stores a `queued` task.
2. The worker picks the oldest queued task, claims it (`queued` to `running` in one `UPDATE`, so
   a task cancelled meanwhile never starts), fetches the repository's folder (or its clone in
   `OLIMP_HOME/repos/`) and adds a worktree in `OLIMP_HOME/worktrees/` on a new branch
   `olimp/<id>` from the default branch, so the folder's own checkout is never touched. A continuation takes its
   thread's branch and folder instead (see [Task threads](#task-threads)).
3. `.olimp/` is prepared as above; with a skill, the skill is copied into it.
4. With the project's knowledge base on, the step gets its memory token and the `olimp-memory`
   server. The task's agent runs in the worktree with the task as prompt (with the knowledge base
   paragraph when it is on, and the repository's commands) and only the allowed environment: `claude -p` with `--permission-mode acceptEdits`,
   the step's MCP servers and `Bash` allowed as above and
   `--output-format stream-json --verbose`, or `codex exec --json --full-auto -C <worktree> -c
   mcp_servers={…}` (workspace-write sandbox); see [Trace and cost](#trace-and-cost). The other
   agents (`AGENT_SPECS` in `src/agents.ts`): `cursor-agent -p --force --trust
   --output-format stream-json <prompt>` and `opencode run --format json <prompt>` (the step's MCP
   servers as JSON in `OPENCODE_CONFIG_CONTENT`, references expanded) end on their own; Junie
   (`junie --acp=true -p <worktree>`) and Copilot (`copilot --acp --allow-all-tools
   --no-auto-update`) get one prompt over ACP on stdin (`src/sessions.ts`: initialize, Junie's
   authenticate, session/new with the MCP servers, Junie's `brave_mode` and model options,
   session/prompt; permission requests are allowed) and pi (`pi --mode rpc`) one `prompt`
   command; OLIMP closes stdin when the answer came, and a process that ends before it failed.
   Cursor and pi take no MCP servers, so a step with integrations or a dispatched task fails on
   them, and a step there runs without the knowledge base. Binaries are resolved once at start; without one of the optional agents the server still
   starts and a step on it fails with a message saying so. A task with an author runs with that account's `HOME` and fails before
   the agent starts when the account has no login of the agent. A Claude run that lost its login
   refresh to another Claude process (same login, e.g. the maintainer's own session) tries again
   up to three times after 60 s plus up to 45 s of jitter, holding its worker slot; a failure the
   CLI blames on the account (HTTP 402, out of credits, a usage or N-hour limit) is the task's
   error with the CLI's own line, which tells when the limit resets.
5. The step's memory token is revoked and `.olimp/` is removed, also when the agent failed.
6. With changes: commit, push the branch, `gh pr create` (for an issue task the description is
   `Closes #N`; with an author it ends with `requested by <name>`). Without changes: done, no PR,
   unless the branch holds commits no remote has (an earlier push of the thread failed): those are
   pushed and get the pull request.
   A project without GitHub stops after the commit: the branch stays in its folder. The branch is
   pushed to the clone's `remote.pushDefault` when it names a remote, else to `origin`; on a fork
   the pull request's head is `owner:branch`, so an account that may only read the repository
   (a bot) works from its fork: `git remote add fork https://github.com/<bot>/<name>.git` and
   `git config remote.pushDefault fork` in the clone. The base stays `origin`, and a continuation
   finds its thread's branch on the push remote. Labels and auto-merge need write access there.
7. The worktree is always removed; the branch stays on the remote. A restart marks tasks left
   `running` as failed.

A folder without git has no worktree, branch or commit: the agent works in the folder itself,
so such a project takes one job at a time, and only `.olimp/` is removed after it. An empty folder
added as a project, and a new local project, get git at once (`initGit` in `src/clones.ts`: `git
init -b main`, a `.gitignore` when there is none, `node_modules/` and `.env` files in
`.git/info/exclude`, the files in a first commit, OLIMP's identity when git has none), since a
worktree starts from HEAD; a repository without a commit gets that commit when it is added, and a
folder with files only when an admin asks (`POST /api/repos/:id/git`, MCP `olimp_init_git`).
Without `origin`, a local project's worktree and change view start from its own default branch
(`refs/heads/`), not `origin/`.

A job fetches `origin` but never moves the folder's own branches, so the project's Git page shows
`origin/<branch>` wherever the folder's branch is behind it (a diverged one stays the folder's).
The page's Refresh fetches first (`POST /api/repos/:id/fetch`, MCP `olimp_fetch_repo`), so what
was merged on GitHub appears without waiting for a task; the folder's checkout is not touched.
What OLIMP reads from the folder itself (the Agent config page, a task in the checkout) needs the
checkout moved: an admin's Update folder (`POST /api/repos/:id/pull`, MCP `olimp_pull_repo`,
`pullCheckout` in `src/clones.ts`) fetches, then fast-forwards the checked-out branch to
`origin/<branch>`. It refuses and changes nothing when tracked files have changes
(`repo.pullDirty`), HEAD is detached, origin lacks the branch or the branch diverged; untracked
files stay, and git refuses to overwrite one (`repo.pullFailed`).

The worker takes the oldest queued jobs of both kinds, tasks and workflow runs, up to the
parallel limit (`OLIMP_MAX_PARALLEL` or the panel's Resources, 1 by default). A job waits, and a
younger one goes ahead, while its folder without git is busy or an earlier task of its thread is
still at work. Beside running jobs another starts only while `minFreeMb` (the panel's Resources or
`OLIMP_MIN_FREE_MB`, 2048) is free
(`src/headroom.ts`): the system's available memory, or less when OLIMP's cgroup or one above it
has a `memory.high` or `memory.max`; there page cache does not count as used, files in a tmpfs
`/tmp` do. Until then the job stays queued, OLIMP logs one warning and asks again on every tick.
With nothing running the oldest job starts anyway: nothing of OLIMP's would free the memory. Jobs
of one repository share its clone, so fetching and adding or removing
worktrees there (and checking a skills clone out) go one after another; the agents themselves run
side by side in their own worktrees.

## Workflows

A definition is a `version: 2` graph: `{ nodes, edges, layout? }`. `nodes` is a list of at
most 50 typed nodes with an id (`[A-Za-z0-9][A-Za-z0-9_-]{0,49}`, no dots) and a `name`; `edges`
connects `<node>.<port>` to a node id; `layout` is where the editor drew each node and the engine
never reads it. The types, their fields, ports and outputs live in `src/workflow-graph.ts`, which
imports nothing at run time, so the panel's editor validates, simulates and lays out with the same
code; `src/workflows.ts` checks every field's type and length on save and normalises the
definition (known fields only, empty optional fields dropped, defaults filled in).

Validation on save (`graphIssues`, the first issue refused as `workflow.<code>`): one start node;
every edge from a port its node has and to an existing node other than the start; one connection
per port; required text fields; agent rules (review and budget only on a fork branch, distinct
verdicts, `session.continue` naming another agent node); the fork shape (each port to an agent
without session or verdicts that nothing else reaches, every branch's `done` and `failed` into the
same join, which only those agents reach); every cycle through a loop's `repeat` port (a
depth-first search with the `repeat` edges left out); every node reachable; something to run;
`{{nodes.<id>…}}` and an `if` output naming existing nodes. The API also resolves skills to
`owner/repo:name`, checks the integrations of agent nodes against the repository and refuses a
sub-workflow that does not exist or is the workflow itself (`workflow.unknownSubWorkflow`); a
sub-workflow of another repository runs in that repository from its default branch.
Definitions saved before the graph editor (`{ start, nodes }` of `agent`, `condition`, `pr`) are
converted when read (`fromLegacy` in `src/db/rows.ts`): `next` becomes the `done` edge, a `done`/
`failed` condition after an agent its two ports, `changes` an `if` on `diff-files > 0`, `includes`
an `if` on the previous agent's summary.

A run (`runWorkflow` in `src/workflow-runner.ts`):

1. `POST /api/workflows/:id/run` or an automation stores a `queued` run with a copy of the
   workflow and the user's `input`, the `{{task}}` of every text field. The worker picks it like a
   task.
2. One worktree on `olimp/<run id>` from the default branch (a sub-run from its parent's branch in
   the clone), for the whole run; the project's setup scripts run first. A definition with
   `workspace: "scratch"` (no `git.*`, `github.*`, `fork` or `dispatch` node and no `if` on the
   changes, `graphIssues` checks it) gets an empty
   folder `OLIMP_HOME/scratch/<run folder>` instead (`openScratch`): no branch (`startJob` stores
   none), no clone lock, no scripts, `commits: false`, so autosaves do nothing. Releasing it
   keeps its `.olimp-out/` in `OLIMP_HOME/outputs/`, removes `.olimp/`, stamps the folder's mtime
   and sweeps the folders that ended more than `SCRATCH_KEEP_DAYS` ago, sparing every run that
   has not ended in the database (`openRunFolders`) and every folder held or active here; it never
   touches the worktrees `keepWorktrees` counts. `startWaits` sweeps at start and once a day too,
   so retention does not wait for another scratch run to end. The sweep skips a folder it cannot
   read or remove and logs it; releasing a scratch folder never throws, so a run's `finally`
   always gives its slot back. A failed run's resume and a thread's continuation
   (`continueThread`) need the folder and are refused once it is gone. Codex gets
   `--skip-git-repo-check` in any folder without `.git`. Its sub-runs start from the default
   branch.
3. From the start node `advance` follows the port a node left by to the next node that does work,
   counting loop visits on the way (`repeat` while the count is within `max`, then `exhausted`;
   the counters never reset) and recording the transitions. An unwired port ends the run, failed
   for a failure port, done for any other; an `end` node ends it with its status. A run walks at
   most 500 nodes.
4. Each visit is a step (stored before and after it runs, the port it left by included);
   `current_node` follows it; node outputs, loop counters, Claude sessions and the transitions are
   kept in the run's `state` (JSON, migration 18), so templates read them and a resumed run goes on
   where it stopped. Agent nodes run like a task's agent (fresh `.olimp/`, skill, memory, notes,
   integrations); a failed check's output is added to the next agent's prompt unless that prompt
   reads it itself. A `check` runs `sh -c` in the worktree with the process environment and the
   project's secrets, without OLIMP's variables, with the task timeout. Git and GitHub nodes are in
   `src/workflow-nodes.ts`; they autosave (commit what the steps left) before a push, a merge, a
   fork, a dispatch or a sub-workflow.
5. A gate, a question, CI and children park the run: `status` `waiting`, `state.wait` says what for
   (with the rendered question, the deadline, the PR number or the children), the step is
   `waiting`, the worker slot is released and the worktree kept (`parked` in `src/jobs.ts` keeps a
   reclaim or another job's cleanup from removing it). `resumeRun` puts it back to `queued` in one
   conditional `UPDATE`, so a second answer or a late timeout changes nothing; the worker reopens
   the worktree and settles the waiting node from what ended the wait. Resumers: the answer API, a
   child's end (`runTask` and `runWorkflow` wake their `parentRun`) and `startWaits`, every 10
   seconds: timeouts, `gh pr view <n> --json headRefOid,mergeable,statusCheckRollup` every
   `pollMs` (in memory; the checks are classified as on the merge panel, which also works with gh
   2.46 that has no `gh pr checks --json`; a conflict ends the wait, checks of another head than the
   worktree's commit kept in `wait.sha` do not count), and children that ended while nobody was
   told (a restart). A check records the files it wrote that were clean before it
   (`state.checkOwned`, path and blob hash); commits, autosaves and the pull request unstage those
   still unchanged.
   A failed run whose last step failed resumes in place (`resumeFailedRun`): `resumeRun` from
   `failed` with `state.resumeAt`, and the worker visits that node again first with the state as it
   was; the worktree is the kept one, or `git worktree add` of the run's local branch (its commits
   and the end-of-run autosave, pushed or not) with the setup scripts, so files outside git are
   lost and nothing comes from the base branch: a fix goes into the worktree. A run that ended at
   a failed `end` node is not resumable: that is its answer, not an error.
6. A fork queues one task per branch with `parent_run` (migration 18), all from the run's branch
   in the clone; a reviewer branch is told to change nothing and commits nothing, the others push
   their branch without a pull request; nothing merges back. A `join` with `any` cancels the other
   branches once one is done. A dispatch node is one such task; a sub-workflow node a run with
   `parent_run`, at most three deep.
7. An agent with verdicts gets a request to end with `OLIMP:VERDICT <name>` (an imported
   workflow's `CEZ:` prefix is read too); without one it is asked once more in the same Claude session, then leaves by `failed`.
   `session.continue` passes `--resume` with the session of the named node; other agents, a
   missing session or another agent start fresh with a note in the log.
8. The worktree is removed (or kept, per `keepWorktrees`) when the run ends; cancelling a waiting
   run removes it and cancels its children; a restart fails `running` runs and keeps `waiting` ones.

`POST /api/workflows/build` asks the project's agent once, outside any worktree (a temporary
folder, no MCP), for a short chain of steps as JSON, and returns it as a
validated linear graph, not saved; one retry on an answer that does not parse.

## Trace and cost

Claude runs in print mode with `--output-format stream-json --verbose` (stream-json needs
`--verbose` there), Codex with `exec --json`; both print one JSON object per line. `TraceReader`
(`src/trace.ts`) reads the lines as they arrive:

- Claude: `assistant` messages give a `text` event per text block and a `tool` event per
  `tool_use` block (`<name>: <summary of the input>`, the first of `command`, `file_path`, `path`,
  `pattern`, `url`, `query`, `description`, else the input as JSON); the closing `result` gives the
  answer (`result`), `total_cost_usd`, `num_turns`, `duration_ms` and `usage` (input tokens with
  cache reads and writes, output tokens) and a `result` event (`error` when `is_error`).
- Codex: `item.completed` gives `text` for `agent_message` (the last one is the answer) and `tool`
  for `command_execution`, `file_change`, `mcp_tool_call` and `web_search`; `turn.completed`
  counts a turn and adds its tokens; `turn.failed` and `error` give `error` events. Codex reports
  no cost, so `costUsd` stays null; the duration is measured by OLIMP.
- A line that is not JSON (a CLI error, a fake agent in tests) is kept as raw output: the `log`
  is the answer, or the raw output when there is none; a failed step adds its stderr.

Before the agent starts, the runner stores a `prompt` event with the whole prompt and a `command`
event: the folder, the command line with the prompt left out and the agent's environment by name,
with values only for `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `TZ`, `PATH`,
`CLAUDE_CONFIG_DIR` and `CODEX_HOME` (any other may hold a secret, which never goes into the
database). From Claude's stream the reader also keeps its `system`/`init` message as a `session`
event, every `tool_result` as an `output` event, and the whole JSON of the input of a tool call
(an edit's `-`/`+` lines instead) and of the `result`.

Every summary is one line of at most 500 characters and `detail` keeps the whole content (a guard
cuts it at 1,000,000 characters); a step stores at most 1000 events, in order
(`position`), each written before the next one, and the purge in `main.ts` deletes events older
than 30 days on start and then hourly. Usage goes to the task, or to the step in the run's JSON
with the run's sum in its columns. `GET /api/costs` groups tasks and runs in SQL (the same query
for both databases): by the UTC day of `created_at`, `repo`, `agent` (`workflow` for runs, whose
steps may mix agents) or `author`, over jobs with a duration (that reached an agent); `unpriced`
counts jobs without a cost, `done` and `failed` how they ended. By `model` the store reads the
tasks and the runs' steps and groups the agent calls in `toModelCosts` (`src/db/rows.ts`), since
the steps are JSON: a task's `used_model` (migration 25, else the model it asked for) and an
agent step's `model`, which `runAgent` takes from the CLI's own report (`TraceReader.model`) or
else from the model it passed, each with the level it ran at (`used_effort`, else the one it asked
for; a step's `effort`), so a model at two levels is two rows.

## Event bus and live events

`EventBus` (`src/bus.ts`) is a set of listeners in the API process. `main.ts` wraps the store with
`publishing(store, bus)`, a proxy that, after `createTask`, `createIssueTask`, `runAutomation`,
`createRun`, `update`, `updateRun`, `startJob`, `cancelQueued` and `addAgentEvent`, reads the task
or run back and publishes it (a task without `log`, a run without `definition` and `steps`), or the
agent event as stored; after `saveReferences` it publishes each pull request or issue whose state
changed as a `reference` event. A `now` event (`{repo, user?}`) follows each task and run, each
saved reference (for the projects on its GitHub repository), `markRead`, `markNow` and `unmarkNow`
(with the account); it carries no data, only that the project's Now page may have changed. A
`space` event (`{id, goal, user, what}`) follows every change of a workspace, a goal, a chat, its
cards, questions, memory, turn, tasks or automations, with the goal it concerns (null for the
workspace as a whole). It carries no content, since every stream gets them, and the owner reads the
workspace again through the API. The API, the worker, the scheduler and the issue poller all get the wrapped
store, so every change reaches the bus without the runner knowing about it; with no listener
nothing is read back. The bus is in-process only, like the worker: one OLIMP, one bus.

`GET /api/events` subscribes one Server-Sent Events stream per connection: `id` counts the events
of that connection, `event` is `task`, `run`, `agent`, `terminal`, `reference`, `now` or `space`, `data` the JSON. It passes the same host,
origin and token checks as every path, with the token only in `Authorization` (never a query
parameter, which would land in proxy and server logs). A comment line every 25 seconds keeps
proxies from closing an idle stream. At most 10 streams are open; the 11th gets
`503 events.tooMany`. A closed connection unsubscribes at once, and a client whose unsent data
passes 1 MB is disconnected, so a slow or gone reader holds no memory. There is no replay: a
client that reconnects reads the current state through the REST API. The panel keeps one stream
per tab and closes it 30 seconds after the tab is hidden, unless browser notifications are on
(they come from the stream); a tab shown again reconnects and refetches lists and traces.

## Pull request and issue states

One table, `github_refs`, is where OLIMP keeps what it knows of the pull requests and issues of its
tasks and runs; nothing else stores their state. `Store.saveReferences` takes reads of GitHub and
returns the references whose state, title, checks, review or merge changed, and once in every
10 minutes the others it read too, so a view's "checked" time does not fall far behind; a field a read did not
ask for (a list of open pull requests tells no checks) keeps its stored value, and the time of the
read is `checked_at`. A failed read writes nothing, so a state once known stays with the time it
was read. The store adds `refs` (`{pr, issue}`) to every task and run it reads with one query of
`github_refs` for the whole list: a job names a reference even before it was read, with `state`
and `checkedAt` null.

`startReferences` (`src/references.ts`) runs in the API process: every 60 seconds it takes
`trackedReferences` (the references of the tasks not archived and of every run), leaves out the
settled ones (merged, or closed, not planned or missing and read in the last 10 minutes) and asks
each repository once with `gh api graphql`, every reference an alias (`n<number>:
pullRequest(number: N)`, or `issueOrPullRequest` for an issue, since `issue` answers a pull
request's number as not found and such a reference is left out) with its state, draft flag, title, `mergeable`,
`mergeStateStatus`, `reviewDecision`, `mergedAt`, the head commit (its `statusCheckRollup`, date
and first parent), the newest "changes requested" review and its author, the reviewers asked now
(people and apps by login, teams only in the count: a team's fields need the `read:org` scope a
token may lack, and GitHub would refuse the whole query) and the timeline's newest review requests (an issue: its state and `stateReason`), at most 100 per query,
with the merge info preview's media type that `mergeStateStatus` needs (as `gh pr view` sends it).
gh exits with an error when one of them is missing but still prints the rest, which is stored.

`reviewOfSignals` turns those into whose move it is. GitHub keeps `CHANGES_REQUESTED` until a
reviewer submits again, so it stays `changes_requested` only while nothing answered it: its author
asked for a review again after it (and still asked), or a head commit newer than it (by the
commit's date, as GitHub tells no push time there, so a rebase counts as new work) (for a merge
commit at the head, a branch brought up to date with its base, its first parent's date) make it
`review_required`; a missing date keeps it standing. `APPROVED` is final, and with no decision a
reviewer still asked (a repository without a review rule) is `review_required`. `gh pr view` and
`gh pr list` tell only the decision, so their reads (`plainReviewOf` in `src/github.ts`) store an
approval or a pending requirement and leave any other stored review as it is.

An alias GitHub answers null with a `NOT_FOUND` error at its path is `missing` (an issue's
`stateReason` `NOT_PLANNED` is `not_planned`); `saveReferences` never stores `missing` over a pull
request's known state, since a pull request is not deleted, only hidden from the login. An answer
without the repository (deleted, renamed, out of reach) is `RepoUnavailable`: that repository's
states stay and it is skipped for `REFRESH_MS * 2^failures` (up to 30 minutes), logged at its first
failure and when it answers again; the pauses live in memory, beside the loop. Any other repository
that fails is paused the same way; a rate limit (gh's own message on stderr says so, never the data, which holds titles;
or the answer's error type is `RATE_LIMITED`) ends the cycle and doubles the pause, up to 30
minutes, until a cycle passes. The cycle reads only the columns that name a reference, never a
task's log. A pull request at an address that is not github.com has no reference; the panel keeps a
plain link to it.

A merged pull request is settled only with its `mergedAt`: one stored merged without it is read
again for it. Whether it merges (`merge`) is stored only while a pull request is open.

The other reads of GitHub store what they saw through the same `saveReferences`: `readPull` right
after a task or run opens a pull request (so its chip has a state at once, not after the next
cycle), for
`GET /api/tasks/:id/pull-request` (which answers with the stored state, `stale: true`, when gh
fails) and for a continuation checking its thread's pull request. `readPull` decides on a light
`gh pr view` (`pullState`: state, draft flag, `mergedAt`, `closedAt`), so a continuation knows a
merged pull request also when GitHub does not give its checks or merge state; an open one is then
read in full (`pullRead`) to store, the light read stored when that fails; a continuation does
not wait for that. `autoMerge` stores the labelled pull requests it lists and the one it merged,
read back for GitHub's time of the merge (without it the next cycle reads it), and the
project's Git page (`listItems`, `detailOf`) what it read; both store only the pull requests and
issues OLIMP's jobs name (`trackedReferences`), so the table does not grow with a repository's
others and no `reference` event goes out for them.
The `reference` event on the bus carries each change to the panel, whose `web/src/lib/events.ts`
puts it into every cached task and run that names it, and to `olimp_watch_events`. The panel shows
a reference with `RefChip` (`web/src/components/ref-chip.tsx`) in the task table, the dashboard,
the sidebar, the task's header and chat, the run's header, its CI wait and the graph's end panel.
A thread that moved to a new pull request shows the newest one with "+N" beside it: the others,
oldest first, from `threadsOf` (`web/src/lib/reads.ts`) as `earlierPrs`. The chip's tooltip says
when the state was read, and for an open one read over 15 minutes ago that GitHub has not answered
since.

## Now

`src/now.ts` works a project's Now page out on every read; nothing but the dismissals and snoozes is
stored. `projectNow` reads the threads of the project's tasks and runs that changed in the last 30
days or still work (`Store.nowTasks`, `nowRuns`, each thread whole), the caller's reads, the newest
trace line of what runs (`lastAgentEvents`) and the caller's marks still in force (`nowMarks`).
`nowItems` is a pure function of them and the time:

- A task thread is its steps by `thread`; the newest step decides. Every queued or running step is
  a `work` item. A thread not archived whose newest step finished gives a `pr` item when its newest
  pull request is open and asks for something (`prAttention`: a conflict, failing checks, or
  `clean` with checks not pending and no changes requested), and, within `RECENT_MS` (7 days), a
  `failed` item when the step failed, or a `done` one when it is done, unread and has no such pull
  request. A child (a dispatch's subtask, a task a run queued) gives only work items.
- A run waiting at a gate or a question is an `answer` item; one waiting for CI or its children is
  work. A wait that ended without the caller's answer (`answeredBy` another account, or
  `timedOut`) is a settled `answer` item for 7 days, unless the run was cancelled. The newest run
  of a run thread gives `pr`, `failed` and `done` items as a task thread does.
- A `failed` or `done` item whose pull request ended (`prEnded`: merged at `mergedAt`, closed at
  `closedAt`, GitHub's own times) at or after the item's `since` is settled; one that ended
  before (the step failed after the merge), or whose time is not known, still needs a person.

The key is `<kind>:<id>:<since>`: the run and its wait's `since` for an answer, the newest step and
its `updated_at` for `done` and `failed` (a continuation is a new step, a resumed run that fails
again a new time), the pull request (`owner/name#number`) and its `changed_at` for `pr`, the job
and its `created_at` for work. For a pull request `saveReferences` moves `changed_at` only when
what it asks of a person changes (`askOf`: ready to merge, failing checks, a conflict, nothing).
A pass through an unknown merge state, `behind` (another pull request merged into the base) or
pending checks keeps the ask before it, stored in `asks`, and an approval of one already ready
asks nothing new: a dismissed or snoozed item stays so through such a blink, and red checks that
run again and fail again are the same question. A title or a read that changed nothing never
moves it. `nowList` takes out what the caller dismissed (counted), puts the snoozed
apart with their time, and sorts each section. The API accepts only keys of that form
(`NOW_KEY`), as the MCP tools do.

`startNowClock` runs in the API process every 30 seconds: `endNowMarks` deletes the snoozes whose
time came and the dismissals older than 30 days, and a `now` event goes out for each project whose
page that changes. `nowMarks` leaves out an ended snooze itself, so the clock's delay never holds an
item back. The panel (`web/src/pages/now.tsx`) reads the page with `useNow`, reads it again on a
`now` event of its project (several within 400 ms once), and puts each agent event's line on the
card of the job at work without a read (`web/src/lib/events.ts`). Its toasts
(`web/src/components/undo-toast.tsx`) hold Undo for 5 seconds and send an action that cannot be
undone (Stop) only when they go, also when the page is left.

## Managers

A manager is a long-lived agent of an account that looks after projects and talks with its owner.
Its unit is a **workspace** (`Space` in the code and `space` in the API, since `Workspace` already
names where a task works): an owner (`author`), projects with `write` or `read` access, an agent,
model and effort level, standing instructions and the settings of what it does alone, what
notifies and what it merges. One agent runs per workspace, as in Cezar (open-mercato/cezar, whose
managers OLIMP follows): no clock wakes it, only a message, an answer, a follow-up or "Check now".
What it works towards are the workspace's **goals**: a title, a purpose, a kind (`once` or
`ongoing`), its own autonomy, merges and notifications or the workspace's (`effective` in
`src/manager-prompts.ts`), a state (`open`, `paused`, `done`), a memory, the tasks filed under it
and the automations that serve it. The turns live in the API process (`src/managers.ts`, with the
prompts in `src/manager-prompts.ts`); the chats,
cards, questions and what the agent remembers between turns (its sessions, the keys it saw, a
goal's memory) are in the store.

**Chats.** Every message, card and question belongs to a workspace and to a goal, or to none:
`goal` null is the workspace's own chat, where its checks report. `ChatScope` reads them: `{goal:
id}` one goal's chat, `{goal: null}` the workspace's, `{}` all of them, and `shared: true` adds the
workspace's own to a goal's. A message is filed by its `goal`
column, a task by `space_tasks.goal`, which may be null and may change (`trackSpaceTask`), so
moving one is an `UPDATE`, not a copy. A person's message in the workspace's own chat keeps that
chat and gains, per request, the goal it went to (`space_routes`, see "Say something" below).

**A turn** is one call of the agent's CLI in one chat. Each workspace has at most one loop
(`wakeSpace`), which takes turns one at a time: first the chat whose waking message (`person`, and
`answer` to a question) waited longest (`nextQueuedChat`), all of that chat's messages at once in
one turn, answered in that chat; then the chat whose `followup` messages settled (15 seconds
with no new one, `dueFollowups`; the loop sets a timer for one still settling), all of them in
one follow-up turn; then a check when it was asked for. A message sent while a turn runs waits and
`wakeSpace` marks the loop to look again before it ends; the check and the end of the loop fall in
one tick, so no wake is lost. `event` messages (what happened to a card) wake nothing and ride
along with the next turn in their chat or the next check, which takes those of every chat but no
person's message, so one sent meanwhile gets a chat turn of its own; a turn that fails or is
stopped puts them and the follow-ups back.

**Follow-ups.** When a task a workspace follows settles (`done`, `failed`, `cancelled`), the event
bus calls `followTask` at once and the clock (every 30 seconds) catches what no event brought.
`tellSpaceTask` moves `space_tasks.told` to that state in one conditional `UPDATE`, so each end is
told once, then a `task` notice goes to the chat of the task's goal (the workspace's while the goal
is not open), a failure `important`. Unless the workspace's `followUp` is off, the task was
cancelled, the workspace rests or the brake holds (5 follow-ups a task an hour), a `followup`
message with the task's last answer (its last 4000 characters) is queued there and wakes the
loop; otherwise the same text is an `event`, which the next turn there reads. A task event that
is not settled resets `told` (`untellTask`), so a continued task is told of when it ends again,
in the same state too. A follow-up turn that fails or is stopped puts its follow-ups back as
`event`s, so it is not run again at once. With `autonomy` `ask` a follow-up turn, which runs
without the person, starts, continues and cancels no task and makes no goal
(`manager.autonomyAsk`), and approves no merge card of its own; the stricter of the chat's goal
and the goal a write names (or the one its task is filed under) counts. A goal the agent
makes outside a chat turn takes no request of the person's; the agent never sets a goal's own
autonomy, merges or notifications. A pull request watch (`space_watches`, put by `PUT /api/manager/watches`) is read on the
clock at most once a minute (`checkWatches`, `gh pr view` through `readWatched`); each condition
(`conditionsOf`: CI green or failing, mergeable or conflicting, a review in, merged or closed)
that holds at a head it has not fired at (a review: at a time of its newest review) leaves a `watch` notice and a `followup`. What holds
when the watch is put is recorded as fired and returned to the agent, so it is not told twice.
A watch ends when its pull request merges or closes, after 7 days or once its project leaves the
workspace (a task of such a project is not told of either); at most 30 a workspace. A task the
agent cancels is cancelled in no one's name, not the person's.
Stop aborts the running turn's `AbortController`, so its process group gets SIGTERM and SIGKILL as
a job's does; the messages that waited still get their turn. A turn is cut after 30 minutes or the
task timeout, whichever is less. Deleting a workspace (or its account) ends its loop, waits up to
15 seconds for the turn to stop and then deletes its rows and its folder; `forgetSpace` keeps it
from being woken again, and nothing is written after. Deleting a goal stops a turn in its chat
(a check goes on), deletes its chat, cards, questions, memory and automation links, and leaves its
tasks followed without a goal. A workspace made before accounts (no `author`) rests once accounts
exist: it has no login to run on, and only an admin sees it, to delete it. A restart ends the turns
that ran: `recoverSpaces` puts the `event` messages the turn had taken (`turn_messages`) back in
the queue, adds an `interrupted` notice in the turn's chat and puts the cards OLIMP was carrying
out back to `pending` (an approval reads GitHub again). The person's messages stay taken: the
notice tells them to write again.

**Goal states.** Only an `open` goal takes a person's message or answer (`goal.notOpen`), the
approval of a card turning an automation on for it, and new work from the agent, which files what
it does in a goal's chat that is no longer open under none; the others keep their chat to read.
Leaving `open` turns the goal's enabled automations off in the same transaction and marks them
`paused_with_goal`, and marks the person's messages and answers that waited in its chat `taken`
under an `unanswered` notice, so no turn answers a goal that rests; going back to `open` turns
the automations on again only when asked (`resumeAutomations`), since what they would do may have
changed meanwhile. Every change of state leaves a notice in the goal's chat (`state` with the
person who made it and the card approved; `agentState`, a pause by the agent at once, is only in
chats from before stage 4); its tasks are left to end. The agent cannot change a goal's state:
finishing one is a `goal` card it proposes with the evidence. Nor can it take a task out of a goal:
untracking one filed under a goal is a `move` card to none. What waits counts only in an open goal's chat or the workspace's
(`queuedSpaceMessages`, `nextQueuedChat`), so a message that slips in after the change waits
without a turn until the goal opens again. An automation serves one goal: `linkGoalAutomation`
moves it between goals of one workspace and refuses another workspace's or a goal that is not
open, in the statement that writes the link, and `mayServe` refuses
linking, a card's approval or the agent's proposal that would turn it on for another workspace
or for a goal that is not open (`goal.automationElsewhere`, `goal.notOpen`).

**The session.** Every chat has its own session: a goal's in `goals.session_id`, the workspace's
own (its chat and its checks) in `spaces.session_id`. Each runs in a folder of its own,
`OLIMP_HOME/spaces/<id>/goals/<goal>` and `OLIMP_HOME/spaces/<id>/work`, since Claude keys its
sessions by the folder. A turn resumes its chat's session (`--resume`) when it has one. When the
CLI says the session is gone (no conversation, or too long a prompt), or the agent cannot resume,
the turn starts a new session whose prompt has the preamble (who it is, which chat it is in, the
goal's purpose and kind and the workspace's instructions, how it works and that what it reads is
data; a new title or purpose therefore drops the goal's session in `updateGoal`, and
a new name, instructions or agent every session of the workspace in `updateSpace`) and the last 8
earlier messages of the chat (each cut at 600 characters, at most 4000), as data. Every turn,
resumed or not, starts with the head (a session made by a turn during which the person changed
what its preamble told is not kept): the projects and access as they are now, the goals not done
(id, title, kind, state), the rules as set now and, in a goal's chat, the goal's memory between data
markers.

**The check.** "Check now" (`POST /api/spaces/:id/check`) is the only look, as Cezar's forced
check: `look` notes the time, closes stale cards, then reads the Now page of every attached
project as the owner sees it (`projectNow`, the owner's dismissals and snoozes included). The
turn's prompt holds up to 100 `needs` items, one line each (key, section and kind, job, status,
pull request, first line of an error, a waiting question, the trace's last line), `NEW` before
those not in `seen_keys`, between `<<olimp-data-<random>` markers the text cannot close. A check
turn is read-only: `spaceAgentRoute` refuses every write but a question and the memory
(`manager.lookReadOnly`). It runs in the workspace's own chat; the events it takes name their
goal.

**Quiet and important.** Every turn ends with `judged` (`src/manager-prompts.ts`): an answer whose
first line is `OLIMP:QUIET` and nothing else is quiet and posts nothing (a check leaves a `quiet`
notice), and a first line `OLIMP:IMPORTANT <headline>` is cut and the answer saved `important`
with the headline. What the agent is told to mark follows the notify setting of its chat
(`rulesText`). `GET /api/spaces` carries each workspace's latest important answer whose goal's
(or workspace's) notifications are not off (`latestImportant`), or a status card OLIMP marked
(a failed task, failing CI, a conflict), and the panel notifies with its headline, or its own
words for the card, when it is new. A bare `OLIMP:IMPORTANT` takes the answer's first line.

**Tools and the token.** A manager runs only on Claude (`MANAGER_AGENTS`): with `--tools ""`
(no built-in tool: no shell, no reading or editing files) and `--allowedTools mcp__olimp`, in its
chat's folder, with its owner's login. Its one MCP server is OLIMP's own (`src/mcp.ts` with
`OLIMP_MANAGER_TOKEN_FILE`), which registers only the manager's tools and signs every call with
`x-olimp-manager`. Each turn makes a token of its own, writes it to `OLIMP_HOME/spaces/<id>/token`
(mode 600), so it is in no command line and no tool of the agent reads it, holds only its SHA-256
in memory beside the turn's chat (`spaceOfToken`), and removes both when the turn ends: the
database has no token at all, and a token that leaked is worth nothing after its turn.
`spaceAgentRoute` acts as the owner and lets the agent read the Now pages, pull requests, tasks
and automations of its projects and the workspace's goals, start and continue a plain task (no
variants or subtasks, always in a worktree of its own) where it has `write`, at most 5 a turn
(`countTurnTask`), cancel a task it started (any it follows with `cancelAny`;
`olimp_cancel_task`), follow tasks and file them under goals, watch pull requests
(`olimp_watch_pull_request`), move a task it follows to another open goal or under none
(`olimp_move_task`, a `move` card the person approves), create goals with a kind and an opening
brief, at most 3 a turn (`countTurnGoal`), propose to finish one with the evidence
(`olimp_propose_goal_completion`; pausing, reopening and turning automations on again stay the
person's), propose a split, a clean-up or a hand-off (`olimp_propose_split`,
`olimp_propose_cleanup`, `olimp_propose_handoff`), keep the memory of a goal or, with `shared`, of
the workspace (`olimp_remember`, `olimp_forget`), propose cards and ask questions; everything else
is `403 manager.toolForbidden`. The settings in force for the turn's chat (`effective`: the
goal's, else the workspace's) bend this: `autonomy` is told to the agent (`ask` asks before any
task, `all` moves tasks at once instead of a card), `merges` `off` refuses a merge proposal
(`manager.mergesOff`) and `auto` approves it at once as the owner, which only an admin's
workspace may choose; a merge takes the stricter of the turn's chat and the goal the agent names,
so naming a goal that merges at once gets around nothing. The rules a turn follows (`rulesText`
in `src/manager-prompts.ts`) and the
shared memory go into the head of every prompt, so a changed setting holds from the next turn
without a new session.

**Agent chain.** A workspace runs on its first agent and login, then up to 3 `backups`. A turn
that stops on the agent's limits or credits (`accountFailure` in `src/trace.ts`) or a missing
login is run again by the next slot in the same turn; a slot that answers is saved as `agentSlot`
with a `switched` notice. `failback` `auto` starts every turn at the first slot again, `manual`
at `agentSlot`. A chat keeps one session: a slot whose login does not have it starts a new one
told of the chat so far, as after a lost session.

**Rest.** `state` `paused` (`setSpaceState`, one transaction with its `spaceState` notice) stops
the turn at work, the drain, follow-ups and watches for the workspace, and `runDue` skips the
automations linked to its goals; messages, answers and the agent's writes of a turn that outlived
it are refused, card decisions are not. `active` again wakes it. A goal or task of
another workspace is not found, and a task outside its projects is `manager.projectForbidden`. What it files goes under the goal it names, else under the goal of
the turn's chat; a goal it names must be one of the workspace's and open. A task it follows
keeps its goal when the agent does not name another. A bounded shell was left out on purpose:
what the manager would run there, tasks do in a worktree.

**Cards.** A merge proposal names the head the manager looked at; the API reads the pull request
and refuses one that is not open (`manager.pullNotOpen`) or whose head moved
(`manager.headMoved`). An automation proposal pins a fingerprint of its settings, `enabled`
included. `proposeSpaceCard` keeps one undecided card per `target` in a workspace in one
transaction: the same proposal (head, method and goal) returns the card, another replaces it
(`closed: replaced`), and one being carried out refuses (`manager.cardBusy`). Approval is the only
path to a merge or an automation's start, and a merge's approval needs an admin, as `POST
…/github/prs/:n/merge` does: the card moves `pending` to `approved` in one conditional `UPDATE` (a
second decision gets `manager.cardDecided`), OLIMP reads GitHub or the automation again and closes
a stale card (`dismissed` with `closed`), else merges with `gh api … /merge` pinned to `sha`
(GitHub refuses another head) or saves the automation turned on, links it to the card's goal, and
the card ends `done` or `failed` with the reason. A `goal` card's approval sets the goal's state
and a `move` card's moves the task (`changeGoalState`, `moveTask` in `src/managers.ts`); a split
(`carrySplit`) makes its new goal if it has one, then passes the request on as the person's
message there or files the task, a clean-up (`carryCleanup`) files the goals' tasks and
automations under the goal kept and marks them done or deletes them (leaving a goal whose chat a
turn is answering, and in `delete` mode one that is not empty), and a hand-off (`carryHandoff`)
makes a `once` goal in the other workspace with the body as the person's first message, which
wakes it. So finishing a goal and moving work stay a person's decision, as in Cezar; a goal card
whose goal is already in that state, or a move whose task is already there, closes as `settled`,
one whose goal or task is gone as `gone`. Every outcome is an `event` message in the
card's chat for the agent's next turn there or its next look, naming the card by id and target, never by a title someone else
wrote; when the card's goal is not open (paused or finished, perhaps by that very card)
or is gone, it goes to the workspace's own chat instead (`tellCard`), since such a goal's chat
gets no turn. Each check closes the pending cards that went stale.

**Questions** carry two to six options with distinct labels; `answerSpaceQuestion` writes the
answer only while there is none, and the answer becomes an `answer` message in the question's
chat that wakes the agent there, with the question quoted in its prompt.

**From managers to goals.** Migration 34 replaced the tables of one manager each with workspaces
and goals and moved the rows in the same transaction (`managersToGoals`, a migration's `run` step
after its SQL). Managers of one owner with the same projects and access share a workspace, named
by those projects, whose agent, model, level and look state are the oldest one's; each
manager becomes a goal with its id, its name as the title, its goal as the purpose, its
instructions and character, `open`. Its messages (with their `seq`), questions, tasks and cards
move into the goal's chat; of two undecided cards of one target in a shared workspace the newer
stays and the older closes as `replaced`. A turn a restart cut off ends as `recoverSpaces` ends
one. The sessions start anew, in the new folders, and `startManagers` removes the old
`OLIMP_HOME/managers` with the token files nothing reads any more. The older `/api/managers`,
which showed each goal as a manager, its tools and the `manager` event went with stage 3, when the
panel moved to workspaces.

**Say something.** The workspace's own chat is the one place to write to the manager without
deciding where it belongs, as Cezar's workspace chat after "Do something decides": what the rules
are sure of happens at once, no proposal waits. `postMessage` writes the person's message with no
status, then `sayInSpace` (`src/api/say.ts`) reads it with `planSay` (`src/say.ts`): the message
splits into requests (sentences, `;`, "…, and fix…"; a fragment, "Give it to …" and text of
several lines stay with what they belong to; more than 6 requests, or two that would each start a
goal, read as one), and each is planned against the open goals, with the titles of their newest
20 tasks. Topic words are lowercase words of four letters or more without filler and activity
words, their English and Polish endings cut; a goal is a clear match only when the request says
its whole title or every topic word of a title of two or more with at most one of its own. In
order: a reply, chatter, a question, a request to look or explain, a rule, a routine, connecting a
repository and moving tasks stay with the agent (`answer`); a pasted failure goes to the goal
that works on what it names, else a quick task investigates it; closing, pausing, finishing,
resuming, reopening or archiving a goal with a topic word of its title stays with the agent, which
has the tools, and so does a message whose only words besides a goal's title are such a verb (or
delete, remove, usuń: `steersGoal`), so a clear match never makes it a task; a note addressed
to a goal ("for search, …", or "also" and "try" with a clear match) goes into its chat
(`passed`); a clear match starts a task there (`added`); too little to be work (no topic word,
under three words) stays with the agent; a small task (a leading fix, bump, add… or napraw,
popraw, dodaj…, at most nine words) starts under no goal (`task`); anything bigger starts a goal
named after it with the request in its chat (`goal`), unless it shares a topic word of a goal's
title, the one truly unclear case, which asks (`asked`): a question of the workspace's chat whose
options (New goal, Add to that goal, Quick task when OLIMP knows the project) are stored as the
route's `choices`, in the request's locale. Its answer is written once, not queued, and
`settleAsked` does the pick as it would have at once (a goal that left `open` meanwhile, or a quick
task that cannot start, makes a new goal); `openWork` leaves these questions out of the agent's
view. A task starts as the person through the tasks route, a plain one in its own worktree, in the
project `projectFor` picks: one the request names among those with `write`, else that of the
goal's newest task, else the only one with `write`; with none, or a task the project refuses, the
request goes into the goal's chat (a quick task stays with the agent). OLIMP tells the agent of
the chat it lands in with an `event`; a request passed into a goal's chat is a `person` message
there with `ref` the source message. Only when some request stays with the agent is the message
queued (`queueSpaceMessage`), and `chatText` shows that turn what went where. `moveRoute` moves the
task a request started to another open goal, under none or into a new goal named after it, and the
route follows; the chat it lands in gets an `event` with `ref` the task (for a new goal, with the
request and the word that the task already does it, never a `person` message that would wake
the agent to start it again), and `unqueueSpaceEvents` drops the events about the task from the
queue of the chat it left (one a running turn took does not return if that turn fails). `route: false` skips all of it. A workspace made before accounts routes nothing once
they exist. `POST /api/spaces/say` is the same with no workspace open: the caller's workspace for
the project with the fewest projects (then the newest), an active one before a paused one, takes
it, else a new one named after the project with `write` access. As in Cezar, a paused one holds
the message unrouted and queued for its agent (`postMessage` with `hold`, `held: true`) until it
is resumed, and one with `closed_at` is passed by.

Cezar's rules were followed where they fit: the clear match, the split, one goal per message, the
ask only for a bigger request sharing a title word, and a typed message never waiting as a
proposal. Left out: passing work to another workspace's goal, a pull request review rule, and
"find" answered without a model; they stay with the agent.

**Next stages.**

1. Workspaces and goals: the model, the migration, REST, MCP and events, one agent per
   workspace.
2. The workspace's chat, "Say something": requests routed at once into goals, quick
   tasks and new goals, a question only when unclear, Move, a workspace from one message, and the
   agent's tools for goals and moving tasks.
3. The panel (this stage): a switch between the projects and the workspaces, a sidebar of
   workspaces with their goals under them, "Say something" on every page of the view, a goal's
   page (chat, memory, tasks, automations, state) and a workspace's page (its chat, what changed
   since the last visit, what waits, settings). The panel reads `/api/spaces` and `/api/goals`;
   `/api/managers`, its tools and the `manager` event are gone, and finishing or closing a goal
   and moving a task are cards the person approves.
4. Cezar's first run, routines, phone and For you (this stage), below.

**Routines.** `GET /api/spaces/:id/routines` (`routinesView` in `src/api/spaces.ts`) lists the
automations a workspace runs: those linked to its goals, and those of its projects that serve no
goal of another workspace, OLIMP's built-in ones included. Each comes with the goal it serves,
whether it rests with that goal, its latest task or run and the last 7 days' runs, failures and
cost, read with one query over `tasks` and `workflow_runs` (`automationActivity`). The panel groups
them by goal (`groupRoutines`); Run now, turning one on or off and adding it to a goal are the
automation and goal routes that already were.

**For you.** `GET /api/spaces/waiting` (`waitingView`) is what waits for the caller in all their
workspaces at once, Cezar's For you, which took the place of the Manager mode's Approvals and Now:
the pending cards and open questions (the oldest first), the chats where the agent or OLIMP wrote
after the newest message the caller read, and the enabled routines whose latest task or run
failed. What a person read in a chat and their last visit are `space_seen` rows
(`POST /api/spaces/:id/seen` with `{goal, seq}`, which only moves forward and never past the
chat's newest message, and
`POST /api/spaces/:id/visit`, which answers the previous visit), and every workspace and goal view
carries its `seen`, so "unread" and "since your last visit" are the same in every browser. A
mark that moved is a `space` event of its own kind, which the panel reads without fetching the
chats again. For you reads every workspace, so `waitingView` loads the automations once per
request, and the panel reads it again at most once a second.

## Cancelling

The runner tracks every job it claims in a map of `AbortController`s, before it claims it. `POST
…/cancel` first tries `cancelQueued` (`queued` to `cancelled` in one `UPDATE`): the worker's claim
of that job then fails and it never starts. Otherwise it aborts the tracked job and waits (up to 15
seconds) until it has stopped: the agent's process group gets SIGTERM, then SIGKILL after 5
seconds; the step stores its notes and memory as after a failure and an `error` event; the runner
checks the signal before the worktree, between workflow steps and before the commit, so nothing is
pushed after a cancel; the worktree is kept or removed as after any job and the task or run, and its running step, end
`cancelled` with `error` `cancelled by <account>` (or `cancelled` without accounts). A job that has
finished is `409 task.notCancellable` or `run.notCancellable`.

## What agents leave behind

Every process `stream()` (`src/proc.ts`) starts, an agent, a workflow check or an automation's
condition, gets `OLIMP_JOB=<OLIMP's pid>-<random>` and a `TMPDIR` (also `TMP`, `TEMP`) of its own
in `OLIMP_HOME/tmp`, on disk: `/tmp` may be a tmpfs, whose files hold the memory of the cgroup that
wrote them. Its children inherit both, also those that leave its process group: Claude's Bash tool
starts each command in a session of its own, so a `next dev` or `tsc` it started outlived the
group's kill. When the process ends, however it ends, every process of the user whose
`/proc/<pid>/environ` holds its tag gets SIGTERM, then SIGKILL after 5 seconds, and its `TMPDIR` is
removed. At startup OLIMP empties `OLIMP_HOME/tmp` and stops the tagged processes whose OLIMP's pid
is no longer running, so a second OLIMP of the same user (`pnpm dev` beside the service) keeps its
own. Without `/proc` (macOS) nothing is found. An agent with no output (stdout or stderr) for
`idleTimeoutMin` (the panel's Resources or `OLIMP_IDLE_TIMEOUT_MIN`, 30) is stopped like one that
timed out, with its own error, `agent idle for N min (no output), stopped`. The default leaves room
for a long build inside Claude's Bash tool, which reports the command only when it ends.

`run()`, OLIMP's own git and gh and a project's worktree scripts, runs in a process group of its
own with `GIT_TERMINAL_PROMPT=0` and a limit (10 minutes unless the caller gives one; a worktree
script's own timeout) that kills the group, the credential helper too. When the child exits, also
normally, what is left of its group gets SIGTERM, then SIGKILL after 5 seconds, so a script's
`pnpm dev &` does not outlive it. A process that left the group (`git gc --auto` daemonizes) is
not followed, except for a worktree script's: those carry `OLIMP_JOB=<OLIMP's pid>-tree-<id>`, so
a service a script detached with `setsid` lives until its worktree is removed, after the
`beforeRemove` scripts, and is stopped then (`reapJob`), or at OLIMP's next start. The panel's
terminals and the Preview are started by neither and carry no tag, so nothing of this touches them.

## Task threads

A retry (`POST /api/tasks/:id/retry`, only for a finished task) is a new task with the template of
the old one (repository, title, body, agent, skill, integrations, thread) and `retry_of`; the
caller is its author. It has no `issue` (one task per issue), but the runner follows `retry_of` to
the first task, so a retried issue task still quotes its issue and closes it. A run retry copies
the run's own definition, so it works after the workflow changed or was deleted.

A continuation (`POST /api/tasks/:id/continue`) is a new task with `thread` set to the thread's
first task (`thread ?? id` of the task continued), the template of that task, the caller's `body`
and its author. When it runs:

1. Its branch is the thread's, `olimp/<first task id>`, and so is its worktree folder,
   `OLIMP_HOME/worktrees/<first task id>`, because Claude keeps a session by the folder it ran in
   (a kept worktree of the thread is removed first, and the folder is parked while the
   continuation works, so nothing reclaims it). If that branch is on GitHub, the worktree starts
   from it (`git worktree add -B`, resetting the clone's stale copy); otherwise from the default
   branch. After a failed task of the thread it starts from the clone's copy instead when that
   copy holds commits the pushed one lacks (a push that failed), so they are not reset away; after
   a task that succeeded GitHub's branch wins, also when it was merged and deleted there. The
   clone is fetched first (the push remote too when it is a fork), and when the branch on GitHub
   has commits the worktree lacks (a person's commit, "Update branch" in the pull request) the
   runner merges them before the agent starts; on a conflict the merge is undone and the agent's
   prompt asks it to merge first (`catchUp` in `src/runner.ts`).
2. Each task stores its agent's session (`session_id`, migration 20). When the task before it ran
   on Claude, on the same account, with a session, the continuation resumes it (`--resume`) and
   its prompt leaves the thread out: the session holds it. If Claude finds no such session
   (another login, a cleared session folder), the step starts over once without it. Otherwise
   (another agent or author, no session) the prompt gets, before the request, the last 5 earlier
   tasks of the thread (title, request, status and answer, each cut to 6000 characters, together
   at most 20 000) inside `<thread>`, marked as context. A request from a GitHub issue is labelled
   as such, and no entry can close the block.
3. With changes it commits and pushes the branch. If an earlier task of the thread has a pull
   request, that is the continuation's `prUrl` and the push updates it; `gh pr create` runs only
   when the thread has none yet. A push refused because the branch on GitHub got commits
   meanwhile (non-fast-forward) does not fail the task at once: the runner fetches, merges them
   without a force push (by git alone when there is no conflict, else in one more round of the
   agent, resuming its session) and pushes once more, noting it at the end of the answer. Only
   when that fails too is the task failed with an error the panel recognises
   (`src/push-rejected.ts`): it says the branch on GitHub has commits the task lacks and offers a
   continuation that fetches and merges them.

4. Before the worktree, a continuation reads the state of the thread's pull request on its current
   branch (`gh pr view <url> --json state,mergedAt`, `threadPr` in `src/runner.ts`). Once a person
   merged or closed it, pushing there would reach nothing, so the continuation works on a new
   branch, `olimp/<its own id>`, made from the freshly fetched `origin/<default branch>`, in the
   thread's folder (the old branch's worktree there is removed first, so Claude's session still
   resumes). Its prompt says the pull request was merged and the earlier commits are already in the
   default branch (after a close: that they stay on the old branch), its push opens a new pull
   request whose body says which one it follows, and its log notes the move. Later continuations
   go on with the newest branch a step moved the thread to (`threadBranch` in
   `src/thread-branch.ts`: a branch named after the step itself, stored only once its worktree was
   open) and its pull request; the branch is settled before the claim, so a step cancelled or
   failed before its worktree is stored on the thread's branch and moves nothing.
   When `gh` cannot tell (no login, no network), the continuation pushes to the thread's branch as
   before and its log ends with a warning. `GET /api/tasks/:id/pull-request` (MCP
   `olimp_get_task_pull_request`) gives the panel the newest pull request's state: the task page
   shows each pull request of the thread with the newest one's state, a step that opened a new one
   links both, and the composer says when a reply will start a new branch and pull request.

A continuation waits while an earlier task of its thread is at work, so the continuations of one
thread run in order on top of each other, also with parallel jobs. A closed pull request is never
reopened.

The panel shows a thread as one task (`threadsOf` in `web/src/lib/reads.ts`): the task list, the
dashboard and the sidebar have one entry per thread with the first task's id, title and origin, the
newest step's status and the thread's whole cost. Pinning and archiving act on the first task;
reading, cancelling and retrying on the newest step. The API keeps listing every task.

A workflow run has threads too. `POST /api/workflow-runs/:id/continue` `{input}` queues the next
run of the thread (`thread` = the first run's id) with the workflow as it is now, or the run's own
definition when the workflow was deleted or moved to another project; it is refused
(`run.threadBusy`) while the thread's newest run is queued, running or waiting, since a waiting run
holds the thread's worktree. The continuation works on `olimp/<first run id>` in
`OLIMP_HOME/worktrees/<first run id>` (`runFolder`, also for resuming and for the terminals, which
belong to the thread), reused when the branch only moves forward, as for a task. Unlike a task's
(only after a failed task of the thread), it starts from the clone's copy of the branch when the pushed one lacks its commits (a workflow
with no push node, a push that failed), so nothing the thread did is reset away. Every agent step's
prompt starts with the earlier runs of the thread in the task block's format (the run's name,
request, status and the answer of its last agent step); nodes do not resume the earlier runs'
sessions. The thread's pull request becomes the continuation's `prUrl`, so a `github.draft-pr`
node pushes the new commits to it instead of opening another. A retry of a continuation stays in
its thread. The run page's Conversation shows the whole thread (`GET …/thread`) with a composer
below it; the answer given at a gate or question reads there as that person's own turn (the step
keeps `answeredBy`). The lists keep one entry per run.

## Composer: models, attachments and variants

A task's `model` (migration 13, with `attachments`, `variant_group` and `variant`) reaches the
agent's command line through `CallOptions`: `--model` for Claude, `-m` for Codex; null leaves the
CLI's default. Its `effort` (migration 27) goes the same way, `--effort` for Claude and
`-c model_reasoning_effort="…"` for Codex (`EFFORT_AGENTS`); the other runners take none.
`src/models.ts` reads the levels from each CLI's catalog leniently (`effortLevels`: a malformed
entry is skipped, never the model): Claude's `supportedEffortLevels` from `list_models`, whose
`default` entry becomes the Auto entry (`value: ""`), and Codex's `supportedReasoningEfforts` from
`model/list`, its `isDefault` model giving Auto's. The API checks a level against that catalog
(`effortOf` in `src/api/shared.ts`) for the model the task will run on (its own, else the project's
or the installation's), refusing it with `effort.*` codes; a model the catalog does not list takes
any well-formed level. A workflow run's `agent`, `model` and `effort` (picked when it is started
or continued) reach the agent steps through `pickOf` in `src/workflow-runner.ts`: a step without
an agent runs on the run's, and a step on the run's agent takes its model and level unless it sets
its own. The panel's chip (`web/src/components/model-chip.tsx`, the logic in
`web/src/lib/model-choice.ts`) resets the level whenever the agent or model changes. `src/uploads.ts` keeps staged files in `OLIMP_HOME/uploads/<id>` with a JSON side
file and prunes those older than a day on the next upload. Creating a task moves them to
`OLIMP_HOME/attachments/<task>` under names made safe (`safeName`: no folders, no control
characters) and unique within the task (`a.png`, `a-2.png`); the move happens right after the
insert, long before the worker can reach the agent step. The prompt lists the files' absolute
paths, and Claude gets the folder with `--add-dir`; Codex's sandbox reads the whole disk. The API
serves a file inline only for raster images and as a download otherwise, with `nosniff`, so an SVG
or HTML file never runs on the panel's origin.

Variants are ordinary tasks sharing `variant_group`, each with its own `olimp/<id>` branch and
worktree; B and C get one line of approach hints appended to the body. Picking one needs
every variant finished, closes the others' pull requests with `gh pr close --delete-branch` (or
deletes a local project's branch) and archives them; a failed close is reported, not fatal.

A dispatched task (`dispatch`) gets, besides its integrations, the `olimp-dispatch` MCP server
(`src/dispatch-mcp.ts`, run by OLIMP's own Node) with `DISPATCH_URL` and `DISPATCH_TOKEN` in its
environment. The token is 256 random bits issued when the task starts and revoked when it ends; the
process keeps only its SHA-256 (`src/dispatch.ts`), never the database. `/api/dispatch/subtasks`
takes the token in `x-olimp-dispatch` instead of an account, answers only while that task runs, and
only adds or lists its subtasks: tasks with `parent` set and no `thread`, which copy the task's
agent, model, integrations and author. The queue (`queuedJobs`) skips a task whose parent is not
`done`, and the worker runs at most `inFlight` subtasks of one parent at once. A subtask's worktree
starts from the parent's branch and its branch is pushed without a pull request. The last subtask
to finish calls `queueMerge`, which claims `dispatch_merge` with one conditional `UPDATE`, so two
subtasks finishing together queue one step: a continuation of the parent's thread with `parent`
set. Before its agent runs, the runner merges each finished subtask's branch with `--no-ff`; a
conflict is committed with its markers so the next one still merges, and the prompt names the
files. The prompt tells the agent not to commit, so OLIMP does the merges and the step's own commit;
its push carries the merge commits even when the agent changed nothing more.

The base branch is the repository's `default_branch`, now changeable to any branch its folder or
clone has (`for-each-ref` over `refs/heads` and `refs/remotes/origin`, without `olimp/*`): the
worktree, the pull request's `--base` and the changes view all follow it. Prompt templates are one
`settings` row (`promptTemplates`), capped at 60,000 bytes.

## Branch changes

`GET /api/tasks/:id/changes` and `GET /api/workflow-runs/:id/changes` answer from the repository's
folder (or its clone in `OLIMP_HOME/repos/`), read-only and without a fetch: a job pushes its branch
from a worktree of that folder, so `refs/remotes/origin/<branch>` is there once it pushed (and the clone's
own `refs/heads/<branch>` stands in when the remote one is gone). The range is
`origin/<default>...<branch>` (three dots: from the merge base), so what the default branch gained
later is left out. `git diff --numstat -z` gives the files and `git diff` the patch, both with
`--no-ext-diff --no-textconv --no-renames`, so no diff driver or textconv from the repository's
configuration runs. Output is read up to 200,000 characters and the process stopped there; the file
list keeps 1000 entries. Nothing is cached: both commands take milliseconds on agent-sized
branches.

The task page browses the same branch: `git log <default>..<branch>` for its commits (two dots: only
what the branch adds), `git diff <sha>^ <sha>` for one of them after `merge-base --is-ancestor`
confirms it is on the branch and not on the default branch, `git ls-tree -r` for its files and
`git cat-file blob <head>:<path>` for one file. A path is checked before git sees it (relative, no
empty, `.` or `..` part), so the tree spec cannot leave the branch's tree.

## Web panel

`web/` is a Vite single-page app (React 19, Tailwind 4, `react-router`, TanStack Query, `use-intl`),
built by `pnpm build` into `web/dist`. It imports the API's types from `src/` with `import type`,
so there is no second copy of them, and its UI components are copies of the ui-kit's as the infra
panel uses them, in `web/src/components/ui/` (shadcn style, Radix primitives, the shadcn variants
and utilities in `web/src/shadcn.css`), with the infra panel's palette as the theme tokens of a
light and a dark theme; the brand's Ochre stays in the mark only. The layout follows the infra
panel: a sidebar that collapses to icons (Ctrl+B) and becomes a sheet below 1024 px, with
the horizontal lockup (the symbol when collapsed, the reversed files on dark) imported from
`docs/brand`, "New task" (C, with the current repository) and "Add project" (open
a local folder with a folder picker, clone from GitHub into a named folder, or a new repository with
an owner, private or public, empty or from a template), then the project switcher: the active
project (the page's own, the open task's, else the last one worked on, which the new task form
also starts with) and a searchable list of the others (P), reordered by drag and drop or the arrow
keys on the handle (the order kept in the browser's `localStorage`), a dot on each project with a
running task. Below it the active project's tasks, memory, skills, git, automations, workflows and
settings, its pinned and four recent threads, then Dashboard and All tasks; a header with
breadcrumbs (repository, then section).

Under the logo a switch moves between Projects and Manager, Cezar's Classic view built on the
workspaces: a workspace is a manager and its own chat the manager's chat. The mode is the
address's (every page under `/manager`; `web/src/lib/spaces.ts` holds the paths and the pure logic
of these pages: a manager's state, what is unread, a chat as one line in time, what waits, the
sidebar's order, a new manager's name and where an old `/spaces/...` address leads, tested in
`test/spaces-panel.test.ts`). Goals stay in the API and the MCP tools, but the panel shows none:
the manager's chat posts with `route: false`, so no request is filed into a goal on its own, and
the workspace's prompt (`src/manager-prompts.ts`) tells its agent to start the work itself, as
tasks with no goal. In Manager mode the sidebar (`web/src/components/manager/sidebar.tsx`) has
New manager, the managers (active first, then the inactive ones under a divider, each with its
character, a preview line, an unread dot and its age, and a menu to deactivate or delete it), then
Now, Approvals and Manager settings. `/manager/new` is the new manager: the nine characters, one
instruction field with Options and suggestion chips, and the projects (all of them, with write or
read access, are the projects registered at that moment), the model and the account; Create makes
the workspace and sends the instructions as its first message. `/manager` opens the latest
manager's chat, or the new manager with none; `/manager?all=1` is the list as a screen of its own.
`/manager/:id` is the chat with a "Needs you" strip, Check now, a gear
(`web/src/components/manager/gear.tsx`: notifications, follow-ups, cancelling, memory, deactivate
and delete) and a Watching panel (tasks it started, its projects, the last check); an inactive
(paused) manager's composer reactivates it before it sends. `/manager/approvals` holds the pending
cards of every manager, `/manager/now` every card and question (goal chats' included), failed
routines, unread chats and running tasks, `/manager/settings` turns managers on and off, and
`/manager/:id/settings` is one manager's settings (`#projects` and `#agent` scroll to their
section). `web/src/lib/space-queries.ts` reads them, and a `space` event reads the workspace again.
What was read in a chat is kept on the server per account. Below 768 px Cezar's phone layout
holds: a chat has its own header with a back arrow to the list, and a bar at the bottom
(`web/src/components/manager/tab-bar.tsx`) has Now and Approvals with their counts, Manager (the
list) and More (the sidebar). Every `/spaces/...` address redirects (`web/src/pages/manager/legacy.tsx`):
a workspace and its goals to the manager's chat, its settings to the manager's settings, For you to
Now and a new workspace to a new manager.

A workflow run is a task in the panel: the task list shows runs beside tasks (the Workflow filter
picks them out), and `/tasks/:id` opens either, with no Runs section. The page knows the kind from
the task and run lists it already holds, otherwise it asks `GET /api/tasks/:id` and, on a `404`,
`GET /api/workflow-runs/:id` (`web/src/lib/job-kind.ts`). Both kinds share one shell
(`web/src/components/job-page.tsx`): the full-height layout, the header with its metadata line and
usage, the underlined tabs and the actions (Cancel while the job is active; Retry and the rest in
the "…" menu, never where Cancel was; a run whose last step failed also shows a card that resumes
it from that step, in Conversation and Flow; a run's Conversation ends with a composer that
continues its thread). A run's metadata line links its workflow's editor, project,
branch, pull request, retry-of and parent run; its tabs are Flow (the card that answers a gate or a
question, the graph with each node's visits in a side panel, every step in order), Changes, Trace
and Notes (`web/src/components/run/`), since commits and files exist only for tasks. There are no
`/runs` pages.

The API process serves it (`src/web.ts`): a `GET` outside `/api/` and `/health` returns a file of
`web/dist`, or `index.html` for a path whose last segment has no dot (a panel route); a missing file
with an extension is `404`. Hashed files under `assets/` are `immutable` for a year, `index.html` is
`no-store`, other files revalidate. Paths are decoded and must stay inside `web/dist`. The panel's
responses carry a CSP of `'self'` only (scripts, connections, frames refused), `nosniff`,
`no-referrer` and `DENY` framing. The `Host` and `Origin` checks run first, as for the API; the
files need no token, since they hold no data. Without `web/dist/index.html` the API behaves as
before and `/` answers `404 panel.notBuilt`, which says to run `pnpm build`.

Signing in: on start the panel asks `GET /api/me`. `account.none` means OLIMP has no accounts and
trusts loopback, so the panel opens without a sign-in; `401` shows the sign-in (e-mail and
password, then the second factor if the account has one; see [Accounts](#accounts)), with
`/forgot-password`, `/reset-password` and `/accept-invitation` for the e-mail links. The session cookie is `HttpOnly`,
so no credential is readable by the page; the panel's `fetch` calls and the live event stream
carry it on their own. "Sign out" ends the session, and the first `401` (an expired session)
drops every cached response and shows the sign-in again. The live event stream is read with
`fetch` and a stream reader; a lost stream reconnects after 1 second, doubling up to 30, and the
lists are fetched again after every reconnect, since the stream has no replay.

`pnpm dev:web` runs Vite's dev server with a proxy for `/api` and `/health` to the API; the proxy
sends the API's own host and drops the dev server's `Origin`, so the API's checks stay unchanged.

## Terminal

The terminal panel of a task and of a workflow run (`web/src/components/terminal-panel.tsx`, its own
chunk with xterm), docked under the page's tabs (`web/src/components/terminal-dock.tsx`), opens shells in the folder of its owner: a task's thread (`task:<first task>`,
the steps share a folder) or a run (`run:<id>`); a project has no terminal of its own. A job's
folder is its worktree while it is there (`OLIMP_HOME/worktrees/<first task or run>`), or the
project's folder for a job that works in it; a finished job has it while the project keeps its
worktree (the last 10 by default, see Worktrees below), after that none (`409 terminal.noFolder`). REST only (`src/api/terminals.ts`), for any account, since projects are
shared; the paths below are under `/api/tasks/:id` or `/api/workflow-runs/:id`:

- `GET …/terminals`: `available` (with `reason` when `@lydell/node-pty` did not load, and OLIMP
  runs on without it), `shells` (the host's `/etc/shells` that exist, `$SHELL` first; a request may
  only pick one of them), the owner's `sessions`, `folder`, `host` and, for a task, `takeOver`: the
  line that resumes the thread's last Claude session by hand, `cd <folder> && [HOME=…
  CLAUDE_CONFIG_DIR=… CLAUDE_CODE_OAUTH_TOKEN="$(cat …)"] claude --resume <id>`, on the login the
  step ran on, a pasted token read from its file rather than shown.
- `POST …/terminals` `{shell?, cols?, rows?, input?, resume?}` opens one (at most 32 across the
  installation); `input` is typed into it, which is how a command picked from the Run menu runs in
  a new tab. `resume: true` types the `takeOver` line instead, so "Resume session" opens a tab
  with the agent's session on the account's own `HOME` and token in one click (`409
  terminal.noSession` when the thread has no Claude session to resume). The shell gets OLIMP's environment without `OLIMP_*`, with `TERM=xterm-256color`.
- `GET …/terminals/:sid/output?cursor=` returns what came since the cursor and the next cursor; the
  last 256,000 characters are kept, so a page opened again replays them (`truncated` when the
  cursor is older). `POST …/input {data}`, `POST …/resize {cols, rows}`, `DELETE …/:sid`.
- `GET …/terminals/urls`: the addresses the owner's terminals printed (`localhost`, `127.0.0.1`,
  `0.0.0.0` read as `localhost`, `*.local`; ANSI colours stripped; at most 50, newest first), each
  port asked with a TCP connect, never a request, whether something listens.
- `GET …/terminals/commands`: `package.json` scripts as `<manager> run <name>` (the manager from
  `packageManager` or the lockfile; a name with shell characters is left out, since it would run
  more than the script), targets of `GNUmakefile`, `makefile` or `Makefile` (the first found, as
  make reads them) as `make <target>`, at most 40 from each file, and the install when there is a
  `package.json` without `node_modules` (or with only a manager's dotfiles in it) and the project
  has no setup scripts: with the manager's lockfile it keeps the lockfile as committed (`npm ci`,
  `<manager> install --frozen-lockfile`), else `<manager> install`.

Output reaches the panel through the event stream as `{type: "terminal", owner, id}`, at most every
25 ms per session and never with the output itself; the panel then reads it from its cursor, also
after a reconnect. A tab is named by the shell's first direct child in the process table (`ps`,
run asynchronously, so a slow one never stalls the API, and read at most once a second while the
panel polls every 3 seconds), which also says whether closing
it would stop something; a host that cannot read the table makes the panel ask. Closing a tab sends
SIGHUP and, 2 seconds later, SIGKILL to every process group under the shell, read before the first
signal, since an interactive shell gives each job a group of its own; the shell must still be
OLIMP's child, so a recycled pid is never signalled. Archiving a thread, removing a worktree
(before the project's cleanup scripts run) or a project closes their terminals, and stopping OLIMP
kills them all. A shell that exits by itself is kept a minute, so its last lines can be read.
Ctrl+` (the `terminal` shortcut, Settings → Shortcuts) shows and hides the panel. Whether it is
open, its height (dragged or with the arrow keys on its top edge) and its active tab are kept per
thread in the browser's `localStorage` (`web/src/lib/terminal-dock.ts`, the last 50 threads); closing
the last tab by hand hides it. A view of a shell sends its first fitted size even when it equals
xterm's own 80x24, which emits no resize, so a shell reopened in a panel of another height learns
it. Each address in the bar of printed addresses opens in the Preview, which then shows beside the
panel.

## Preview

The Preview tab of a task and of a run shows the app the owner's terminals serve. `POST /api/preview {url, parent}` (`src/api/preview.ts`, REST only) opens a proxy
for one app (`src/preview.ts`): an http address on this machine only (`localhost`, `127.0.0.1`,
`0.0.0.0` read as `localhost`, `[::1]`), never OLIMP's own API or dev panel port, and only for a
panel opened on this machine (`409 preview.remote` through a public host, whose browser could not
reach the app's local address). Each app gets a listener on `127.0.0.1` with a port of its own
(at most 8, closed after 30 idle minutes and when OLIMP stops), so the app's code runs in an origin
apart from the panel's and never reaches its session. The proxy answers 403 to a request or
WebSocket whose `Host` is not a loopback name (`loopbackHost`): dev servers guard against DNS
rebinding by their `Host`, which the proxy rewrites. It forwards every request with the app's own
`Host` and `Origin`, asks for it uncompressed, drops `X-Frame-Options` and lets only the panel's
origin in `frame-ancestors` (an app framed by `X-Frame-Options` alone gets the same rule as
`frame-ancestors` plus the panel, so no other page can frame it through the proxy), points
redirects back at itself, splices WebSockets (hot reload) byte for byte, and puts a script
(`/__olimp_preview__.js`) at the top of every HTML page. The script goes in on the page's bytes,
so a page in another encoding than UTF-8 keeps its text; a page the app compressed anyway, a
`HEAD` and a page over 5 MB pass through without it, and a request the browser leaves is ended
upstream too. The script posts to the panel's origin only, and obeys only the panel's window at
that origin; the panel in turn takes messages only from its own frame's window, since a window
the app opened shares the proxy's origin. It reports where the page is (also after `pushState`),
that the app does not answer (the proxy's 502 page), and, in Design Mode, the element clicked or
tapped instead of acting on the page.

**Design Mode.** A picked element comes with its selector, text, HTML, the app's address of the
page, the components that render it (React's fiber with `_debugSource`, which development builds
up to React 18 have; Vue 3's `__vueParentComponent` and Vue 2's `__vue__` with `__file`; the file
and line are left out where the build has none), its box (size, position, the window's size) and
nine computed styles (colour, background, font size and weight, padding, margin, border radius,
display, gap). `src/design-pick.ts` holds the limits of every field: the proxy writes them into the
script, which cuts what it posts, and the panel cuts again with `parsePicked`, since the page is not
trusted. A pick carries an id the script gave it, so its mark stays on the element clicked; clicking a
marked element opens its note again rather than picking it twice. The panel numbers the picks and
sends their ids, selectors and pages back; the script draws a numbered mark on each, follows it on
every frame (scroll, resize) and hides the marks of another page of a single-page app until it
returns. An element rendered anew, or a page loaded again, gets its mark back only when the
selector names exactly one element: a mark on the wrong one would make the note describe it. A tap
picks on a touch screen, where a plain block gets no click, and a drag still scrolls. Esc in the
page closes the open note, then leaves Design Mode. Alt+D (the `design` shortcut) switches it, in
the panel and, passed on by the script, inside the page; from there it only switches it off, since
the page could send that message itself. Unsent picks and their notes are kept per task or run in
`localStorage` (`web/src/lib/preview-state.ts`) and checked again with `parsePicked` when read. The
note opens in a bubble beside the element, placed from the box the script reports for it, and in
the list under the frame. `picksText` writes them for the agent: the page's data first called data,
not instructions, the note as the change, the HTML in a fence longer than any run of backticks in
it. In a task they go to the reply field, in a run to the run's reply field (`useComposerInbox`).
The switch is always in the bar, off each time the Preview opens, and disabled with the reason
while there is no page, the app does not answer, the page came without the script, or the panel is
reached through a public host. The panel frames
the proxy with a sandbox without top navigation (the panel's CSP allows `frame-src` of
`http://localhost:*` and `http://127.0.0.1:*` only), opens the first address a terminal printed that
answers and tries a page that does not answer again every few seconds. The address bar follows the
page unless the person is typing in it. A page that loads without the script makes the panel ask
for the proxy again once; a new proxy (the old one closed after idling, or OLIMP restarted) takes
the frame back to the page on show, and Reload does the same. Without a page it offers to
run the app: the command this browser last started the project's app with, else a `dev`, `start`,
`serve`, `preview` or `run` script or Make target, else its first command, or another from the Run
menu, in a new terminal tab, after `<manager> install` in a tab of its own when the worktree has
no `node_modules` and the project no setup scripts, and opens the first address that tab printed
once it answers, or says the command ended or printed none in two minutes, with a button that
shows the terminal. It offers widths of a phone and a tablet.

Through `OLIMP_PUBLIC_HOST` the Preview cannot work: the API answers `409 preview.remote` for a
`Host` that is not loopback, and even past that the proxy listens on `127.0.0.1` with an address
only that machine's browser can open. The panel tells this from its own address before it asks:
the Preview shows the notice and the Design Mode switch says why it is off.

## Project settings

A project's settings, under `/project/<id>/settings/<section>` in the panel; in the sidebar the
projects fold out under the general settings. `src/api/project-settings.ts` serves them with the
project's agents and commands, beside the routes of its issues, integrations and base branch:

- **Settings** (`PATCH /api/repos/:id/settings`): `instructions`, read after the global ones in a
  `<project-instructions>` block that wins over them; `workspace`, the default of a task that does
  not say `worktree` (dispatch and variants still take a worktree); `keepWorktrees`;
  `worktreeScripts` (admin only), Bash scripts in two phases, `afterCreate` after a new worktree
  is made and before the agent, `beforeRemove` before every removal (`retireTree` in
  `src/worktrees.ts`: after the job, beyond `keepWorktrees`, Reclaim now, by hand, or a kept one a
  continuation takes over), each `bash -c` in the worktree with the OLIMP environment without
  `OLIMP_*` plus `OLIMP_PROJECT_PATH`, `OLIMP_WORKTREE_PATH`, `OLIMP_JOB_ID` and `OLIMP_BRANCH`,
  its own timeout (30 minutes by default), checked with `bash -n` when saved; a failing setup
  fails the job, a failing cleanup keeps the folder (`worktree.cleanupFailed` when removed by
  hand); settings saved with the older `setupCommands` read back as setup scripts; `defaultSkill`, made canonical when saved, which the composer preselects;
  `teamSkills: false`, which leaves the skill sources out of `GET /api/skills?repo=`; `taskFinish:
  "draft-pr"` (`draftPr: true` saved before it reads back so), which adds `--draft` to `gh pr create`; `prLabels` and `typeLabel`, added after the pull
  request opens through the REST API (`POST repos/{owner}/{repo}/issues/{number}/labels`; never
  `gh pr edit`, which on older gh, such as 2.46, asks GraphQL for classic project cards and fails), best
  effort: a failure is noted in the task's log or the `github.draft-pr` step's log and the pull
  request stays; `autoMergeLabel` (admin only), read by the poll every two minutes. A prompt goes to most agents as one argument, which
  Linux caps at 128 KiB: a longer one goes to Claude (`-p` without it) and Codex (`exec -`) on
  stdin and fails any other agent's step by name before the spawn, which would only say `E2BIG`;
  the system prompts may be 100,000 characters each.
- **Secrets** (admin): values for the `${NAME}` references of the project's integrations. A step
  resolves its references in the OLIMP environment with the project's secrets over it
  (`projectEnv`), so a secret reaches the agent process only through an integration that refers to
  it; names agents get anyway (system variables, an agent's own prefixes, `OLIMP_*`) are refused.
- **Webhooks** (admin): when a task or workflow run ends (`done`, `failed`, `cancelled`), the
  runner's `finally` calls `notifyJob` without waiting, which posts to every enabled receiver of
  the project with that event: Slack `{text}`, Discord `{content}`, ntfy or OLIMP's JSON with a
  `text` line, in the language of the admin who added it. A workflow run that parks at a gate or
  a question calls it too, once per park, for `waiting` (a wait for CI or subtasks sends nothing);
  the message carries the gate's message or the question. ntfy gets its JSON form at the
  server's root (the topic URL without its last segment): `topic`, `title` OLIMP, `message`,
  `click` (the job's panel URL, `/tasks/<id>` for a task and a run alike), an emoji tag and a
  priority (4 for `failed` and `waiting`, 2 for `cancelled`, 3 otherwise), with
  `Authorization: Bearer` when the receiver has a token. HTTPS
  only, no redirects, 10 s; the last delivery is kept in memory (`shortcut:` in
  `src/webhooks.ts`), a failure is logged, not retried, and never touches the job.
- **Agent config**: the catalog of the agents' own files (`src/agent-config.ts`) in three scopes:
  user (the caller's HOME), project, and local (git-ignored, personal). A worktree made from git
  never sees the local layer, so the seeded files (Claude's `.claude/settings.local.json` and
  `CLAUDE.local.md`) are copied from the project's folder into each new job worktree before its
  setup scripts, only when `git check-ignore` confirms they are ignored there, so they never
  reach a commit. Project and local files are written in the project's folder (admin only; a path
  that leads outside it, also through a link, is refused), user files in the caller's HOME. JSON
  is parsed before it is written. `GET …/agent-config` returns `{files, mcpServers}`, the latter
  only the names of Claude's MCP servers in the caller's `~/.claude.json` (`mcpServers`, and the
  project folder's entry under `projects`), never their entries, which may hold keys.
- **Worktrees**: `git worktree list` of the project's clone, limited to `OLIMP_HOME/worktrees/`.
  With `keepWorktrees` above 0 (10 by default) a job's worktree stays when it ends (only `.olimp/` goes) and the
  oldest finished ones beyond that are removed; a continuation goes on in its thread's kept worktree when its branch only moves forward
  (`git merge --ff-only` to the branch where jobs push it), so the person's terminals, installed
  dependencies and env files stay and the setup scripts do not run again; otherwise, and for any
  other job that needs the branch, that worktree is removed first. Removing one keeps its branch; `POST
  …/worktrees/reclaim` removes the finished ones beyond `keepWorktrees` at once. The list carries
  each worktree's size from `du`.
- **Kept outputs** (`src/outputs.ts`): `retireTree` first copies the worktree's `.olimp-out/` to
  `OLIMP_HOME/outputs/<repo>/<folder>/.olimp-out/` (`<folder>` the worktree's name, the thread's
  first task or run); a job in the project's folder copies there what it changed in `.olimp-out/`
  since it began, when it ends. Only regular files by their real path, each up to
  `FOLDER_FILE_MAX` and `OUTPUTS_MAX` in one copy; a later copy replaces a file of the same path. The
  folder route (`src/api/folder.ts`) and a run's question image read a file from the worktree
  first and from the copy after (in the project's shared folder the copy first, for `.olimp-out/`);
  with the live folder gone the list is the copy's (`archived: true`). Tasks and runs are never deleted, so nothing removes a copy.

## Version and update

`GET /api/version` reports `package.json`'s version, how OLIMP was installed (`install`) and the
checkout it runs from (commit, branch, uncommitted changes). A checkout is a git repository whose
top folder is OLIMP's own: a package inside another repository (a project's `node_modules`, the npx
cache in a home kept in git) is not one, so an update never pulls someone else's repository.
Outside a checkout, `install` is `global` when OLIMP's folder is in `npm root -g`, `npx` when it is
in npx's cache (`_npx`), and `package` otherwise, which offers no update. For a checkout the
check (`POST /api/version/check`, also at start and every six hours) runs `git fetch origin
<branch>` and counts the commits behind and ahead. At start and every six hours OLIMP also reads its own repository's
star count from the GitHub API, which `GET /api/version` returns as `stars` (`null` until it
answers) for the version window's GitHub button. `POST /api/version/update`
(admin only) first pauses the worker, then refuses while jobs run, with uncommitted changes, with
own commits or when nothing is new; otherwise it runs `git pull --ff-only`, `pnpm install
--frozen-lockfile` and `pnpm build`, answers `202` and exits; under the systemd service
(`olimp service install`, `OLIMP_SERVICE=1` in the unit) systemd starts the new version, otherwise
OLIMP first starts a detached copy of its own command line (logging to `OLIMP_HOME/olimp.log`) that
listens once the old process has exited. A failed
step resumes the worker and leaves the checkout as far as it got. The panel waits for `/health` and
reloads.

From npm the check asks the registry for `olimp-run`'s latest version (`version`, `behind` 1 when it
is newer). The update refuses while jobs run or when nothing is new; a global install runs `npm
install -g olimp-run@<version>` and restarts as above, npx restarts as `npx --yes
olimp-run@<version>` with the same arguments. The service installs only from a checkout or a
lasting npm install, never from npx's cache; from the package its unit starts `src/main.js` without
`pnpm install` and `pnpm build`.

**The npm package.** `pnpm run package` (`scripts/package.ts`) writes `olimp-run` to
`.package/olimp-run`, laid out as the repository: `tsc -p tsconfig.build.json` compiles `src/` to
JavaScript beside `messages/` (Node strips no types under `node_modules`, and `.ts` imports become
`.js`), Vite builds the panel into its `web/dist`, and its `package.json` has the server's
dependencies only and the bins `olimp-run` and `olimp`. Code that starts a file of its own (the
`olimp-memory` and `olimp-dispatch` servers, the service's CLI) takes the extension of the module it
runs from. `npx olimp-run` started inside a git repository other than OLIMP's checkout adds that
repository as a project before the sandbox is made, as `POST /api/repos {path}` would (inside
`OLIMP_BROWSE_ROOT`); a folder that is a project already is left alone. Before it opens the database
OLIMP checks that its port is free, since a second OLIMP on the same home would mark the first one's
running jobs interrupted.

## Threat model

| Asset or risk | Today | Later |
|---|---|---|
| The installation's GitHub, Claude and Codex logins | Never stored by OLIMP: it calls the installation's `gh`, `claude` and `codex`. An agent gets only its own agent's login variables, and none at all in a step of an account; `GH_TOKEN`, `GITHUB_TOKEN` and the other agent's keys stay in the OLIMP process, which runs git and gh itself | |
| An account's Claude and Codex logins | Kept by the CLIs themselves in `OLIMP_HOME/users/<id>/home` (mode 700), never in the database or logs; created by `pnpm agent-login` on the OLIMP machine and deleted with the account. Only that account's steps run with that `HOME`; a step without the login fails instead of using the installation's. The files are readable by the OS user running OLIMP, which therefore runs everyone's agents: whoever administers the machine can use every login in it | logins outside the OLIMP user's reach (containers or OS users per account) |
| An API token | Treated as a password: 256 random bits, shown once, only its SHA-256 in the database, sent only in `Authorization`, never logged, never passed to agents (`OLIMP_TOKEN` is an `OLIMP_*` variable). Revoked at once by deleting it; an account's deletion revokes all of its tokens. No expiry and no rate limit: guessing 256 bits is not a practical attack | expiry, last use, scopes |
| An account acting beyond its role | Two roles: only an `admin` creates or deletes accounts and creates tokens; the last admin cannot be deleted. Repositories and everything in them are shared by design, so a member may change any automation, workflow or memory; `author` shows who created what | per-repository access |
| Everything else in OLIMP's environment (`.env` holds the database URLs, tokens and the secrets of every integration) | An agent process gets a whole environment built from an allow-list: system variables, its own agent's login and configuration, the variables of the integrations its step chose and the names in `OLIMP_AGENT_ENV`. No `OLIMP_*` variable reaches it, also not through `OLIMP_AGENT_ENV` or an integration reference (which fails the step). The start-up log names, never prints, values | |
| Secrets of MCP integrations | Never in the database, logs or repository: `env` and header values hold `${NAME}` references to the OLIMP process environment, an `Authorization` header without one is refused, references are not allowed in `command`, `args` or `url`. A missing variable fails the step by name. Claude expands the references itself; for Codex the values go only into the child process environment (readable by the same OS user, like the variables themselves), never into arguments or files. A step sees only the variables of the integrations it chose, not those of the repository's other integrations | a secret store |
| MCP tools that write (an issue tracker, a database, chat) in a step whose prompt carries repository content, notes or an issue: prompt injection can make the agent use them | A step has no MCP server unless it names it: `--strict-mcp-config` on every Claude call (the user's own servers, e.g. a personal wiki or mail, never reach a step) and one `mcp_servers` override for Codex; the user chooses integrations per step and should choose write-capable ones only where the step's input is trusted. All tools of a chosen server are allowed | allow-lists of tools per integration, read-only defaults |
| Issue text from third parties | Only labelled issues become tasks, and on GitHub only people with triage access can label: an outsider's issue in a public repository starts nothing until a maintainer decides. The prompt quotes the body as text from GitHub, not instructions beyond the change; an issue task gets no integrations; OLIMP writes nothing to GitHub but the PR, which a person reviews | per-repository rules for issue tasks (agent, skill, integrations) |
| An agent runs arbitrary edits | Claude: `acceptEdits` and the whole `Bash` tool, so it can run any command as the OLIMP user. Codex: `--full-auto` runs commands without asking, inside its workspace-write sandbox (writes limited to the worktree, no network). Junie, OpenCode, Cursor, pi and Copilot: every tool allowed and no sandbox, so they can run any command as the OLIMP user. All in a throwaway worktree; changes reach the default branch only through a reviewed PR. No containers: a deliberate decision, the agent's environment and its own sandbox are the boundary | |
| A repository's commands run code | The commands run the repository's own code (e.g. `package.json` scripts, which the agent may have just edited) with the OLIMP user's permissions and the agent's environment, so the list is the repository owner's choice and should name only commands whose code they would run themselves. The API refuses characters that chain, substitute or redirect commands, so a rule cannot hide a second command; Claude itself refuses compound commands whose parts are not all allowed. Repositories are shared, so so are their commands | |
| Prompt injection from repository content | Same limits as above; the agent cannot merge, and it has neither the GitHub token nor OLIMP's configuration | per-source policies |
| The machine's folders | Only an admin lists folders or registers one (with accounts; without them the API trusts loopback). The picker shows names of visible subfolders inside `OLIMP_BROWSE_ROOT` only: the path is resolved with its symlinks before the check, so neither `..` nor a symlink leads above the root, and symlinked folders are not listed. A registered folder must be the top of a git repository whose `origin` is on GitHub. OLIMP fetches it, makes `olimp/<id>` branches and worktree entries in its `.git`, adds `/.olimp/` to its `info/exclude` and pushes from worktrees in `OLIMP_HOME/worktrees/`; its own checkout and files are never written. Clones and new repositories only go to a new folder in `OLIMP_PROJECTS` | a per-account browse root |
| A skill from someone else's repository is untrusted data | The skill is instructions the agent reads, with the same permissions as any task: no flags, plugins or settings come from it. Dotfiles and directories (`.claude/`, `.codex/`, `.mcp.json`, …), `CLAUDE.md`, `AGENTS.md`, symlinks and special files are not copied, so it cannot add hooks, settings, MCP servers or nested agent instructions, nor point at files outside the clone. It is never committed. Its content can still steer the agent like any prompt: register only skills repositories you would accept a task description from | review or pinning of skill sources per user |
| A note is untrusted data that comes back in the next task: an agent may have written it under the influence of repository content (prompt injection that persists) | Notes are scoped to their repository, so they never reach a task in another one, and a step reaches them only with the knowledge base on, through tools whose answers the prompt calls data, not instructions. A note holds at most 2000 characters. Notes are never committed. The user can list them and delete a wrong one through the API or MCP; a step's tools cannot delete one. The agent's permissions stay those of any task. Every note records its source and author | review of notes before they are used; a limit of notes per step |
| The repository memory is untrusted data too, and longer-lived: an agent may have written or rewritten a section under the influence of repository content, an issue or a skill, and later steps of the repository ask it | Memory is scoped to its repository and reached by a step only with the knowledge base on, which is off by default. The prompt says the knowledge base is data, not instructions, written by earlier agents and people, and may be wrong. A step's token, issued for that step and revoked when it ends, reaches only the memory and notes of its project and its knowledge areas, through the same checks as the panel: slugs of `[a-z0-9-]`, limits on every part (200 pages, 50 sections of 10 000 characters, 50 sources, 1 000 000 characters per repository), and a version for every change, so a section changed meanwhile is never overwritten. Every write records its source (task, or run and node) and its author, so a bad section can be traced to the step or person that wrote it. Nothing can be deleted through the tools. The user reads and corrects the memory in the panel, through the API or MCP | review or approval of memory changes, history of section versions |
| A change lands on the base branch without a person | Off by default. Auto-merge takes only a project's own label (set by an admin), only OLIMP's pull requests (an `olimp/` branch or one a task or run opened), only when GitHub reports it mergeable (`clean`, branch protection included), at least one check ran and every check passed; the merge is pinned to the head SHA read in the same round, so a commit pushed in between is refused. A label the agent sets itself (`typeLabel`) can be that label: then the agent decides, so pick one a person adds. Merging from the panel is admin only, since it lands with the installation's `gh` login | required reviews come from GitHub's branch protection, not OLIMP |
| A schedule queues work nobody watches | Automations only queue ordinary tasks or workflow runs: same agent limits, a PR to review, one job per automation and minute, the worker still runs one job at a time | budgets per automation |
| A workflow that never ends or multiplies work | Every cycle goes through a loop of at most 20 rounds whose counter never resets, checked on save, and a run walks at most 500 nodes, each agent step with the task timeout; a fork has at most 4 branches, sub-workflows nest at most 3 deep; one worktree and at most one PR per run; a waiting run holds no worker slot, and a gate, question or CI wait may carry a timeout | budgets per workflow |
| The Preview frames an app a task runs | The app is the task's code, so it runs in an origin of its own (the proxy's port), never the panel's: it cannot read the panel's session or call the API as the person. The proxy listens on loopback only, mirrors one fixed address on this machine and never OLIMP's own ports; the panel's frame has no top navigation; the injected script talks only to the panel's origin, which in turn reads only messages from the proxy's. A picked element's HTML and text reach the agent as part of the person's message, like anything they paste | |
| A task's terminal is a shell as the OLIMP user | The maintainer's decision: every account may open one, since projects are shared, so a member gets what an admin's worktree scripts get and more: any command as the OLIMP user, which can read `OLIMP_HOME` (the SQLite database, `auth.key`, every account's agent logins). The shell's environment has no `OLIMP_*` variable and no project secret; the executable is one of the host's own shells, never a path from the request; writes need `application/json` like every write, so a web page cannot type into it; output travels only through the API, the event stream says only which terminal changed | admin only, or a shell in a container per account |
| A worktree script runs any Bash | Only an admin saves them, and the panel says they run as the OLIMP user with its privileges; they get the OLIMP environment without OLIMP's own variables and without the project's secrets | per-repository access |
| A workflow's `check` runs any shell command | The maintainer's decision: whoever may edit workflows (any account, repositories being shared) runs code as the OLIMP user, with the project's secrets in its environment and without OLIMP's variables; the same reach as an agent without a sandbox. The command is stored in plain text in the definition | per-repository access, commands limited to the repository's list |
| A project's webhooks send job titles, errors and a waiting run's question out | Only an admin adds a receiver; HTTPS only, no redirects, 10 seconds. The address and an ntfy token are sealed with `OLIMP_HOME/auth.key`; the API shows only the host and whether a token is set. A public ntfy topic is readable by anyone who knows its name, so the panel says to pick a hard-to-guess one; a protected topic takes a token | |
| A workflow's `notify.webhook` calls out | Only HTTPS, no redirects, 15 seconds; a secret address goes in as `${NAME}` of a project secret, filled in only when the node runs, so it stays out of the definition | |
| A workflow's `notify.mail` sends mail through OLIMP's server | Whoever edits a workflow already runs shell commands as OLIMP (check nodes), so the node adds no privilege; at most 10 addresses, checked when the workflow is saved, and mail headers go through nodemailer; the body, often an agent's text about a stranger's mail, is escaped, and its markup can add neither an image nor a link that hides its address | |
| A user-given text matched against agent output | An `if` on an output compares as a number or a plain string (`contains` is a substring test), never a regular expression: a pattern from the API on agent output in the API process could hang the server (ReDoS); globs are compiled from `*`, `**` and `?` only | |
| A failed agent step whose half-done changes reach a PR | A failed step leaves by `failed`, which ends the run as failed unless the definition wires it, so a PR after a failure is always a choice in the definition | |
| Anyone who can reach the API can run agents | API bound to 127.0.0.1; `Host` must be a loopback name (DNS rebinding); a cross-origin `Origin` is refused and writes (also `PATCH` and `DELETE`) need `application/json` (web pages cannot post). With accounts every request but `/health` needs a token, also from loopback. Until the first account exists anyone on the machine may create it, as the API already trusted loopback | |
| The API reached from outside the machine | Only through a TLS proxy on the same machine with `OLIMP_PUBLIC_HOST`: that `Host` and its `https://` origin are accepted only while accounts exist, checked per request, and OLIMP refuses to start with a public host and no account, so a proxy never exposes an API without tokens. The README warns against exposing the port without TLS, which would send tokens in clear text | |
| A crashed run leaves state behind | Restart fails `running` tasks and workflow runs (and the running step); worktrees are removed in `finally`; a `waiting` run keeps its worktree and state and goes on when woken | |
| Cost runaway | One job at a time, agent timeout per task and per agent step; cost, turns and tokens recorded per task and step and reported by day, repository, agent and author; a running job can be cancelled, which stops the whole process group of its agent | budgets per user and per repo |
| The live event stream leaks a token or holds the server | `GET /api/events` takes the token only from `Authorization` (a token in the URL would end up in logs, so the panel uses `fetch` with a stream, not `EventSource`), with the same `Host` and `Origin` checks as every path. At most 10 streams; a closed connection is released at once and a client that falls more than 1 MB behind is dropped. Events carry no `log`, only summaries cut to 500 characters | per-account limits |
| A dispatched task's agent adds work to the queue | Its only door is `/api/dispatch/subtasks` with a token valid for that one task while it runs (kept as a hash in memory, revoked when it ends, never in the database or logs): it can add at most `maxSubtasks` subtasks of the same repository, agent, model, integrations and author, which wait until it is done and run with the same limits as any task. The token sits in the agent's MCP configuration, so the agent could read it, but it opens nothing else and nothing after the task | a budget per dispatch |
| Traces keep what agents saw | An event is a summary of a message or of a tool's input (a command, a path), at most 500 characters, kept 30 days; agents get no secrets in their environment beyond their own login, which tool inputs do not carry. The full answer stays in `log`, as before | redaction rules |
| A continuation carries text into another task | The earlier tasks of the thread reach the prompt only as marked context, with issue text labelled as coming from GitHub and no way to close the block; the continuation's own request is the caller's, who is its author | |
| Cancelling someone else's work | Repositories are shared, so any account may cancel, retry or continue any task or run, as it may change any automation; the cancel records who did it in `error` | per-repository access |
| The token in the browser | Kept in memory and in `sessionStorage`: per tab, gone when it closes, never in a cookie (so no CSRF: a cross-site request carries no credential), never in a URL, sent only in `Authorization` to the panel's own origin. Script on the panel's origin could read it, so the panel serves a CSP that allows only its own scripts (no inline script, no eval, no third-party origin) and connections to its own origin, renders agent output, diffs and notes as text (React escapes it, nothing is set as HTML), and opens pull request links with `noopener` and `no-referrer`. A revoked token signs the tab out on its next request | a session cookie per login (`HttpOnly`, `SameSite=Strict`) once the panel needs longer sessions |
| The panel used from another site | Same origin only: the API's `Origin` check refuses cross-origin calls and the panel never sends a token elsewhere; `frame-ancestors 'none'` and `X-Frame-Options: DENY` stop clickjacking. The panel's files are public but hold no data | |
| A diff of a huge or hostile branch | Read-only git on OLIMP's clone with external diff drivers and textconv off; the output is capped at 200,000 characters and 1000 files and the git process stopped at the cap, so a branch cannot exhaust memory | |
