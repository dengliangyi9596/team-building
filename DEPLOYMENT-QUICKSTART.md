# 团建游戏 · TiDB 快速部署

适用于全新 TiDB 数据库和单个应用实例。应用通过环境变量注入数据库账号；数据库由现有 TiDB 平台提供，不在本仓库 Compose 中启动。

## 1. 准备环境

- TiDB 中创建独立数据库 `team_games`，字符集 `utf8mb4`，排序规则 `utf8mb4_bin`。
- 为应用创建账号并授予该库 `SELECT, INSERT, UPDATE, DELETE`。
- 为迁移创建单独账号或使用发布账号授予该库 DDL 权限。
- 确保应用主机可访问 TiDB 的 MySQL 协议端口，生产连接启用 TLS。
- 应用主机安装 Docker Engine、Compose v2，并继续复用现有 Nginx 提供 HTTPS。

## 2. 注入环境变量

先注入不少于 32 字节的 Cookie 签名密钥：

```dotenv
AUTH_SECRET=使用openssl-rand-hex-32生成的随机值
```

推荐使用平台注入连接串：

```dotenv
DATABASE_URL=mysql://team_games_app:URL编码后的密码@tidb.example.com:4000/team_games?ssl=true&connection_limit=10&connect_timeout=5000
```

也可以注入离散字段：

```dotenv
DB_HOST=tidb.example.com
DB_PORT=4000
DB_USER=team_games_app
DB_PASSWORD=替换为应用密码
DB_NAME=team_games
DB_TLS=true
DB_CONNECTION_LIMIT=10
DB_CONNECT_TIMEOUT_MS=5000
```

同时设置时，非空 `DB_*` 字段覆盖连接串。密码不得写入仓库、日志或部署说明。

其他配置：

```dotenv
PUBLIC_ORIGIN=https://games.example.com
IMAGE_TAG=release-001
APP_PORT=3000
ADMIN_USERNAME=admin
ADMIN_PASSWORD=至少11字符的初始化密码
```

## 3. 迁移、初始化、启动

```sh
cd /srv/team-games
chmod 600 .env
timeout -k 5s 20s docker compose config --quiet
timeout -k 15s 15m docker compose build app
timeout -k 10s 90s docker compose run --rm --no-deps app node dist/server/cli.js migrate
timeout -k 10s 90s docker compose run --rm --no-deps app node dist/server/cli.js check
timeout -k 10s 90s docker compose run --rm --no-deps app node dist/server/cli.js init
timeout -k 10s 180s docker compose up -d --wait --wait-timeout 120
docker compose ps
```

`migrate` 只允许发布任务执行；`init` 创建管理员和独立演练活动，重复执行不会覆盖已有密码。`/api/health` 会检查 TiDB 连接。

建表 DDL 位于 `migrations/0001_initial_schema.sql`；后续结构变化新增递增编号的 SQL 文件，不修改已发布文件。

## 4. Nginx 与验收

按 [Nginx 示例](deploy/nginx.conf.example) 配置域名和 WebSocket 代理，检查后按运维流程加载。验收：

```sh
curl --fail --show-error --silent --connect-timeout 5 --max-time 10 \
  https://games.example.com/api/health
```

随后验证管理员登录、工号入场、主持人控场、实时答题、大屏同步和重启中断行为。

## 5. 注意事项

- 只运行一个应用实例；TiDB 不替代 Socket.IO 跨实例广播。
- 活动和升级前使用 BR、TiDB Cloud 备份/PITR 或 Dumpling 完成可恢复备份，并异机保存。
- 活动进行中不要升级或重启。
- 全新部署先执行 `migrate` 与 `check`，再执行 `init`；不要跳过结构版本检查直接启动应用。
