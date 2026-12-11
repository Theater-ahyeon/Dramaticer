# Library shelf & authentication

Library shelf & authentication lets a user unlock a password-protected Dramaticer server, start immediately from an empty shelf via the 0-LLM demo story or New Story dialog, search across stories, soft-archive and restore a story without losing floors, and sign out cleanly.

## Sub-features

- `auth-reject` blocks unauthenticated API access (`401`) and rejects wrong passwords on `/login`.
- `auth-login` signs in with the configured password and lands on the shelf (`/`).
- `shelf-demo` creates the 0-LLM 6-floor demo story《雾钟戏院 · 失窃的铜钥匙》from the welcome card.
- `shelf-create-blank` creates a titled blank story from `＋ 新建故事`.
- `shelf-search` filters stories and shows cross-story search hits, then clears back to the full shelf.
- `shelf-archive-restore` soft-archives a story off the shelf and restores it from `已移出书架`.
- `auth-logout` ends the session from Global Settings and returns to `/login`.

## How to get to it (user POV)

- Open `/login` (or visit `/` while unauthenticated and follow the `前往登录` link on the auth alert) and submit the password form.
- Choose `体验示例故事` on the empty-shelf welcome card (or inside the `管理 ▾` toolbar menu once stories exist).
- Choose `＋ 新建故事` in the shelf toolbar, choose an intent button (`导入文件`, `原创故事`, or `从原著开局`) and sub-tab (`导入角色卡`, `空白开局`, etc.), enter a title, and choose `开始`.
- Type in the shelf searchbox (`搜索故事与跨故事内容`) and clear it with `清除`.
- Open the hero banner overflow menu (`⋯`, `更多操作：<title>`) and choose `移出书架`, then open `管理 ▾` → `已移出书架` and choose `恢复到书架`.
- Navigate to `全局设置` (`/settings`) and choose `退出登录`.

## Driving it with control-dramaticer

Preconditions:

- An isolated instance is running (`--run <runId>`) with password authentication enabled (`verify-dramaticer-pass`) and an empty database.
- `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs doctor --run <runId>` reports `"ok": true`.

- **Verify unauthenticated gate.** Request stories without cookies. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs api GET /api/stories --run <runId> --no-auth --out library-and-auth/unauth.json`. Response status is `401`.
- **Reject wrong password.** Open `/login` and submit a bad password. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /login --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --label "访问密码" --value "wrong-password"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "登录"`. Wait for error notice with `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".error-notice" --has-text "密码错误"`.
- **Sign in to empty shelf.** Enter the valid password and submit. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --label "访问密码" --value "verify-dramaticer-pass"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "登录"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="library"]'`. The welcome card with `欢迎来到 DRAMATICER` and `体验示例故事` appears.
- **Launch 0-LLM demo story.** Click the primary demo button. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --testid "try-demo-story-primary"` and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait-url --run <runId> --match "re:/stories/[^/]+/play$"`. Wait for the heading with `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".sheet-head h1" --has-text "雾钟戏院 · 失窃的铜钥匙"`.
- **Create a blank story.** Return to the shelf and open `＋ 新建故事`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto / --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[data-view="library"]'`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "＋ 新建故事"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "原创故事"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --label "标题" --value "雾港手记"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "开始"`. The browser navigates to `/stories/<id>/play` with heading `雾港手记`.
- **Search across stories.** Return to `/` and query for `铜钥匙`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto / --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --label "搜索故事与跨故事内容"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser fill --run <runId> --label "搜索故事与跨故事内容" --value "铜钥匙"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector '[aria-label="跨故事全文检索结果"]' --has-text "雾钟戏院"`. Clear with `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "清除"`.
- **Archive and restore.** Soft-archive `雾港手记` via the hero overflow menu (`⋯`), then restore it from `管理 ▾` → `已移出书架`. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --testid "hero-more-btn"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "移出书架：雾港手记"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --selector ".toast" --has-text "移出书架"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --testid "lib-manage-btn"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "已移出书架"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --role button --name "恢复到书架"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --role button --name "恢复到书架" --first`. Reload with `browser reload --run <runId>` and confirm both stories appear.
- **Sign out.** Open `/settings` and click logout. Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser goto /settings --run <runId>`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait --run <runId> --testid "settings-logout-btn"`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser click --run <runId> --testid "settings-logout-btn"`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser wait-url --run <runId> --match "/login"`.
- **Proof.** Capture shelf screenshot, ARIA snapshot, console errors, and SQLite rows before logout (and login page after logout). Run `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser screenshot --run <runId> --out library-and-auth/shelf.png`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser aria --run <runId> --out library-and-auth/shelf.aria.txt`, `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs browser console --run <runId> --out library-and-auth/console.json`, and `node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs db --run <runId> --sql "SELECT id, title, archived_at FROM stories ORDER BY created_at" --out library-and-auth/stories.db.json`.

## Gotchas

- Launching with `--no-auth` disables `/login` password submission and hides the `退出登录` button in Global Settings; test `auth-reject` and `auth-logout` with password auth enabled (the default).
- Submitting the intentional wrong-password probe on `/login` produces Chromium's expected `401 (Unauthorized)` network resource entry in `browser console`; verify `pageErrors` is empty and no unexpected errors appear afterward.
- Visiting `/` while unauthenticated renders a `.v4err` alert with `前往登录` rather than auto-redirecting to `/login`.
- The searchbox (`搜索故事与跨故事内容`) only renders when at least one non-archived story exists on the shelf.
- `＋ 新建故事` opens on `导入文件` (`导入角色卡`); choose `--role button --name "原创故事"` first to switch to `空白开局` (whose sub-tabs use `role="tab"`, not `role="button"`). Newly created blank stories show inline `开局设定` / `跳过` controls on `/play` instead of auto-opening a blocking modal.
- On an empty shelf the demo button has `data-testid="try-demo-story-primary"`, whereas once stories exist `体验示例故事` (`data-testid="try-demo-story-action"`) and `已移出书架` live inside the `管理 ▾` menu (`data-testid="lib-manage-btn"`).
