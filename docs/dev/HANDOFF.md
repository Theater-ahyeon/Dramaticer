# 交接

> 每次收尾时完整重写，不超过 40 行。长期有效的注意事项写进 `docs/dev/NOTES.md`。

## 最近一次
- 2026-12-06（`p3-dist/04` 完成，生产级多阶段 Docker 镜像与 Compose 部署）：
  - 新增 `.dockerignore`（严格排除 `node_modules/`、`dist/`、`dist-release/`、`data/`、`eval-private/`、`.env`、`apps/desktop/`、`*_AUDIT.md`，保留 `!.env.example`）、多阶段非 root `Dockerfile`（`node:22-bookworm-slim` 构建与运行双阶段，覆盖全部 7 个工作区包，复用 `scripts/stage-runtime.mjs --out /app/runtime --skip-build --no-node`，`USER node`、`VOLUME ["/app/data"]`、`EXPOSE 8787`、`HEALTHCHECK` 探测 `/api/health`、`ENTRYPOINT` 启动 `cli.js --host 0.0.0.0`）与 `docker-compose.yml`（强制校验 `DRAMATICER_SERVER_PASSWORD`，挂载 `./data:/app/data`）。
  - 新增 `packages/server/test/docker-packaging.test.ts`（4/4）：静态契约覆盖 `.dockerignore`/`Dockerfile`/`docker-compose.yml`，并按 `Dockerfile` 的 `CMD` 实测 `0.0.0.0` 无密码硬拒绝启动、设密码后 `/api/health` 返回 200（`schemaVersion >= 97`）且 `/api/stories` 返回 401（本机 Docker Desktop daemon 未启动）。
  - 全量门禁 `invariants`（`G1/G2/G9/G10=0`）、`typecheck`、`lint`（1,346 文件）与单元测试（359 文件 / 2,932 单测）全绿。

## 下一步
1. 执行最终工单 `p3-dist/05`：编写 `docs/specs/story-pack-format.md`（`.dramaticer.zip` v1 开放格式规范）、`docs/plugins/community-plugin-guide.md`（Cordis v4.0 社区插件开发指南）、重写面向玩家零命令行上手的 `README.md`，随后跑通 `package:all` + 双包真机冒烟 + `pnpm check` + `budget.mjs` + 全量 `pnpm e2e` 完成 P3 终验收官。

## 眼下要注意
- **严守不变量与门禁**：`G1=0`、`G2=0`、`G9=0`、`G10=0`、`0 >1000L`；零新增未登记 npm 依赖（I3）；严禁 `allow-same-origin`；不提交根目录未跟踪的 `*_AUDIT.md` 及 `dist-release/`。
