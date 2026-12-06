# p3-dist/04：生产级 Docker 镜像与 Compose 部署

- **Status:** done
- **Blocked by:** 01、02

## 目标
提供开箱即用、非 root 运行、数据持久卷隔离、强制密码保护与内置健康检查的多阶段生产级 `Dockerfile`、`.dockerignore` 与 `docker-compose.yml`，方便 NAS / 自建服务器 / 跨平台玩家一键部署。

## 实施范围
1. **`.dockerignore`**：排除 `node_modules/`、`dist/`、`dist-release/`、`data/`、`eval-private/`、`apps/desktop/target/`、`.env`、`.git/`、`*_AUDIT.md`、`*.log` 等，保证构建上下文精简且零私有数据泄露（I2）。
2. **多阶段 `Dockerfile`**：
   - `builder` 阶段基于 `node:22-bookworm-slim`（按需安装 `better-sqlite3` 构建工具仅用于编译或使用预编译产物），运行 `pnpm install --frozen-lockfile` 与 `pnpm build`，装配精简生产运行时（全部 6 个包 + `packages/st-compat/vendor/` + `packages/web/dist/` + `docs/`）；
   - `runtime` 阶段基于 `node:22-bookworm-slim`，仅复制精简运行时与非 root `node` 用户，声明 `VOLUME ["/app/data"]`、`EXPOSE 8787`、`HEALTHCHECK` 探测 `http://127.0.0.1:8787/api/health`，默认入口执行 `node packages/server/dist/cli.js --host 0.0.0.0 --port 8787 --db /app/data/dramaticer.db --channels /app/data/channels.yaml --images /app/data/images.yaml --media-dir /app/data/images`（未设置 `DRAMATICER_SERVER_PASSWORD` 时启动即硬拒绝，符合安全底线）。
3. **`docker-compose.yml`**：提供清晰可运行的 Compose 配置模板（挂载 `./data:/app/data`、透传 `DRAMATICER_SERVER_PASSWORD`、可选 `.env` 与端口映射）。
4. **验证测试**：添加自动化结构与契约测试检验 `Dockerfile`/`.dockerignore`/`docker-compose.yml` 完整性；若本机 Docker 引擎在线则实际执行 `docker build` 与容器健康检查冒烟验证。

## 验收项
- [x] `Dockerfile`、`.dockerignore`、`docker-compose.yml` 齐备且零私有数据/敏感信息（I2）。
- [x] 结构校验测试通过；若本机 Docker daemon 可用则完成实际 `docker build` + 容器 `/api/health` + 无密码拒绝启动验证。
- [x] `pnpm check` 全绿。

## Comments
- 完成：2026-12-06 新增 `.dockerignore`、多阶段非 root `Dockerfile`（复用 `scripts/stage-runtime.mjs --no-node`、`USER node`、`VOLUME ["/app/data"]`、`HEALTHCHECK` 与 7 包声明）、`docker-compose.yml` 与 `packages/server/test/docker-packaging.test.ts`（4/4，含按 Dockerfile `CMD` 实测 `0.0.0.0` 无密码硬拒绝、设密码后 `/api/health` 200 与 `/api/stories` 401）；本机 Docker Desktop daemon 未启动故走结构+运行时契约双验，`invariants`/`typecheck`/`lint`（1,346 文件）与全量单测（359 文件 / 2,932 单测）全绿。
