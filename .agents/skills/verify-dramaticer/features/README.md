# Dramaticer verification map

This directory is the maintained source for verifying the user-facing behavior of Dramaticer's cutover NextShell (`packages/web/src/shell/`). Read this index before driving the app, then follow the matching feature file as the recipe.

## Baseline preconditions

- Build the workspace once (`pnpm build`) or pass `--build` to `serve` / `launch`.
- Start an isolated instance with a unique run ID (`$RUN_ID`, e.g. `verify-demo`):
  - In agent harnesses that reap non-daemon child processes (e.g. `IsDaemon: true`, tmux): start `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs serve --run $RUN_ID` in the background, then run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs wait-ready --run $RUN_ID`.
  - In interactive terminals or single-shell scripts: run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs launch --run $RUN_ID`.
- Do not touch `http://127.0.0.1:8787`, `data/dramaticer.db`, `eval-private/`, or `.env`.
- Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run $RUN_ID` and require `"ok": true` (healthy `/api/health`, expected auth gate, isolated SQLite `quick_check=ok`, matching git revision, and healthy fake HTTP channel when enabled).
- Never drive an instance that was not started by this verification run.

## Driving conventions

- Start each recipe from a clean launched instance (or its stated preconditions). Replace `<runId>` and `<storyId>` with the exact values from your run.
- Prefer centralized NextShell `data-testid` handles from `packages/web/src/shell/testids.ts` (`NEXT_TESTIDS`), followed by ARIA roles, accessible names, and labels. Use `re:<pattern>` for dynamic accessible names.
- Never use fixed sleeps; wait on visible state, text, element counts, attributes, or URL transitions with `browser wait` / `browser wait-url`.
- Drive UI actions through `control-dramaticer.mjs browser`, HTTP checks through `control-dramaticer.mjs api`, CLI checks through `control-dramaticer.mjs cli -- <args>`, and read-only SQLite side-effect checks through `control-dramaticer.mjs db`.
- Always finish with `control-dramaticer.mjs cleanup --run <runId>` (even when a check fails). Cleanup deletes `.tmp-verify-dramaticer/runs/<runId>/` and preserves `.tmp-verify-dramaticer/evidence/<runId>/`.

## Proof and skip reporting

- Capture both the user action and the resulting state, not only a final screen.
- UI proof includes an ARIA snapshot (`browser aria --out ...`), a screenshot (`browser screenshot --out ...`) with Dramaticer identity visible, zero horizontal overflow (`browser state` → `overflowPx: 0`), and a console report (`browser console --out ...` → empty `consoleErrors` and `pageErrors`).
- CLI proof includes the executed command, stdout, stderr, and exit code (`cli --out ...`).
- Mutation proof includes a read-only second view of the stored value (page reload, second route, `api GET`, `cli explain`, or read-only `db` query).
- Record the feature ID and entry point used with every artifact.
- Report any unreachable path with the attempted command and the unmet precondition; never weaken a journey or report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with control-dramaticer` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Library shelf & authentication](./library-and-auth.md) covers password login/rejection, R4 Floor-0 local onboarding preview, 0-LLM demo story creation, blank story creation, form-submitted cross-story search, and the Canon tab.
- [Play stage & turn execution](./play-and-turns.md) covers Book/Theater/Zen toggles, live SSE turn streaming, branch dropdown, swipe candidates & version drawer, inline immutable floor editing (I4) + 15-step CAS Undo, unified 6-tab Workbench (desktop right panel & mobile bottom drawer), and read-only `dramaticer explain` CLI proof.
- [Memory, ledger & player locks](./memory-and-ledger.md) covers the Workbench `记忆` tab (`next-workbench-panel-memory`), live ledger state & secrets inspection, one-click player lock toggling (`POST /api/stories/:id/memory/state`), and SQLite persistence.
- [Direction & outline](./direction-and-outline.md) covers the Workbench `导演` tab (`next-workbench-panel-director`), `/stories/:id/outline` deep link, `剧情走向` / `开放伏笔与因果线` + `next-push-directions-tail` visibility, and API synchronization.
- [World lore, assets & settings](./lore-and-settings.md) covers the Workbench `设定与写作` tab (`next-workbench-panel-settings`, writing modes, I11 compute profile, Luker Panel Studio / Audio & BGM Studio), the 6-tab Assets Studio (`/assets`), and the 3-group Settings page (`/settings`, including real `#dramaticer-user-css` & `?safe_css=1` verification).

Unmapped secondary surfaces (add via `/maintain-verification-skill` as needed):
- Heavy-card sandbox iframe stage (`packages/web/src/shell/NextPlayStageExtras.tsx`, `packages/web/src/features/heavy-card/`, `packages/web/e2e/v5-heavy-card-compat.spec.ts`)
- Companion visual stage & VN mode (`packages/web/src/features/companion-stage/`)
- Side-by-side branch compare modal (`packages/web/src/features/compare/BranchCompareModal.tsx`)
- Command Palette `Ctrl+K` (`packages/web/src/shell/NextCommandPalette.tsx`)
- MCP server API & Encrypted Sync API (`packages/server/src/routes-mcp.ts`, `packages/server/src/routes-sync.ts`)
- Desktop/Android release smoke scripts (`scripts/smoke-package.mjs`, `scripts/smoke-android.mjs`)
