# Library shelf & authentication

Library shelf & authentication lets a user unlock a password-protected Dramaticer server, explore the zero-LLM R4 Floor-0 onboarding preview card across 3 presets, start immediately with the 0-LLM demo story or a new blank story, run form-submitted cross-story search, and switch between the Stories and Canon tabs.

## Sub-features

- `auth-reject` blocks unauthenticated API access (`401`) and rejects wrong passwords on `/login`.
- `auth-login` signs in with the configured password and lands on the NextShell shelf (`/`).
- `shelf-onboarding` renders the zero-LLM R4 Floor-0 local preview card (`next-onboarding-preview-card`) with 3 switchable presets (`rainy-teahouse`, `frontier-relay`, `starlit-archive`).
- `shelf-demo` creates the 0-LLM 6-floor demo story《雾钟戏院 · 失窃的铜钥匙》via `next-shelf-demo-btn`.
- `shelf-create-blank` creates a titled blank story from `next-shelf-new-title` + `next-shelf-new-submit`.
- `shelf-search` submits a cross-story search query (`next-shelf-search-input` + `检索`) and displays matching hits (`next-shelf-search-results`).
- `shelf-canon-tab` switches to the Canon library tab (`next-shelf-tab-canon` → `next-shelf-canon-list`).

## How to get to it (user POV)

- Open `/login` and submit the password form (`访问密码` + `登录`; optional `一次性配对码（可选）` appears when LAN pairing is active).
- On `/`, preview any of the 3 zero-LLM Floor-0 opening presets (`next-onboarding-preset-*`) or click `一键体验示例故事` (`next-shelf-demo-btn`).
- Enter a title in `next-shelf-new-title` and choose `新建空白故事` (`next-shelf-new-submit`) or `开始这个故事` (`next-onboarding-start-btn`, which uses the input title or selected preset title without seeding `floorZero` prose).
- Type a query into `next-shelf-search-input` (placeholder `跨故事检索正文、人物或设定`) and click `检索` (or press `Enter`), or switch between the `故事 (N)` (`next-shelf-tab-stories`) and `原著库 (N)` (`next-shelf-tab-canon`) tabs.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with password authentication enabled (`verify-dramaticer-pass`) and an empty database.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify unauthenticated gate.** Request stories without cookies: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run <runId> --no-auth --out library-and-auth/unauth.json`. Response status is `401`.
- **Reject wrong password.** Open `/login`, confirm `next-nav-bar` is hidden, and submit a bad password: `browser goto /login --run <runId>`, `browser wait --run <runId> --testid "next-nav-bar" --state hidden`, `browser fill --run <runId> --label "访问密码" --value "wrong-password"`, `browser click --run <runId> --role button --name "登录"`, and `browser wait --run <runId> --selector ".error-notice" --has-text "密码错误"`.
- **Sign in & verify R4 Floor-0 preset switch.** Enter the valid password: `browser fill --run <runId> --label "访问密码" --value "verify-dramaticer-pass"`, `browser click --run <runId> --role button --name "登录"`, `browser wait --run <runId> --testid "next-shelf-view"`, `browser wait --run <runId> --testid "next-nav-bar"`, `browser wait --run <runId> --testid "next-onboarding-preview-card"`, `browser click --run <runId> --testid "next-onboarding-preset-frontier-relay"`, and `browser wait --run <runId> --testid "next-onboarding-floor-zero" --has-text "雾港电报站"`.
- **Launch 0-LLM demo story.** Click `browser click --run <runId> --testid "next-shelf-demo-btn"`, wait for `browser wait-url --run <runId> --match "re:/stories/[^/]+/play$"`, and wait for `browser wait --run <runId> --testid "next-play-view"`.
- **Create a blank story.** Return to `/` (`browser click --run <runId> --testid "next-nav-shelf"`), wait for `next-shelf-view`, fill `browser fill --run <runId> --testid "next-shelf-new-title" --value "雾港手记"`, and submit `browser click --run <runId> --testid "next-shelf-new-submit"`. Browser navigates to `/stories/<id>/play`.
- **Search across stories & check Canon tab.** Return to `/` (`browser click --run <runId> --testid "next-nav-shelf"`), fill `browser fill --run <runId> --testid "next-shelf-search-input" --value "铜钥匙"`, submit via `browser click --run <runId> --role button --name "检索"`, and confirm `browser wait --run <runId> --testid "next-shelf-search-results" --has-text "雾钟戏院"`. Switch to Canon via `browser click --run <runId> --testid "next-shelf-tab-canon"` and wait for `next-shelf-canon-list`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out library-and-auth/shelf.png`, `browser aria --run <runId> --out library-and-auth/shelf.aria.txt`, `browser console --run <runId> --out library-and-auth/console.json`, and `db --run <runId> --sql "SELECT id, title, archived_at FROM stories ORDER BY created_at" --out library-and-auth/stories.db.json`.

## Gotchas

- `next-nav-bar` visibility depends only on `pathname !== "/login"` (not auth state). Visiting `/` while unauthenticated renders `next-nav-bar` and displays a `401` `"需要先登录"` `ErrorNotice` without auto-redirecting to `/login`.
- `NextLoginView` has no `data-testid` attributes; drive it via `--label "访问密码"` and `--role button --name "登录"`.
- Cross-story search is strictly form-submitted (not live on input change): click `--role button --name "检索"` or press `Enter`, and note `next-shelf-search-results` mounts only when at least one hit is returned.
- Tab accessible names include counts (`故事 (N)` and `原著库 (N)`); target them via `--testid "next-shelf-tab-stories"` / `--testid "next-shelf-tab-canon"`. Navigating directly to `/canon` still opens on the `stories` tab until `next-shelf-tab-canon` is clicked.
- NextShell does not currently expose UI buttons for logout, archiving/restoring, pinning, or renaming stories (those operations remain API-only). Submitting the intentional wrong-password probe produces Chromium's expected `401` resource log entry; assert `pageErrors` is empty.
