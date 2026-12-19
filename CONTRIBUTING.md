# Contributing to OLIMP

What OLIMP is and how to use it: [README.md](README.md). How it is built and what comes next:
[docs/](docs/). Rules for AI agents, which apply to people too: [AGENTS.md](AGENTS.md).

## Setup

```sh
mise install          # Node and pnpm from mise.toml
pnpm install          # pnpm only, no npm or yarn
```

You also need `git`, `gh` logged in (`gh auth login`) and `claude` logged in with your own account.

## Run

```sh
pnpm build            # web panel into web/dist (served by pnpm start)
pnpm start            # panel and REST API on http://127.0.0.1:4850, data in ~/.olimp
pnpm mcp              # MCP server on stdio, talks to the running API
pnpm dev:web          # panel with hot reload on http://127.0.0.1:5175, API proxied to 4851
```

`pnpm start` and `pnpm mcp` read `.env` when it exists (copy [`.env.example`](.env.example)).

### The web panel

The panel lives in `web/` (Vite, React 19, Tailwind 4) and is a client of the API like any other:

- Data types come from `src/` with `import type` (`web/src/lib/types.ts`), never copied.
- UI components are in `web/src/components/ui/`, shadcn style, copied from the ui-kit without Next:
  `react-router` instead of `next/link`, `use-intl` instead of `next-intl`. Form controls always
  come from there, never native `<select>` or look-alike buttons.
- Every text is a key under `web` in `messages/{en,pl}.json`, read with
  `useTranslations("web")`; `test/i18n.test.ts` checks that every key the panel uses exists.
- Colours are the tokens in `web/src/styles.css` (Graphite, Ochre, Paper from `docs/brand/`), in a
  light and a dark theme; check a change on a phone width too.
- The panel has no component tests: `pnpm typecheck` checks it with `-p web`, and `pnpm build` must
  pass.

## Verify

Before you open a pull request:

```sh
pnpm typecheck        # the API and the panel
pnpm lint
pnpm run test
pnpm build            # when the panel changed
```

CI (`.github/workflows/ci.yml`) runs the same four on every pull request and push to `main`.
Every test sets up its own state, so one test also runs alone:
`node --test --test-name-pattern="<name>" test/<file>.test.ts`.

A change to the schema is a new entry in `MIGRATIONS` (`src/db/migrations.ts`), applied in one
transaction with its row in `schema_migrations`; an applied migration is never rewritten.

## Release

OLIMP is published to npm as `olimp-run` (npm refuses `olimp`). The repository's `package.json`
stays `"private": true`; the package is built apart from it:

```sh
pnpm run package      # .package/olimp-run (src/ compiled to JS, the panel built) and its .tgz
```

Try the tarball as a user would, with a HOME, data and port of its own so no running OLIMP is
touched:

```sh
cd some-repo && HOME=/tmp/try OLIMP_HOME=/tmp/try/olimp OLIMP_PORT=4880 \
  npx --yes --package /path/to/olimp/.package/olimp-run-<version>.tgz olimp-run
```

A release is a tag on `main` matching `version` in `package.json`, which the panel's version window
compares with npm's latest. `pnpm release` bumps the version, commits it and pushes the commit with
its tag (it refuses uncommitted changes). The tag runs `.github/workflows/publish.yml`: the tests,
the package and `npm stage publish` through npm's trusted publisher, without a token. The version
reaches npm once the maintainer approves it with 2FA, under Staged packages on npmjs.com or here:

```sh
pnpm release                  # 0.1.0 → 0.1.1: fixes
pnpm release minor            # 0.1.1 → 0.2.0: features or breaking changes, while 0.x
npm stage list olimp-run      # about 5 minutes later; E401 means `npm login` first
npm stage approve <stage id>  # or reject
```

A staged version is the package built from its tag: commits pushed later need a new version, and a
published version can never be replaced.

## How work is done

- Code, identifiers, comments and docs are in English.
- Branches, pull request titles and the squash commit on `main` follow the Git section of
  [AGENTS.md](AGENTS.md): a branch `typ/krotki-opis` and a title `typ(zakres): opis`.
- New logic comes with a test. A new dependency is a question for the maintainer first.
