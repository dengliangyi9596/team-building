# 团建游戏部署手册（TiDB）

## 1. 架构与边界

- 应用仍是单个 Node.js 进程，通过 `mysql2/promise` 连接池访问 TiDB。
- TiDB 使用外部独立实例。应用容器不保存数据库文件，也不运行数据库。
- 第一版只部署一个应用实例。Socket.IO 房间、页面操作权和倒计时调度仍依赖单进程；TiDB 不提供跨进程广播或页面锁。
- 数据库账号、密码、主机和 TLS 参数通过环境变量注入，不写入仓库。优先使用 `DATABASE_URL`，也支持离散的 `DB_*` 变量。
- 数据库迁移由独立命令执行，应用启动时只检查结构版本，不自动建表。

## 2. 准备 TiDB

需要从部署环境能够访问 TiDB 的 MySQL 协议端口，通常为 `4000`。建议创建独立数据库和两个账号：

```sql
CREATE DATABASE team_games CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE USER 'team_games_app'@'%' IDENTIFIED BY '替换为应用密码';
GRANT SELECT, INSERT, UPDATE, DELETE ON team_games.* TO 'team_games_app'@'%';

CREATE USER 'team_games_migrate'@'%' IDENTIFIED BY '替换为迁移密码';
GRANT ALL PRIVILEGES ON team_games.* TO 'team_games_migrate'@'%';
```

应用账号只负责业务 DML；结构迁移使用迁移账号或运维现有发布账号。生产环境通过 TLS 连接，证书校验保持开启，不配置跳过证书校验。

## 3. 环境变量

所有环境都必须注入不少于 32 字节的随机会话签名密钥：

```dotenv
AUTH_SECRET=使用openssl-rand-hex-32生成的随机值
```

推荐平台注入一个连接串：

```dotenv
DATABASE_URL=mysql://team_games_app:URL编码后的密码@tidb.example.com:4000/team_games?ssl=true&connection_limit=10&connect_timeout=5000
```

密码中的 `@`、`:`、`/`、`#`、`%` 等字符必须做 URL 编码。也可以拆分注入：

```dotenv
DB_HOST=tidb.example.com
DB_PORT=4000
DB_USER=team_games_app
DB_PASSWORD=替换为应用密码
DB_NAME=team_games
DB_CONNECTION_LIMIT=10
DB_CONNECT_TIMEOUT_MS=5000
DB_TLS=true
# DB_TLS_CA=/run/secrets/tidb-ca.pem
```

同时存在两种方式时，非空的 `DB_*` 字段覆盖连接串中的对应值。支持 `TIDB_*` 作为同义变量，但部署文档统一使用 `DATABASE_URL` 或 `DB_*`。变量内容包含密码，不得输出完整环境、提交仓库或写入公开日志。

其他运行配置：

- `AUTH_SECRET`：Cookie HMAC 签名密钥；生产环境缺少或不足 32 字节时应用拒绝启动。
- `PUBLIC_ORIGIN`：正式 HTTPS 地址，不带路径或末尾 `/`。
- `COOKIE_SECURE=true`。
- `TRUST_PROXY=true`。
- `ADMIN_USERNAME`、`ADMIN_PASSWORD`、`HOST_USERNAME`、`HOST_PASSWORD`：只用于初始化账号，密码至少 11 个字符。
- `HOST`、`PORT`：容器内默认 `0.0.0.0:3000`。

## 4. 构建与数据库迁移

本地或发布机构建：

```sh
npm ci
npm run typecheck
npm run build
```

首次部署或结构升级前，使用迁移账号执行：

```sh
npm run migrate
npm run db:check
```

DDL 位于仓库根目录 `migrations/`，按 `0001_initial_schema.sql`、后续递增编号文件执行。已发布的迁移文件不再修改；新增变更使用下一个编号文件。`npm run migrate` 会读取这些 SQL 文件并记录已执行版本。

容器环境：

```sh
docker compose run --rm --no-deps app node dist/server/cli.js migrate
docker compose run --rm --no-deps app node dist/server/cli.js check
```

迁移命令完成后才启动或升级应用。应用发现表结构版本不足会直接拒绝启动，避免带着错误结构提供请求。TiDB 的 DDL 不能按普通事务回滚，因此生产迁移必须由单一时点任务执行，不能由多个应用实例同时运行。

首次初始化账号和演练活动：

```sh
docker compose run --rm --no-deps app node dist/server/cli.js init
```

`init` 会先执行迁移，再创建管理员、可选主持人和一个独立演练活动。重复执行不会覆盖已有密码。

## 5. 启动应用与接入 Nginx

```sh
docker compose config --quiet
docker compose up -d --wait --wait-timeout 120
docker compose ps
docker compose logs --tail=100 app
```

`/api/health` 会实际执行 TiDB 连接探测。应用只绑定宿主机回环端口，由现有 Nginx 提供 HTTPS 和反向代理；参考 [Nginx 配置示例](deploy/nginx.conf.example)。

只运行一个应用实例。不要在活动进行中重启或升级；服务重启后，进行中的轮次会标记为中断，不会静默续算。

## 6. 备份与恢复

备份不再由应用内命令执行。根据 TiDB 的部署形态使用：

- **BR**：生产全量、增量备份及恢复的首选，备份到独立对象存储。
- **TiDB Cloud 备份/PITR**：按平台能力启用自动备份和时间点恢复。
- **Dumpling**：小规模发布前逻辑导出或跨环境抽样。

至少满足：

1. 活动前和发布前完成全量备份，并异机保存。
2. 定期在独立测试库执行恢复演练，记录恢复耗时。
3. 恢复后核对活动、参赛者、凭证状态、比赛、答案、领奖记录和题图数量。
4. 数据库导出包含工号和凭证摘要等敏感数据，访问权限与加密按公司数据规范管理。

应用层不提供数据库备份，也不能通过复制 TiKV 数据目录代替正式备份。

## 7. 发布、升级与回退

- 发布顺序：备份 → 迁移账号执行 DDL → 应用账号检查 → 构建镜像 → 启动单实例 → 冒烟验证。
- 改代码前先确认 TiDB 版本、账号权限、连接池和 TLS；不要依赖外键约束，业务完整性由事务、唯一索引和 `db:check` 保证。
- 不增加页面级数据库错误条或重试按钮；请求失败沿用现有统一错误处理。
- 若结构升级或启动失败，停止新实例并修正结构/配置；回退旧镜像前必须确认其与当前 TiDB 表结构兼容。
