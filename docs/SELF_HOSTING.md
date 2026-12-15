# Dramaticer 自托管与反向代理部署指南

本文面向希望在**家庭 NAS、Linux VPS 或独立服务器**上长期运行 Dramaticer Web 服务的用户，涵盖 Docker Compose 一键部署、HTTPS 反向代理模板（Nginx / Caddy / Cloudflare Tunnel）、安全加固与数据备份恢复。

---

## 1. 安全机制与部署原则

Dramaticer 默认遵循「本机回环优先、默认关闭暴露」原则，面向 Web 自托管内置以下安全加固：

| 机制 | 默认行为 | 说明 |
|---|---|---|
| **非回环强制密码** | 绑定非 `127.0.0.1`/`::1` 时强制要求 `DRAMATICER_SERVER_PASSWORD` | 未设置密码时服务端直接拒绝启动，杜绝无鉴权裸奔 |
| **持久化会话（30 天）** | 落盘于数据库同目录 `sessions.json`（`0600` 权限） | 仅保存随机 Token 的 SHA-256 哈希与过期时间，绝不存明文；容器或进程重启后登录状态保留，过期会话自动清理 |
| **主动登出吊销** | `POST /api/logout` | 立即从内存与磁盘吊销当前会话，并下发 `Max-Age=0` 清除浏览器 Cookie |
| **登录防暴力破解** | 单 IP 15 分钟内连续失败 10 次触发冷却 | 触发后返回 HTTP `429` 与 `Retry-After` 秒数；登录成功后自动清零该 IP 失败计数 |
| **同源 CSRF 防护** | 校验非只读请求的 `Origin` | 结合 `HttpOnly; SameSite=Strict` Cookie 阻断跨站状态变更请求 |
| **反向代理信任开关** | `DRAMATICER_TRUST_PROXY=false`（默认关闭） | 未开启时严格忽略 `X-Forwarded-*` 头防止伪造绕过；置于 HTTPS 反代后方时开启 `--trust-proxy` 或 `DRAMATICER_TRUST_PROXY=true` |

> **重要安全前提**：只有在确认上游反向代理会覆盖/规范化 `X-Forwarded-*` 头，且 **Dramaticer 的 `8787` 端口不直接暴露给公网**（例如仅绑定 `127.0.0.1:8787` 或通过防火墙封禁外部直连）时，才应开启 `DRAMATICER_TRUST_PROXY=true`。

---

## 2. Docker Compose 部署（单机 / NAS / VPS 推荐）

仓库内置多阶段、非 root（`node` 用户，UID `1000`）、数据卷隔离与 `/api/health` 健康检查的生产级 [`Dockerfile`](../Dockerfile) 与 [`docker-compose.yml`](../docker-compose.yml)。

### 2.1 准备目录与强密码

```bash
git clone https://github.com/Theater-ahyeon/Dramaticer.git
cd Dramaticer

# 生成高强度随机访问密码（建议至少 20 位）
openssl rand -base64 24
```

在仓库根目录创建 `.env`（该文件已被 `.gitignore` 忽略，不会被提交）：

```dotenv
# 必填：Web 登录访问密码
DRAMATICER_SERVER_PASSWORD=请替换为上面生成的随机强密码

# 若通过 Nginx / Caddy / Cloudflare Tunnel 等 HTTPS 反代访问，设为 true；
# 仅局域网直连 HTTP 访问时保持 false
DRAMATICER_TRUST_PROXY=true

# 可选：宿主机映射端口与时区
DRAMATICER_PORT=8787
TZ=Asia/Shanghai
```

### 2.2 调整端口绑定与数据目录权限

1. **防绕过反代（VPS / 公网强烈建议）**：如果反代与容器在同一台机器上，请将 `docker-compose.yml` 中的端口映射改为仅回环监听：
   ```yaml
   ports:
     - "127.0.0.1:${DRAMATICER_PORT:-8787}:8787"
   ```
   如仅在家庭内网 NAS 直连使用，则保留默认的 `"${DRAMATICER_PORT:-8787}:8787"` 即可。
2. **NAS 挂载目录权限**：容器内以 UID/GID `1000:1000` 运行。首次启动前先创建并授权挂载目录，避免只读报错：
   ```bash
   mkdir -p ./data
   chown -R 1000:1000 ./data
   ```

