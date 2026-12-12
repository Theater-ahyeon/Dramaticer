# Library shelf & authentication

Library shelf & authentication lets a user unlock a password-protected Dramaticer server, explore the zero-LLM R4 Floor-0 onboarding preview card, start immediately with the 0-LLM demo story or a new blank story, search across stories, and switch between the Stories and Canon tabs.

## Sub-features

- `auth-reject` blocks unauthenticated API access (`401`) and rejects wrong passwords on `/login`.
- `auth-login` signs in with the configured password and lands on the NextShell shelf (`/`).
- `shelf-onboarding` renders the zero-LLM R4 Floor-0 local preview card (`next-onboarding-preview-card`) with 3 switchable presets.
- `shelf-demo` creates the 0-LLM 6-floor demo story《雾钟戏院 · 失窃的铜钥匙》via `next-shelf-demo-btn`.
- `shelf-create-blank` creates a titled blank story from `next-shelf-new-title` + `next-shelf-new-submit`.
- `shelf-search` searches across stories (`next-shelf-search-input`) and displays matching hits (`next-shelf-search-results`).
- `shelf-canon-tab` switches to the Canon library tab (`next-shelf-tab-canon` → `next-shelf-canon-list`).

## How to get to it (user POV)

- Open `/login` and submit the password form (`访问密码` + `登录`).
- On `/`, preview any of the 3 zero-LLM Floor-0 opening cards or click `一键体验示例故事` (`next-shelf-demo-btn`).
- Enter a title in `next-shelf-new-title` and choose `新建空白故事` (`next-shelf-new-submit`) or `开始这个故事` (`next-onboarding-start-btn`).
- Use `next-shelf-search-input` (`跨故事检索正文、人物…`) to query across stories, or switch between `故事` (`next-shelf-tab-stories`) and `原著库` (`next-shelf-tab-canon`).

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with password authentication enabled (`verify-dramaticer-pass`) and an empty database.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify unauthenticated gate.** Request stories without cookies: `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run <runId> --no-auth --out library-and-auth/unauth.json`. Response status is `401`.
- **Reject wrong password.** Open `/login` and submit a bad password: `browser goto /login --run <runId>`, `browser fill --run <runId> --label "访问密码" --value "wrong-password"`, `browser click --run <runId> --role button --name "登录"`, and `browser wait --run <runId> --selector ".error-notice" --has-text "密码错误"`.
- **Sign in to shelf & verify Floor-0 onboarding.** Enter the valid password: `browser fill --run <runId> --label "访问密码" --value "verify-dramaticer-pass"`, `browser click --run <runId> --role button --name "登录"`, `browser wait --run <runId> --testid "next-shelf-view"`, `browser wait --run <runId> --testid "next-onboarding-preview-card"`, and `browser wait --run <runId> --testid "next-onboarding-floor-zero"`.
- **Launch 0-LLM demo story.** Click `browser click --run <runId> --testid "next-shelf-demo-btn"`, wait for `browser wait-url --run <runId> --match "re:/stories/[^/]+/play$"`, and wait for `browser wait --run <runId> --testid "next-play-view"`.
- **Create a blank story.** Return to `/` (`browser click --run <runId> --testid "next-nav-shelf"`), wait for `next-shelf-view`, fill `browser fill --run <runId> --testid "next-shelf-new-title" --value "雾港手记"`, and submit `browser click --run <runId> --testid "next-shelf-new-submit"`. Browser navigates to `/stories/<id>/play`.
- **Search across stories & check Canon tab.** Return to `/` (`browser click --run <runId> --testid "next-nav-shelf"`), fill `browser fill --run <runId> --testid "next-shelf-search-input" --value "铜钥匙"`, submit search, and confirm `browser wait --run <runId> --testid "next-shelf-search-results" --has-text "雾钟戏院"`. Switch to Canon via `browser click --run <runId> --testid "next-shelf-tab-canon"` and wait for `next-shelf-canon-list`.
- **Proof.** Check `browser state --run <runId>` (`overflowPx: 0`) and save `browser screenshot --run <runId> --out library-and-auth/shelf.png`, `browser aria --run <runId> --out library-and-auth/shelf.aria.txt`, `browser console --run <runId> --out library-and-auth/console.json`, and `db --run <runId> --sql "SELECT id, title, archived_at FROM stories ORDER BY created_at" --out library-and-auth/stories.db.json`.

## Gotchas

- Launching with `--no-auth` skips `/login` password gating; test `auth-reject` with default password auth enabled.
- Submitting the intentional wrong-password probe produces Chromium's expected `401` resource entry in console logs; verify `pageErrors` is empty and no unexpected errors appear afterward.
- `next-nav-bar` is intentionally hidden on `/login` and rendered once authenticated on `/`, `/stories/*`, `/assets`, and `/settings`.
