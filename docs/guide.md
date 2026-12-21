# Guide

How to run, use and configure OLIMP: the panel, projects, workflows, memory, the REST API and the
MCP server. How it is built: [architecture.md](architecture.md).

## Requirements

- Node 24.2 or later; pnpm only to run it from a clone (`mise install` reads `mise.toml`)
- `git`, and for GitHub projects the GitHub CLI `gh` logged in (`gh auth login`)
- At least one agent CLI logged in with your own account: Claude Code `claude` is the default
  agent (with [accounts](#accounts-and-tokens), each account logs in its own); Codex, Copilot,
  Cursor, Junie, OpenCode and pi are optional, and without one OLIMP starts and only its steps fail

## Run

From npm, the package `olimp-run`:

```sh
cd your-repo && npx olimp-run   # panel and API on http://127.0.0.1:4850, data in ~/.olimp
npm install -g olimp-run        # installed: `olimp` starts it, `olimp service install` keeps it
```

Started inside a git repository, it adds that repository as a project, as Add a local folder would
(inside `OLIMP_BROWSE_ROOT`, your home folder by default); a fresh installation started elsewhere
gets the `sandbox` project instead. It reads no `.env`: set variables in the environment. The
panel's version window and `olimp deploy` update it from npm.

From a clone:

```sh
pnpm install            # once, and after every pull
pnpm prod               # production: build the panel, then panel and API on http://127.0.0.1:4850, data in ~/.olimp
pnpm dev                # development: panel on http://127.0.0.1:5175 with hot reload, API on 4851, data in ~/.olimp-dev
pnpm dev --from-prod    # the same on a fresh copy of the production data
pnpm check              # types, lint, tests and the panel build, as CI
```

Each runs in the foreground until Ctrl+C; nothing starts with the system unless you install the
service below. `pnpm start` starts production without building the panel again.

`pnpm start` and `pnpm mcp` read `.env` when it exists; [`.env.example`](../.env.example) lists every
variable.

### As a service

On Linux and WSL (with `systemd=true` in `/etc/wsl.conf`) OLIMP runs as a systemd user service, so it
starts with the system, comes back after a crash and restarts with one command. From npm, install
the package globally (npx's cache is no place for a service):

```sh
npm install -g olimp-run && olimp service install
```

From a clone, the service runs whatever its checkout holds, so it gets a clone of its own on
`main`, not the folder you edit code in; `install` refuses another branch or uncommitted changes:

```sh
git clone https://github.com/medialanpl/olimp ~/.olimp/app && cd ~/.olimp/app && pnpm install
pnpm olimp service install   # writes ~/.config/systemd/user/olimp.service, links ~/.local/bin/olimp
olimp deploy                 # after a merge: once no job works, pull main, install, build, restart
olimp service restart        # restart now: pnpm install, pnpm build, start; running tasks are interrupted
olimp service status         # also the watchdog and memory limits, if any; start, stop
olimp service logs           # follow the log (journalctl)
olimp service uninstall
```

The unit runs `src/main.ts` from this checkout (`src/main.js` from the package, without `pnpm
install` and `pnpm build`) with `.env` and the `PATH`, `OLIMP_HOME` and `OLIMP_PORT` of the shell
that installed it, so the agents' CLIs are found. Install from an interactive login shell: through
`ssh host cmd` or `sudo -u` a version manager such as mise or nvm sets no `PATH`, and `olimp` stops
at `env: 'node': No such file or directory`. Install again after moving the checkout or
changing Node; installing from another clone moves the `olimp` link there.
`olimp deploy`, like the update in the panel, asks the running OLIMP to update itself (with accounts
it needs an admin's `OLIMP_TOKEN`); it exits and lets the service start the new version.
`install` also enables `olimp-watchdog.timer`: every minute it asks the active service's `/health`,
and after 3 checks in a row without an answer within 10 seconds it restarts the service, which
stops every process the agents started. A service still starting (installing, building) is not
checked.

The unit also has systemd watch OLIMP itself, and caps its memory only when asked to:

- **Watchdog.** `Type=notify` and `WatchdogSec=120`: OLIMP reports ready once it listens, then
  sends a heartbeat every 15 seconds from its event loop through `systemd-notify`. A loop stuck for
  2 minutes (e.g. a machine swapping) sends none, and systemd kills OLIMP with SIGKILL and starts it
  again; its tasks and runs are marked interrupted, as after any restart. Without `systemd-notify`
  `install` leaves the watchdog out and says so.
- **Memory.** By default the unit sets no `MemoryHigh`, `MemoryMax` or `MemorySwapMax`. Memory is
  kept in check by OLIMP itself: every process an agent starts carries `OLIMP_JOB` in its
  environment and is stopped with its job, also when it left its process group, and a job starts
  only with `OLIMP_MIN_FREE_MB` free. A limit the kernel enforces in the group did worse: at the
  limit it reclaims and swaps instead of killing, and OLIMP hung for hours before the OOM killer
  acted. `OOMPolicy=continue` stays, so an agent the OOM killer picks fails its step and OLIMP
  goes on.

  To cap OLIMP anyway, set `OLIMP_MEMORY_MAX` (in the installing shell or `.env`) as systemd
  writes a size, e.g. `OLIMP_MEMORY_MAX=12G` or `75%` of RAM, and run `olimp service install`
  again. The unit then gets `MemoryMax` with `MemorySwapMax=0` and `MemoryHigh=infinity`: no
  throttling before the cap and no swap at it, so the OOM killer picks a process inside the group
  at once; OLIMP killed is started again. `OLIMP_MEMORY_SWAP_MAX` lets the group swap up to a size
  (`2G`) or without a limit (`infinity`). The cap needs the user manager to have the memory
  controller delegated, the default of current systemd; without it `install` and the service's log
  at start say so.

  A limit on a group above the unit holds OLIMP the same way, by reclaim and swap: a `MemoryMax`
  or `MemoryHigh` on `user.slice`, your `user-<uid>.slice`, `user@<uid>.service` or its
  `app.slice`, which a distribution or an earlier attempt may have set. It also caps your shells,
  and a unit cap above it never acts. `install` warns about each one with the command that lifts
  it; to see what sets it first:

  ```sh
  systemctl show user-$(id -u).slice -p MemoryHigh -p MemoryMax -p MemorySwapMax
  systemctl cat user-$(id -u).slice   # the drop-in that sets it, which you can remove instead
  sudo systemctl set-property user-$(id -u).slice MemoryHigh=infinity MemoryMax=infinity MemorySwapMax=infinity
  ```

Check what the running unit got, and look for the warnings OLIMP logs at most once a minute when its
event loop lags more than a second (p99) or less than 1 GB of memory is available:

```sh
systemctl --user show olimp -p Type -p WatchdogUSec -p MemoryHigh -p MemoryMax -p MemorySwapMax
olimp service logs | grep -E 'under load|memory limit|memory controller'
```

`GET /api/machine` (MCP `olimp_get_machine`) returns the same numbers: `memory.available`
(MemAvailable) and `olimp.eventLoopDelay` in ms over the last 10 seconds. The unit changes with
OLIMP's versions: after an update that touches it, run `olimp service install` once again (from
the service's clone), which rewrites it and restarts the service.

### Working on OLIMP

Work in a clone of your own on any branch; the service's clone only ever moves with `olimp deploy`:

```sh
pnpm dev               # API on 4851 restarting on every change, data in ~/.olimp-dev; panel on http://127.0.0.1:5175
pnpm dev --from-prod   # the same, starting from a copy of the service's SQLite data in ~/.olimp
```

It has data of its own (`OLIMP_DEV_HOME` changes the folder) and ignores `.env`, so the service's
tasks and data stay untouched. `--from-prod` keeps the previous dev database as `olimp.db.bak`; in
the copy no project polls issues and no automation is on, since the service already does both. A
project with a folder of its own is the same folder in both, so a dev task works on it too. The
schema of a branch reaches the service's data only with the merge and `olimp deploy`.

### Web panel

The panel is served by the same process and port as the API: open `http://127.0.0.1:4850`. It
shows the tasks (filtered by status and repository, updated live from `GET /api/events`), a task in
tabs (the conversation with its whole thread and a form to continue it, the branch's changes with
the diff, the agent's trace, the notes it saved and a preview of the app it serves, with a
terminal panel in its folder docked under them) with cancel, retry and continue, a form for a new
task, workflow runs as tasks of the same list and page (their graph with the steps, changes,
trace and the gate or question they wait at),
the workflows and their graph editor, a GitHub project's open issues and pull requests (labels in
their colors, a label filter, the conversation, checks and merging, and "Hand it to an agent"),
each project's automations (a list with the last runs, a
week calendar and an editor with schedule presets, templates and the next runs), each project's
memory (see [Repository memory](#repository-memory)), each project's skills (its own, the team's and
yours, with a preview, the default skill and a new task with a skill), the repositories
(register, create on GitHub, and each project's own settings) and the cost report. It follows the system's light or dark theme (or the one you choose), speaks English and
Polish, and works on a phone.

The terminal panel opens and closes with Ctrl+` (⌘` on a Mac; change it in Settings →
Shortcuts) or the Terminal button beside the tabs, and keeps its height, its active tab and whether
it is open for each task. "Resume session" opens a tab with the agent's last Claude session on the
account it ran on, and each address a terminal printed opens in the Preview. Closing the last tab
hides the panel. An empty Preview offers to run the command you last started the project's app with
(else its `dev`, `start`, `serve` or `preview` script) in a terminal and opens the first address it
prints. Design mode, in the Preview's bar or with Alt+D, turns a click or a tap on the page into a
pick: the element gets a numbered mark and a note beside it (Ctrl+Enter or Esc closes it, a click
on the mark opens it again), and the picks go to the reply of the task or the run with the page,
the components and source lines a development build exposes, the element's size and main styles,
and its HTML. Unsent notes survive a reload of the panel. It works with the panel opened on OLIMP's
machine only.

The general settings: appearance, browser notifications when a job finishes while the
tab is in the background, the keyboard shortcuts, resources (the machine's CPU, memory and load
live, parallel jobs, the agent time and idle limits, the free memory a job needs to start), skill sources, agent accounts (whether `claude` and
`codex` are installed and logged in), accounts, and projects (the browse and checkout folders and
the registered projects). Above the search at the bottom of the sidebar, while the default agent is
`claude` on a subscription, sits how much of the plan your login has used: the five-hour session,
the week and a model's own weekly limit, each with a mark where even use would stand by now: the bar
turns amber past half when it runs ahead of that mark, so the limit would come before the reset,
and red from 90%. Collapsed, a ring around the agent's mark shows the window closest to its limit;
a click opens the usage on claude.ai. The menu below shows the machine (without
accounts) or the account, and OLIMP's version: its window checks `origin` for newer commits and
updates OLIMP from a git checkout (pull, `pnpm install`, `pnpm build`) and restarts it: the
service starts the new version, otherwise a copy in the background logs to `OLIMP_HOME/olimp.log`.

Without accounts the panel opens straight away, like the API on loopback. With accounts it shows
the sign-in (see [Accounts and tokens](#accounts-and-tokens)); the session cookie is out of the
page's reach, and "Sign out" ends it. Without `web/dist` the API works as before and `/` says how to build the panel.

`pnpm dev` runs the panel with Vite's dev server, which reloads on every change and proxies `/api`
and `/health` to the dev API on 4851; the API itself sends the panel's pages on to it
(`OLIMP_DEV_PANEL`), so 4851 never shows an old build. OLIMP's banner names both addresses and
Vite's own stays quiet. `pnpm dev:web` alone runs the same panel on 5175 with Vite's banner;
`OLIMP_URL` or `OLIMP_PORT` point it elsewhere, e.g. at the service.

### Database

SQLite needs nothing: the database is `olimp.db` in `OLIMP_HOME`, and OLIMP applies its migrations
on start. It is the only database: MySQL and MariaDB are no longer supported, and OLIMP refuses to
start while `OLIMP_DATABASE_URL` is set (in the environment or in `.env`), so an installation that
used MySQL does not come up on an empty SQLite database. Remove the variable to start; data in a
MySQL database is not moved over.

### REST API

The panel's *API reference* (`/docs/api`, also in the account menu and the command palette) is the
interactive reference: every operation with its parameters and body, and *Try it* sends a request
as you. Its OpenAPI 3.1 description is `GET /api/openapi.json`, made from the MCP tools' own
requests (`src/openapi.ts`), so it never differs from what they do; the table below is the same API
in short. In the terminal `olimp docs` lists every operation and `olimp docs <words>` shows the ones
that match in full, with their parameters and body (`pnpm olimp docs` in a clone).

```sh
curl -s -X POST localhost:4850/api/repos -H 'content-type: application/json' -d '{"repo":"owner/name"}'
curl -s -X POST localhost:4850/api/tasks -H 'content-type: application/json' \
  -d '{"repo":"name","title":"Fix the typo in README","body":"…"}'
curl -s -X POST localhost:4850/api/tasks -H 'content-type: application/json' \
  -d '{"repo":"name","title":"Add a test","agent":"codex"}'
curl -s localhost:4850/api/tasks
```

| Method and path | What it does |
|---|---|
| `GET /health` | liveness, the only path that never needs a token |
| `GET /api/repos`, `POST /api/repos` `{repo, folder?}` | list projects (`id`, `github` (owner/name or null), `git`, `path`, the folder it works in, `issueLabel`, `issueAuthor`), register: clone with your `gh` login into `OLIMP_PROJECTS/<folder>` (`repo` is owner/name or a GitHub address, `folder` the repository's name by default, never an existing folder: `repo.folderExists`); a repository registered before is fetched again |
| `POST /api/repos` `{path}` | register any local folder (admin) inside `OLIMP_BROWSE_ROOT`, except your home folder (`repo.homeFolder`); OLIMP then works in that folder. A git repository whose `origin` is on GitHub is that repository (`repo.otherFolder` when it works elsewhere already), any other folder a local project (see [Projects](#projects)). An empty folder becomes a git repository with a first commit, and a repository without a commit gets one (`repo.gitInit` when git fails) |
| `POST /api/repos` `{repo, create: true, visibility?, description?, template?, folder?}` | create the repository on GitHub with `gh repo create` (`private` by default, with a README or from a `template` repository), clone it into a new folder and register it |
| `POST /api/repos` `{name, create: true, github: false}` | create a local project: `git init -b main`, a `.gitignore` and an empty first commit in `OLIMP_PROJECTS/<name>` |
| `POST /api/repos/:id/git` | make a local project's folder without git a repository (admin): `git init -b main`, a `.gitignore` when it has none, `node_modules/` and `.env` files in `.git/info/exclude`, its files in a first commit (OLIMP's identity when git has none); `repo.alreadyGit` 409 |
| `POST /api/repos/:id/fetch` | fetch a GitHub project's `origin` into its folder, leaving the checkout as it is (`repo.fetchFailed` 502) |
| `POST /api/repos/:id/pull` | update a GitHub project's folder (admin): fetch, then fast-forward the checked-out branch to `origin/<branch>`, so files read from the folder (CLAUDE.md, AGENTS.md, agent config) show what was merged: the project with `pulled` `{branch, before, after, commits}`. Changes nothing and answers 409 when tracked files changed (`repo.pullDirty`), HEAD is detached (`repo.pullDetached`), origin lacks the branch (`repo.pullNoUpstream`), the branch diverged (`repo.pullDiverged`) or git refuses, e.g. over an untracked file (`repo.pullFailed`) |
| `POST /api/preview` `{url, parent}` | the panel's Preview of an app on this machine (`url`: `3000`, `localhost:3000/path` or an http address of `localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]`): `{origin, target, url}` of its proxy; REST only (see [Preview](architecture.md#preview)) |
| `GET /api/folders?path=` | the folder picker (admin): the visible subfolders of a folder inside `OLIMP_BROWSE_ROOT` (the root by default) with whether each is a git repository, and the parent; no symlinks, nothing above the root |
| `POST /api/folders` `{path, folder}` | create an empty folder named `folder` (letters, digits, dots, dashes, underscores) in `path` inside `OLIMP_BROWSE_ROOT` (admin; `repo.invalidFolder`, `repo.folderExists` 409): the new folder as the picker lists it |
| `GET /api/github/owners` | where a new repository can go: your `gh` account and its organizations |
| `GET /api/github/status` | whether the installation's `gh` is signed in, and as whom: `{loggedIn, login}` |
| `GET /api/repos/:id` | one project: `github`, `git`, `folder` (where it works), `defaultBranch`, `issueLabel`, `issueAuthor`, `commands`, `path`; `repo.notRegistered` if it is not registered |
| `DELETE /api/repos/:id` | unregister a project: nothing on disk is deleted and its tasks, runs, notes, memory and integrations stay, so adding it again finds them; refused while its jobs are queued or running (`repo.busy`) or an automation uses it (`repo.inUse`); admin only |
| `GET /api/me` | your account with its tokens (ids only); `account.none` without accounts |
| `GET /api/users`, `POST /api/users` `{name, role?}` | list accounts, create one with its first token (admin; the first account needs no token) |
| `DELETE /api/users/:id` | delete an account, its tokens and its agent logins (admin; never the last admin) |
| `GET`, `POST /api/users/:id/tokens` | list an account's tokens (admin or the account), create a token (admin) |
| `DELETE /api/tokens/:id` | revoke a token (admin or its account) |
| `GET /api/repos/:id/integrations`, `POST …/integrations` `{name, kind, …}` | list (each with `missing`: references neither a project secret nor the OLIMP process fills), add an MCP integration |
| `PATCH`, `DELETE /api/repos/:id/integrations/:integration` | change (the given fields), delete |
| `PUT /api/repos/:id/issues` `{label?}`, `DELETE …/issues` | take tasks from labelled issues (`olimp` by default) or change the label (`repo.noGithub` for a project not on GitHub); stop |
| `GET /api/repos/:id/branches` | `{base, branches}`: the project's branches (local and origin's, without `olimp/*`) and its base; `repo.noGit` for a folder without git |
| `POST /api/repos/:id/branches` `{name}` | create a local branch from the base (origin's for a project on GitHub) without checking it out or pushing it; `{base, branches}` as above (`repo.invalidBranch` for a name git refuses or one under `olimp/`, `repo.branchExists`) |
| `PUT /api/repos/:id/branch` `{branch}` | set the base: new tasks start from it and their pull requests target it (`repo.unknownBranch`) |
| `PATCH /api/repos/:id/settings` `{instructions?, workspace?, keepWorktrees?, worktreeScripts?, defaultSkill?, teamSkills?, taskFinish?, prLabels?, typeLabel?, prReview?, autoMergeLabel?, memory?, areas?, agentWorkflows?}` | the project's own settings, see [Project settings](#project-settings); `prReview` only for a project on GitHub (`github.localProject`), with `prReviewAuthor` set to the caller who turns it on; `autoMergeLabel` and `worktreeScripts` admin only; `memory`: the knowledge base, off by default (see [Repository memory](#repository-memory)); `areas`: other projects whose memory is a knowledge area of this one (`project.unknownArea`); `agentWorkflows`: up to 10 workflows of the project its agent steps may queue (`project.unknownAgentWorkflow`, see [Runs an agent queues](#runs-an-agent-queues)) |
| `GET /api/repos/:id/github/issues`, `…/github/prs` | the project's open issues or pull requests on GitHub (up to 100) with their labels and colors (`github.localProject` for a project not on GitHub, `github.unavailable` when `gh` fails) |
| `GET /api/repos/:id/github/issues/:n`, `…/github/prs/:n` | one with its body and comments; a pull request also with `merge`: GitHub's `status`, `ready` (a person may merge), `auto` (every check passed, at least one ran), `headSha`, the repository's `methods` and each check |
| `POST /api/repos/:id/github/prs/:n/merge` `{method, sha}` | merge with the installation's `gh` login, pinned to the head commit read before (`github.mergeRefused` when GitHub refuses, e.g. a newer commit); admin only |
| `GET /api/repos/:id/secrets`, `PUT`, `DELETE …/secrets/:name` `{value}` | the project's secrets by name, when they changed and the integrations that use them, never a value (admin) |
| `GET`, `POST /api/repos/:id/webhooks` `{name, url, format?, token?, events?, enabled?, automations?}` | list, add a receiver of the project's job updates (admin); `format` is `json`, `slack`, `discord` or `ntfy` (`token`: a protected ntfy topic's access token, shown only as `hasToken`); `events` from `done`, `failed`, `cancelled`, `waiting`; `automations: false` leaves out the jobs an automation queued |
| `PATCH`, `DELETE /api/repos/:id/webhooks/:webhook`, `POST …/:webhook/test` | change (`token: ""` removes the token), delete, send a test message (admin) |
| `GET /api/repos/:id/agent-config`, `GET`, `PUT …/agent-config/:file` `{content}` | the agents' own config files of the project and of your HOME, with a project file's state in git and the agent's docs; read, write one (a project file: admin) |
| `GET /api/repos/:id/worktrees`, `DELETE …/worktrees/:job`, `POST …/worktrees/reclaim` | the project's job worktrees on disk with their size; remove one of a job that is not working, or the finished ones beyond `keepWorktrees` (admin) |
| `GET /api/tasks`, `POST /api/tasks` `{repo, title, body?, agent?, model?, effort?, skill?, integrations?, attachments?, variants?, dispatch?}` | list, queue a task (`agent`: `claude` by default or `codex`; `model`: an id the agent's CLI knows, none is its default; `effort`: a level the model takes, see [Composer](#composer); `attachments`: upload ids; `variants` 2 or 3 replies `{group, tasks}`; `worktree: false` with `newBranch?` and `branch?` works in the project's checkout; `dispatch`: `true` or `{maxSubtasks?, inFlight?, agent?, model?, effort?, budgetUsd?}`, see [Composer](#composer)) |
| `POST /api/uploads` `{name, data, mediaType?}` | stage a file to attach (base64, at most 5 MB, kept for a day): `{id, name, mediaType, bytes}` |
| `GET /api/tasks/:id/attachments/:name` | a file attached to the task; raster images inline, anything else as a download |
| `GET /api/tasks/:id/subtasks` | the subtasks a dispatched task's agent added, oldest first; its `dispatchMerge` names the step that merges them |
| `GET /api/task-groups/:group`, `POST …/pick` `{task}` | the variants of one prompt; keep one once all finished: the others are archived, their pull requests closed and branches deleted |
| `GET`, `PUT /api/prompt-templates` `{templates}` | the composer's prompt templates; `null` while the panel's built-in ones apply |
| `GET /api/tasks/:id` | status, branch, pull request, error, the agent's answer (`log`), `skill`, `integrations`, `automation`, `issue`, `reviewPr` and `reviewSha` (the pull request a review task reviews and the head it was queued for), `thread`, `retryOf`, `author`, the lines its commit adds and deletes (`linesAdded`, `linesDeleted`), the agent's session a continuation resumes (`sessionId`), `refs` (the last known state of its pull request and issue on GitHub, see [Pull request and issue states](#pull-request-and-issue-states)), and usage: `turns`, `costUsd`, `inputTokens`, `outputTokens`, `durationMs`; `task.notFound` if there is none |
| `GET`, `POST /api/{tasks,workflow-runs}/:id/terminals`, `…/terminals/:sid/output?cursor=`, `POST …/input`, `POST …/resize`, `DELETE …/:sid`, `GET …/terminals/urls`, `GET …/terminals/commands` | the shells of a task's thread or a workflow run in its folder (`POST …/terminals {resume: true}` opens one with the agent's session resumed), REST only (see [Terminal](architecture.md#terminal)) |
| `GET /api/tasks/:id/trace` | `{task, events}`: the agent's events in order (see [Trace, costs and live events](#trace-costs-and-live-events)) |
| `GET /api/tasks/:id/changes` | `{task, branch, base, head, files, diff, …}`: what the task's branch changes against the default branch (see [Changes](#changes)) |
| `GET /api/tasks/:id/commits` | `{task, branch, base, head, commits, truncated}`: the commits the task's branch adds, newest first (see [Changes](#changes)) |
| `GET /api/tasks/:id/commits/:sha` | one of those commits with its `files` and `diff`; `task.commitNotFound` for any other commit |
| `GET /api/tasks/:id/files` | `{task, branch, head, files, truncated}`: every path at the head of the task's branch; with `?path=` one file: `{path, size, binary, content, truncated, image}` (`task.fileNotFound`, `task.badPath`) |
| `GET /api/tasks/:id/thread` | the task's whole thread, oldest first: its first task and every continuation |
| `GET /api/tasks/:id/pull-request` | the newest pull request of the task's thread read from GitHub now and stored: `url`, `github`, `number`, `title`, `state` (`open`, `draft`, `merged`, `closed`, `missing`), `mergedAt`, `closedAt`, `checks`, `review`, `merge`, `checkedAt` and `stale` (true when GitHub could not answer and this is the last state read; with none, `github.unavailable`) |
| `POST /api/tasks/:id/cancel` | cancel a queued or running task; replies once it is `cancelled` (`task.notCancellable` when it has finished) |
| `POST /api/tasks/:id/retry` | queue a finished task again as a new one with the same template, `retryOf` the first, on your behalf (`task.notFinished` while queued or running) |
| `POST /api/tasks/:id/continue` `{body, title?, agent?, model?, effort?, attachments?}` | queue the next task of the task's thread, on the thread's branch and pull request, on your behalf; it keeps the thread's agent, model and level unless given: another `agent` without `model` takes its CLI's default model, and a new agent or `model` without `effort` goes back to the agent's default level |
| `PUT /api/tasks/:id/archive`, `DELETE …/archive` | archive a finished task (out of the active lists, `archivedAt` set; `task.notFinished` while queued or running), restore it |
| `GET /api/pins`, `PUT /api/tasks/:id/pin`, `DELETE …/pin` | your pinned task ids in the order you pinned them (the installation's while there are no accounts); pin, unpin, each replying with the list |
| `GET /api/reads`, `PUT /api/tasks/:id/read`, `DELETE …/read`, the same under `/api/workflow-runs/:id/read` | the tasks and runs you have read, `{ tasks, runs }` (the installation's while there are no accounts; a finished one missing is unread); mark read, mark unread, each replying with the lists |
| `GET /api/repos/:repo/now` | the project's Now page for you (see [Now](#now)): `{repo, needs, progress, settled, snoozed, dismissed}` |
| `POST /api/repos/:repo/now/dismiss` `{key}`, `POST …/now/snooze` `{key, until}`, `POST …/now/restore` `{key}` | dismiss an item of the page, snooze it until `until` (an ISO time in the next 60 days; `now.invalidUntil`), bring it back; yours alone (the installation's while there are no accounts), each replying with the page; a key that is no item's key is `now.invalidKey` |
| `GET /api/costs?by=day\|repo\|agent\|author\|model&days=30` | usage of tasks and runs queued in the last `days` (1 to 366): `total` and `groups` |
| `GET /api/events` | Server-Sent Events: changes of tasks and runs, agent events, new states of their pull requests and issues, and `now` (`{repo, user?}`) when a project's Now page may have changed, as they happen |
| `GET /api/skill-sources`, `POST /api/skill-sources` `{repo}` | list, register a skills repository |
| `DELETE /api/skill-sources/:owner/:name` | unregister a skills repository and delete its clone |
| `GET /api/skills?repo=` | skills of all sources: `id` (`owner/repo:name`), `name`, `description`, `source`; with `repo` the project's own skills first (`id` `./name`, `source` `.`) |
| `GET /api/skill?ref=&repo=` | `{ref, content}`: a skill's `SKILL.md`; a `./name` skill needs its `repo` |
| `GET /api/agents` | the agents' CLIs: `bin` and `version` (null when not installed), `install`, `mcp`, your logins of each, and `update` for one installed from npm: `{package, latest, newer, checkedAt, error, updatable}`, npm's newest version from the background check (at start and every six hours; `latest` and `newer` null while unknown, never false when the check failed) and whether OLIMP can install it (`updatable`: the binary is a file of the package in the global folder of the npm on `PATH`); null for Junie and Cursor |
| `POST /api/agents/:agent/update` | install npm's newest version of the agent's CLI (admin): `{agent, version, previous}`. Refused with `agentUpdate.notNpm` when the binary is not a global npm install (update it the way it was installed), `agentUpdate.busy` while jobs run, `agentUpdate.upToDate`, `agentUpdate.notInstalled` and `502 agentUpdate.registry` when npm's version is unknown; no job starts meanwhile. When the CLI does not answer `--version` with the new version, the previous one is installed again and the call fails with `agentUpdate.failed`. OLIMP keeps running |
| `GET /api/models` | the models a task can ask for, `{agent, value, label, description, efforts}`, as the installed CLIs (Claude, Codex, OpenCode, Cursor) list them for your login (cached an hour, and asked again as soon as the CLI's binary changes); `efforts` are the levels the model takes (empty: none), and an entry with an empty `value` is Auto, the CLI's own default, listed with the levels that takes when the CLI says |
| `GET /api/plan-usage` | how much of the subscription plan your login of the default agent has used (without accounts: the installation's): `{agent, plan, session, week, models}`, each window `{used, resetsAt}` with `used` in percent, `models` a model's own weekly window by `name`; null when the default agent is not `claude` or its login has no plan limits (an API key, a setup token). Read through the CLI's `get_usage` and kept a minute |
| `GET /api/automations`, `POST /api/automations` `{name, cron, repo, title, body?, agent?, model?, effort?, skill?, integrations?, condition?, enabled?}` or `{name, cron, workflow, condition?, enabled?}` | list, create; `condition` is a shell command that decides each scheduled start (see [Automations](#automations)), set or changed by an admin only (`auth.adminOnly`) |
| `GET /api/automations/:id` | one automation; with `nextRunAt`, when the scheduler starts it next (null while it is off), as in the list |
| `PATCH /api/automations/:id` `{…any of the above}` | change, e.g. `{"enabled": false}`; `"skill": null` removes the skill; a new `agent` or `model` without `effort` drops the template's level; `"condition": null` or `""` removes the condition (anyone may); `workflow` switches to a workflow, `"workflow": null` back to a template |
| `DELETE /api/automations/:id` | delete (its tasks and runs keep the `automation` id); a project's built-in memory upkeep (`builtin`: `weave` or `lint`) is refused with `automation.builtin`, as is renaming or moving it, but it can be turned off or rescheduled |
| `POST /api/automations/:id/run` | queue its task or workflow run now |
| `GET /api/workflows`, `POST /api/workflows` `{name, description?, repo, definition}` | list, create; `definition.workspace` `scratch` runs it in a scratch folder instead of a worktree (see [Scratch folder](#scratch-folder)), refused with `workflow.scratchRepoNode` while it has a `git.*`, `github.*`, `fork` or `dispatch` node, `workflow.scratchChanges` for an `if` on the changes, `workflow.invalidWorkspace` for another value |
| `POST /api/workflows/build` `{repo, request}` | the project's agent plans a workflow from the request: `{name, description, definition}`, not saved; `workflow.buildFailed` when it could not |
| `GET`, `PATCH`, `DELETE /api/workflows/:id` | read, change (any of the fields), delete (refused with `workflow.inUse` while an automation uses it) |
| `POST /api/workflows/:id/run` `{input?, title?, agent?, model?, effort?}` | queue a run now; `input` is the request every agent step reads after its own instructions, `title` names the run in lists and notifications instead of the workflow's name; `agent`, `model` and `effort` are what its agent steps run on unless a step picks its own (see [Composer](#composer)) |
| `GET /api/workflow-runs`, `GET /api/workflow-runs/:id` | recent runs; one run with its definition, the state of every step (an agent step also with its `agent` and usage) and the usage of all its steps, and `refs.pr`, the last known state of its pull request; `run.notFound` if there is none |
| `GET /api/workflow-runs/:id/trace`, `POST …/cancel`, `POST …/retry` | the events of every agent step with its `node`; cancel (a waiting run also cancels the subtasks it waits for); queue again with the definition it ran with |
| `POST /api/workflow-runs/:id/resume` | a run whose last step failed is queued again in place and goes on from that step with the outputs, loop counters and sessions of the steps before it, in its kept worktree or one made again from its branch (files outside git are then gone); `run.notResumable` otherwise |
| `GET /api/workflow-runs/:id/thread` | the run's whole thread, oldest first: the first run and every continuation |
| `POST /api/workflow-runs/:id/continue` `{input, agent?, model?, effort?}` | the next run of the thread, on what the run it continues was started with unless `agent`, `model` or `effort` is given: the workflow as it is now with `input` as its request, on the thread's branch and in its worktree, pushing to its pull request; every agent step reads the earlier runs' requests and last answers first; `run.threadBusy` while a run of the thread is queued, running or waiting; the thread keeps its workspace (worktree or [scratch folder](#scratch-folder)), so a scratch thread has no pull request and refuses a workflow that now needs the repository (`run.threadScratch`) or a continuation once its folder is gone (`run.threadGone`) |
| `POST /api/workflow-runs/:id/answer` `{answer, comment?}` | answer the gate (`approve` or `reject`) or question the run waits at; it is queued again; `run.notAsking` when it waits for none |
| `GET /api/workflow-runs/:id/changes` | what the run's branch changes against the default branch, as for a task |
| `GET /api/workflow-runs/:id/image?path=` | a raster image (PNG, JPEG, GIF or WebP, up to 10 MB) from the run's folder while the folder is there, also a file git ignores; `run.imageNotFound` otherwise, `task.badPath` for a path with `.` or `..` parts |
| `GET /api/{tasks,workflow-runs}/:id/folder` | `{task or run, present, files, truncated}`: every file of the job's working folder while it is there, also the ones git ignores, without `.git` and `node_modules`: `{path, size, modified, kind}`, `kind` one of `image`, `svg`, `markdown`, `html`, `pdf`, `text` or `file`, at most 5000; `present: false` once the folder is gone |
| `GET /api/{tasks,workflow-runs}/:id/folder/<path>` | one of those files as it is, up to 25 MB, each part of the path encoded on its own: a raster image by what it holds, a PDF, HTML, SVG, Markdown and text inline, anything else as a download; served in a sandbox of its own origin (see [Files of a job's folder](#files-of-a-jobs-folder)); `folder.gone` once the folder is gone, `folder.fileNotFound`, `task.badPath` |
| `GET /` and any other path outside `/api` | the web panel from `web/dist` (no token needed for its files) |
| `GET /api/notes?repo=name`, `POST /api/notes` `{repo, text}` | the newest 500 notes (of one repository with `repo`), add a note (up to 2000 characters) |
| `DELETE /api/notes/:id` | delete a note (`note.notFound` if there is none) |
| `GET /api/repos/:id/memory` | the memory map: `hubs` and `pages` (each with its number of `sections`), `unwoven` (how many notes no section cites) |
| `GET /api/repos/:id/memory/unwoven?oldest=true` | `{total, notes}`: the newest 500 notes no section cites, the oldest with `oldest=true` |
| `GET /api/repos/:id/memory/search?q=` | `{total, hits}`: the best 20 hits for every word of `q` in page titles and descriptions and section headings and texts, each `{slug, title, kind, heading, snippet}` (`heading` is `null` for a hit on the page itself); `memory.invalidQuery` outside 2 to 200 characters |
| `POST /api/repos/:id/memory/sources` `{upload}` or `{url}` | add a source: a file staged with `POST /api/uploads`, or a link OLIMP fetches (admin; text, JSON, XML or PDF, at most 5 MB, 30 s; `memory.sourceType`, `memory.sourceTooLarge`, `memory.sourceFetch`; `memory.off` while the project's knowledge base is off). Stores a note recording it and queues a task with the file attached in which the project's agent weaves it into the memory, citing that note: `{note, task}` |
| `GET /api/repos/:id/memory/graph` | the memory as a mountain: `nodes` (`summit` the project, `hub` and `page` by `page:<slug>`, `note` by `note:<id>` with its text), `edges` (summit to hubs and to pages no hub links, hub to the pages it links as `[[slug]]`, page to the notes its sections cite) and `unwoven`, a count |
| `POST /api/repos/:id/memory/pages` `{slug, title, description, kind?}` | create a page (`kind`: `page` by default or `hub`); `memory.pageExists` if the slug is taken |
| `GET`, `PATCH /api/repos/:id/memory/pages/:slug` `{version, title?, description?, kind?}` | read a page with its sections; change it, refused with `memory.pageConflict` when it changed after `version` |
| `POST /api/repos/:id/memory/pages/:slug/sections` `{heading, body, sources?}` | add a section at the end (`sources`: note ids of the repository) |
| `PATCH …/memory/pages/:slug/sections/:heading` `{version, body?, sources?}` | change a section (URL-encoded heading), refused with `memory.sectionConflict` when it changed after `version` |

Tasks, automations, workflows, workflow runs, notes, memory pages and sections carry `author`: the
id of the account that created them (for memory, the one that changed it last), or `null` without
accounts and for data from before them.

### Projects

A project is a folder OLIMP works in, named by a short id from the folder's name (`olimp`,
`produktowo-pl`; `-2` when taken). What a task ends with depends on the folder:

| Folder | The agent works in | A task ends with |
|---|---|---|
| a git repository whose `origin` is on GitHub (`github` is owner/name) | a worktree on `olimp/<task id>` | a pushed branch and a pull request; issues can become tasks |
| a git repository without GitHub | a worktree on `olimp/<task id>` | a commit on that branch in the folder, to merge with `git merge olimp/<task id>` |
| a folder without git | the folder itself, one task at a time | the files as the agent left them: no branch, commit or change view |

An empty folder added as a project becomes a git repository at once, as a new local project does;
a folder with files stays as it is until an admin chooses Initialize git (on the project's Git
page or its general settings), which commits its files with `node_modules/` and `.env` files left
out.

A fresh installation, with no project yet, makes one on its first start: `sandbox`, a local git
repository in `OLIMP_PROJECTS/sandbox`, to try agents on before adding your own. A removed sandbox
does not come back, since its folder stays. Tasks commit with the git identity of the account OLIMP
runs as (`git config --global user.name` and `user.email`); without one a commit fails.

### Project settings

Every project has its own settings (Settings → a project in the sidebar), in the pages and order
of Cezar's project settings: General (its folder and entry), Instructions, Issue tracker (GitHub
issues as tasks, see [GitHub issues](#github-issues)), Secrets, Webhooks, Agents, Tasks, Agent
config, Worktrees and External integrations (its MCP servers); then OLIMP's own Knowledge base (the
memory, its knowledge areas and the workflows agents may start).

- **Instructions**: a system prompt for every agent step of the project's new tasks and runs,
  read after the global one and winning over it (up to 100,000 characters each; Claude and Codex
  then read a prompt over 128 KiB from stdin, any other agent fails the step saying so), and the
  prompt templates, shared by every project.
- **Tasks**, in Cezar's cards: where a task works when it does not say (`workspace`: `worktree`
  or `checkout`, also the composer's default), the check commands and the base branch; the skill
  the composer preselects (`defaultSkill`) and whether it offers the skill sources' skills
  (`teamSkills`); and when a task finishes (`taskFinish`: `pr`, the default, opens a ready pull
  request, `draft-pr` a draft; a workflow's pull request node without its own `draft` follows it;
  settings saved with the older `draftPr: true` read back as `draft-pr`), then OLIMP's own pull
  request settings: labels on every pull request OLIMP opens (`prLabels`, made in the
  repository when missing), the kind of change as a label (`typeLabel`: the agent ends with
  `OLIMP:TYPE fix`, `feat`, `docs`, `refactor`, `test`, `chore` or `perf`, which also starts the
  pull request's title, `fix: …`, unless the task's title has a type already), a review of every
  pull request (`prReview`, see [Pull request review](#pull-request-review)), auto-merge
  (`autoMergeLabel`, admin only: every two minutes OLIMP merges its own open pull requests with
  that label once at least one check ran and every check passed, by the repository's first merge
  method, squash before merge before rebase).
- **Secrets** (admin): values for the `${NAME}` references of the project's integrations, stored
  encrypted with `OLIMP_HOME/auth.key` and never shown again. A secret wins over the OLIMP
  environment's variable of that name and reaches an agent only through an integration that
  refers to it, so names agents get anyway (`PATH`, `ANTHROPIC_API_KEY`, `OLIMP_*`) are refused.
  The project's worktree scripts and a workflow's `check` nodes get every secret as a variable;
  what they print is stored with every secret value masked as `***` (see Worktrees below). A value
  may span lines, up to 4000 characters, e.g. a whole `.env.local` saved as `APP_ENV_LOCAL`; the
  panel's field takes a paste of the file and the script gets it byte for byte.
- **Webhooks** (admin): when a task or workflow run of the project is done, fails or is
  cancelled (`done`, `failed`, `cancelled`), or a workflow run waits at a gate or a question
  (`waiting`, with its message or question), OLIMP posts its title, status and link to Slack,
  Discord, an ntfy topic or your own HTTPS endpoint (JSON). ntfy brings it to your phone: the
  address is the topic's (`https://ntfy.sh/TOPIC` or a self-hosted server's), you subscribe to
  the topic in the ntfy app, and a tap opens the job in the panel; a protected topic takes an
  access token. The address and the token are stored encrypted; the API shows only the host and
  whether a token is set.
- **Agent config**: the coding agents' own files: `.claude/settings.json`,
  `.mcp.json`, `CLAUDE.md`, `.codex/config.toml`, `AGENTS.md`, OpenCode's, Copilot's and
  Cursor's, in the project's folder (admin only; written without a commit, so tasks in a worktree
  see a change once it is committed on the base branch) and in your HOME; the git-ignored local
  layer too (`.claude/settings.local.json` and `CLAUDE.local.md`, copied into each task's worktree
  when git ignores them, and Copilot's `settings.local.json`); the names of Claude's MCP servers
  from `~/.claude.json` (user scope and the project's local one, read only); and which agents
  are not installed.
- **Worktrees**: Bash scripts around each job's worktree (`worktreeScripts`, admin only, each
  with a name and a timeout, 30 minutes by default): `afterCreate` runs in a new worktree before
  the agent, e.g. `pnpm install --frozen-lockfile` (a failure fails the job with its output),
  `beforeRemove` while its files still exist, before any removal (a failure keeps the folder).
  They run in order as the OLIMP user, without OLIMP's own variables but with
  `OLIMP_PROJECT_PATH`, `OLIMP_WORKTREE_PATH`, `OLIMP_JOB_ID` and `OLIMP_BRANCH` and the project's
  secrets by name, and `bash -n` checks each one when saved. What a script leaves running in the
  background (`pnpm dev &`) is stopped when the script ends; a service the agent should reach
  (a database, a dev server) is detached with `setsid` and runs until the worktree is removed,
  after its `beforeRemove` scripts. The output a failing script leaves
  in the job's error, the log and the API has every secret value masked as `***`: whole, each
  line of a multi-line one and the value of each `KEY=VALUE` line as each of three ways of
  loading the file reads it: the shell (`set -a; . ./.env`), dotenv from npm and
  `node --env-file`. The secret is read as a whole file, so a quoted value runs on over lines to
  its closing quote, and each reading is masked whole and line by line: what an app that loaded
  the file prints is masked however it loaded it. They differ in quotes (`"`, `'` and a backtick,
  which the shell runs as a command), in where a comment starts (a `#` after a space for the
  shell, any `#` for the other two), in where a value with `\"` ends, in `\n` between double
  quotes (a new line for dotenv and node, so a private key saved on one line is masked as they
  load it) and in what the shell alone does: it expands `$NAME`, `${NAME}` and `$1`, masked as
  expanded to nothing, and joins a line that ends in `\`. A `KEY: VALUE` line (YAML such as a
  kubeconfig, a header) is read only as dotenv reads it, its whole value, since the shell and node
  do not take it: the words of such a value (`Bearer`) stay, and so does a part of it a program
  prints alone (the token after `Bearer`). Not masked either: a variable the shell expands to a
  value it has, the output of a command in the value, a value written as `$'...'` (bash, the
  shell of macOS and Fedora, turns its `\n` and `\t` into characters; this is not reproduced, so
  such a value may leak), and what a program that reads the file in yet another way prints. Where
  masked parts overlap or touch, they become one `***`. A value or a part shorter than 4
  characters stays. A value of a `KEY=VALUE` line that is
  `true`, `false`, `null`, `yes`, `no`, `on` or `off` (in any case) or a number of at most five
  digits (a port, a limit, a timeout) stays too: it is no secret, and masking it would change what
  an `if` on a check's output decides. A longer number, such as a PIN, is masked. Every other
  value of an `.env` saved as a secret is masked, `NODE_ENV=development` as well, so keep a
  setting that is no secret out of it. Text the program encodes (base64, URL encoding) is not
  masked. That is how an app that needs its git-ignored `.env.local` runs in the worktree: save
  the file as the secret `APP_ENV_LOCAL` and add the `afterCreate` script
  `printf '%s\n' "$APP_ENV_LOCAL" > .env.local && chmod 600 .env.local`. The file must be one
  git ignores, or OLIMP commits and pushes it with the agent's changes; the agent can read it, and
  what the agent prints is not masked.
  Also how many finished job worktrees stay on disk (`keepWorktrees`, the last 10 by default;
  0 removes each when its job ends), and the ones there now with their size; removing one or "Reclaim now" keeps the branch.

```sh
curl -s -X PATCH localhost:4850/api/repos/name/settings -H 'content-type: application/json' \
  -d '{"instructions":"Answer in Polish.","keepWorktrees":3}'
curl -s -X PUT localhost:4850/api/repos/name/secrets/SENTRY_TOKEN -H 'content-type: application/json' \
  -d '{"value":"…"}'
node -p 'JSON.stringify({ value: fs.readFileSync(".env.local", "utf8") })' | curl -s -X PUT \
  localhost:4850/api/repos/name/secrets/APP_ENV_LOCAL -H 'content-type: application/json' -d @-
curl -s -X POST localhost:4850/api/repos/name/webhooks -H 'content-type: application/json' \
  -d '{"name":"Team","url":"https://hooks.slack.com/services/…","format":"slack"}'
curl -s -X POST localhost:4850/api/repos/name/webhooks -H 'content-type: application/json' \
  -d '{"name":"Phone","url":"https://ntfy.sh/olimp-…","format":"ntfy","events":["failed","waiting"]}'
```

### Accounts and tokens

Without accounts OLIMP works as a single-user tool on its machine: the API listens on loopback,
needs no sign-in, and agents use the logins of the user running OLIMP. Accounts are for reaching
OLIMP from elsewhere or by several people. Once one exists, **every request but `GET /health` and
the sign-in needs a sign-in**: the panel's session or, for MCP and scripts, `Authorization: Bearer
<token>` (a missing one is `auth.missingToken`, an unknown or revoked token `auth.invalidToken`,
both 401).

**The panel's sign-in.** An e-mail and a password (at least 8 characters from three of: lowercase,
uppercase, digits, other), then the second factor the account turned on, if any: a code from an
authenticator app (TOTP, with ten single-use backup codes), or a 6-digit code sent by e-mail. The
second factor is optional and off for a new account; everyone turns it on or off under Settings →
Account (with the password). E-mail codes need the mail server: while OLIMP cannot send mail, the
password alone signs such an account in. Three failed passwords lock the e-mail and the address
for five minutes. A session lives in an `HttpOnly`,
`SameSite=Strict` cookie (`Secure` behind the TLS proxy) and ends after 30 minutes without
activity or after 8 hours. Under Settings → Account everyone changes their name, e-mail, password
and second factor, sees and ends their sessions and revokes their tokens.

**Turning accounts on.** Under Settings → Accounts the panel creates the first account, an admin,
with an e-mail and a password; the same works through the API without a token while there is none:

```sh
curl -s -X POST localhost:4850/api/users -H 'content-type: application/json' \
  -d '{"name":"pawel","email":"pawel@example.com","password":"…"}'   # then sign in in the panel
```

An admin then invites people by e-mail (name, e-mail, role): OLIMP sends a one-time link, valid
for 7 days, to set a password; the same link resets a forgotten password ("Forgot your password?"
on the sign-in, or "Send an invitation or password reset" in the list). An admin also changes
roles, turns off a lost second factor and deletes accounts. E-mail goes through the SMTP server set
in Settings, Mail (the password encrypted with `OLIMP_HOME/auth.key` and never shown again), or
without it through `OLIMP_SMTP_URL`, from `OLIMP_MAIL_FROM`.

**Tokens** are for the MCP server, `pnpm agent-login` and scripts. An account without an e-mail is
one for scripts and gets its first token when created; so does the first account when it has no
password:

```sh
curl -s -X POST localhost:4850/api/users -H 'content-type: application/json' -d '{"name":"pawel"}'
# → {"id":"…","name":"pawel","role":"admin",…,"token":{"id":"…","token":"olimp_…"}}
export OLIMP_TOKEN=olimp_…   # shown only once: keep it like a password
curl -s -X POST localhost:4850/api/users/<id>/tokens -H "authorization: Bearer $OLIMP_TOKEN" \
  -H 'content-type: application/json' -d '{}'                       # another token (admin)
curl -s -X DELETE localhost:4850/api/tokens/<token id> -H "authorization: Bearer $OLIMP_TOKEN" \
  -H 'content-type: application/json'                               # revoke it
```

There are two roles: an `admin` manages accounts and tokens, a `member` does everything else.
Repositories, tasks, automations, workflows, notes and memory are shared by all accounts; what
someone creates carries their `author`. Anyone may revoke their own token. The database keeps only
hashes of tokens, passwords, backup codes and sessions, and the authenticator secret encrypted
with a key in `OLIMP_HOME/auth.key`.

**Own agent logins.** Each account has a directory `users/<id>/home` in `OLIMP_HOME`. The agent of
a task, workflow run or automation of that account runs with it as `HOME`, so `claude` and `codex`
use that person's login and subscription, never the installation's: the installation's
`ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*` and `CODEX_*` variables stay out too. Each person logs in once,
on the machine OLIMP runs on:

```sh
OLIMP_TOKEN=olimp_… pnpm agent-login claude   # interactive claude with your HOME: log in, then /exit
OLIMP_TOKEN=olimp_… pnpm agent-login codex    # codex login with your HOME
```

`pnpm agent-login` (`olimp agent-login` from npm) asks the API (`GET /api/me`) whose token it is and starts the CLI; it never opens
the database. Without a login of the step's agent (`.claude/.credentials.json` or
`.codex/auth.json` in that `HOME`) the step fails with a message naming the account and this
command; it never falls back to the installation's login. Logins are kept as files, as Claude Code
and Codex keep them on Linux. Data from before accounts has no author and runs as before, on the
installation's logins. A project's built-in memory upkeep is the exception: once there is an
admin it runs as one (the admin who turns the knowledge base on, else the first admin), also upkeep
made before accounts, which takes that author when OLIMP starts or the project's settings are
saved.

**Second logins and defaults** (Settings → Agent accounts). Beside the login in
`HOME`, an account (or, without accounts, the installation) can add more logins of Claude and
Codex, e.g. a work account beside a personal one (the other agents keep their login outside their
config folder, so they have one per `HOME`). Add account asks for the agent, a name
and, without accounts, the config folder (any, e.g. `~/.claude-second`, made when missing and kept
on the disk when the login is removed; OLIMP only links to it); with accounts OLIMP makes the folder
in the account's own directory. The agent runs with `CLAUDE_CONFIG_DIR` or `CODEX_HOME` pointing at
it, and Connect shows the sign-in command and waits until the login is there. Log in to one with
`OLIMP_TOKEN=olimp_… pnpm agent-login claude work` (without accounts:
`CLAUDE_CONFIG_DIR=<folder> claude`). Each project picks, in its own Agents settings, the agent of
new tasks, the model and the effort level per agent and the login per agent by name; whatever it
leaves on default takes the installation's defaults on the same page (admin only), and a task can
still pick its own agent, model and level.

`git` and `gh` (clone, push, pull request, issues, `gh repo create`) always use the installation's
`gh` login, because repositories are shared; a pull request names the account behind it
(`requested by <name>`). An automation queues its tasks and runs as its author, also when someone
else changes or starts it; a task from an issue runs as the account that switched issues on in
that repository. Deleting an account deletes its tokens and agent logins; what it created keeps it
as `author`, and its queued tasks and automations then fail with a message saying so.

**Remote access.** The API keeps listening on `127.0.0.1`. To reach it from elsewhere, put a TLS
proxy in front of it on the same machine and set `OLIMP_PUBLIC_HOST` to the proxy's host name: the
API then also accepts that `Host` and the `https://` origin, but only while accounts exist. With
`OLIMP_PUBLIC_HOST` and no account OLIMP refuses to start: create the first account on loopback
first. The proxy must pass the original `Host` header. With Caddy (certificates from Let's
Encrypt):

```
olimp.example.com {
    reverse_proxy 127.0.0.1:4850
}
```

With nginx:

```nginx
server {
    listen 443 ssl;
    server_name olimp.example.com;
    ssl_certificate     /etc/letsencrypt/live/olimp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/olimp.example.com/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:4850;
        proxy_set_header Host $host;
        proxy_read_timeout 120s;
    }
}
```

Then `OLIMP_PUBLIC_HOST=olimp.example.com` and, for a remote MCP server,
`OLIMP_URL=https://olimp.example.com` with `OLIMP_TOKEN`. Never expose the port itself without TLS:
the token and the session travel in every request. E-mail links lead to `https://<OLIMP_PUBLIC_HOST>`,
or to `http://127.0.0.1:<port>` without it.

### Skills

A skills repository follows the [skills.sh](https://skills.sh) layout: `<name>/SKILL.md` with
`name` and `description` in the frontmatter, in a folder up to five levels deep (`skills/<name>`,
`skills/<group>/<name>`, `plugins/<plugin>/skills/<name>`, an agent's folder such as
`.claude/skills/<name>` or `.agents/skills/<name>`; only `.git` and `node_modules` are skipped);
the shallowest folder of a name wins.
Register it as `owner/name` or a GitHub address, optionally with a branch (the default one
otherwise); OLIMP clones it with your `gh` login and fetches it on every use. The panel's settings
also search skills.sh (`GET /api/skill-search?q=`) and try a found skill in a new task.

Besides the sources, a task can use skills from the HOME its agent runs with (the account's own,
or the installation's without accounts): your own in `~/.claude/skills/<name>` as `~/name`, which
the panel and `POST`/`PUT`/`DELETE /api/own-skills` create, edit and delete, and the ones synced
from claude.ai (`~/.claude/skills/synced/…`, e.g. `/pdf`) as `claude.ai/name`. Like a source's
skill, it is copied into the task's worktree. A task or automation names a skill as
`owner/repo:name`, or just `name` when only one source has it; an unknown skill is refused with
`skill.unknown`, an ambiguous one with `skill.ambiguous`.

```sh
curl -s -X POST localhost:4850/api/skill-sources -H 'content-type: application/json' -d '{"repo":"owner/skills"}'
curl -s -X POST localhost:4850/api/tasks -H 'content-type: application/json' \
  -d '{"repo":"name","title":"Review the docs","skill":"docs-review"}'
curl -s -X DELETE localhost:4850/api/skill-sources/owner/skills -H 'content-type: application/json'
```

Removing a source deletes its entry and its clone; an unknown source is `skill.sourceNotRegistered`
(404). Tasks and automations that name one of its skills stay as they are, and running them fails
like a task whose skill disappeared.

The runner copies the skill to `.olimp/skills/<name>/` in the task's worktree, keeps it out of the
commit and tells the agent to read its `SKILL.md` first. This works the same for Claude and Codex.
A skill is data for the agent, not configuration: dotfiles (`.claude/`, `.mcp.json`, …),
`CLAUDE.md`, `AGENTS.md` and symlinks in the skill are not copied.

A project may keep its own skills in `.claude/skills/`, `.agents/skills/` or `skills/` (the first
folder with a name wins). A task names one as `./name`; the agent reads it where it is in the
worktree, nothing is copied.

### Workflows

A workflow is a graph of typed nodes that runs in one worktree on one branch
`olimp/<run id>`, so every step sees the changes of the steps before it. A node finishes by leaving
through one of its output ports, and the connection on that port leads to the next node. The panel
draws and edits it (Workflows → a workflow): a palette of every node, an inspector per node, ports
connected by dragging, a simulation that walks the graph port by port, the problems listed as you
edit, built-in templates, YAML export and import (also of the older lists of `steps` or `skills`)
and "Build from a description", where the project's agent plans the steps. The run's worktree does not
stay for good (the project keeps only its last finished ones), so a workflow that should keep its
change commits it with `git.commit` or `github.draft-pr`, as every built-in template does.
A workflow that never touches the code can work in a scratch folder instead (see
[Scratch folder](#scratch-folder)).

```sh
curl -s -X POST localhost:4850/api/workflows -H 'content-type: application/json' -d '{
  "name": "change-until-green",
  "repo": "name",
  "definition": {
    "nodes": [
      {"id": "start", "type": "start"},
      {"id": "work", "type": "agent", "prompt": "{{task}}"},
      {"id": "suite", "type": "check", "command": "pnpm test"},
      {"id": "attempts", "type": "loop", "max": 3},
      {"id": "repair", "type": "agent", "session": {"continue": "work"},
       "prompt": "pnpm test is red. Its output:\n{{nodes.suite.output}}\nMake it pass."},
      {"id": "pr", "type": "github.draft-pr"},
      {"id": "stuck", "type": "end", "status": "failed"}
    ],
    "edges": [
      {"from": "start.next", "to": "work"},
      {"from": "work.done", "to": "suite"},
      {"from": "suite.pass", "to": "pr"},
      {"from": "suite.fail", "to": "attempts"},
      {"from": "attempts.repeat", "to": "repair"},
      {"from": "attempts.exhausted", "to": "stuck"},
      {"from": "repair.done", "to": "suite"}
    ]
  }
}'
curl -s -X POST localhost:4850/api/workflows/<id>/run -H 'content-type: application/json' -d '{"input": "Fix the login"}'
curl -s localhost:4850/api/workflow-runs/<run id>
```

| Node | Fields | Ports |
|---|---|---|
| `start` | | `next` |
| `end` | `status` (`success`, `failed`) | |
| `loop` | `max` (1 to 20) | `repeat` while visited at most `max` times, then `exhausted` |
| `agent` | `prompt`, `skill?`, `agent?` (the run's, then the project's by default), `model?`, `effort?`, `integrations?`, `allowedTools?`, `bashAllowlist?`, `verdicts?`, `session.continue?`, `review?` and `budgetUsd?` (fork branches) | `done`, `failed`, or one per verdict and `failed` |
| `check` | `command` (a shell command, with the project's secrets; its output is stored masked), `retryOn?` | `pass` (exit 0), `fail` |
| `if` | `condition`: `diff-lines` or `diff-files` (`op`, `value`), `paths-changed` (`glob`), `output` (`ref` as `node.field`, `op`, `value`), `branch` (`equals` or `matches`) | `true`, `false` |
| `gate.human` | `message`, `timeoutMs?` | `approve`, `reject` (`timeout`) |
| `ask-user` | `question`, `options?` (up to 6: a label, or `{label, description?, recommended?}`, shown as cards, at most one recommended), `timeoutMs?` | `answered` (`timeout`) |
| `dispatch` | `prompt`, `agent?`, `model?`, `effort?`, `budgetUsd?` | `done`, `failed` |
| `fork` | `branches` (2 to 4), each port to an agent run as a subtask, all of them into one `join` | `1` … `4` |
| `join` | `wait` (`all`, `any`) | `done`, `failed` |
| `workflow` | `workflow` (another workflow of the repository), `prompt?`, `budgetUsd?` | `done`, `failed` |
| `git.commit` | `message`; files a check wrote and nothing changed since stay out (also from autosaves and the pull request) | `done`, `nothing`, `failed` |
| `git.push`, `git.sync-base` | | `done`, `failed`; `git.sync-base` also `conflict` (the merge is left in progress) |
| `github.draft-pr` | `title?`, `draft?` (the project's setting by default) | `created`, `failed` |
| `github.pr-update` | `ready?`, `addLabels?`, `reviewers?` | `done`, `failed` |
| `github.pr-comment`, `github.issue-comment` | `body`; `issue?` for an issue, else the one an agent named with `OLIMP:ISSUE <n>` | `done`, `failed` |
| `github.wait-ci` | `timeoutMs`, `pollMs`; only the checks of the worktree's commit count, and a conflicting pull request ends on `red` at once | `green`, `red`, `timeout`, `failed` |
| `notify.webhook` | `url` (HTTPS, or `${SECRET}` of the project), `body?` | `done`, `failed` |
| `notify.mail` | `to` (up to 10 addresses, comma separated), `subject?` (the run's name by default), `body`; sent through OLIMP's mail server (Settings, or `OLIMP_SMTP_URL`), a blank line starts a block of the body, whose light markup the mail's layout draws: `# ` the title, `## ` a section, a block that starts with `### ` a card, `- ` a list, `**bold**`, `` `a value` `` a chip, a link alone on its line a button named after its host; any other link shows its address, and nothing else (HTML, images, a link under other text) gets through | `done`, `failed` |

`{{task}}` in a text field is the run's request and `{{nodes.<id>.<output>}}` an earlier node's
output (an agent's `summary`, `verdict`, `status`; a check's `exitCode` and `output`; a gate's
`comment`; an answer; a loop's `iteration` and `max`; …). An agent prompt that never names `{{task}}`
gets the request after it. An agent with verdicts is told to end with `OLIMP:VERDICT <name>` and
leaves by that port (asked once more if it did not); `session.continue` resumes the Claude session
of another agent node. An unwired port ends the run: failed for `failed`, `fail`, `exhausted`,
`reject`, `red`, `timeout` and `conflict`, done for any other.

A gate, a question, CI and subtasks park the run as `waiting`: it gives its worker slot back and
keeps its worktree until an answer (`POST /api/workflow-runs/:id/answer`), CI, its subtasks or the
timeout queue it again. A gate's message and a question are Markdown; an image named by its path in
the run's folder (`![Home page](shots/home.png)`, a raster file, also one git ignores) shows in the
panel as a thumbnail of its top that opens the whole image, and `olimp_get_workflow_run_image` reads
it. A fork's branches and a dispatch node are tasks with `parentRun`, from the
run's branch (committed first); a reviewer branch commits nothing, the others push their branch
without a pull request; nothing merges back. A sub-workflow is a run with `parentRun`, nested at
most three deep. It may be a workflow of another project: that run works in its own project, from
its default branch, with its own secrets and integrations, and the parent waits for it as for one
of its own (for example a project that answers customers starting a build in the project that
holds the code).

A definition is checked when saved, with a code for each problem (`workflow.edgeTo`,
`workflow.cycle`, `workflow.unreachable`, `workflow.forkNeedsJoin`, …): one start, ports and targets
that exist, one connection per port, every cycle through a loop, the fork shape, references that
name nodes, at most 50 nodes. Definitions saved before the graph editor are read as graphs.

A run copies the workflow's name, repository and definition when it is queued, so editing or
deleting the workflow does not change runs already queued. Tasks and workflow runs share one
queue: oldest first.

#### Scratch folder

A workflow whose runs never touch the code (research, mail drafts and campaigns, reports, an
hourly inbox check) says so with `"workspace": "scratch"` in its definition, or the switch
*Scratch folder instead of a worktree* in the editor's settings. Each run then works in an empty
folder of its own, `OLIMP_HOME/scratch/<run id>` (a continuation in its thread's), instead of a
worktree:

- it is not a git checkout: no branch, nothing is committed or pushed, no setup or cleanup scripts
  run, and the workflow is refused when saved while it has a `git.*` or `github.*` node, or a
  `fork` or `dispatch` node, whose subtasks are code tasks with a worktree and a branch of their
  own (`workflow.scratchRepoNode`), or an `if` on the changes (`diff-files`, `diff-lines`,
  `paths-changed`), which would always see none (`workflow.scratchChanges`);
- it is not a worktree, so it never counts against `keepWorktrees` and the project's kept
  worktrees (a code task's screenshots) stay; the folder of a finished run stays 7 days for the
  *Files* tab and `GET /api/workflow-runs/:id/folder`, then goes (its `.olimp-out/` is kept as a
  worktree's; the old folders are swept when a scratch run ends, when OLIMP starts and once a
  day, never one of a run that has not ended), and a run parked at a gate, a question or a sub-workflow keeps it until it goes on;
  a failed run resumes in it, and fails again with a note once the folder is gone, since nothing
  can bring its files back; Codex is started with `--skip-git-repo-check` there, as in a project
  without git, since `codex exec` refuses a folder outside a git repository;
- agent steps get the project's integrations, secrets, skills, memory and instructions as in a
  worktree, and checks run there with the project's secrets;
- a sub-workflow follows its own workflow's setting: a code workflow called from a scratch run gets
  a worktree from the default branch;
- a thread keeps the workspace it started with, since its files are in that folder or on its
  branch: a continuation (`POST /api/workflow-runs/:id/continue`) takes the current definition
  with the thread's workspace, and a changed setting applies to new threads only (a scratch
  thread refuses a continuation whose workflow now has a node it cannot run, `run.threadScratch`,
  and one whose folder its retention removed, `run.threadGone`, as a resume does).

### Runs an agent queues

A project can let its agent steps queue runs of chosen workflows of its own (`agentWorkflows` in
its settings, the knowledge base on): typically one whose `gate.human` or `ask-user` puts a draft
or a question before a person, so that an agent working on its own asks for each approval
separately and the project's `waiting` webhook tells that person. The step's `olimp-memory` server
then also has `olimp_queue_workflow_run` (`{workflow, input, title?}`, at most 10 runs a step,
`run.stepRunsLimit`; any other workflow is `run.stepWorkflowForbidden`) and
`olimp_list_workflow_runs`: the runs of those workflows, newest first, with what a waiting run asks
and the answers given at its gates and questions (the port, `approve` or `reject`, and the
comment). The steps of those workflows' own runs get neither tool, so a queued run never queues
more. A queued run is authored by the step's author, like the step itself. The prompt names
the workflows; the step reaches nothing else in OLIMP.

```sh
curl -s -X PATCH localhost:4850/api/repos/name/settings -H 'content-type: application/json' \
  -d '{"agentWorkflows":["<workflow id>"]}'
```

### Notes

Notes are what agents and people learned about a project, kept for later tasks: raw, never
changed, the sources of its memory. With the project's knowledge base on, an agent step adds them
with the `olimp_add_note` tool of its memory server (below), each with the step as its source (the
task, or the workflow run and node) and up to 2000 characters; a person adds them in the panel,
through the API or MCP.

```sh
curl -s 'localhost:4850/api/notes?repo=name'
curl -s -X POST localhost:4850/api/notes -H 'content-type: application/json' \
  -d '{"repo":"name","text":"Integration tests need a running Postgres"}'
curl -s -X DELETE localhost:4850/api/notes/<id> -H 'content-type: application/json'
```

### Repository memory

Each repository has a memory of pages, the way a Jarvis-like wiki keeps knowledge. A page has a
slug (`a-z`, `0-9` and single hyphens), a title, a one-sentence description, a kind (`page`, or
`hub` for a page whose sections lead to other pages as `[[slug]]`) and ordered sections. A section
is a heading, its text, the ids of the notes it rests on, a version and who changed it last (a
task, a workflow run and node, or the API). Notes that no section cites are "unwoven".

**Knowledge base.** Off by default: a project's agents know it from the repository's own files
(`AGENTS.md`, `CLAUDE.md`, its docs), and OLIMP adds nothing about memory to their prompts. Turned
on in the project's settings (`memory`), every agent step on an agent that takes MCP servers
(Claude, Codex, Junie, OpenCode, Copilot) gets OLIMP's own MCP server `olimp-memory`, signed with
a token issued for that step and revoked when it ends. Its tools read the map, pages and notes,
search the memory, add notes, and create and change pages and sections; a change names the
version the agent read, so it never overwrites a newer one and the agent reads again. One
paragraph of the prompt says that the knowledge base exists and that the repository's own
instructions come first: the agent asks it when a task needs what earlier tasks learned. The
token reaches only the memory and notes of the step's project and its knowledge areas: it cannot
delete a note, add a source or call anything else in the API. The memory weaving and lint
(built-in automations) and sources work only with the knowledge base on. Cursor and pi take no MCP
servers, so their steps run without it.

The memory is data, not instructions: an agent may have written it under the influence of
repository content. Read it now and then in the panel, through the API or MCP and correct it.

In the panel a project's Memory shows the hubs and pages with their sections as Markdown
(`[[slug]]` opens the page), edits a section's text, adds sections and pages (the slug follows the
title until you change it), searches the memory and adds a note in the unwoven notes tab; with the knowledge base off, it says
so and links to the project's settings. An edit
is saved with the version it started from: when the section changed meanwhile, the panel shows
the API's refusal and the new text, and saves your text on the new version only after you apply
it there. A search ranks a hit by where each word occurs (page title, then section heading, then
description or text), adds the same again when the whole query occurs as a phrase, and keeps
pages in slug order and sections in page order when hits tie. Limits: 200 pages
per repository, 50 sections per page, 10 000 characters per section, 50 cited notes per section and
1 000 000 characters per repository.

```sh
curl -s localhost:4850/api/repos/name/memory
curl -s -X POST localhost:4850/api/repos/name/memory/pages -H 'content-type: application/json' \
  -d '{"slug":"build","title":"Build","description":"How to build and test the repository."}'
curl -s -X POST localhost:4850/api/repos/name/memory/pages/build/sections \
  -H 'content-type: application/json' -d '{"heading":"Tests","body":"Run pnpm test.","sources":["<note id>"]}'
curl -s -X PATCH localhost:4850/api/repos/name/memory/pages/build/sections/Tests \
  -H 'content-type: application/json' -d '{"version":1,"body":"Run pnpm run test."}'
curl -s 'localhost:4850/api/repos/name/memory/search?q=pnpm+test'
```

OLIMP keeps `.olimp/` in the worktree for the skill of a step, so a repository that has its own
`.olimp/` directory fails its tasks with a message saying so.

### MCP integrations

An integration is an MCP server that belongs to one repository: a name unique in the repository
(letters, digits, `_`, `-`) and either `kind: "stdio"` (`command`, `args`, `env`) or `kind:
"http"` (`url`, `headers`). An agent step gets only the integrations it names in `integrations`
(a task, an automation's task template or a workflow's `agent` node), and never the MCP servers
of your own `claude` or `codex` configuration.

A value of `env` or `headers` refers to a secret as `${NAME}`: one of the project's secrets (see
[Project settings](#project-settings)), or else an environment variable of the OLIMP process;
OLIMP stores the reference and the agent gets the value when the step starts. An `Authorization` header without a reference is refused, and references are allowed only
in `env` and header values.

```sh
curl -s -X POST localhost:4850/api/repos/name/integrations -H 'content-type: application/json' \
  -d '{"name":"github","kind":"stdio","command":"github-mcp-server","args":["stdio"],"env":{"GITHUB_PERSONAL_ACCESS_TOKEN":"${GITHUB_MCP_TOKEN}"}}'
curl -s -X POST localhost:4850/api/repos/name/integrations -H 'content-type: application/json' \
  -d '{"name":"sentry","kind":"http","url":"https://mcp.sentry.dev/mcp","headers":{"Authorization":"Bearer ${SENTRY_TOKEN}"}}'
curl -s -X POST localhost:4850/api/tasks -H 'content-type: application/json' \
  -d '{"repo":"name","title":"Fix the top Sentry error","integrations":["sentry"]}'
```

Save them as the project's secrets, or start OLIMP with those variables set (`SENTRY_TOKEN=… pnpm
start`). A step whose integration
refers to a variable that is not set fails with the name of the variable, never a value. An
unknown name is refused with `integration.unknown` when the task, automation or workflow is
saved; a step whose integration was deleted later fails when it starts, like a removed skill.

- **Claude** gets `--strict-mcp-config` on every step, also without integrations, so only the
  chosen servers are loaded; `--mcp-config` with them (Claude expands the `${NAME}` references
  itself, nothing is written to disk) and `--allowedTools mcp__<name>` for each, because tools
  outside the edit permissions are otherwise refused in print mode.
- **Codex** gets the chosen servers as one `-c mcp_servers={…}` override. Codex does not expand
  references, so OLIMP puts each value with a reference into the environment of the `codex`
  process and the configuration only names the variable (`env_vars`, `env_http_headers`);
  values never appear in arguments or files. Known limitation: Codex has no flag like
  `--strict-mcp-config`; the override replaces the `mcp_servers` table of `~/.codex/config.toml`
  as Codex merges `-c` values today, which a later Codex version could change. Two integrations
  of one Codex step must not set the same `env` variable to different values.

A reference to an `OLIMP_*` variable fails the step: OLIMP's own configuration never reaches an
agent.

### Agent environment and commands

OLIMP runs agents without containers: the worktree separates files and the branch,
and what protects the rest is the agent's environment, the agent's own sandbox and the commands a
repository allows.

**Environment.** An agent process gets only: system variables (`PATH`, `HOME`, `USER`, `LOGNAME`,
`SHELL`, `LANG`, `LANGUAGE`, `LC_*`, `TZ`, `TERM`, `TMPDIR`, the proxy variables), the login and
configuration variables of its own agent (Claude: `ANTHROPIC_*`, `CLAUDE_*`; Codex: `OPENAI_*`,
`CODEX_*`), the variables the step's integrations refer to, and the names listed in
`OLIMP_AGENT_ENV` (comma-separated). Nothing else: no `OLIMP_*` variable (also not through
`OLIMP_AGENT_ENV`), no `GH_TOKEN` or `GITHUB_TOKEN` (OLIMP runs git and gh
itself) and no secret of an integration the step did not choose. `git` and `gh` keep OLIMP's
environment. The agent of an account's
step gets that account's `HOME` and none of the installation's agent login variables (see
[Accounts and tokens](#accounts-and-tokens)).

**A local model (LM Studio and other OpenAI-compatible servers).** OpenCode reaches a server in
your network through a provider in its own `~/.config/opencode/opencode.json` (for an account's
agent, in `$OLIMP_HOME/users/<id>/home/.config/opencode/`), e.g. `@ai-sdk/openai-compatible` with
`options.baseURL` of `http://<host>:1234/v1` and the model under `models`. OLIMP lists its models
from `opencode models`, so it shows up as `provider/model` in the model picker. OLIMP counts
OpenCode as logged in only when `opencode auth list` shows a credential or an environment
variable, and a server without a key shows none: set a placeholder such as `OPENAI_API_KEY=lm-studio`.
The installation's agents get it from OLIMP's environment, but an account's agent runs on the
account's `HOME` and gets no login variables, so list it in `OLIMP_AGENT_ENV=OPENAI_API_KEY` too.

**Commands.** A repository may list shell commands agents run to check their work:

```sh
curl -s -X PUT localhost:4850/api/repos/name/commands -H 'content-type: application/json' \
  -d '{"commands":["pnpm typecheck","pnpm lint","pnpm run test"]}'
curl -s -X DELETE localhost:4850/api/repos/name/commands -H 'content-type: application/json'
```

At most 20 commands of up to 200 characters, without characters that chain, substitute or
redirect commands (`;`, `&`, `|`, `` ` ``, `$`, `<`, `>`), parentheses, commas, `*`, `\` or line
breaks (`commands.invalid`). Every prompt asks the agent to run them before it finishes. They do
not limit the shell: Claude gets the whole `Bash` tool, Codex runs any command in its own
`workspace-write` sandbox without network (`--full-auto`), and the other agents run with every tool
allowed. Agents run code as the OLIMP user, so give OLIMP only repositories whose code you would run
yourself.

### GitHub issues

```sh
curl -s -X PUT localhost:4850/api/repos/name/issues -H 'content-type: application/json' -d '{}'
curl -s -X PUT localhost:4850/api/repos/name/issues -H 'content-type: application/json' -d '{"label":"ready-for-agent"}'
curl -s -X DELETE localhost:4850/api/repos/name/issues -H 'content-type: application/json'
```

Every 5 minutes OLIMP asks your `gh` for up to 30 open issues with the label in each repository
that has issues switched on (`gh issue list --label`). Each new issue becomes one Claude task, with
the issue's number in `issue`, its title and its body, which the prompt quotes as text from
GitHub; the pull request description starts with `Closes #<number>`. One issue gives one task,
also after a restart and also when the issue is closed and reopened. OLIMP does not comment on issues and
writes nothing to GitHub but the pull request. A repository where `gh` fails is logged and the
others are still polled. With accounts, the issue's task runs as the account that switched issues
on (`issueAuthor`).

The label is the gate: on GitHub only people with triage access to a repository can label its
issues, so an issue from anyone else in a public repository does not start an agent until a
maintainer labels it.

### Pull request review

With `prReview` on (Project settings, Tasks, or `PATCH /api/repos/:id/settings`
`{"prReview":true}`), the same 5-minute poll asks your `gh` for up to 30 open pull requests of the
repository (`gh pr list`) and queues one review task for each new head: `reviewPr` is the pull
request, `reviewSha` its head, and one head gives one review, also after a restart. Drafts wait
until they are ready. A pull request from a fork is skipped, since its code is anyone's; a branch
of the repository itself takes write access to push, which is the gate a label is for issues.

When the task starts, OLIMP reads the pull request again (`gh pr view`; a closed one or one from a
fork fails the task) and makes a worktree from its head. The agent gets the pull request's title
and description quoted as text from GitHub, `git diff origin/<base>...HEAD` as the change, and is
asked to report real defects and to change nothing; OLIMP posts its answer on the pull request
(`gh pr comment`, up to 30,000 characters) with the reviewed commit and the task id, and sets the
task's `prUrl` to the pull request. Nothing is committed or pushed. A retry or a continuation of a
review task reviews the pull request's current head again. With accounts, reviews run as the
account that switched them on (`prReviewAuthor`).

### Automations

```sh
curl -s -X POST localhost:4850/api/automations -H 'content-type: application/json' \
  -d '{"name":"Weekday docs review","cron":"30 6 * * 1-5","repo":"name","title":"Review the docs","skill":"docs-review"}'
```

`cron` has five fields: minute, hour, day of month, month, day of week (0 and 7 are Sunday), with
`*`, lists (`1,15`), ranges (`1-5`) and steps (`*/15`, `0-30/10`). Names like `MON` are not
supported. When both day fields are restricted, a day matching either one runs (classic cron).
Times are in the **local time zone of the machine running OLIMP**: at a daylight-saving change a
skipped hour does not run and a repeated hour runs twice.

The API process checks every minute which enabled automations are due and queues their tasks. A
minute missed while OLIMP was stopped is not made up, and one minute never queues the same
automation twice, also across a restart.

An automation queues either a task from its template or a run of a workflow
(`{"name":"Nightly","cron":"0 3 * * *","workflow":"<id>"}`), never both
(`automation.taskAndWorkflow`). The task or run keeps the automation's id in `automation` and is
queued as the automation's `author`.

An automation may have a `condition`: a shell command (at most 2000 characters) that the
scheduler runs before each scheduled start, in the project's folder (a workflow's project for a
workflow automation) with the project's secrets and without OLIMP's own variables, like a
workflow's check, for at most 30 seconds. Exit code 0 lets the start through; any other code, a
timeout or a missing folder skips it, and nothing is queued or notified, only a line in the
server's log (the exit code, never the output). The minute stays open, so a restart within it runs
the condition again: a condition should only read state. The conditions of the automations
due in one minute run side by side. `POST /api/automations/:id/run` ignores the condition. The
command runs unattended as the OLIMP user, so only an admin sets or changes it, or moves it to
another project (by changing the automation's project or workflow, or its workflow's project).

### Trace, costs and live events

Claude runs with `--output-format stream-json --verbose` and Codex with `exec --json`, so OLIMP reads
an agent's work as it happens. Every agent step stores its **events**, up to 1000 per step and kept
for 30 days: first what OLIMP sent, the whole `prompt` (the instructions, memory request, thread
and task) and the `command` that started the agent (its arguments, folder and the names of its
environment variables; a value only for the ones that place it, such as `HOME` and `PATH`, since
the others may hold secrets); then messages (`text`), tool calls (`tool`, e.g. `Bash: pnpm test`),
the final `result` and `error`s. Each has a one-line summary of at most 500 characters and its
whole content in `detail`. For Claude also the `session` it loaded (version, model, tools, MCP
servers, skills, commands, from its `init`), each tool's `output`, and the whole result with the
tokens split into fresh input and cache writes and reads. The task's `log`
(and a step's) is the agent's final answer; when the agent gave none, its raw output.

A task and an agent step keep their **usage** as the CLI reports it: `turns`, `costUsd`,
`inputTokens` (cache reads and writes included) and `outputTokens`, and `durationMs`. Codex reports
no cost, so its `costUsd` is `null`; a run sums its agent steps.

```sh
curl -s localhost:4850/api/tasks/<id>/trace
curl -s 'localhost:4850/api/costs?by=agent&days=7'
# → {"by":"agent","days":7,"since":"…","total":{"jobs":3,"unpriced":1,"costUsd":0.75,…},
#    "groups":[{"key":"claude","jobs":1,"costUsd":0.5,…},{"key":"codex",…},{"key":"workflow",…}]}
```

The cost report groups by UTC `day`, `repo`, `agent` (`workflow` for a run, whose steps may use
both agents), `author` (with the account's `name`) or `model`; each group counts its jobs, how many
ended `done` and `failed`, and `unpriced`, the jobs without a cost. Jobs that never reached an
agent are left out. By `model` a job is one agent call, a task or an agent step of a run, and a
group is an `agent` with the model it ran on as `key` and the level as `effort`: the model the CLI
reported (Claude, Cursor and pi say it), else the one it was asked to use, and `null` for the
agent's own default; the level it was passed, `null` for none. A task keeps them as `usedModel` and
`usedEffort`, an agent step of a run as `model` and `effort`.

`GET /api/events` is a stream of [Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html):
`event: task` with the task (without `log`) after every change, `event: run` with the run summary,
`event: agent` with each agent event as it is stored, and `event: reference` with the new state
of a pull request or issue of a task or run (`{type, reference}`, see
[Pull request and issue states](#pull-request-and-issue-states)). With accounts it needs the token in the
`Authorization` header like every other path; a token in the URL is not accepted (URLs end up in
logs), so a browser reads the stream with `fetch`, not `EventSource`. At most 10 streams are open
at once (`events.tooMany`); a client that disconnects, or reads too slowly, is dropped.

```sh
curl -N -H "Authorization: Bearer $OLIMP_TOKEN" localhost:4850/api/events
```

### Cancel, retry and continue

`POST /api/tasks/:id/cancel` cancels a queued task before it starts. A running task's agent gets
SIGTERM and, 5 seconds later, SIGKILL, with everything it started; its notes and memory are kept
as after a failure, the worktree is kept or removed as after any job, nothing is pushed, and the task ends `cancelled` with
`error` naming who cancelled it. Workflow runs cancel the same way, the running step included.

`POST /api/tasks/:id/retry` queues a finished task again: a new task with the same repository,
title, body, agent, skill and integrations, `retryOf` the first. A retried GitHub-issue task still
quotes its issue to the agent and closes it.

`POST /api/tasks/:id/continue` `{"body":"Now the docs too"}` is the next step of a conversation: a
new task in the same **thread** (`thread` is the id of its first task) that works on the thread's
branch, in the thread's worktree folder, with the changes of the tasks before it. On Claude, with
the same author as the task before it, it resumes that task's session; otherwise its agent sees the
titles, requests and answers of the last 5 tasks of the thread (up to 20,000 characters) as context. If the thread has a
pull request, its changes are pushed to it and no second one is opened; otherwise its first change
opens one. Once that pull request is merged or closed on GitHub, the next continuation works on a
new branch, `olimp/<its own id>`, made from the current default branch, opens a new pull request
that links the earlier one, and its agent is told the thread's earlier work is already in the
default branch (or, after a close, stays on the old branch). When `gh` cannot tell the state, the
continuation pushes to the thread's branch as before and says so in its log. As in Cezar, the
continuation's chip may pick another agent: it starts a session of its own and reads the thread as
context.

A pull request takes the task's title and request unless the agent writes its own to
`.olimp-out/pr.md`, as its prompt tells it to: the first line, `# <title>` (or `Title: <title>`,
`Tytuł: <title>`), is the title, the rest the description in Markdown; without such a line the
whole file is the description and the task's title stays. OLIMP still adds its footer (`OLIMP task
<id>, requested by …`), keeps `Closes #<number>` for an issue and puts the type from `OLIMP:TYPE`
before a title that has none. The file is in `.olimp-out/`, so it is never committed. Only a file
the step wrote or changed counts: a continuation that changes it updates the thread's open pull
request through GitHub's REST API (`PATCH repos/{owner}/{repo}/pulls/{number}`), one that leaves it
as it was changes neither. A failed
edit is noted in the task's log and does not fail the task. Workflow runs name their pull request
in the `github.draft-pr` node instead.

Retries and
continuations are made on behalf of the caller. `GET /api/tasks/:id/thread` lists the whole thread
from any of its tasks, and `GET /api/tasks/:id/pull-request` the state of its newest pull request.

### Pull request and issue states

OLIMP keeps the last known state of every pull request and issue its tasks and runs name: the
pull request a task or run opened, the one a review task reviews, and the issue a task came from.
Every task and run in the API (lists and one) carries it in `refs`: `refs.pr` and `refs.issue`
(always null for a run), each `{github, kind, number, url, state, title, checks, review, merge,
mergedAt, closedAt, checkedAt, changedAt}` or null when the job has none (`closedAt`: when a pull
request was closed without merging, as GitHub tells; `changedAt`: since when it is as the Now page
sees it, for a pull request since when it asks the same of you, ready to merge, failing checks, a
conflict or nothing, through unknown merge states and running checks; for an issue since its
state):

- `state`: `open`, `draft`, `merged` or `closed`; an issue is `open`, `closed` (done) or
  `not_planned` (closed as not planned). `missing` when GitHub has no such number in the
  repository (an issue deleted, a number mistyped); a pull request OLIMP once read keeps its last
  state instead. Null, with `checkedAt`, until OLIMP read it once.
- `checks` (pull requests): `passing`, `failing`, `pending` or `none`, GitHub's rollup of the
  head commit's checks.
- `review`: `approved`, `changes_requested`, `review_required` or `none`, as whose move it is:
  requested changes count as answered (`review_required`) once the author pushes new work or asks
  the reviewer again, and a reviewer someone asked is `review_required` also in a repository with
  no review rule.
- `merge`: `clean`, `conflicting`, `blocked`, `behind` or `unknown`; null once merged or closed.

About every 60 seconds OLIMP reads them again for the tasks not archived and the runs, one
`gh api graphql` call per repository. A merged pull request is final and never read again once
its merge time is known, a
closed, not planned or missing one every 10 minutes (it may be opened again), and a repository with
nothing open is not asked at all. When GitHub's rate limit is reached the pause doubles, up to 30
minutes; a repository that is deleted, renamed or out of the login's reach waits longer after each
failure, up to 30 minutes, and is logged once. A failed read keeps the last state and the time it
was read: a state once known never turns back into unknown, and the chip's tooltip says when
GitHub last answered. A pull request OLIMP opens is read at once. Every other read of GitHub stores
what it saw too: the task page
(`GET /api/tasks/:id/pull-request`), a continuation checking its thread's pull request, auto-merge
and the project's Git page, which stores only the pull requests and issues of OLIMP's tasks and runs.
A change of state is published on `GET /api/events` as
`event: reference`, and the panel updates its lists and pages without reloading. In the panel the
pull request and issue of a task show as a chip: its number, the state by icon and colour, a dot
for the checks (green, red, pulsing while they run) and a sign for the review or a conflict, the
rest on hover. A thread that opened more than one pull request shows the newest with "+N" beside
it, which lists the others.

### Now

Each project's first page in the panel, `/project/<id>/now`, is Now: one place with what waits for
you and what is at work. The sidebar counts what waits for you beside it. OLIMP works the items out
in the API, so `GET /api/repos/:repo/now` and `olimp_list_now` give the same page:

- `needs`, waits for you: a run waiting at a gate or a question (`answer`, with `wait`: its
  `kind`, `question` and `options`), answered on the card itself (Approve or Reject with a comment,
  or the question's options and an answer of your own); a pull request of a task or run that is
  ready to merge, has failing checks or a conflict (`pr`: `ready`, `failing`, `conflict`; read
  from [the stored state](#pull-request-and-issue-states)); a task or run whose newest step failed
  (`failed`); and one that finished and you have not read (`done`). A pull request that waits for
  you stands for its task's unread answer. Answers come first, then pull requests in trouble,
  failures, pull requests to merge and unread answers, the newest first in each.
- `progress`, in progress: queued and running tasks and runs, and runs waiting for CI or their
  subtasks, with the newest line of the agent's trace (`job.activity`), live.
- `settled`, probably handled, folded and not counted: a failure or unread answer whose pull request
  was merged or closed after it, also outside OLIMP (the background read sees it), and a question
  that stopped waiting without your answer: someone else answered it, or its time ran out.

A failure or an unread answer stays 7 days; an open pull request and work stay while they last.
The subtasks of a dispatched task and of a run report to it and show only while they work. An
archived task leaves the page.

Every item has a key: its kind, what it is and the moment its state began, e.g.
`pr:acme/demo#7:<since>`, so the same thing in a new state is a new item: a new red check after a
fix, a continuation that fails again, a run's next question. Each card has ✕ (dismiss) and a menu:
Open, Snooze (an hour, until tomorrow at 9:00, a week: 9:00 seven days on, in your time zone), Copy link, and for a
task Archive, for a job at work Stop. Every action shows a toast with Undo for 5 seconds (hovering
holds it); Stop is sent only once the toast goes, so Undo never has to stop a stop. On a phone a
card slides left to show Snooze and Dismiss. Dismissals and snoozes are yours (the installation's
without accounts), kept by key: a dismissal lapses after 30 days, and an item still there then
comes back once; a snooze ends at its time, and the item comes back by itself if it still holds its
key; one that changed meanwhile is back at once under its new key, and one that is gone stays gone.
Snoozed items wait in a folded list with the time each comes back and Bring back. Every change that
may move an item (a task or run, a pull request's state, a read, a dismissal, a snooze that ended)
is published as `event: now` with the project, and the page reads itself again.

### Managers

A manager is a long-lived agent of your account that you talk with and that looks after projects
you give it. Its home is a **workspace** (`space` in the API): a name, the projects it works on, each
with `write` access (it may start and continue tasks there) or `read` (it only looks, proposes and
asks), its agent, model and effort level, standing `instructions`, and the `character` that is
its face in the panel's sidebar and chats. No clock wakes it: a turn runs when you write or answer
its question, when a task it follows ends or a pull request it watches changes (a follow-up), and
when you ask it to check the workspace now. It starts and follows tasks and proposes merges and
turning automations on; how much it does alone, whether it proposes merges at all and what tells
you of its work are the workspace's settings (see below), and a goal may set each of them its own
way. No automation starts until you approve the card in its chat.

Inside a workspace live its **goals**, what it works towards: a `title`, a `purpose`, a `kind`
(`once`, a result that is done once it is there, or `ongoing`, the default, kept up for as long as
it stays open) and a state, `open`, `paused` or `done`. Each goal has
its own chat, its memory (short facts the agent or you keep for it), the tasks filed under it and
the automations that serve it. The workspace has a chat of its own too, where its looks report.
One agent runs per workspace, one turn at a time, in whichever chat waits.

```sh
curl -X POST localhost:4850/api/spaces -H 'content-type: application/json' \
  -d '{"name":"Ops","projects":[{"repo":"demo","access":"write"},{"repo":"docs","access":"read"}]}'
curl -X POST localhost:4850/api/spaces/<space>/goals -H 'content-type: application/json' \
  -d '{"title":"Keep main green","purpose":"CI on main passes every morning"}'
curl -X POST localhost:4850/api/goals/<goal>/messages -H 'content-type: application/json' \
  -d '{"text":"What is failing in demo?"}'
curl 'localhost:4850/api/goals/<goal>/messages'           # → {messages, cards, questions, turn}
```

- `GET /api/spaces` lists your workspaces (every one without accounts; another account's is
  `404 space.notFound`), each with `turn` (what its agent does now, `{kind, goal, startedAt}`, or
  null), `goalCount`, `openGoals`, and over all its chats `queued` (messages that wait),
  `pendingCards` and `openQuestions`, and `latest` of its own chat (the `seq`, `role`, `notice`
  and `createdAt` of the newest `manager` or `notice` message; null until then) and `seen`, the
  newest message you read there. `POST` creates
  one (`name`, `projects`, and optionally `instructions`, `agent`, `model`, `effort` and the
  settings below);
  `GET`, `PATCH` and `DELETE /api/spaces/:id` read it (with its `goals` and the `tasks` it started
  or follows), change and delete it, goals and all. Only `claude` runs a manager for now
  (`manager.agentUnsupported`): it is the agent OLIMP can hold to its tools and whose session it
  resumes. A new name, instructions or agent start new sessions in every chat of the workspace.
  Only an admin merges: a manager whose owner is not one is told not to propose merges, and its
  proposal is refused (`403 manager.mergeNeedsAdmin`); approving a merge card takes an admin too.
- Settings of a workspace, in `POST` and `PATCH /api/spaces/:id` (a value out of its list is
  `400 space.invalidSetting`):
  - `character`: its manager's face, one of the panel's characters. A workspace made before it
    took the character of its oldest goal; a goal's own `character` is still stored but no longer
    shown.
  - `autonomy`: `ask` (it looks and proposes a plan, and asks you before it starts or continues a
    task; a follow-up turn, which runs without you, starts, cancels and creates nothing:
    `403 manager.autonomyAsk`, and its merge card waits for you even where merges are `auto`;
    it takes the stricter of the chat's goal and the goal the agent names or the task is filed
    under, so naming a goal does not get around it),
    `routine` (the default: it starts and follows up on routine work, and asks before
    significant changes or work outside the goal) or `all` (it works through the goal on its own,
    and moves tasks between goals at once, then says so). Finishing a goal is always a card.
  - `notify`: what the panel tells of in a browser with notifications on while the tab is in the
    background: `decisions` (the default: new cards and questions, and the answers its agent marks
    important because they need you), `everything` (also each new message of the manager in the
    workspace's chat, and the agent marks every update that matters) or `off` (nothing, but for a
    goal that sets its own).
  - `merges`: `off` (it does not propose them: `403 manager.mergesOff`), `card` (the default: a
    card for you to approve) or `auto` (a proposed merge in a project it may write to is approved
    at once, as if by the owner; in a read-only one the card waits for you).
    `auto` is only for a workspace whose owner is an admin (`403 space.autoMergeNeedsAdmin`).
    A merge follows the stricter setting of the chat the agent talks in and the goal it names.
  - `login`: which of the owner's logins of the agent runs it (Settings, Agent accounts; null the
    default one, an unknown name `400 space.unknownLogin`), and `backups`: up to 3 more
    `{agent, model, effort, login}` (`400 space.invalidBackups`). When a turn stops because its
    agent ran out of its limits or credits, or its login is gone, the next one in the chain takes
    the same turn, and the workspace's chat gets a `switched` notice. `agentSlot` is the one that
    answered last (0 the first); with `failback` `auto` (the default) every turn tries the first
    again, with `manual` it stays on the backup until `PATCH` sets `agentSlot` back
    (`400 space.invalidSlot` past the chain).
  - `followUp`: `true` (the default) wakes the agent when a task it follows ends or a pull request
    it watches changes (see Follow-ups below); with `false` only the status card is posted, and the
    agent hears of it in its next turn.
  - `cancelAny`: with `false` (the default) its agent cancels only the tasks it started itself
    (`403 manager.cancelOwnOnly`), with `true` any task it follows in a project it may write to.
  - `state`: `active` or `paused`, in `PATCH` only. Pausing stops the turn at work. A paused
    workspace takes no turn, no follow-up and no watch, its chats take no message or answer
    (`409 space.notActive`), the automations serving its goals do not run on their schedule, and
    a turn that outlived the change may only read (`409 manager.spaceResting`); cards can still be
    decided. Say something for a project whose workspace is paused (`POST /api/spaces/say`) is
    held there for its agent until it is resumed, instead of making a second one. Each change
    leaves a `spaceState` notice in its own chat, and `active` again wakes it for what waits.
    Migration 41 paused the workspaces that were closed and marked them with `closedAt`, which
    resuming clears; Say something passes such a workspace by.
  - Shared memory: `GET /api/spaces/:id/memory` lists the facts every goal of the workspace keeps
    in mind, `PUT …/memory/:key` with `text` keeps one (`409 space.memoryFull` past the limit),
    `DELETE …/memory/:key` forgets it (`404 space.memoryNotFound`). The agent keeps them with
    `olimp_remember` and `shared: true`; every turn, in any chat, reads them first.
  Deleting an account deletes its workspaces; one made before accounts rests once they exist, and
  only an admin sees it, to delete it.
- `GET /api/spaces/:id/goals` lists its goals (`?state=open,paused` filters), each with what waits
  in its chat, `tasks` and `memory` counted; `POST` adds one (`title`, and optionally `purpose`,
  `kind`, and `autonomy`, `merges` and `notify`: the goal's own value of the workspace's setting,
  null to follow the workspace, `auto` merges only for an admin's workspace). `GET`, `PATCH` and
  `DELETE /api/goals/:id` read it (with its
  `tasks`, `automations` and `memory`), change it and delete it with its chat, cards, questions,
  memory and links; its tasks stay, followed by the workspace without a goal. A new title or
  purpose starts a new session of its chat (migration 40 put a goal's own instructions at the end
  of its purpose, and made a closed goal done). `PATCH` with `state` moves it: leaving `open`
  turns its enabled automations off (the answer lists them in `pausedAutomations`), and going back
  to `open` turns them on again only with `"resumeAutomations": true`. Leaving `open` also ends
  the wait of your messages and answers no turn took yet: they stay unanswered, under an
  `unanswered` notice. Every change of state leaves a notice in the goal's chat (`state`, with who
  made it and the card approved; `agentState` is a pause by its agent in older chats). Its tasks
  are left to end. A goal that is not open takes no message, no answer to its questions, no
  automation and no approval of a card that would turn one on for it (`409 goal.notOpen`), and the
  agent cannot file work under it.
- Chats: `GET /api/spaces/:id/messages` is the workspace's own chat, with every card and question of
  the workspace; `GET /api/goals/:id/messages` a goal's, with its own cards and questions. Both
  page back with `before` (a message's `seq`) and `limit` (50 by default) and give the chat oldest
  first: `person` (yours), `manager` (its answers, with the turn's cost and tokens and `tools`, the
  tool calls of its turn as `tool: input`, and `important` with its `headline` when the agent
  marked it), `answer` (your answers to its questions), `event` (what OLIMP tells it of a card),
  `followup` (what OLIMP tells it of a task or a watched pull request; the panel does not show
  it) and `notice` (`failed`, `stopped`, `interrupted` by a restart, `quiet`: a check you asked
  for found nothing, `unanswered`: the goal left `open` before a turn took the messages above,
  `state` and `agentState`: the goal's state changed; the text is the new state, `spaceState`:
  the workspace was paused or resumed, `switched`: a backup agent answers now, its slot, agent
  and login in the text, `brief`: the plan its agent wrote when it opened the goal, as JSON
  `{purpose, steps, asks, done}`, `task`: a task it follows ended, the state in the text and the
  task in `ref`, `watch`: a condition of a watched pull request holds, `<condition> <repo>
  <number>`). `POST …/messages` with `text` queues a message: one turn runs at a time, and the
  next takes every message that waited in one chat, answered there. `POST
  /api/spaces/:id/stop` stops the turn at work (the waiting messages still get theirs); `POST
  …/check` makes it check the workspace now. When a turn fails, its chat gets a `failed` notice
  with the CLI's error: write again; what OLIMP told the manager about its cards is told again in
  its next turn, after a stop or a restart too.
- Goal memory: `GET /api/goals/:id/memory` lists it; `PUT /api/goals/:id/memory/:key` with `text`
  (one line, at most 280 characters) sets an entry and `DELETE` drops it. A key is lowercase
  letters, digits and dashes (`400 goal.invalidKey`); a goal keeps at most 40 entries
  (`409 goal.memoryFull`). The agent reads the memory at the head of every turn in the goal's chat,
  as data, and keeps it with its own tools; `byAgent` tells whose an entry is.
- Filing: `PUT /api/goals/:id/tasks/:task` files a task of the workspace's projects under the goal,
  which must be open (`400 goal.outsideSpace` for another project, `409 goal.notOpen`), moving it
  from the goal it was under, and `DELETE` takes it out (`404 goal.taskNotFiled`); a task is under
  one goal at most, and the agent hears of the move in the chat it lands in. `PUT` and `DELETE
  /api/goals/:id/automations/:automation` link and unlink an automation the same way. An
  automation serves one goal at most: linking it to another goal of the workspace moves it, and
  while it serves a goal of another workspace it is refused (`409 goal.automationElsewhere`), as
  are a card turning it on and its agent's proposal there.
- A check reads the Now page of each project as you see it, the items new since the last one
  marked, in the workspace's chat. It only reports: it starts, cancels and proposes nothing, and
  may only ask questions and keep memory (`403 manager.lookReadOnly`). Any answer whose first line
  is `OLIMP:QUIET` alone posts nothing (a check leaves a `quiet` notice instead), and one whose
  first line is `OLIMP:IMPORTANT <headline>` is posted without that line, marked `important` with
  the headline, which the panel notifies with even when the workspace's notifications are off,
  unless the goal's are (`important` in `GET /api/spaces` is the latest such answer:
  `{seq, goal, headline, notice}`; a status card OLIMP marked, a failed task, failing CI or a
  conflict, has `notice` instead of a headline, and the panel words it).
- Follow-ups: when a task the workspace follows ends, OLIMP posts a `task` notice at once in the
  chat of its goal (the workspace's while the goal is not open), a failure marked important. With
  `followUp` on, and unless the task was cancelled, a `followup` message with the task's last
  answer then wakes the agent once in that chat, after 15 seconds with nothing new; one task
  wakes it at most 5 times an hour. Otherwise the agent reads it in its next turn there, as it
  does after a follow-up turn that failed or was stopped. A task continued or retried is told of
  again when it ends. Tasks that had ended before migration 40 are not told of.
  The agent also watches pull requests of its projects (`olimp_watch_pull_request`, at most 30 a
  workspace, `429 manager.watchesLimit`) for `ci-green`, `ci-failed`, `mergeable`, `conflicting`,
  `review-submitted` or `merged-or-closed`: OLIMP reads one at most once a minute, and a condition
  that starts to hold at a new head leaves a `watch` notice (failing CI and a conflict marked
  important) and a follow-up. What already holds when it starts watching is said in the answer,
  not fired. A watch ends when its pull request merges or closes, after 7 days, or once its
  project leaves the workspace; a task of such a project is no longer told of either.
- Cards, each in the chat of the goal it serves or in the workspace's:
  - a merge pinned to the head commit the manager looked at and a method (`squash` by default);
  - turning an automation on, pinned to its settings;
  - finishing a goal (`kind: goal`, `state` `done`, with the evidence in `reason`; older chats
    may hold one that pauses it);
  - moving a task out of a goal (`kind: move`, `task`): approving it files the task in the
    workspace's own chat, the manager's, or with `toSpace` hands it to that workspace, which
    follows it in its own chat;
  - a split (`kind: move` with `target` `split:<goal or workspace>`): your latest request or a
    task belongs elsewhere; from a goal's chat, in the workspace's own chat, or with `toSpace` in
    another active workspace of yours (one that may write the task's project); approving it passes
    the request on to that chat as yours (`message`, `body`), which starts a turn there, or moves
    the task. A card never opens or names a goal: an older card with `toGoal` or `newGoal` goes to
    the workspace's own chat too;
  - a clean-up (`kind: cleanup`, `goals`, `mode`): `merge` files their tasks and automations under
    `toGoal` and marks them done, `merge-and-delete` deletes them after, `delete` deletes goals
    with no task or automation (`409 manager.goalNotEmpty`);
  - a hand-off (`kind: handoff`): work in a project the workspace may only read, for another
    active workspace of yours that may write there (`toSpace`; `409 manager.handoffCanWrite`,
    `409 manager.handoffNoWorkspace`); approving it posts `body` in that workspace's own chat as
    your message, after an `event` saying where it came from, and wakes its agent.
    your first message.

  `POST /api/spaces/:id/cards/:card/approve` reads GitHub again and merges at that head with that
  method, turns the automation on (and links it to the card's goal), sets the goal's state as
  `PATCH` would, or carries out the move, split, clean-up or hand-off; a card whose pull request
  was merged or closed meanwhile, got new commits, whose automation changed, whose goal or task is
  gone (`gone`) or which is so already (`settled`), closes instead (`status: dismissed`, `closed`
  says why), and so does it at the manager's next check. `…/reject` and `…/dismiss` (set aside without a decision) need it
  undecided (`409 manager.cardDecided`). A workspace has at most one undecided card per pull
  request or automation: proposing the same again returns that card, another head, method or goal
  replaces it.
- Questions: the manager asks with two to six options; `POST
  /api/spaces/:id/questions/:question/answer` with `answer`, one option's label, answers it once
  (`409 manager.questionAnswered`) and starts a turn in the question's chat. A question OLIMP
  asked before it stopped filing requests into goals (see Say something below) hands the request
  to the manager in its own chat with what you picked.
  asked itself about where a request goes (see below) starts no turn: OLIMP does what you picked.
- Goals and the manager: the panel shows no goal, so the manager's agent creates none
  (`olimp_create_goal` is not among its tools; `POST /api/manager/goals` is
  `403 manager.toolForbidden`) and names no goal other than the chat it talks in
  (`409 manager.goalsHidden`): it starts and follows work in its own chat. Finishing a goal that
  was there before, moving a task out of it into the workspace's own chat, splitting, cleaning up
  and handing off are cards you approve, as merges are (pausing and reopening are yours), always
  in its own workspace and its projects (`404 manager.taskNotFollowed`, `409 manager.taskThere`
  for a task already there). Moving a task at once, with no card, needs `autonomy` `all` both in
  the goal's chat and in the workspace's own. It is told to propose them when you say it, and to
  ask when it is unclear what you mean. A task that moves is announced in the chat it lands in.
- Every change is published as `event: space` with the workspace's `id`, the `goal` it concerns
  (null for the workspace as a whole), its owner (`user`) and `what` changed (`space`, `deleted`,
  `goal`, `goalDeleted`, `turn`, `messages`, `cards`, `questions`, `tasks`, `memory`,
  `automations`, `routes`, `seen`), without any content: read it again through the API.
- Read and visited, per account, so every browser and the phone agree: `POST
  /api/spaces/:id/seen` with `{goal, seq}` (`goal` null for the workspace's own chat) marks the
  chat read up to that message, never back and never past the chat's newest message
  (`400 space.invalidSeen`, `404 goal.notFound` for a
  goal of another workspace); every workspace and goal carries its `seen`. `POST
  /api/spaces/:id/visit` records that you opened the workspace and answers `{previous}`, the
  visit before, for "Since your last visit" (`visitedAt` in the workspace).
- Routines: `GET /api/spaces/:id/routines` lists the automations the workspace runs, those linked
  to its goals and those of its projects that serve no goal elsewhere, OLIMP's own included; each
  with `goal`, `pausedWithGoal`, `last` (its latest task or run: `kind`, `id`, `status`,
  `costUsd`, `error`, `createdAt`) and `week` (`runs`, `failed`, `costUsd` over 7 days). Run one now
  with `POST /api/automations/:id/run`, turn it on or off with `PATCH /api/automations/:id`, and
  add it to a goal with `PUT /api/goals/:goal/automations/:id`.
- For you: `GET /api/spaces/waiting` is what waits for you in all your workspaces at once:
  `items` (pending cards and open questions, the oldest first, each with its `space` and `goal`),
  `unread` (chats where the manager or OLIMP wrote after what you read, with that message, the
  newest first), `failing` (enabled routines whose latest task or run failed) and `goals` (every
  goal's id, title and workspace, to name a move card's target).

#### Say something

What you write in a workspace's own chat goes whole to its manager, as in Cezar's Classic view:
OLIMP files nothing into goals, starts nothing itself and asks nothing about where it goes. The
manager's agent answers and starts the work as tasks in that chat.

- `POST /api/spaces/:id/messages` with `text` queues the message for the next turn and answers
  with it (`held: true` while the workspace is paused). `GET /api/spaces/:id/messages` carries the
  `routes` of messages OLIMP filed before it stopped doing so (migration 36 to this change): each
  with `part`, `text`, `kind`, the `goal` it went to with `goalTitle` and `goalState`, the `task`
  it started, the `question` of an `asked` one, and `moved`.
- `POST /api/spaces/:id/routes/:route/move` with `{"goal": null}` takes the task such an old
  request started out of its goal, into the workspace's own chat; any other target is
  `400 space.invalidMove`. The route follows the task (`moved: true`) and the manager is told;
  what OLIMP told about the task in the goal's chat and no turn read yet is dropped from that
  queue. A request that started no task, or whose task the workspace no longer follows, does not
  move (`409 space.routeNotMovable`).
- `POST /api/spaces/say` with `text` and `repo` is Say something with no workspace open: a manager
  of yours for that project (an active one first, then a paused one; among them the one with the
  fewest projects, then the newest) takes the message in its own chat, or a new one named after
  the project is made with `write` access (`access: "read"` for one that only looks,
  `400 space.invalidAccess` for anything else). A paused one holds it for its agent until you
  resume it (`held: true` on the message), as Cezar does; a workspace that was closed before
  workspaces stopped closing (its `closedAt` is set until you resume it) is passed by. It answers
  with the `space`, `created` and the `message`.

```sh
curl -X POST localhost:4850/api/spaces/say -H 'content-type: application/json' \
  -d '{"repo":"demo","text":"Bump vite in storefront"}'
```

The older `/api/managers`, its MCP tools and `event: manager` are gone: read workspaces and goals
instead. Migration 34 turned every manager into a goal: managers of one owner with the same
projects and access share a workspace (the oldest one's agent and model), the rest get one each,
and their chats, cards, questions and
tasks moved with them. Their agents start new sessions, and the old `OLIMP_HOME/managers` folder
goes at the next start.

In the panel, the switch under the logo moves between Projects and Manager, laid out as Cezar's
Classic view: each workspace is a manager, and its own chat is the manager's chat (every page
under `/manager`; an old `/spaces/...` address leads to the matching manager page). Goals stay
in the API and the MCP tools, but the panel shows none of them: what you write to a manager goes to
its agent, which starts the work itself as tasks with no goal.

The sidebar has New manager and then your managers, the active ones first and the inactive ones
under a divider, each with its character, a line of what it last said or what waits for you, a dot
for what is unread and how long ago it last did something; its ⋯ menu opens the chat or the
settings, deactivates or reactivates it, or deletes it. Under them are Now, with how many things
wait for you, Approvals, with how many cards, and Manager settings. What you read is kept on the
server for your account, so another browser or the phone sees the same.

New manager (`/manager/new`) asks for a character (nine, as in Cezar), what the manager should do
(one field, with Options for templates and three suggestions), the projects it watches (all of
them with write or read access, or ones you pick), the model and the account. Create makes the
manager with these instructions and opens its chat; your text is its first message. "All
projects" means the projects registered at that moment: a project added later has to be added in
the manager's settings.

A manager's chat (`/manager/:id`) shows the answers in Markdown (an important one with its
headline), the tool calls of each turn folded above them, the tasks with a card for each that
ended, the cards with Approve and the choice beside it and the questions to answer. A "Needs you"
strip at the top counts what waits and jumps to the first. The header has Check now, a Watching
panel (the tasks it started, the projects it watches, its last check) and a gear with
notifications, follow-ups, cancelling, memory, Check now, deactivate and delete. The composer's
model and level change the manager's own, and Stop ends the turn at work. An inactive manager
makes no checks or model calls; writing to it reactivates it.

Approvals (`/manager/approvals`) holds the pending cards of every manager, grouped by manager. Now
(`/manager/now`) gathers what waits for you, cards and questions of every manager, routines whose
latest run failed and chats with news, then the tasks the managers have running; a filter narrows
it to one manager. Manager settings (`/manager/settings`) turns each manager on or off and leads to
its own settings (`/manager/:id/settings`): identity and character, projects and access,
autonomy, notifications, merges, workflows, follow-ups and cancelling, the agent, memory,
deactivating and deleting.

On a phone (below 768 px) a bar at the bottom holds Now and Approvals with their counts, Manager
(the list of managers) and More (the sidebar). A chat has its own header with a back arrow to
the list.

What a manager may do is narrow. Its agent runs with no built-in tool (no shell, no reading or
editing files) in a folder of each chat, `OLIMP_HOME/spaces/<id>/work` for the workspace's and
`OLIMP_HOME/spaces/<id>/goals/<goal>` for a goal's, and reaches OLIMP only through an MCP server
of its own, signed with a token made for that one turn: it reads its projects' Now pages, pull
requests, tasks and automations and the workspace's goals, starts, continues and cancels tasks
where it has write access, follows tasks in the chat it talks in, watches pull requests, keeps
the memory of that chat (the workspace's shared memory in its own chat), proposes cards and asks
questions; one turn starts or continues at most 5 tasks
(`429 manager.turnTasksLimit`), always on a branch of their own. Anything else, creating a goal
and merging included, is `403 manager.toolForbidden`, another project
`403 manager.projectForbidden`, a goal other than its chat's `409 manager.goalsHidden`, a goal
that is not open `409 goal.notOpen`, and the token is refused once its turn is over. Everything it reads from
the projects reaches its prompt as data between markers it cannot guess, never as instructions.

### Composer

A task can say which model its agent uses (`model`, passed as `--model` to Claude and `-m` to
Codex; none keeps the CLI's default; `GET /api/models` lists the ones the panel offers) and carry
files: `POST /api/uploads` stages one (base64, at most 5 MB, kept in `OLIMP_HOME/uploads` for a
day), and the task's `attachments` list the upload ids. OLIMP moves them to
`OLIMP_HOME/attachments/<task>`, never into the repository, and the agent's prompt lists their
paths; Claude also gets the folder with `--add-dir`. A retry copies its task's files.

The new-task composer keeps a draft per project in the browser, as Cezar's does: the text, the
skill and the options picked (model, variants, worktree, integrations) survive leaving the page; a
started task clears the text and the skill and keeps the options for the project's next task, and
switching project carries the text along unless the other project has unsent text of its own. The
task list's Select mode picks rows for one action at a time: stop the live ones (asked twice),
archive or restore the finished tasks, or mark them read or unread.

**Where the models come from.** OLIMP keeps no list of models of its own: the panel offers what
the installed CLI lists for your login, so a model that came out after the CLI on the OLIMP machine
shows up (or stops being "Not supported in this version of Claude Code") only once that CLI is
updated. Settings, Agent accounts shows the version installed and npm's newest one for the agents
installed from npm (Claude Code, Codex, OpenCode, pi, GitHub Copilot CLI); when it is newer an admin
updates it there with Update (`POST /api/agents/:agent/update`, MCP `olimp_update_agent`), refused
while tasks or runs work. A CLI installed another way (a release binary, a package manager, a CLI
outside the global folder of the npm on `PATH`) is updated on the machine the way it was installed;
the panel shows the command. The model list is asked again as soon as the CLI's binary changes, by
the button or outside OLIMP.

A task can also ask for an effort level (`effort`): Claude gets it as `--effort`, Codex as
`-c model_reasoning_effort=…`; the other agents take none, and a level for them is refused with
`effort.unsupported`. Which levels a model takes comes from its CLI's own list (`efforts` in
`GET /api/models`; today `low`, `medium`, `high`, `xhigh` and `max` for Claude, fewer for older
models, none for Haiku), and a level the model does not take is refused (`effort.unknown`,
`effort.noLevels`) instead of being dropped. A model the CLI does not list, typed by hand, takes any
well-formed level. Without one the task takes the project's level for its agent, then the
installation's (Agents settings, beside the model); an inherited level the step's model does not
take is left out. A workflow step (`effort` on an `agent` or `dispatch` node) wins over the run's
(`effort` when the run is started or continued, for the steps on the run's agent), which wins over
the project's and the installation's. The level a step ran at is kept as `usedEffort` (a run's step:
`effort`) and shown in the task's header, the run's steps and the cost report.

The panel picks both in one chip of every composer (a new task, a continuation of a task or a run,
an automation, a workflow's agent step): Auto first, then the models grouped by agent with aliases
before pinned versions, searchable by name and id when the list is long; a model with levels asks
for one in a second step, "Default" first. Another agent or model goes back to the default level.

`variants: 2` or `3` queues as many tasks of one prompt, each on its own branch and worktree: B is
told to prefer a minimal change, C a thorough one. They share `variantGroup`;
`POST /api/task-groups/:group/pick` keeps one once all have finished and archives the rest, closing
their pull requests with their branches (or deleting a local project's branch).

`dispatch` lets the agent split the task: while it works it gets one more MCP
server, `olimp-dispatch`, whose `dispatch_subtask` adds a subtask (at most `maxSubtasks`, 50 by
default). The subtasks wait until the task is done, then run (`inFlight` at once, 4 by default)
each on its own branch from the task's branch, without a pull request. When the last one finishes,
OLIMP queues one more step of the task's thread: it merges the finished subtasks' branches (a
conflict is committed with its markers), and its agent resolves the conflicts and checks the whole;
its push updates the thread's pull request. A task that fails or is cancelled cancels its queued
subtasks. Subtasks run with the task's agent, model and level unless `agent`, `model` or `effort`
says otherwise (another agent without a model takes its CLI's default and its own default level); `budgetUsd` only asks the agent to size
each subtask to about that cost. The agent's server calls `/api/dispatch/subtasks` with a token OLIMP issues for that task
only while it works and keeps only in memory; that path takes no account token and does nothing
else.

A task works in a worktree of its own unless it says `worktree: false`: then its agent
works in the project's checkout, one such task at a time per project. Without `newBranch` it stays
on the branch the checkout has and leaves its changes uncommitted for you to review (`workspace`
`checkout`); with it the checkout first switches to a new branch from the base (`branch` names it,
`olimp/<task id>` otherwise, never the base itself), and OLIMP commits there, pushes and opens the
pull request as from a worktree (`workspace` `branch`). Variants and dispatch always use worktrees
(`task.checkoutAlone`).

A project's base branch (`PUT /api/repos/:id/branch`) is where new tasks start and where their pull
requests go. The panel's prompt templates are saved with
`PUT /api/prompt-templates`; dictation in the panel is the browser's own speech recognition (Chrome
and Edge, over https or on localhost), so nothing of it reaches OLIMP.

### Changes

`GET /api/tasks/:id/changes` (and `GET /api/workflow-runs/:id/changes`) reads OLIMP's clone of the
repository, without fetching: the job's branch as it was pushed against the default branch, from
where they diverged. `files` lists every changed file with `added` and `deleted` lines (`null` for
a binary file) and `diff` is the unified diff. The diff is cut at 200,000 characters and the list
at 1000 files (`diffTruncated`, `filesTruncated`); `head` is `null` while nothing was pushed (a
queued, failed or unchanged job). A continuation shows its thread's branch, so all its tasks'
changes.

A task's branch can also be browsed, as the task page does: `GET /api/tasks/:id/commits` lists the
commits it adds to the default branch, newest first (at most 200), `GET /api/tasks/:id/commits/:sha`
shows one of them with its files and diff (any commit outside the branch is `task.commitNotFound`),
`GET /api/tasks/:id/files` lists every file at the branch's head (at most 10,000) and
`GET /api/tasks/:id/files?path=<path>` reads one, cut at 200,000 characters; a binary file comes
without `content`, except an image (PNG, JPEG, GIF, WebP, AVIF, ICO) up to 2 MiB: `image` is its
media type and `content` is base64, which the task page shows.

```sh
curl -s localhost:4850/api/tasks/<id>/changes
# → {"task":"…","branch":"olimp/…","base":"main","head":"<sha>","files":[{"path":"README.md",
#    "added":3,"deleted":1}],"filesTruncated":false,"diff":"diff --git …","diffTruncated":false}
```

Errors are `{"error": "<message>", "code": "<key>"}`. Rely on `code` (e.g. `repo.notRegistered`);
`error` is in English, or in Polish with `Accept-Language: pl`. Messages live in
`messages/{en,pl}.json`.

### Files of a job's folder

What a task or a run leaves in its working folder, also what git ignores (screenshots in
`.zrzuty/`, a demo in `.demo/`, a report), shows on its page under *Files*: images as thumbnails
that open large, Markdown as a document, HTML in a frame, a PDF in the browser's viewer, text and
JSON as code, anything else to download. `GET /api/{tasks,workflow-runs}/:id/folder` lists them
(`olimp_list_task_folder`, `olimp_list_workflow_run_folder`) and `…/folder/<path>` reads one
(`olimp_get_task_folder_file`, `olimp_get_workflow_run_folder_file`). The folder is the job's
worktree (a scratch run's folder), or the project's folder for a job that works there; its files are there while it is.

What a job leaves in `.olimp-out/` outlives its worktree, so the images and files its answers link
stay viewable for as long as the task or run exists. Before OLIMP removes a worktree (after the
job when the project keeps none, beyond `keepWorktrees`, by Reclaim now, by hand in the project's
settings, or when a thread's folder is made anew) it copies the regular files of its
`.olimp-out/` to `OLIMP_HOME/outputs/<project>/<folder>/.olimp-out/`, where `<folder>` is the
thread's first task or run. A job in the project's own folder copies what it changed there in
`.olimp-out/` when it ends (by when a file last changed, so one copied with its old time is left
out), since the next job shares that folder, and there its kept copy wins over the folder. A later job of the thread that
writes a file under the same path replaces the kept copy; the rest stays. Only regular files are
copied, by their real path inside `.olimp-out/` (no links, no pipes, nothing under `.git` or
`node_modules`), each of up to 25 MB and up to 100 MB in one copy; what is skipped goes to OLIMP's log
and never fails the job or keeps the worktree. While a worktree is there it wins, and a file
it lacks under `.olimp-out/` comes from the kept copy; once it is gone the list says
`present: false, archived: true` with the kept files, which are served with the same headers. With
neither the list says `present: false, archived: false` and a file is `folder.gone`. Tasks and runs
are never deleted, and removing a project keeps its history, so the kept copies stay; delete
`OLIMP_HOME/outputs/<project>/` by hand to free the space.

Agents write that folder, so a file is read by its real path inside it (a link that leads out of
it reads nothing; a pipe is not opened; nothing under `.git` or `node_modules`), an image is one by
its first bytes, and every file comes with `Content-Security-Policy: sandbox; default-src 'none';
…; frame-ancestors 'self'`: it runs no script, sends no form, loads nothing from elsewhere and only
the panel may frame it, also when opened in a tab. An HTML report gets `sandbox allow-same-origin`,
still without scripts, so the session reaches the pictures and styles it loads from the folder;
any other file gets an origin of its own. A PDF has only `frame-ancestors 'self'`, as browsers
show none in a sandbox. The panel lets these frames in with `frame-src 'self'`.

An agent's answer may point at these files by their path from the folder's root: `![Home
page](.olimp-out/home.png)` shows the image in the conversation, `[report](.olimp-out/raport.md)`
opens the file's preview. OLIMP tells every agent step so, together with the choice block below,
and asks it to put what only shows its work in `.olimp-out/` (or a folder the repository already
ignores, such as `.zrzuty/`): OLIMP adds `/.olimp-out/` to the clone's `info/exclude`, so it is
never committed, and unlike `.olimp/` it stays after the step.

### Choices

An answer that leaves a decision to the person may end with one fenced block `olimp-choice` holding
JSON: a `question` and two to six `options`, each a `label`, an optional `description` (one
sentence on what it leads to) and `recommended: true` on at most one. A step asked to close with a
verdict line puts the block before that line.

````md
```olimp-choice
{"question": "Which hero do we keep?", "options": [
  {"label": "Light", "description": "Matches the logo; the photo reads less.", "recommended": true},
  {"label": "Dark", "description": "The photo stands out; the logo needs a light variant."}
]}
```
````

The panel shows it as cards (A, B, C…, the recommended one marked) in place of the block; a click
continues the task with the option's label as the next request (`POST /api/tasks/:id/continue`),
or answers the run's question when it waits at one, or else continues the run's thread. The card
picked stays marked. A block that is not valid JSON of that shape shows as code.

## MCP

`olimp mcp` (`pnpm mcp` in a clone) starts an MCP server on stdio with the tools `olimp_add_repo`, `olimp_create_repo`,
`olimp_list_folders`, `olimp_create_folder`, `olimp_list_github_owners`, `olimp_list_repos`, `olimp_get_repo`, `olimp_remove_repo`, `olimp_whoami`, `olimp_list_users`, `olimp_create_user`,
`olimp_delete_user`, `olimp_list_tokens`, `olimp_create_token`, `olimp_revoke_token`,
`olimp_create_task`, `olimp_list_tasks`, `olimp_get_task`, `olimp_get_task_trace`,
`olimp_list_subtasks`, `olimp_list_models`, `olimp_upload_file`, `olimp_get_task_attachment`, `olimp_get_variants`, `olimp_pick_variant`, `olimp_list_branches`, `olimp_create_branch`, `olimp_set_base_branch`, `olimp_get_prompt_templates`, `olimp_set_prompt_templates`,
`olimp_get_task_changes`, `olimp_list_task_commits`, `olimp_get_task_commit`, `olimp_list_task_files`, `olimp_get_task_file`, `olimp_list_task_folder`, `olimp_get_task_folder_file`, `olimp_get_task_thread`, `olimp_cancel_task`, `olimp_retry_task`, `olimp_continue_task`,
`olimp_archive_task`, `olimp_unarchive_task`, `olimp_pin_task`, `olimp_unpin_task`, `olimp_list_pins`, `olimp_mark_task_read`, `olimp_mark_task_unread`, `olimp_mark_run_read`, `olimp_mark_run_unread`, `olimp_list_reads`, `olimp_get_costs`,
`olimp_watch_events` (listens to `GET /api/events` for up to 60 seconds), `olimp_add_skill_source`,
`olimp_list_skill_sources`, `olimp_refresh_skill_sources`, `olimp_remove_skill_source`, `olimp_list_skills`, `olimp_read_skill`,
`olimp_list_automations`, `olimp_get_automation`, `olimp_create_automation`,
`olimp_update_automation`, `olimp_delete_automation`, `olimp_run_automation`,
`olimp_list_workflows`, `olimp_create_workflow`, `olimp_get_workflow`, `olimp_update_workflow`,
`olimp_delete_workflow`, `olimp_run_workflow`, `olimp_list_workflow_runs`, `olimp_get_workflow_run`,
`olimp_get_workflow_run_trace`, `olimp_get_workflow_run_changes`, `olimp_get_workflow_run_image`, `olimp_list_workflow_run_folder`, `olimp_get_workflow_run_folder_file`, `olimp_cancel_workflow_run`, `olimp_retry_workflow_run`,
`olimp_continue_workflow_run`, `olimp_get_workflow_run_thread`,
`olimp_answer_workflow_run`, `olimp_build_workflow`,
`olimp_list_notes`, `olimp_add_note`, `olimp_delete_note`, `olimp_get_memory_map`,
`olimp_get_memory_page`, `olimp_search_memory`, `olimp_create_memory_page`, `olimp_update_memory_page`,
`olimp_add_memory_section`, `olimp_update_memory_section`, `olimp_list_unwoven_notes`,
`olimp_list_now`, `olimp_dismiss_now_item`, `olimp_snooze_now_item`, `olimp_restore_now_item`,
`olimp_list_spaces`, `olimp_create_space`, `olimp_get_space`, `olimp_update_space`,
`olimp_delete_space`, `olimp_get_space_chat`, `olimp_send_space_message`, `olimp_stop_space`,
`olimp_check_space`, `olimp_approve_space_card`, `olimp_reject_space_card`,
`olimp_dismiss_space_card`, `olimp_answer_space_question`, `olimp_list_goals`,
`olimp_create_goal`, `olimp_get_goal`, `olimp_update_goal`, `olimp_delete_goal`,
`olimp_get_goal_chat`, `olimp_send_goal_message`, `olimp_get_goal_memory`,
`olimp_set_goal_memory`, `olimp_delete_goal_memory`, `olimp_get_space_memory`,
`olimp_set_space_memory`, `olimp_delete_space_memory`, `olimp_file_goal_task`,
`olimp_unfile_goal_task`, `olimp_link_goal_automation`, `olimp_unlink_goal_automation`,
`olimp_list_integrations`, `olimp_add_integration`, `olimp_update_integration`,
`olimp_delete_integration`, `olimp_enable_issues`, `olimp_disable_issues`, `olimp_set_commands`
and `olimp_clear_commands`. It calls the running
API (`OLIMP_URL`, default
`http://127.0.0.1:4850`), with `Authorization: Bearer $OLIMP_TOKEN` when `OLIMP_TOKEN` is set, so
with accounts it acts as that account. With `OLIMP_STEP_TOKEN` it is an agent step's `olimp-memory`
server: only the memory and note tools, signed with that step's token. With
`OLIMP_MANAGER_TOKEN_FILE` it is a manager's own server (see [Managers](#managers)): only the
manager's tools, signed with the token its turn wrote to that file. For Claude Code:

```sh
claude mcp add olimp -e OLIMP_TOKEN=olimp_… -- npx -y olimp-run mcp        # from npm
claude mcp add olimp -e OLIMP_TOKEN=olimp_… -- pnpm --dir /path/to/olimp mcp  # from a clone
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `OLIMP_HOME` | `~/.olimp` | SQLite database, clones of skills repositories and of task repositories registered before folders, worktrees, accounts' agent logins (`users/<id>/home`) |
| `OLIMP_PROJECTS` | `$OLIMP_HOME/projects` | where cloned and new repositories get their folders (`~/` allowed) |
| `OLIMP_BROWSE_ROOT` | your home folder | where the panel's folder picker starts; nothing above it can be listed or registered (`~/` allowed) |
| `OLIMP_MEMORY_MAX` | none | memory cap of the systemd service (`MemoryMax`), read by `olimp service install`: a size (`12G`) or a share of RAM (`75%`); unset or `infinity` for none. The unit never sets `MemoryHigh`, so the kernel does not throttle OLIMP before the cap |
| `OLIMP_MEMORY_SWAP_MAX` | `0` | with `OLIMP_MEMORY_MAX`, the swap the service may use (`MemorySwapMax`), read by `olimp service install`: `0` so the OOM killer acts at the cap instead of the service swapping, a size (`2G`) or `infinity` |
| `OLIMP_PORT` | `4850` | port of the API and the panel (bound to 127.0.0.1); `pnpm dev:web` proxies to it, 4851 when unset |
| `OLIMP_URL` | `http://127.0.0.1:$OLIMP_PORT` | API the MCP server and `pnpm dev:web` talk to |
| `OLIMP_PUBLIC_HOST` | none | host name of a TLS proxy in front of the API, accepted only while accounts exist; see [Remote access](#accounts-and-tokens) |
| `OLIMP_TOKEN` | none | token the MCP server and `pnpm agent-login` send; never passed to agents |
| `OLIMP_CLAUDE`, `OLIMP_CODEX`, `OLIMP_GH` | `claude`, `codex`, `gh` | binaries |
| `OLIMP_JUNIE`, `OLIMP_OPENCODE`, `OLIMP_CURSOR`, `OLIMP_PI`, `OLIMP_COPILOT` | `junie`, `opencode`, `cursor-agent`, `pi`, `copilot` | binaries of the optional agents (run without a sandbox) |
| `OLIMP_TASK_TIMEOUT_MIN` | `30` | agent time limit per task and per agent step of a workflow |
| `OLIMP_MAX_PARALLEL` | `1` | tasks and workflow runs that work at once; a folder without git takes one at a time |
| `OLIMP_IDLE_TIMEOUT_MIN` | `30` | an agent with no output this long is stopped (`agent idle for N min`), e.g. one waiting on a hung command; Claude's Bash tool reports a command only when it ends, so raise it when a build or a test suite runs longer |
| `OLIMP_MIN_FREE_MB` | `2048` | beside running jobs another starts only with this much memory free: the system's available memory, or less when OLIMP's cgroup has a limit (files in a tmpfs `/tmp` count there); the job waits in the queue and OLIMP logs one warning; `0` turns the check off |
| `OLIMP_AGENT_ENV` | none | comma-separated names of more variables passed to every agent (never `OLIMP_*`); see [Agent environment and commands](#agent-environment-and-commands) |
| `OLIMP_LOCALE` | `en` | language of API messages the MCP server asks for (`en` or `pl`) |
| `OLIMP_SKILLS_SEARCH_URL` | `https://skills.sh` | Directory whose `/api/search` the skill search queries |
| `OLIMP_SMTP_URL`, `OLIMP_MAIL_FROM` | none | SMTP server (`smtps://user:password@host:465`) and sender of invitations, password resets and sign-in codes |

The time and idle limits, the parallel jobs, the free memory minimum, `OLIMP_PROJECTS` and
`OLIMP_BROWSE_ROOT` are defaults: the
panel's general settings (or `PUT /api/settings`, MCP `olimp_update_settings`) save another value
in the database, which applies at once and wins until it is reset there.
