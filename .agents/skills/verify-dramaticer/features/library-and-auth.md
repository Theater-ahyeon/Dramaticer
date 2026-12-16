# Library shelf & authentication

Library shelf & authentication lets a user unlock a password-protected Dramaticer server, complete first-run model setup via the onboarding wizard, start stories with persisted Floor-0 opening prose, a 0-LLM demo story, blank creation, or multi-format drag-and-drop import (`.png`/`.json`/`.charx`/`.jsonl`/`.dramaticer.zip`/`.zip`/`.tar.gz`/`.epub`/`.txt`), manage story lifecycles (cover, rename, pin, archive/restore, permanent purge, card/pack export), run cross-story search, and recover via `?safe_mode=1`.

## Sub-features

- `auth-reject` blocks unauthenticated API access (`401`) and rejects wrong passwords on `/login`.
- `auth-login` signs in with the configured password (or optional LAN pairing code) and lands on `/`.
- `shelf-onboarding-wizard` opens the 3-step `next-onboarding-wizard-dialog` automatically when no usable channels exist (or manually from `/settings` via `next-channels-open-wizard`).
- `shelf-floor-zero` previews 3 zero-LLM opening presets (`rainy-teahouse`, `frontier-relay`, `starlit-archive`) and persists `selectedPreset.floorZero` as Floor 0 (`openingText`) via `next-onboarding-start-btn`.
- `shelf-demo-and-blank` creates the 0-LLM 6-floor demo story《雾钟戏院 · 失窃的铜钥匙》(`next-shelf-demo-btn`) or a blank titled story (`next-shelf-new-title` + `next-shelf-new-submit`).
- `shelf-dropzone-import` imports ST cards (`.png`/`.json`/`.charx`), chats (`.jsonl`), story packs (`.dramaticer.zip`), ST archives (`.zip`/`.tar.gz` with dry-run preview `next-shelf-archive-preview`), or prompts to enable Canon on `.epub`/`.txt` via `next-shelf-dropzone` / `next-shelf-import-input`.
- `shelf-card-lifecycle` supports cover thumbnails (`next-shelf-story-cover-<id>`), inline rename, pin/unpin, export menu (`.png`/`.charx`/`.dramaticer.zip`), active/archived filter (`next-shelf-filter-{active,archived}`), archive/restore, and ADR-0179 permanent purge confirmation modal (`next-shelf-purge-modal`).
- `shelf-search` submits a cross-story search (`next-shelf-search-input` + `检索`) and renders matching hits (`next-shelf-search-results`).
- `shell-safe-mode` displays `next-safe-mode-banner` on `?safe_mode=1` with plugin/CSS reset and exit controls.

## How to get to it (user POV)

- Open `/login` and submit the password form (`访问密码` + `登录`; optional `一次性配对码（可选）` appears when LAN pairing is active).
- On `/`, drag files onto `next-shelf-dropzone` (or pick files via `next-shelf-import-picker-btn` / hidden `next-shelf-import-input`), preview and start any Floor-0 preset (`next-onboarding-start-btn`), launch `一键体验示例故事` (`next-shelf-demo-btn`), or create a blank story (`next-shelf-new-title` + `next-shelf-new-submit`).
- On each story card (`next-shelf-story-<id>`), click `继续` (`next-shelf-story-open-<id>`), rename (`next-shelf-story-rename-btn-<id>`), pin (`next-shelf-story-pin-btn-<id>`), export (`next-shelf-story-export-btn-<id>`), archive (`next-shelf-story-archive-btn-<id>`), or switch to `已归档` (`next-shelf-filter-archived`) to restore or permanently purge (`next-shelf-purge-btn-<id>` → `next-shelf-purge-confirm-btn`).
- Submit cross-story search via `next-shelf-search-input` + `检索`. (For the on-demand Canon tab, see [`canon-engine.md`](./canon-engine.md).)

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with password authentication enabled (`verify-dramaticer-pass`) and an empty database.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify auth gate & login.** Run `api GET /api/stories --run <runId> --no-auth --out library-and-auth/unauth.json` (expect `401`). Navigate `/login`, confirm `next-nav-bar` is hidden, test wrong password (`密码错误`), then sign in with `verify-dramaticer-pass` and wait for `next-shelf-view`, `next-shelf-dropzone`, and `next-shelf-tab-canon --state hidden` (Wave 3 Canon off by default).
- **Verify persisted Floor-0 creation, demo & blank stories.** Click `next-onboarding-preset-frontier-relay`, wait for `next-onboarding-floor-zero --has-text "雾港电报站"`, click `next-onboarding-start-btn`, and confirm `/stories/<id>/play` renders `next-floor-list --has-text "雾笛响了第三遍"`. Return to `/`, launch `next-shelf-demo-btn`, and create blank story `"雾港手记"` via `next-shelf-new-title` + `next-shelf-new-submit`.
- **Verify dropzone ST card import.** Return to `/` and upload a synthetic card fixture: `browser upload --run <runId> --testid "next-shelf-import-input" --file "packages/st-compat/test/fixtures/top30/card-28.json"`. Wait for navigation to `/stories/<id>/play` and `next-play-view`.
- **Verify card lifecycle (cover, rename, pin, archive/restore, permanent purge) & search.** Return to `/`, read story IDs from `api GET /api/stories --run <runId> --out library-and-auth/stories-active.json` (`.response.body`). On `<blankId>`, verify `next-shelf-story-cover-<blankId>`, rename to `"雾港手记·修订"`, pin, archive, switch to `next-shelf-filter-archived`, restore (the restored card leaves the archived list, `NextShelfView.tsx:269-271`), switch to `next-shelf-filter-active`, re-archive, switch back to `next-shelf-filter-archived`, open `next-shelf-purge-btn-<blankId>` → `next-shelf-purge-modal` → `next-shelf-purge-confirm-btn`, and confirm `--testid "next-shelf-story-<blankId>" --count 0`. Switch back to `next-shelf-filter-active`, search `"铜钥匙"`, and wait for `next-shelf-search-results --has-text "雾钟戏院"`.
- **Verify `?safe_mode=1` banner.** Visit `/settings?safe_mode=1`, wait for `next-safe-mode-banner`, and click `next-safe-mode-exit`.
- **Proof.** Verify `browser state --run <runId>` (`overflowPx: 0`), save `library-and-auth/shelf.png`, `library-and-auth/stories.db.json` (`SELECT id, title, archived_at FROM stories ORDER BY created_at`), and `library-and-auth/console.json`.

## Gotchas

- `next-nav-bar` is rendered whenever `pathname !== "/login"` and hidden by CSS in Zen mode (`.next-shell[data-zen="1"] .next-nav`, `shell.css:141-146`); visiting `/` unauthenticated renders `next-nav-bar` with a `401` `ErrorNotice` without auto-redirecting.
- `NextLoginView` has no `data-testid`; drive it via `--label "访问密码"` and `--role button --name "登录"`.
- `NextOnboardingWizard` does not auto-open when the default fake HTTP channel supplies usable channels; test it via `--no-fake-channel` or by clicking `next-channels-open-wizard` on `/settings`.
- `next-shelf-tab-canon` (`原著库`, no count) is hidden by default until `native.canon` is enabled (`canon-engine.md`).
- `POST /api/logout` remains API-only; rename, pin, export, archive/restore, and permanent purge are all live UI actions. Use `--file` (singular) with `browser upload`.
