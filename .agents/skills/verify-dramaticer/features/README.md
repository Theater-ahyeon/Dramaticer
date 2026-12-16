# Dramaticer verification map

This directory is the maintained feature index for verifying Dramaticer's cutover NextShell (`packages/web/src/shell/`). Launch, isolation, `doctor`, driving, evidence, and `cleanup` conventions live in [../SKILL.md](../SKILL.md) (do not duplicate them here).

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with control-dramaticer` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Library shelf & authentication](./library-and-auth.md) covers password login/rejection, first-run onboarding wizard, Floor-0 persisted onboarding preview, 0-LLM demo story, blank story creation, multi-format dropzone import, story card lifecycle (cover, rename, pin, archive/restore, permanent purge, `.png`/`.charx`/`.dramaticer.zip` export), form-submitted cross-story search, and `?safe_mode=1` banner.
- [Play stage & turn execution](./play-and-turns.md) covers Book/Theater/Zen toggles, Topbar config capsule & cache micro-badge, live SSE turns with rich Markdown/thinking/attachments, quick-reply bar, branch dropdown, 3-part inline swipe & version drawer, inline immutable floor editing (I4) + Retract + 15-step CAS Undo, unified 5-tab Workbench + `NextPromptInspector` + Cordis diagnostics card + standalone `AssistantDrawer`, >80-floor virtual window, mobile `<=4`-button topbar/bottom drawer, and `dramaticer explain` CLI proof.
- [Memory, ledger & player locks](./memory-and-ledger.md) covers the Workbench `记忆与状态` tab (`next-workbench-panel-memory`), writable ledger CRUD + `expectedEditRevision` CAS 409 recovery, player lock toggling (`POST /api/stories/:id/memory/state`), SQLite persistence, `native.stage-panel` HUD, and inline Codex epistemic quick card.
- [Direction & outline](./direction-and-outline.md) covers the Workbench `导演` tab (`next-workbench-panel-director`), `/stories/:id/outline` deep link, editable `剧情走向` / `开放伏笔与因果线` wants/opens and scene control, `next-push-directions-tail` visibility, API synchronization, and on-demand `native.living-world` (offscreen proposals & multi-card group chat).
- [World lore, assets & settings](./lore-and-settings.md) covers the Workbench `设定与写作` tab (`next-workbench-panel-lore`, writing modes, I11 compute profile, preset/quick-reply binding, full editable story lore list), the 6-tab Assets Studio (`/assets` + `StoryBindBar`), and `/settings` (Channels CRUD + Onboarding Wizard, 5 theme packs (default + 4 reading themes), `#dramaticer-user-css` & `?safe_css=1`, On-Demand Module switches, LAN pairing card, backups & diagnostics).
- [Branch DAG, compare & node replay](./branch-dag-and-replay.md) covers the lazy interactive `@xyflow/react` branch DAG drawer (`next-branch-dag-drawer`, wrapper handle `next-branch-dag-svg`), `BranchComparePanel` / `NextBranchCompareModal`, and node-level `llm` / `deterministic` background replay + abort.
- [Encrypted sync & MCP tool servers](./sync-and-mcp.md) covers `NextSyncPanel` (AES-256-GCM encrypted automatic sync with `/api/sync/status|config|run`, manual delta export/file/JSON apply under a collapsed compatibility `<details>`, 409 conflict banner) and on-demand `native.mcp` server management (`next-mcp-servers-panel`).
- [Canon engine & anti-spoiler cursor](./canon-engine.md) covers on-demand `native.canon` (`CanonShelfPanel` EPUB/TXT import, chapter preview, chapter title/kind editing, merge-next/split controls with 409 `canon_chapter_in_use` inline alert, chapter start via server-bound `startCanonStory` or local cursor path; full opening entry pending batch 17) and Play `CanonCursorBar` (anti-spoiler toggle & butterfly deviation).
- [Visual stage & card sandbox host](./visual-stage-and-sandbox.md) covers on-demand `native.visual-stage` (`VisualStageWorkbench` 4 tabs & `CompanionStage`) and ST card-frontend `StorySandboxHost` (`story-sandbox-host`).

Unmapped secondary surfaces:
- Command Palette `Ctrl+K` (`packages/web/src/shell/NextCommandPalette.tsx`)
- Desktop/Android release smoke scripts (`scripts/smoke-package.mjs`, `scripts/smoke-android.mjs`)
