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
  - Read-only & operational CLI (`node packages/st-compat/dist/cli.js <explain|stats|ledger|open|director|actions|work|chat|probe|images>`).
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

**Seeding baseline data:** Dramaticer launches cleanly from an empty database with zero SQLite hacks. Seed user-facing data through real app actions (e.g., clicking `体验示例故事` on the shelf to create the 0-LLM 6-floor demo story 《雾钟戏院 · 失窃的铜钥匙》, clicking `＋ 新建故事` to create a blank/card story, or using the real HTTP endpoints documented in [`features/README.md`](./features/README.md)).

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
1. ARIA roles and accessible names: `--role button --name "登录"`, `--role tab --name "关系与秘密 · 关系图谱"`, `--role textbox --name "输入行动或对话"`. Use `re:<pattern>` for dynamic accessible names (e.g., `--role button --name "re:^继续生成"`).
2. Form labels and `data-testid`: `--label "访问密码"`, `--testid "try-demo-story-primary"`, `--testid "inspector-cache-sparkline"`.
3. Semantic view/column/item data attributes when ARIA names are absent: `--selector '[data-view="play"]'`, `--within '[data-column="wants"]'`, `--selector '#script [id^="floor-"]'`.

Common driving patterns:

```bash
# Navigate and wait for view (never use fixed sleeps)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /login --run verify-demo
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run verify-demo --label "访问密码" --value "verify-dramaticer-pass"
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run verify-demo --role button --name "登录"
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run verify-demo --selector '[data-view="library"]'

# Switch viewport mid-run (preserves session cookies & URL)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser viewport mobile --run verify-demo
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser state --run verify-demo

# Call authenticated or unauthenticated HTTP API
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run verify-demo --no-auth
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run verify-demo --out api/stories.json

# Run read-only Dramaticer CLI against this run's disposable DB (auto-injects --db)
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs cli --run verify-demo --out cli/rerolls.json -- stats rerolls --json

# Inspect SQLite side effects read-only
node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs db --run verify-demo --sql "SELECT id, title FROM stories" --out db/stories.json
```

**Responsive & Book-Stage gotcha:**
- On `/stories/:id/play`, Book-Stage immersive mode hides `nav.rail` on **both desktop and mobile**. Navigate from Play to Memory via `#dock` link `--role link --name "打开完整记忆 ›"`, or use direct `/stories/:id/{memory,outline,lore}` routes (where `nav.rail` is visible).
- Branch Tree (`--role menuitem --name "打开分支树"`) lives inside `--role button --name "故事菜单"` on **both desktop and mobile** Play.
- Inspector opens on Play via `Control+.` (desktop) or `--role button --name "故事菜单"` → `更多工具与管理` → `--role menuitem --name "解释这一楼"`; on non-Play mobile pages (`width <= 520px`, e.g. `/`, `/memory`, `/outline`, `/lore`, `/settings`), inspector/assistant/command palette live inside `--role button --name "工具" --exact` (as `menuitem`).
- On mobile Play (`width <= 1040px`), the Play dock opens via `--selector '.dockbtn'`; on desktop Play, `#dock` may start collapsed on empty or card-frontend stories behind `--selector '.head-dock-toggle'` (`展开右栏`).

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

- [`features/library-and-auth.md`](./features/library-and-auth.md) — login/logout, empty-DB welcome, 0-LLM demo story, blank story creation, cross-story search, archive & restore.
- [`features/play-and-turns.md`](./features/play-and-turns.md) — live SSE turn streaming, swipe candidates, immutable floor edit (I4), branch tree, inspector cache sparkline, and `dramaticer explain` CLI.
- [`features/memory-and-ledger.md`](./features/memory-and-ledger.md) — five memory workbench tabs, relation graph, inline ledger edit + player lock, and reload/DB persistence.
- [`features/direction-and-outline.md`](./features/direction-and-outline.md) — two-column direction page (`想发生的` / `开放伏笔 · 因果线`), inline auto-lock, manual lock, and Play dock sync.
- [`features/lore-and-settings.md`](./features/lore-and-settings.md) — per-story lore editing, type filtering, disable/restore defaults, and global settings (`/settings`).
