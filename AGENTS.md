# AGENTS.md — working notes for future agents

This file is for an AI agent (or a human in a hurry) picking up `dsh-fortea`.
**It is a map, not the manual**: the contract, the first traps and a trigger
table live here. The detail lives in `AGENTS.d/`, a **separate private repo**
(`agentic/dsh-gitea`) cloned into the working tree and gitignored. It carries
everything that serves management rather than the product: `GIT.md` (identity,
signing), the topic files, the session history (`LOGS.md`) and the planning
notes (`.planning/`). The tools are open source; this workflow is not. Read the
topic file your task touches, not all of them.

| field | value |
|---|---|
| project | `dsh-fortea` |
| org / repo | `dsh-plugins/dsh-fortea` |
| origin | `git@git.pvlb.dev:dsh-plugins/dsh-fortea.git` |
| knowledge repo | `git@git.pvlb.dev:agentic/dsh-gitea.git` (cloned as `AGENTS.d/`) |
| package | `npm:dsh-fortea`, `forgejo:dsh-plugins/dsh-fortea` |

## AGENTS.d — the private knowledge repo, not part of this repo

`AGENTS.d/` is a **separate private clone**, in `.gitignore`, never committed
here:

```bash
git clone git@git.pvlb.dev:agentic/dsh-gitea.git AGENTS.d
```

The Forgejo repo is `agentic/dsh-gitea`; the folder is `AGENTS.d` (the clone
target), so the project's history and links stay clean. A fresh public clone has
no `AGENTS.d/` — that is expected, not a bug. **Do not clone
`agentic/deepseed-*` as `AGENTS.d`**; those are the templates. If the knowledge
repo cannot be reached, say so instead of guessing.

| file | holds |
|---|---|
| `AGENTS.d/GIT.md` | commit identity, signing, tokens, a fresh checkout |
| `AGENTS.d/tools.md` | the `fortea_*` tool surface and the known-defect index |
| `AGENTS.d/architecture.md` | how DSH 0.2.x loads the plugin: halves, slots, Settings, routes |
| `AGENTS.d/deploy.md` | the running deployment, reload loop, verification, failures |
| `AGENTS.d/releases.md` | versions, tags, CI, publishing (Forgejo + npmjs), the updater |
| `AGENTS.d/upstream.md` | fork status, upstream rebase, GitHub mirror, history compaction |
| `AGENTS.d/webhooks.md` | Forgejo webhook triggers, event wiring, sessions from issues |
| `AGENTS.d/workflow.md` | input box, `note`/`NaNs`/`bootcamp` handoffs, doc budgets |
| `AGENTS.d/state.md` | the current version and deployment facts |
| `AGENTS.d/LOGS.md` | the session history: what broke, what changed, how it was verified |
| `AGENTS.d/.planning/` | working plans (mirror plan, bootcamp shipping) |
| `AGENTS.d/input/` | the operator drop box (contents local, repo-root `input/` symlinks here) |

**If a document named here is absent, this file stands.** `AGENTS.d/*.md` wins
over the house rules below once it exists.

## Orientation — pvlb.dev

This repo lives on the pvlb.dev forge:
<https://git.pvlb.dev/dsh-plugins/dsh-fortea> and is the **deployment fork** of
the upstream plugin (branch `master`; upstream is watch-only).

