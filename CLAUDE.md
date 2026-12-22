# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

`AGENTS.md` holds the rules. This file adds the facts about this checkout, the daily commands and the
architecture summary. Before you change a directory, read its own `AGENTS.md` (table in "Task-specific
instructions").

## This repository is a fork

GoAhead is an internal fork of OpenBot (`nightly-labs/openbot`). Much of the documentation comes from
upstream, so these points differ:

- The main branch is `master`. There is no `origin/main`, so `bun run test:changed` stops with an
  error. Use `bun x vitest run --changed origin/master --maxWorkers=1`.
- There is no `.github/workflows`, so no CI runs. Where a document says "leave it to CI", the check
  does not run at all: say in your report which checks did not run. The local limits in `AGENTS.md`
  still apply.
- Releases are built on a Mac. Follow [docs/goahead-internal-release.md](docs/goahead-internal-release.md),
  not the GitHub Actions steps in other documents.
- Product name, bundle id, link scheme and server addresses come from
  `packages/contracts/src/product-identity.ts`. Internal names stay `openbot` (`@openbot/*`,
  `openbot.db`, `OPENBOT_*`, `window.openbot`, wire protocol names). Do not rename them.
- Migration numbers differ from upstream (GoAhead 36 is upstream 33). Give a ported migration the next
  GoAhead version. "GoAhead additions" in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) lists what is
  only here and what was not ported.

## Commands

Bun 1.4.2 and Node.js 24. [README.md](README.md#commands) has the full list.

```bash
bun install --frozen-lockfile
bun run dev:bootstrap              # new worktree: copy local files, install, migrate, seed
bun run dev                        # account API, Signal and Electron with HMR
bun run dev:api                    # account API and web client (/app) only
bun run dev:status                 # ports and pids of the running stacks
bun run dev:stop                   # stop the stack of this worktree
bun run dev:automation snapshot    # read the running app; also screenshot, click, type
bun run storybook
bun run build                      # electron-vite build
```

Tests and checks, one at a time:

```bash
bun run test:desktop -- src/main/trusted-ipc.test.ts   # one Vitest file
bun run test:desktop -- <path> -t "<test name>"        # one test
bun run test:related -- <source file>                  # tests that import a file
bun run test:api -- <path>                             # apps/auth-api has its own Vitest config
bun scripts/<name>-e2e.ts                              # one E2E script; many have a test:* alias
bun run typecheck:node                                 # src/main, src/backend, src/preload, scripts
bun run typecheck:renderer                             # src/renderer, packages/ui
bun x biome check --write --max-diagnostics=none <paths>
bun run check:ui                                       # design system rules
bun run i18n:check                                     # after a catalog change
```

Some `test:*` and `smoke:*` scripts use a real provider subscription. README marks them
**Online/manual**; ask before you run one.

## Architecture

The desktop app is at the repository root, not in `apps/`.

```text
renderer (SolidJS) <-> preload (window.openbot) <-> main (Electron) -> backend (agents, SQLite)
                                                      |
                              Team API over WebRTC <--+--> desktop, web and mobile clients
```

**An agent turn.** `src/backend/agent-service.ts` coordinates agents; its parts are in
`src/backend/agent/`. `provider-drivers.ts` selects a client: `app-server-client.ts` (Codex),
`claude-client.ts`, `pi-client.ts`, `muse-client.ts`, or `acp-client.ts` with an `acp-flavor*.ts` for
the ACP providers. The client translates provider payloads into common events. `AgentService` writes
the SQLite projections first; then main sends the change to the renderer. Provider code never writes
UI state.

**Main process.** `src/main/start.ts` loads `index.ts`, which owns the lifecycle and dispatch.
`application-services.ts` constructs the services in dependency order. Handlers are in
`src/main/ipc/`, one file for each domain.

**A new IPC channel** changes four places together: `packages/contracts/src/ipc-endpoints.ts`,
`src/main/ipc/`, `src/preload/index.ts` and `src/renderer/src/preview/mock-openbot.ts`.

**Local and joined servers.** The same UI works on this computer and on a remote host. An IPC handler
has a local branch and a `remote` branch. The remote branch calls the host's Team API, whose routes are
in `src/main/team-api/route-*.ts` and whose frozen codecs and capabilities are in
`packages/contracts/src/team-protocol/`. Data that must not leave the computer goes through the
local-only filters (`ipc-local-only.ts`, `sharedAgentEvent`).

**Renderer state.** Each domain has a folder in `src/renderer/src/features/<domain>/` with a
`<domain>-context.tsx` and a `<domain>-port.ts`. Only ports and narrow API objects read
`window.openbot`. `app-providers.tsx` sets the nesting: state of one server goes inside the keyed
scope, which a server switch rebuilds; all other state goes above it. Shared visual components are in
`packages/ui`.

**Database.** `src/backend/openbot-database.ts`, with queries in `database/` and one file for each
migration in `migrations/`. A new database runs the same migrations as an old one.

**Servers.** `apps/auth-api` (Cloudflare Worker, D1) has accounts, memberships, billing, the public site
and the web client at `/app`. `remote/api` is Signal: it relays connection setup and messaging webhooks,
not chats.

Read next: [workspace map and state ownership](docs/architecture/structure.md),
[change rules](docs/architecture/change-rules.md), [Team API](docs/architecture/team-api.md) and
[providers](docs/architecture/providers.md).