### 2.3 启动与验证

```bash
# 首次构建并后台启动
docker compose up -d --build

# 查看运行状态与健康检查（正常应显示 healthy）
docker compose ps

# 本机验证健康接口（无需登录）
curl -fsS http://127.0.0.1:8787/api/health
```

启动后通过你的反代 HTTPS 域名（或内网 `http://<NAS-IP>:8787`）打开页面，输入 `DRAMATICER_SERVER_PASSWORD` 登录，随后在**「设置 · 模型与渠道」**填入模型 API Key 即可开始使用。所有密钥与渠道配置都会安全保存在 `./data/.env` 与 `./data/channels.yaml` 中。

---

## 3. Linux VPS 直接运行（无 Docker / systemd）

如希望在宿主机直接运行 Node.js（要求 **Node.js ≥ 22.19** 与 **pnpm 10.32+**）：

```bash
git clone https://github.com/Theater-ahyeon/Dramaticer.git /opt/dramaticer
cd /opt/dramaticer
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

创建独立环境文件 `/opt/dramaticer/data/service.env`（权限设为 `0600`）：

```dotenv
DRAMATICER_SERVER_PASSWORD=请替换为高强度随机密码
DRAMATICER_TRUST_PROXY=true
```

参考 `/etc/systemd/system/dramaticer.service`：

```ini
[Unit]
Description=Dramaticer Narrative Runtime Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=dramaticer
Group=dramaticer
WorkingDirectory=/opt/dramaticer
EnvironmentFile=/opt/dramaticer/data/service.env
ExecStart=/usr/bin/node /opt/dramaticer/packages/server/dist/cli.js \
  --host 127.0.0.1 \
  --port 8787 \
  --trust-proxy \
  --db /opt/dramaticer/data/dramaticer.db \
  --env /opt/dramaticer/data/.env \
  --channels /opt/dramaticer/data/channels.yaml \
  --images /opt/dramaticer/data/images.yaml \
  --media-dir /opt/dramaticer/data/images
Restart=on-failure
RestartSec=5
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
```

启用服务：

```bash
sudo chmod 600 /opt/dramaticer/data/service.env
sudo systemctl daemon-reload
sudo systemctl enable --now dramaticer
```

---

## 4. HTTPS 反向代理完整模板

Dramaticer 的正文生成、创世工坊与助手对话均采用 **SSE（Server-Sent Events）** 实时流式推送。服务端已在所有 SSE 响应头中附带 `X-Accel-Buffering: no` 与定期心跳，但反向代理层仍需满足三项关键配置：

1. **关闭响应缓冲**（否则流式正文会整段卡住、最后一次性弹出）；
2. **拉长上游读取超时**（建议 `600s`，防止开启高档思考或长程规划时被反代提前断开）；
3. **放宽请求体体积上限**（角色卡导入上限 `25 MB`，在线完整备份恢复上限 `512 MB`）；
4. **正确透传转发头**并开启 Dramaticer 的 `DRAMATICER_TRUST_PROXY=true`（或 `--trust-proxy`）。

以下示例统一使用占位域名 `story.example.com` 与本机上游 `127.0.0.1:8787`，请替换为你的实际域名。

### 4.1 Nginx

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name story.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name story.example.com;

    ssl_certificate     /etc/letsencrypt/live/story.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/story.example.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_session_timeout 1d;
    ssl_session_cache   shared:DramaticerTLS:10m;

    # 允许上传大型角色卡与完整备份压缩包（按需可下调至 64m）
    client_max_body_size 512m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;

        # 保持长连接并正确透传外部 Host / 协议 / 真实客户端 IP
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        # 直面公网的单层 Nginx 建议用 $remote_addr 覆盖，防客户端伪造 X-Forwarded-For 首跳绕过限流；
        # 若前方还有可信 CDN 并配置了 real_ip_header，再改为 $proxy_add_x_forwarded_for。
        proxy_set_header X-Forwarded-For $remote_addr;

        # 关键：关闭缓冲与缓存，确保 SSE 逐字流式输出不卡顿
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;

        # 长思考与大文件备份恢复需要较长超时
        proxy_connect_timeout 30s;
        proxy_send_timeout 600s;
        proxy_read_timeout 600s;
    }
}
```

