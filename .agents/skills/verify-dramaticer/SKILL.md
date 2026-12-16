---
name: verify-dramaticer
description: "Drive a real, isolated Dramaticer instance (React 19 Paper & Ink Web UI, HTTP+SSE local server, SQLite store, and dramaticer CLI) to prove user-facing behavior and capture durable evidence. Use whenever verifying Dramaticer UI flows, API contracts, floor immutability (I4), memory/ledger/direction/lore persistence, or CLI diagnostics before claiming a change works."
---

# Verify Dramaticer

Drive the real Dramaticer application end to end in a disposable, isolated instance — never touching the user's live `data/dramaticer.db`, `.env`, or default port `8787`.

## Surfaces & Isolation

- **Primary surface:** Web UI (`@dramaticer/web` React 19 SPA served by `@dramaticer/server` on `http://127.0.0.1:<ephemeral-port>`), verified on both desktop (`1440×900`) and mobile (`390×844`).
- **Secondary surfaces:**
  - HTTP + SSE API (`/api/*`) exposed by `@dramaticer/server`.
  - Read-only & operational CLI (`node packages/st-compat/dist/cli.js <explain|stats|ledger|open|director|actions|work|chat|probe>`).
  - Packaged distributions (Windows Tauri Desktop, Windows Portable, Android APK) have dedicated release smoke scripts (`scripts/smoke-package.mjs` and `scripts/smoke-android.mjs`).
- **Concurrency & isolation:** Multiple verification runs can execute safely side by side. Every run requires an explicit `--run <runId>` (or `DRAMATICER_VERIFY_RUN=<runId>`):
  - Ephemeral server, fake LLM/ComfyUI HTTP provider, and Playwright control RPC each bind random free loopback ports (`127.0.0.1:0`).
  - Mutable scratch state (`dramaticer.db`, `channels.yaml`, `images.yaml`, `.env`, `images/`, `state.json`, `daemon.log`) lives strictly in `.tmp-verify-dramaticer/runs/<runId>/` (git-ignored via `/.tmp-*`).
  - **Refuse to drive a shared or user-owned instance.** Never point verification commands at `http://127.0.0.1:8787` or `data/dramaticer.db`.

## Launch

Build the workspace once (or pass `--build` to `serve`/`launch` when sources changed), then start a fresh isolated instance from an empty data directory.

**In agent harnesses that reap child processes when a command exits** (such as Antigravity `run_command` with `IsDaemon: true`, Claude Code background bash, or tmux), start the foreground daemon as a managed background task, then wait for usable readiness:

```bash
# 1. Start foreground daemon (run as a background/daemon task, e.g. IsDaemon: true)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs serve --run verify-demo

# 2. In the next command, wait until usable readiness is confirmed
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs wait-ready --run verify-demo
```

**In interactive terminals or single-shell scripts** (where child processes survive across commands in the same session), use detached `launch`:

```bash
pnpm build
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs launch --run verify-demo
```

Useful launch flags:
- `--run <id>`: unique run identifier (auto-generated if omitted; pass an explicit id so subsequent commands stay literal).
- `--password <pw>` / `--no-auth`: password gate for `/login` and `/api/*` (defaults to `verify-dramaticer-pass`; `--no-auth` tests passwordless loopback mode).
- `--viewport <desktop|mobile|WxH>`: initial Playwright viewport (`desktop` = `1440×900`, `mobile` = `390×844`).
- `--stream-delay-ms <ms>`: chunk pacing on the local fake SSE channel (default `40` ms so streaming UI states are observable).
- `--build`: runs `pnpm build` before launching.
- `--no-fake-channel --channels <yaml> [--env <file>]`: opt-in real provider mode (never reads repo `.env` unless explicitly passed; remember I14 before spending user LLM quota).

**What "ready" means:** `launch` does not return until:
1. `@dramaticer/server` opens a brand-new SQLite database in `.tmp-verify-dramaticer/runs/<runId>/dramaticer.db` and completes all schema migrations (`schemaVersion > 0`).
2. `GET /api/health` returns HTTP `200` with `{"status":"ok","version":...,"schemaVersion":...}`.
3. `GET /` serves the compiled SPA HTML containing `<div id="root">`.
4. The auth boundary behaves as configured (`401` on unauthenticated `GET /api/stories` and `204` + session cookie on `POST /api/login` when auth is enabled, or `200` with `--no-auth`).
5. The persistent headless Chromium page (`@playwright/test`) is open and responding on the run's loopback control socket.

