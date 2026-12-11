# syntax=docker/dockerfile:1.7
# Dramaticer 生产级多阶段 Docker 镜像
# - 非 root 运行（node 用户）
# - 所有持久化数据隔离在 /app/data 卷（dramaticer.db / .env / channels.yaml / images.yaml / images/）
# - 监听 0.0.0.0:8787 时强制校验 DRAMATICER_SERVER_PASSWORD（未设置则拒绝启动）

FROM node:22-bookworm-slim AS builder
WORKDIR /workspace

# 按需提供原生编译工具，确保无预编译二进制的平台（如 linux/arm64）也能构建 better-sqlite3
RUN apt-get update \
	&& apt-get install -y --no-install-recommends python3 make g++ \
	&& rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages/core/package.json packages/core/
COPY packages/protocol/package.json packages/protocol/
COPY packages/canon/package.json packages/canon/
COPY packages/visual-stage/package.json packages/visual-stage/
COPY packages/st-compat/package.json packages/st-compat/
COPY packages/eval/package.json packages/eval/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY scripts/stage-runtime.mjs ./scripts/stage-runtime.mjs
COPY docs ./docs
COPY README.md LICENSE GLOSSARY.md .env.example channels.example.yaml images.example.yaml ./

# 编译全部工作区包与前端，并装配扁平无符号链接的生产运行时（不重复拷贝宿主 node 二进制）
RUN pnpm build \
	&& node scripts/stage-runtime.mjs --out /app/runtime --skip-build --no-node

FROM node:22-bookworm-slim AS runtime
WORKDIR /app/runtime

ENV NODE_ENV=production \
	DRAMATICER_DATA_DIR=/app/data

# 安装 tini 用于 PID 1 信号转发与僵尸进程回收（配合 docker-compose init: true 或 docker run --init / tini）
RUN apt-get update \
	&& apt-get install -y --no-install-recommends tini \
	&& rm -rf /var/lib/apt/lists/* \
	&& mkdir -p /app/data \
	&& chown -R node:node /app

COPY --from=builder --chown=node:node /app/runtime /app/runtime

USER node
VOLUME ["/app/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
	CMD ["node", "-e", "const port = process.env.PORT || '8787'; const url = port === '8787' ? 'http://127.0.0.1:8787/api/health' : `http://127.0.0.1:${port}/api/health`; fetch(url).then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

ENTRYPOINT ["tini", "--", "node", "packages/server/dist/cli.js"]
CMD ["--host", "0.0.0.0", "--port", "8787", "--db", "/app/data/dramaticer.db", "--env", "/app/data/.env", "--channels", "/app/data/channels.yaml", "--images", "/app/data/images.yaml", "--media-dir", "/app/data/images", "--docs-root", "/app/runtime/docs", "--web", "/app/runtime/packages/web/dist"]