配置完成后执行 `sudo nginx -t && sudo systemctl reload nginx`。

### 4.2 Caddy（自动 HTTPS · 最省心）

Caddy 会自动申请并续期 TLS 证书，同时自动设置 `X-Forwarded-Proto`、`X-Forwarded-Host` 与 `X-Forwarded-For`：

```caddyfile
story.example.com {
    # 允许完整备份上传（角色卡导入仅需 25MB，可按需缩小）
    request_body {
        max_size 512MB
    }

    reverse_proxy 127.0.0.1:8787 {
        # 立即刷新每个 SSE 分片，不等待缓冲区填满
        flush_interval -1

        transport http {
            read_timeout 600s
            write_timeout 600s
        }
    }
}
```

重载生效：`sudo caddy reload --config /etc/caddy/Caddyfile`。

### 4.3 Cloudflare Tunnel（免公网 IP / 家庭 NAS 穿透）

适用于没有公网 IP 的家庭宽带或 NAS，无需在路由器开放入站端口：

1. 在 Dramaticer 侧开启 `DRAMATICER_TRUST_PROXY=true`，并将容器端口绑定在 `127.0.0.1:8787:8787`（或与 `cloudflared` 共用同一 Docker 内部网络）。
2. 使用命令行配置 `~/.cloudflared/config.yml`（或在 Cloudflare Zero Trust 控制台添加 Public Hostname）：
   ```yaml
   tunnel: <你的-Tunnel-UUID>
   credentials-file: /etc/cloudflared/<你的-Tunnel-UUID>.json

   ingress:
     - hostname: story.example.com
       service: http://127.0.0.1:8787
       originRequest:
         noHappyEyeballs: true
         keepAliveTimeout: 90s
         connectTimeout: 30s
     - service: http_status:404
   ```
3. **Cloudflare 注意事项**：
   - Cloudflare 会自动透传 `X-Forwarded-Proto: https` 与 `X-Forwarded-For`，开启 `DRAMATICER_TRUST_PROXY=true` 后服务端会自动下发 `Secure` Cookie 并按访客真实 IP 限流。
   - 如使用 Cloudflare Free 套餐，单次 HTTP 上传受平台约 `100 MB` 上限限制；大型完整备份恢复建议改在局域网或本机执行。
   - Dramaticer 的 SSE 流内置心跳保活，可正常穿越 Cloudflare 的空闲连接超时；建议在 Cloudflare 缓存规则中对 `/api/*` 保持绕过缓存（Bypass Cache）。

---

## 5. 参数与环境变量速查

### 5.1 服务端环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `DRAMATICER_SERVER_PASSWORD` | 空（仅允许回环） | Web 访问密码；监听非回环地址时必填 |
| `DRAMATICER_TRUST_PROXY` | `false` | 设为 `1` 或 `true` 时启用反向代理头解析（命令行 `--trust-proxy` / `--no-trust-proxy` 优先级高于环境变量） |
| `DRAMATICER_PORT` | `8787` | `docker-compose.yml` 宿主机映射端口 |
| `TZ` | `Asia/Shanghai` | 容器时区 |

### 5.2 `dramaticer-serve` 常用启动参数

```bash
dramaticer-serve \
  [--host <地址>] [--port <端口>] [--trust-proxy | --no-trust-proxy] \
  [--db <SQLite路径>] [--env <.env路径>] \
  [--channels <channels.yaml路径>] [--images <images.yaml路径>] \
  [--media-dir <媒体目录>] [--docs-root <文档目录>] [--web <前端静态目录>]
```

---

## 6. 密码轮换与会话管理

- **定期更换或泄露应急**：修改 `.env` 中的 `DRAMATICER_SERVER_PASSWORD`，删除 `./data/sessions.json` 并重启服务（`docker compose restart dramaticer`），即可立即强制所有已登录设备重新输入新密码。
- **单个设备退出登录**：在浏览器发起 `POST /api/logout`（同源携带当前 Cookie），服务端会立即从 `sessions.json` 中删除该会话哈希并下发 `Max-Age=0` 清除 Cookie。
- **反代触发 429 冷却**：同一客户端 IP 在 15 分钟内连续输错密码 10 次后，`/api/login` 会返回 `429 Too Many Requests` 与 `Retry-After` 响应头，等待冷却结束或修正密码后即可恢复。