**Seeding baseline data:** Dramaticer launches cleanly from an empty database with zero SQLite hacks. Seed user-facing data through real app actions (e.g., clicking `next-shelf-demo-btn` (`一键体验示例故事`) on the shelf to create the 0-LLM 6-floor demo story 《雾钟戏院 · 失窃的铜钥匙》, using the R4 Floor-0 onboarding preview card `next-onboarding-start-btn` or `next-shelf-new-title` + `next-shelf-new-submit`, or calling the real HTTP endpoints documented in [`features/README.md`](./features/README.md)).

**Short-lived CLI runs:** Build once with `pnpm build`, then execute CLI commands against the run's disposable database through `control-dramaticer.mjs cli --run <runId> -- <subcommand> ...`.

**Teardown:** Always run `cleanup --run <runId>` when finished — including after failed runs (see [Cleanup](#cleanup)).

## Doctor

Run this single read-only check before driving a feature or whenever anything looks off:

```bash
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run verify-demo
```

`doctor` exits `0` only when every check passes:
- `daemon_pid`: recorded run PID is alive.
- `control_rpc`: run-owned control RPC answers `/ping` with matching `runId`.
- `api_health`: `GET /api/health` returns `200`, `status: "ok"`, and `schemaVersion > 0`.
- `spa_bundle`: `GET /` serves the compiled frontend (`id="root"`).
- `auth_gate`: unauthenticated `GET /api/stories` returns `401` (when password-enabled) and authenticated login reaches `200`.
- `isolated_db`: DB resides inside `.tmp-verify-dramaticer/runs/<runId>/` (never `data/dramaticer.db`) and passes SQLite `PRAGMA quick_check = ok`.
- `fake_channel`: local production-boundary HTTP channel answers `GET /__control/background` with `200` (when enabled).
- `build_revision`: `git rev-parse --short HEAD` matches the revision recorded at launch.

## Drive

Read [`features/README.md`](./features/README.md) first, then follow the matching feature recipe. All browser commands reuse the same live Chromium session (cookies, route, open dialogs, and continuous console/pageerror collectors persist across steps).

Prefer stable handles in this priority order:
1. Centralized NextShell `data-testid` handles from `packages/web/src/lib/testids.ts` (`NEXT_TESTIDS`; `packages/web/src/shell/testids.ts` is a 5-line re-export): `--testid "next-shelf-view"`, `--testid "next-play-view"`, `--testid "next-workbench-toggle"`, `--testid "next-workbench-tab-inspector"`. Workbench tab and panel handles are prefix-assembled: `next-workbench-tab-<tab>` from `NEXT_TESTIDS.workbenchTabPrefix` and `next-workbench-panel-<tab>` from `NEXT_TESTIDS.workbenchPanelPrefix`.
2. ARIA roles, accessible names, and labels: `--role button --name "登录"`, `--label "访问密码"`, `--role tab --name "记忆与状态"`. Use `re:<pattern>` for dynamic accessible names.
3. Semantic data attributes when ARIA names or testids are absent: `--selector '.error-notice'`, `--selector '[data-layout="drawer"]'`.

Common driving patterns:

```bash
# Navigate and wait for view (never use fixed sleeps)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /login --run verify-demo
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run verify-demo --label "访问密码" --value "verify-dramaticer-pass"
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run verify-demo --role button --name "登录"
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run verify-demo --testid "next-shelf-view"

# Switch viewport mid-run (preserves session cookies & URL)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser viewport mobile --run verify-demo
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser state --run verify-demo

# Call authenticated or unauthenticated HTTP API
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run verify-demo --no-auth
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run verify-demo --out api/stories.json

# Run read-only Dramaticer CLI against this run's disposable DB (auto-injects --db)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs cli --run verify-demo --out cli/explain.json -- explain --node <nodeId> --json

# Inspect SQLite side effects read-only
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs db --run verify-demo --sql "SELECT id, title FROM stories" --out db/stories.json
```

**NextShell (3+1 Nav & Unified Workbench) gotchas:**
- Primary navigation (`next-nav-bar`) exposes exactly 4 top-level routes: `书架` (`next-nav-shelf` → `/`), `故事` (`next-nav-story` → `/stories/:id/play`), `资产库` (`next-nav-assets` → `/assets`), and `设置` (`next-nav-settings` → `/settings`), plus `命令 Ctrl+K` (`next-palette-trigger`). Login (`/login`) and Zen mode hide `next-nav-bar`.
- On `/stories/:id/play`, the unified Workbench (`next-workbench`, 5 tabs: `memory` / `director` / `timeline` / `lore` / `inspector`) starts **collapsed** by default to preserve a clean Paper & Ink reading column. Open it on desktop via `--testid "next-workbench-toggle"` (or shortcuts `Alt+1..4` / `Alt+I` for inspector), and on mobile (`390×844`) via the composer's 44px `世界` button (`--testid "next-composer-world-btn"`), which opens the same component as a bottom drawer (`data-layout="drawer"`). The writing assistant is a standalone lazy drawer (`aside.assistant-drawer[role="dialog"]`, opened via `next-topbar-assistant-btn`, `next-workbench-open-assistant-btn`, or `Ctrl+Shift+A`).
- Deep links `/stories/:id/memory`, `/stories/:id/outline`, and `/stories/:id/lore` render `NextPlayView` with `next-workbench` pre-opened on `memory`, `director`, and `lore` respectively.
- Technical terms (`Context` / `Token` / `Trace` / `Cache` / `Sandbox Rejections` / `Import Diagnostics`) live exclusively inside the `检视器` workbench tab (`next-workbench-tab-inspector`).
- First-run `NextOnboardingWizard` (`next-onboarding-wizard-dialog`) auto-opens on `/` and `/stories/*` when no usable channel/API key is configured (e.g., `--no-fake-channel` with empty channels). The 4 Wave-3 on-demand story modules (`native.canon`, `native.visual-stage`, `native.living-world`, `native.mcp`) default to **OFF** (zero first-paint/Play UI overhead). Their enabled state resolves from the server plugin manifest (tri-state `enabled | disabled | unknown`; callers do not render the entry when `unknown`), so enable server-backed modules through the story/global plugin scope (`next-settings-modules` on `/settings`, which calls `PUT /api/plugins/global` and syncs the story scope) and verify `plugins[].enabled` before driving their UIs.

## Evidence

All proof artifacts must be written under `.tmp-verify-dramaticer/evidence/<runId>/` using the `--out <relPath>` flag on `browser screenshot`, `browser aria`, `browser console`, `api`, `cli`, and `db`. That directory is git-ignored and **survives `cleanup`**.

**Proof standards:**
1. **Real user paths only:** Drive the real UI controls, HTTP endpoints, or CLI commands. Do not mutate internal state or use test-only shortcuts to fake an outcome.
2. **Action + resulting state:** Capture evidence of the user action and the resulting state — and for every mutation, prove persistence via a second view (page reload, navigating away and back, read-only `db` query, or `cli explain`).
3. **Side effects & runtime health:** Alongside screenshots and ARIA snapshots, dump `browser console --out <feature>/console.json` (expect `consoleErrors: []`, `pageErrors: []`), verify `overflowPx: 0` via `browser state`, and inspect SQLite / CLI output where applicable (e.g., verify I4 floor immutability by checking `nodes` row count grows on edit/swipe without altering prior `raw`).
4. **External boundary mocking honesty:** By default `launch` connects Dramaticer's `channels.yaml` and `images.yaml` to `packages/web/e2e/fake-channel.mjs` on loopback `127.0.0.1`. Observe what this boundary actually covers and skips:
   - **Covered:** Full Express/Node HTTP+SSE request/response cycle, prompt assembly, streaming UI rendering, tool-call parsing, background queue, SQLite persistence, and ComfyUI asset plumbing — with zero external network calls or API spend (honoring I10/I14).
   - **Skipped:** Real upstream LLM provider latency, tokenization/cache-hit billing, and real prose quality. Never claim live-provider behavior was verified when running against the fake channel.
   - **Never touch private data:** `eval-private/`, `data/`, and `.env` must never enter evidence artifacts, fixtures, or logs (I2).

## Cleanup

Always tear down every run you started — including after failed iterations — so no daemon processes, Chromium windows, or loopback ports are stranded:

```bash
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs cleanup --run verify-demo
```

`cleanup` sends an authenticated `/shutdown` request to that run's daemon (gracefully closing Playwright Chromium, `@dramaticer/server`, and the fake channel), falls back to terminating **only that exact recorded PID** if it hangs (never killing by process name), deletes `.tmp-verify-dramaticer/runs/<runId>/`, and prints the surviving files under `.tmp-verify-dramaticer/evidence/<runId>/`.

After cleanup, confirm `runDirRemoved: true` and `evidencePreserved: true` with `evidenceFileCount > 0`.

## Helpers

All helper files live in `.agents/skills/verify-dramaticer/scripts/`:

- `scripts/control-dramaticer.mjs` — executable CLI entrypoint supporting `serve`, `wait-ready`, `launch`, `doctor`, `runs`, `browser`, `api`, `cli`, `db`, and `cleanup`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs --help` for full flag syntax.
- `scripts/verify-daemon.mjs` — internal background process spawned by `control-dramaticer.mjs serve` / `launch`; owns the isolated server, fake HTTP channel, and Playwright Chromium page for a single run. Do not invoke directly.

## Feature Map

Start with [`features/README.md`](./features/README.md) to pick the journey matching what you changed:

- [`features/library-and-auth.md`](./features/library-and-auth.md) — password auth gate, first-run onboarding wizard, Floor-0 persisted onboarding preview, 0-LLM demo story, blank story, multi-format dropzone import, story card lifecycle (cover/rename/pin/archive/restore/permanent purge/export), cross-story search, and `?safe_mode=1` banner.
- [`features/play-and-turns.md`](./features/play-and-turns.md) — Book/Theater/Zen stage toggles, Topbar config capsule & cache micro-badge, live SSE turns with rich Markdown/thinking/attachments, inline 3-part swipe & version drawer, immutable floor editing (I4) + Retract + 15-step CAS Undo, unified 5-tab Workbench + PromptInspector + Cordis diagnostics + standalone `AssistantDrawer`, >80-floor virtual window, mobile `<=4`-button topbar/bottom drawer, and `dramaticer explain` CLI.
- [`features/memory-and-ledger.md`](./features/memory-and-ledger.md) — Workbench `记忆与状态` tab (`next-workbench-panel-memory`), writable ledger CRUD + `expectedEditRevision` CAS 409 recovery, player lock persistence in SQLite, `native.stage-panel` HUD, and inline Codex epistemic quick card.
- [`features/direction-and-outline.md`](./features/direction-and-outline.md) — Workbench `导演` tab (`next-workbench-panel-director`), `/stories/:id/outline` deep link, editable wants/opens and scene control, `next-push-directions-tail` visibility, API sync, and on-demand `native.living-world` (offscreen proposals & multi-card group chat).
- [`features/lore-and-settings.md`](./features/lore-and-settings.md) — Workbench `设定与写作` tab (`next-workbench-panel-lore`), 6-tab Assets Studio (`/assets` + `StoryBindBar`), and `/settings` (Channels CRUD + Onboarding Wizard, 5 theme packs (default + 4 reading themes), dual-track appearance & `?safe_css=1`, On-Demand Modules switches, LAN Pairing, backups & diagnostics).
- [`features/branch-dag-and-replay.md`](./features/branch-dag-and-replay.md) — interactive `@xyflow/react` branch DAG drawer (`next-branch-dag-drawer`, wrapper handle `next-branch-dag-svg`), inline/modal `BranchComparePanel`, and node-level background replay (`llm` / `deterministic`) + abort.
- [`features/sync-and-mcp.md`](./features/sync-and-mcp.md) — E2E encrypted automatic sync (`next-sync-panel`, `/api/sync/status|config|run`, 409 conflict banner) with manual delta export/apply under a collapsed `<details>` compatibility section, and on-demand `native.mcp` server management (`next-mcp-servers-panel`).
- [`features/canon-engine.md`](./features/canon-engine.md) — on-demand `native.canon` library (`CanonShelfPanel` EPUB/TXT import, chapter preview, chapter title/kind editing, merge-next/split controls with 409 `canon_chapter_in_use` inline alert, chapter start via server-bound `startCanonStory` or local cursor path; full opening entry pending batch 17) and Play `CanonCursorBar` (anti-spoiler & butterfly deviation).
- [`features/visual-stage-and-sandbox.md`](./features/visual-stage-and-sandbox.md) — on-demand `native.visual-stage` (`VisualStageWorkbench` 4 tabs & `CompanionStage`) and ST card-frontend `StorySandboxHost` (`story-sandbox-host`).