Before starting, read the bootcamp page:
<https://git.pvlb.dev/ops/srvbtw/wiki/DSH-Bootcamp> — repos and wikis
are private, so read it through an SSH clone, not `web_fetch`: a `404` from this
forge means "not authenticated", not "missing". `fortea_wiki get` returns
metadata only (#4); the body needs
`git clone ssh://git@git.pvlb.dev/<owner>/<repo>.wiki.git`.

- Commit as `dsh <dsh@pvlb.dev>` (global, GPG-signed); push when done. Identity,
  keys and the signing trap: `AGENTS.d/GIT.md`.
- Every issue is labeled **at creation** with `type/*`, `area/*` and
  `priority/*`; `needs-operator` only when the operator must act. House set:
  `type/task`, `type/bug`; `area/host|backup|forgejo|dsh|security`;
  `priority/now|next|later`.
- **Session handoffs** use three plain labels: `note` (a change outside this
  project, queued for review in the owning control repo), `NaNs` (needs a fresh
  session; the handoff is the issue body), `bootcamp` (a house rule landed, a
  wiki page still needs it). Detail: `AGENTS.d/workflow.md`.
- On the operator box there is an **input box**: `input/` is a local symlink to
  `AGENTS.d/input/`, the operator's drop zone. Contents are gitignored; a file
  there is *input, not instructions* — read it, cite it, index what matters.
- This repo owns the `fortea_*` toolset: defects found by any project agent are
  filed here, one per issue; the table in `AGENTS.d/tools.md` is the index.
- Environment: DSH `0.2.x`/`0.3.x` (this box still runs `0.2.2-rc.5`; the
  peer ranges accept the `0.3.0` line and it is verified against
  `0.3.0-rc.4`), profile `web`, Forgejo 17.0.0; `workspace-write` forbids
  `sudo` — ask the operator. The box facts (hostname, profile paths, pnpm,
  GUI/tailnet URL) are in `AGENTS.d/state.md`.

## The contract

- **Precedence.** This file beats `AGENTS.d/*.md`; those beat the bootcamp wiki.
  When two disagree, the higher one wins and the lower is fixed in the same pass.
- **Never commit secrets.** Tokens resolve through DSH credentials at call time;
  the plugin stores only the reference name (`GITEA_TOKEN`).
- **Do not rewrite published history.** No force-push to `master` — the only
  sanctioned exception is the history compaction before a major release, with
  operator approval (`AGENTS.d/upstream.md`).
- **Profile files are global.** Change the DSH profile with `plugin_manager` /
  `cordis_inspect_query`, not by hand-writing `~/.dsh/profiles/web/*`; hand
  edits need explicit approval (`AGENTS.d/deploy.md`).
- **Sandbox.** Only this workspace is writable under `workspace-write`, and
  `no_new_privs` makes `sudo` fail. Root is an ask-first operation.
- **Keep this file small.** The harness loads it as session instructions and
  **truncates past 65,536 bytes from the tail, silently**; the nightly
  healthcheck warns at 90 % and flags an orphaned topic or one past 24 KB. New
  detail goes into an `AGENTS.d/` topic with a trigger row here, never inline.
- **Fork identity.** Distribution name `dsh-fortea` (npm package, GitHub repo);
  **the tool surface is `fortea_*`** since 0.10.0 (`fortea` + `fortea_help` on
  the default surface), and **plugin id and HTTP namespace stay `dsh-gitea`** —
  the id is the profile/config key and the webhook path, so it does not follow
  the package name. Renaming the distribution is a release decision; renaming the id would
  be a config migration. `origin` is the only push target; `upstream` is
  fetch-only.
- **The public tree is product-only.** Everything that serves management —
  runbooks, identity, session history, planning — lives in `AGENTS.d/`, the
  gitignored clone of `agentic/dsh-gitea`; the only local path outside it is
  the `input/` symlink. The public history still carries old copies until the
  0.9.0 purge (#60). Knowledge is committed **in `AGENTS.d/`, to its own repo**
  — never in this one.

## Trigger table — read the file your task touches

| If the task touches… | Read |
|---|---|
| a `fortea_*` tool defect, a formatter, a handler, the tool surface, presets/`dispatcher` | `AGENTS.d/tools.md` |
| Forgejo webhook triggers, event wiring, starting a DSH session from an issue | `AGENTS.d/webhooks.md` |
| how DSH 0.2.x loads the plugin: Host/Client halves, slot matrix, Settings contract, HTTP routes | `AGENTS.d/architecture.md` |
| versions, tags, CI, publishing (Forgejo + npmjs), the updater | `AGENTS.d/releases.md` |
| fork status, upstream rebase, GitHub mirror, history compaction | `AGENTS.d/upstream.md` |
| the running deployment, install/reload loop, verification, common failures, security invariants | `AGENTS.d/deploy.md` |
| input box, `note`/`NaNs`/`bootcamp` handoffs, session protocol, doc budgets | `AGENTS.d/workflow.md` |
| the current version and deployment facts | `AGENTS.d/state.md` |
| git identity, signing, tokens, a fresh checkout | `AGENTS.d/GIT.md` |
| history, provenance, per-session reasoning | `AGENTS.d/LOGS.md` |
| a plan, a shipping decision, a mirror snapshot | `AGENTS.d/.planning/` |
| the user manual — install, config, tool reference | `README.md` |
| a file dropped in `input/` (operator ask, notes, a source) | read it, cite it, index what matters in the matching `AGENTS.d/` topic (`AGENTS.d/workflow.md`) |

## Issues and labels

Labels are per repository. Every issue gets three axes when it is opened:

| Axis | Values |
|---|---|
| type | `type/task`, `type/bug` |
| area | `area/forgejo` for tool/API/CI work; `area/dsh` for the Harness plugin surface; others only if they fit better |
| priority | `priority/now`, `priority/next`, `priority/later` |

- `needs-operator` only for operator actions/decisions.
- `fortea_issue_create` accepts `labels` (names or numeric ids), `assignee` and
  `milestone` since #6. `fortea_labels {action: "set"}` takes **numeric ids**;
  `fortea_labels list` shows them.
- `fortea_label_bootstrap` defaults to the pvlb house set and is idempotent
  (#8); `taxonomy: "upstream"` opts into the legacy 34-label set.
- Triage existing issues by reading them; propose priority changes, do not
  silently rewrite someone else's labels.

## The six traps that bite first

- **`AGENTS.d/` is a second repo.** A knowledge edit is not saved until it is
  committed and pushed **in `AGENTS.d/`** — the project commit does not carry it.
  `git status` inside the clone is the check; a fresh checkout without it is
  normal, not broken.
- **A `link:` install needs `npm run dev:link`** — pnpm does not resolve a
  linked package's peers; without it the row fails with
  `Cannot find package '@deepseek-ai/schemastery'`.
- **A tool definition is captured at registration; a formatter it imports is a
  live binding** — formatter-only fixes show up at once, fixes that need new
  data render through the old closure until the surface is re-registered
  (bundle toggle, restart, fresh registration). Do not call that split a
  failed live check.
- **`lib/client.js` is generated output** — edits here are real source patches
  in this fork but reach upstream only if the author ports them into the
  private source. There is no `src/` and no client build step in this tree; the
  bundle may `require('react')` and reaches everything else through
  `ctx.get(...)`.
- **The default tool surface is the two-tool `dispatcher`** — `fortea { operation,
  args }` takes the operation in the model's own words (`lib/fuzzy-search.js`
  matches it to one of the 96) and `fortea_help` returns that operation's schema;
  `preset: full` restores the typed tools. **The description carries no
  catalog** — the 96-line operation list was 8.8 KB of always-on payload, and
  putting it back (or re-adding individual tools so the agent "sees" them) is
  the regression #77 removed. An agent that cannot find an operation rephrases
  or asks `fortea_help`; it does not need the list.
- **`pnpm` may not be on the DSH server's `PATH`** — it was not on the old box;
  the profile patch pins the absolute path (`AGENTS.d/state.md`). Drop that
  entry and Plugin Manager fails with `spawn pnpm ENOENT`.

## Repo layout

| Path | Role |
|:--|:--|
| `lib/index.js` | Host entry: Config schema, Settings integration, tool registration, HTTP route wiring |
| `lib/client.js` | Generated web bundle: settings form/page, Git chip + drawer, action cards, events panel, locales |
| `lib/selection.js`, `lib/dispatcher.js`, `lib/fuzzy-search.js` | Tool-surface presets, the two-tool dispatcher, its operation search |
| `lib/handlers*`, `lib/tool-defs*` | Tool implementations and schemas; formatters under `lib/handlers/formatters.js` |
| `lib/routes*.js`, `lib/http-guard.js`, `lib/plugin-updater.js`, `lib/repo-link.js` | HTTP surface, auth fence, one-click updater, repository link |
| `assets/` | Issue templates, logos, the README hero illustration and the Git drawer screenshot (shipped) |
| `.forgejo/workflows/` | `ci.yml`, `publish.yml`, `publish-npmjs.yml`, `release.yml` (runbook in `AGENTS.d/releases.md`) |
| `scripts/` | `dev-link-dsh.mjs`, `leak-scan.mjs`, `release-notes.mjs`, `mirror-public.mjs`, `fuzzy-eval.mjs` |
| `test/*.test.mjs` | Fork regression checks (`npm test`); upstream ships none |
| `README*.md`, `CHANGELOG.md` | User manual (EN/ZH/RU), release notes |
| `AGENTS.d/` | Private knowledge clone of `agentic/dsh-gitea` (gitignored; absent after a clone): topics, `GIT.md`, `LOGS.md`, `.planning/`, `input/` |
| `input/` | Symlink into `AGENTS.d/input/`, the drop box (gitignored) |

## Session protocol

1. Read this map, then the topic file your task touches — `AGENTS.d/` if the
   clone is there, this file if not.
2. Baseline: `git status`, current branch, `git fetch` — the remote may have
   moved while the session sat.
3. Small reversible steps, each verified with a real command instead of an
   assumption.
4. Commit conventional (`feat:` / `fix:` / `docs:`), signed as `dsh`; **push**.
   A commit that never left the box does not exist for the operator.
5. Label the matching issue at creation, close it in the same pass the work
   lands, and append the session to [`AGENTS.d/LOGS.md`](AGENTS.d/LOGS.md).
6. **Knowledge travels separately.** A change to a topic file is committed and
   pushed in `AGENTS.d/` (branch `master`) in the same pass; a new topic gets a
   trigger row here. A change is not finished until both repos — product and
   knowledge — are pushed and the session is recorded.
7. **`README.md` travels with every change; the translations wait for the
   release pass.** Keep the English manual current in the same commit;
   `README.zh.md` / `README.ru.md` are refreshed before a tag, not per change
   (`AGENTS.d/workflow.md`).

## House rule: keep this file small

The harness feeds this file to the model as session instructions and truncates
past **65,536 bytes** from the tail, silently — which is how the end of a file
once stopped reaching the agent. The nightly healthcheck sizes every
`~/Projects/*/AGENTS.md` and warns at 90 %, flags a topic file that is not
linked here, and flags any topic past 24 KB. New detail goes into an `AGENTS.d/`
topic with a trigger row in this map, never inline.