---

## 7. 数据目录与备份恢复

容器内 `/app/data`（对应宿主机 `./data`）保存全部运行数据：

| 文件 / 目录 | 内容说明 | 是否需要备份 |
|---|---|---|
| `dramaticer.db`（及 `-wal` / `-shm`） | 全部故事、不可变楼层树、记忆台账、走向与设定 | **必须** |
| `images/` | 角色卡封面、立绘与生成的剧情插图 | **建议** |
| `.env`、`channels.yaml`、`images.yaml` | 模型 API Key、渠道与生图配置 | **建议（妥善加密保存）** |
| `sessions.json` | 仅保存活跃登录会话的 SHA-256 哈希与过期时间 | 不必备份（丢失仅需重新登录） |

### 7.1 在线热备份（推荐 · 零停机）

Dramaticer 内置无锁在线备份接口，可直接在网页「设置」中一键下载，也可通过带 Cookie 的定时脚本拉取：

- **轻量数据库备份（仅 SQLite）**：`GET /api/backup?mode=light`
- **完整归档备份（SQLite + 全部媒体图片）**：`GET /api/backup?mode=full`

在线备份内部使用 SQLite 安全备份接口，不会因为 WAL 写入导致备份文件损坏。

### 7.2 离线整目录备份与版本升级

如需直接打包宿主机 `./data` 目录，**务必先优雅停服**（Dramaticer 收到 `SIGTERM` 时会自动执行 `PRAGMA wal_checkpoint(TRUNCATE)` 将 WAL 日志刷回主库文件）：

```bash
# 1. 优雅停服并等待 SQLite checkpoint 完成
docker compose stop dramaticer

# 2. 打包归档（排除临时会话哈希文件）
tar --exclude='sessions.json' -czf "dramaticer-data-$(date +%F).tar.gz" ./data

# 3. 重新启动
docker compose start dramaticer
```

版本升级流程：

```bash
git pull
docker compose up -d --build
```

跨数据库版本升级时，服务端不会自动备份或自动迁移旧库，启动会拒开并提示使用包内迁移入口生成新库。迁移前先备份 `data/`，输出必须是尚不存在的新文件，成功后用新库启动。`.sqlite.bak` 只在恢复备份时由 `.pre-restore-*.sqlite.bak` 安全快照产生。

---

## 8. 常见问题排查

### 提交或登录提示 `403 请求来源不被允许`

- 原因：浏览器发送的 `Origin`（如 `https://story.example.com`）与 Dramaticer 收到的内部 `Host`（如 `127.0.0.1:8787`）不一致。
- 解决：
  1. 确认已开启 `DRAMATICER_TRUST_PROXY=true`（或启动参数 `--trust-proxy`）；
  2. 确认反向代理正确设置了 `X-Forwarded-Host`（或 `Host $host`）与 `X-Forwarded-Proto $scheme`。

### HTTPS 下登录返回 204，但刷新后又退回登录页

- 原因：反代未透传 `X-Forwarded-Proto: https` 或浏览器端协议与 Cookie 域不匹配。
- 解决：确认开启 `DRAMATICER_TRUST_PROXY=true`，并用浏览器开发者工具检查 `/api/login` 响应头中的 `Set-Cookie` 是否包含 `HttpOnly; SameSite=Strict; Path=/; Max-Age=...; Secure`。

### 多人或正常用户误触 `429 登录失败次数过多`

- 原因：未开启 `DRAMATICER_TRUST_PROXY=true` 时，所有经反代进入的请求在服务端看来都来自同一个反代内网 IP（如 `127.0.0.1`），导致所有客户端共享同一限流桶。
- 解决：开启 `DRAMATICER_TRUST_PROXY=true`，并确认反代在 `X-Forwarded-For` 中正确写入真实客户端 IP。

### 写作正文卡顿很久后整段一次性出现

- 原因：反代开启了响应缓冲，把 SSE 分片攒满才发给浏览器。
- 解决：Nginx 配置 `proxy_buffering off;`；Caddy 配置 `flush_interval -1`；若前方还有 CDN，确保对 `/api/*` 关闭缓冲与缓存。
