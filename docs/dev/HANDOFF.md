# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（**`p3-dist/05` 完成，全项目 `P0-a` → `P3` 全部里程碑圆满收官**）：
  - **开放生态文档与玩家手册**：新增 `docs/specs/story-pack-format.md`（`.dramaticer.zip` v1 开放可读故事包完整格式规范、跨库 ID 重映射与 `StoryPackSectionCodec` 扩展段契约）、`docs/plugins/community-plugin-guide.md`（Cordis v4.0 微内核、5 点核心扩展总线、13 能力包与 4 预设、Tier 1 声明式 `stage-panel` & 受众隔离 `SKILL.md` / Tier 2 Card-UI v2 沙箱 / Tier 3 Worker 代码插件与工作区能力包指南），并重写 `README.md` 覆盖 Windows 桌面版/绿色便携版 1 分钟零命令行上手、局域网 Token 配对、Docker Compose 部署与开发命令。
  - **最终全量验收 100% 通过**：
    - `node scripts/check-invariants.mjs`：`check-invariants: ok`（`I1–I18`、`G1=0`、`G2=0`、`G9=0`、`G10=0`、`0 >1000L`）。
    - `pnpm run typecheck`、`pnpm run lint`（1,346 文件 0 错）、`budget.mjs`（首屏 JS `159.5 / 200 KB`、CSS `21.4 / 40 KB` gzip、0 字体）。
    - 全量单元测试：`359 passed | 7 skipped`（**2,932 tests passed, 0 failed**）。
    - 全量 Playwright E2E（桌面 + 移动端）：**167 passed | 3 skipped, 0 failed**。
    - 统一打包 `pnpm run package:all` + 双包真机冒烟（`scripts/smoke-package.mjs`）：
      - 方案 C 桌面版 `dist-release/dramaticer-desktop-v0.1.0-win32-x64.zip`（**52.99 MiB**，冷启 3.87s，0 孤儿 `node.exe`，SQLite `quick_check: ok`，已内置新文档）。
      - 方案 A 绿色便携版 `dist-release/dramaticer-portable-v0.1.0-win32-x64.zip`（**50.79 MiB**，冷启 4.42s，0 孤儿 `node.exe`，SQLite `quick_check: ok`）。

## 下一步
- 全演进路线（`P0-a`、`P0-b`、`P1-a`、`P1-b` v4.0 Cordis、`P2`、`P3`）已全部交付验收；后续可按需发版或由人类在 `docs/dev/INBOX.md` 追加下一阶段需求。

## 眼下要注意
- 本机 `dist-release/` 已生成可直接解压双击使用的桌面版与便携版 `.zip` 及 `SHA256SUMS.txt`（该目录已被 `.gitignore` 忽略）。
- 根目录未跟踪的 `*_AUDIT.md` 历史审计稿未纳入 Git 提交，继续保持忽略。
