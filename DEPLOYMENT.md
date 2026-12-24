# 一起玩 · 团建小游戏：运维部署手册

仅需首次部署步骤时，请看 [简明部署说明](DEPLOYMENT-QUICKSTART.md)；本文保留完整的迁移、备份恢复和维护流程。

本文对应当前仓库中的 `Dockerfile`、`compose.yaml`、`deploy/nginx.conf.example` 和服务端实现，可直接随源码交给运维。运维已提供 Nginx，当前方案为：**复用现有 Nginx 提供 HTTPS 和反向代理，Docker Compose 只运行一个应用实例，SQLite 使用数据卷**。不需要 Caddy，仓库已移除其配置和服务。

默认按 **Nginx 直接运行在应用同一宿主机**编写；如果 Nginx 在容器中或另一台服务器，先由运维确认接入网络，再按第 12 节调整，不能直接把回环地址当成远程上游。

## 1. 先说结论：数据库怎么部署

**不需要另装 MySQL、PostgreSQL 或 Redis，不需要创建数据库账号，也没有要手工执行的 SQL 文件。**

- 数据库是 SQLite，容器内默认路径为 `/app/data/games.sqlite`。
- `init` 命令打开数据库时自动创建文件和当前表结构，同时创建管理员及演练活动；应用启动也会确保当前表结构存在。
- 数据保存在命名卷中，不随应用容器重建而丢失。上传的题图也在数据库中。
- 当前结构版本记录在 `migrations` 表，当前代码写入版本 `1`、`2`；这是当前建表实现，不代表支持任意历史版本自动升级、降级。
- **应用只能单实例运行。** 不要执行 `--scale app=2`，不要使用 PM2 cluster、多 Node worker、多个 Pod 共享同一数据库。控场连接与定时状态包含进程内数据，不是多副本架构。

首次全新部署的核心动作就是：**配置 `.env` → 构建镜像 → 执行一次初始化 → 启动应用 → 接入现有 Nginx → 验收**。如果要迁移已有活动，先看第 8 节，不要把本机测试库直接当成新生产库。

## 2. 运维与业务方交接清单

上线前双方填写并确认：

| 项目 | 要求 |
| --- | --- |
| 部署服务器 | Linux，使用持久化本地磁盘；不要把 SQLite 数据卷放到 NFS、SMB 或临时盘 |
| 访问域名 | 例如 `games.example.com`，独立域名根路径，不部署到 `/games/` 等子路径 |
| 网络范围 | 公网还是内网，由业务方确认；所有参赛手机和投屏电脑都须能访问 |
| Nginx / HTTPS | 确认 Nginx 所在位置，复用运维现有证书及续期流程，手机须信任证书 |
| 应用版本 | 每次交付使用独立 `IMAGE_TAG`，例如 `release-001`；同时记录源码包版本或校验值 |
| 初始账号 | 管理员、可选独立主持人账号；密码通过安全渠道交付 |
| 现有数据 | 明确“全新建库”还是“迁移已有活动”，不能由运维自行决定 |
| 备份 | 指定异机存储位置、访问权限、保留周期和恢复责任人 |
| 上线窗口 | 活动前完成部署和彩排；比赛中禁止升级、重启或恢复 |
| 验收人 | 运维负责基础设施；组织者负责正式名单、题库、手机与现场流程验收 |

资源可先按 **2 核 / 4GB 内存、至少 10GB 可用磁盘**准备，这是部署起点，不是容量承诺；源码构建、镜像、备份和题图会额外占用空间。以目标服务器和现场彩排结果为准。

交付文件应包含：

```text
Dockerfile
compose.yaml
deploy/nginx.conf.example
.dockerignore
.env.example
package.json
package-lock.json
tsconfig.json
tsconfig.server.json
vite.config.ts
src/
web/
DEPLOYMENT.md
README.md
TESTING.md
QUIZ-PACK.md
```

不要把开发机的 `.env`、`data/`、`node_modules/`、`dist/`、`test-results/` 混入源码包。迁移需要的数据库应单独制作一致性备份、安全传输。

## 3. 服务器准备

以下示例统一将源码放到 `/srv/team-games`，由运维创建目录并授予部署账号适当权限。目录和备份目录不要作为静态网站目录公开。

服务器需要：

- Docker Engine、支持 `up --wait` 的 Compose v2，以及 GNU `timeout`。
- 域名 DNS 正确指向服务器；如配置了 IPv6，IPv6 也必须可达。
- 公网 TCP 80、443 继续由现有 Nginx 管理，不要求腾出端口；本项目 Compose 不发布 80/443。
- 应用默认仅发布 `127.0.0.1:3000`。先检查本机端口是否被占用；需要其他端口时使用 `.env` 的 `APP_PORT`，并同步修改 Nginx 上游。
- 使用受支持并已更新安全补丁的 Docker Engine，仍须核对宿主机防火墙及端口实际可达范围，不把回环绑定当成唯一的访问控制。
- 能拉取 `node:22.22.1-bookworm-slim`；构建时能访问 Debian 软件源和 npm 源。离线环境需提前准备镜像及依赖，不要临时改动锁文件。
- 服务器启用时间同步，磁盘空间和 Docker 存储空间充足。

只使用容器部署时，宿主机不需要安装 Node.js 或 SQLite 命令行。Node.js 和 SQLite 驱动均在应用镜像中。

检查：

```sh
cd /srv/team-games
docker version
docker compose version
timeout --version
timeout -k 5s 15s docker info
df -h
```

**不要停止、替换现有 Nginx，也不要覆盖全局 `nginx.conf` 或其他站点。** 只为本项目新增独立站点，由运维完成配置校验和受控平滑加载，详见第 12 节。

本文的长操作使用外部超时。超时或客户端异常退出后，Docker 服务端的构建、一次性容器或已启动服务仍可能存在；先核对精确任务和状态，再决定终止或重试，不能直接重复执行。

## 4. 配置生产环境

可以安全复制本地 `.env` 到服务器并沿用账号密码，只在服务器副本中调整正式访问地址；不要修改仍用于本机演练的原文件。已有 `.env` 时不要重新生成或覆盖。

仅没有 `.env`、需要首次创建时执行：

```sh
cd /srv/team-games
cp -n .env.example .env
chmod 600 .env
```

用编辑器配置以下字段，域名和密码都必须替换：

```dotenv
PUBLIC_ORIGIN=https://games.example.com
IMAGE_TAG=release-001
APP_PORT=3000
ADMIN_USERNAME=admin
ADMIN_PASSWORD='替换为独立的随机强密码'
HOST_USERNAME=host
HOST_PASSWORD='替换为另一组独立的随机强密码'
```

- 密码程序下限为 11 个字符，交付建议至少 20 个字符；没有默认密码。示例文本不能当作正式密码。
- 主持人账号可选，不需要时设置 `HOST_PASSWORD=`。管理员与主持人必须使用不同用户名，建议使用不同密码。
- 使用单引号包住包含 `$`、`#` 等字符的密码，避免环境文件插值或注释产生歧义；密码本身包含引号时按 Compose 环境文件规则处理。
- `PUBLIC_ORIGIN` 填用户实际访问的完整 HTTPS 来源，例如 `https://games.example.com`，不带路径、查询参数、片段或末尾 `/`；如使用非标准 HTTPS 端口，需包含外部端口。二维码、Cookie 和请求来源校验都依赖这个地址，Nginx 也须提供相同来源。无需额外配置域名变量。
- `APP_PORT` 仅决定宿主机回环端口，默认 `3000`，容器内仍是 `3000`；Nginx 上游端口必须与它一致。它不会自动替换 Nginx 示例中的端口。
- 默认 Compose **直接读取 `.env` 中的 `PUBLIC_ORIGIN`**，不再根据另一个变量拼接，并固定 `COOKIE_SECURE=true`、`TRUST_PROXY=true`。沿用本地配置时，必须将其中的 HTTP 局域网/localhost 地址换成正式 HTTPS 地址；未修改会被现有生产启动校验拒绝。
- `.env.example` 中的 `HOST`、`PORT`、`DATABASE_PATH`、`COOKIE_SECURE`、`TRUST_PROXY` 用于本机直接运行；**默认 Compose 不会将这些同名 `.env` 字段直接透传到容器**。容器默认监听 `0.0.0.0:3000`，数据库使用 `/app/data/games.sqlite`。需要改变时应修改或覆盖 Compose 对应配置，不能只改 `.env`。
- 不要把真实 `.env` 发进群聊、工单附件或提交 Git；Docker 权限人员可以查看容器环境，应限制权限。

校验配置：

```sh
timeout -k 5s 20s docker compose config --quiet
```

成功时通常没有输出，退出码为 0。Compose 会拒绝缺失或为空的 `PUBLIC_ORIGIN`；语法校验不负责检查 HTTPS 或域名可达性，这些须在生产启动及后续验收中检查。排障时不要随意贴出完整 `docker compose config`，展开结果会包含密码。

## 5. 首次全新部署

本节仅适用于全新数据库。源码已按第 2 节交付到 `/srv/team-games`，且第 4 节配置已完成。

### 5.1 构建应用镜像

```sh
cd /srv/team-games
timeout -k 15s 15m docker compose build app
```

构建会安装锁定依赖、执行前后端类型检查、构建前端及编译服务端，再剔除开发依赖。`better-sqlite3` 包含原生模块，Dockerfile 已在构建阶段准备 Python、make 和 g++。不要直接复制其他系统或 CPU 架构的 `node_modules`。

构建失败时停止本次发布，检查构建输出与网络；不要跳过失败的检查继续上线。

### 5.2 初始化账号及演练活动

```sh
timeout -k 10s 90s docker compose run --name team-games-init-release-001 --rm --no-deps app node dist/server/cli.js init
```

成功时打印管理员名称、管理入口和演练入口。初始化包含：

- 自动创建 SQLite 文件和当前表结构。
- 创建 `.env` 指定的管理员，及配置了密码的主持人账号。
- 创建独立演练活动与虚拟工号 `0001`—`0030`。

**再次执行不会清空数据，也不会覆盖同名账号的已有密码。修改 `.env` 后重启或重跑 `init`，都不等于修改已有账号密码。当前没有改密界面或改密 CLI，改密须另行安排受控维护，不要删除数据库来解决。**

初始化非正常结束时，先检查这次明确命名的容器：

```sh
docker ps -a --filter name=team-games-init-release-001
```

如仍在运行，核对命令、镜像和挂载目录后，仅停止该容器：

```sh
docker stop --time 10 team-games-init-release-001
docker ps -a --filter name=team-games-init-release-001
```

确认已退出后才能重试。正常成功且启用了 `--rm` 时，该一次性容器会被移除。

### 5.3 启动应用并接入现有 Nginx

```sh
timeout -k 10s 180s docker compose up -d --wait --wait-timeout 120
docker compose ps
docker compose logs --tail=100 app
```

预期：

- `app` 处于运行且健康状态。
- Compose 中只有 `app`，应用仅映射宿主机回环端口，不占用 80/443；没有数据库网络端口。

同宿主机上先检查应用，若修改了 `APP_PORT`，下列端口也相应替换：

```sh
curl --fail --show-error --silent --connect-timeout 5 --max-time 10 http://127.0.0.1:3000/api/health
```

然后由运维按第 12 节配置 Nginx：替换域名、证书路径与上游端口，先运行 `nginx -t`，通过后按现有运维流程平滑加载。不需要新增 Nginx 容器或 Caddy，也不自动修改现有网关。

`up` 返回失败或超时不表示所有容器已停止，也不意味着回退完成。先用 `ps` 和限量日志核查，不要在未确认状态时再次启动一套。

### 5.4 从用户网络验证 HTTPS

将下面 HTTPS 地址替换成实际 `PUBLIC_ORIGIN`，不要使用 `curl -k` 跳过证书校验：

```sh
curl --fail --show-error --silent --connect-timeout 5 --max-time 10 https://games.example.com/api/health
```

预期返回：

```json
{"ok":true,"service":"team-games"}
```

随后浏览器访问：

```text
https://games.example.com/admin
```

健康接口仅说明 HTTP 服务能响应，不校验登录、完整业务、手机传感器或数据库恢复结果，不能单独作为上线通过依据。

## 6. 数据目录、日志与日常检查

默认 Compose 项目名为 `team-games`。未使用 `-p`、`COMPOSE_PROJECT_NAME` 或自定义卷名时，对应关系如下：

| 实际命名卷 | 容器挂载 | 保存内容 |
| --- | --- | --- |
| `team-games_game-data` | `app:/app/data` | SQLite、WAL/SHM 及恢复时新建的数据子目录 |
| `team-games_game-backups` | `app:/app/backups` | 一致性备份、恢复前归档 |

不要随意更改项目名，否则可能接入另一套空卷，表现为“账号和活动消失”。持久化应依赖这些卷，而不是容器可写层。应用按镜像内 `node` 用户运行，默认创建的空命名卷应在目标机验证写权限；若改为宿主目录挂载，必须另外匹配容器用户权限，不要直接 `chmod 777`。

日常只读检查：

```sh
docker compose ps
docker compose logs --tail=200 app
docker system df
df -h
```

应用容器配置日志轮转，最多 3 个约 10MB 的日志文件；Nginx 日志及证书续期沿用运维现有管理。日志不替代数据库备份。避免长期 `logs -f` 无人值守；确需跟随时设置外部时限并在结束后退出。

监控至少关注 HTTPS 健康检查、容器状态及重启次数、CPU/内存、持久卷所在磁盘空间、最近备份时间与备份异机复制结果。当前没有内置备份定时任务，也没有自动恢复功能，须由运维另行纳管。

## 7. 一致性备份

至少在首次配置验收后、正式活动前、升级前、活动结束后各备份一次。比赛中不要安排高负载备份作业；备份频率和保留周期由双方确认。

示例备份名 `before-release-001.sqlite` 必须每次唯一；CLI 会拒绝覆盖已有文件。

```sh
cd /srv/team-games
umask 077
mkdir -p /srv/team-games/backups
timeout -k 10s 120s docker compose exec -T app sh -c 'umask 077; exec node dist/server/cli.js backup /app/backups/before-release-001.sqlite'
docker compose cp app:/app/backups/before-release-001.sqlite /srv/team-games/backups/before-release-001.sqlite
chmod 600 /srv/team-games/backups/before-release-001.sqlite
docker compose exec -T app sha256sum /app/backups/before-release-001.sqlite
sha256sum /srv/team-games/backups/before-release-001.sqlite
```

核对容器内和宿主机文件校验值一致，再通过批准的渠道复制到异机备份存储，并复核校验值。

- 数据库包含工号、姓名、成绩、领奖记录、账号密码摘要、凭证摘要及上传题图，应按敏感数据管理。
- **不能直接复制正在写入的 `games.sqlite` 主文件充当备份，也不能忽略 WAL。** 上述 CLI 使用 SQLite 一致性备份接口。
- 后台 CSV、JSON 导出不是完整数据库备份；JSON 不包含上传图片二进制，不能据此恢复完整系统。
- 同服务器的备份卷和 `backups/` 目录都不是异机备份，不能防范整机或磁盘丢失。
- 备份 CLI 超时后，远端容器内进程可能仍未退出；先用 `docker compose top app` 核对这次备份进程，处理并确认结束后再重试。失败产生的文件不得作为已验收备份使用。

## 8. 是否迁移开发机的已有活动

此项必须由业务方明确选择：

**方案 A：全新生产环境。** 按第 5 节初始化。业务方登录后创建正式活动，导入正式名单，重新配置和审核题库。默认演练活动不等于正式活动。

**方案 B：保留已有活动、配置、题图和记录。** 在源环境通过 `npm run backup -- /绝对路径/唯一文件名.sqlite` 或第 7 节容器命令制作一致性备份。源端直接运行 CLI 时，须在正确项目目录确认 `.env` 的 `DATABASE_PATH` 指向源库；使用 `timeout -k 10s 120s` 包住备份命令。

将该备份安全传到目标机，并按第 10 节恢复到新的数据子目录，不执行全新账号初始化来替代迁移。源备份必须与交付源码兼容，迁移切换期间暂停源端写入，避免源端在备份后继续产生未迁移的数据。

迁移注意：

- 数据库中的原管理员和密码会保留；目标机 `.env` 里的新密码不会自动覆盖。
- 从局域网 IP 或旧域名切换到正式域名后，浏览器 Cookie 不会自动迁移；旧名单中工号仍可能是“已领取”。
- 需要换浏览器或换域名重新入场时，由管理员按业务确认清除相应凭证，不要批量删除参赛者或清空数据库。
- 用于彩排的工号、成绩、已领取状态和获奖记录也会一起迁入，不能默认是干净生产数据。
- 切换域名后重新生成参与二维码；大屏访问使用后台生成的只读专属链接。

## 9. 升级与回退

### 升级

1. 与组织者确认没有进行中比赛，进入维护窗口，停止后台变更和新入场。比赛存在时不要继续。
2. 记录当前源码版本、镜像标签、Compose 配置、数据库路径及卷名；保留旧镜像和安全保存的配置。
3. 按第 7 节备份，校验并异机保存。不要跳过备份直接升级。
4. 更新交付源码，保留 `.env`、数据卷和已有 `compose.override.yaml`；将 `IMAGE_TAG` 改为从未使用的新标签，例如 `release-002`。
5. 校验、构建并切换：

```sh
timeout -k 5s 20s docker compose config --quiet
timeout -k 15s 15m docker compose build app
timeout -k 10s 180s docker compose up -d --wait --wait-timeout 120
docker compose ps
docker compose logs --tail=100 app
```

6. 检查 HTTPS、登录、活动、名单、题图、比赛和领奖记录；完成手机与大屏的演练后再开放。

本项目不是无损滚动升级架构。即使 Compose 自动重启成功，连接也会中断；正在开放或倒计时的轮次会在重启后标为中断，须由主持人确认作废并重新准备，不会自动接着算。

### 回退

- 不要假定旧代码能直接打开已被新代码写入的数据库。默认按“旧源码/镜像 + 对应升级前备份 + 对应配置”成套恢复。
- 先停服务，按第 10 节保留当前库，再将对应备份恢复到新的目录，使用匹配镜像启动；未经核对不要对旧标签重新构建，以免覆盖旧镜像。
- 恢复备份会丢弃备份时点之后的业务变更，必须由组织者确认影响；不能把还原数据库当成普通重启。

## 10. 数据恢复操作

本节也适用于第 8 节的已有活动迁移。以下示例将备份恢复到 `/app/data/restore-001/games.sqlite`，**不会覆盖原数据库或混用原来的 WAL/SHM**。

每次恢复使用新的目录名；示例中的 `restore-001` 在复制命令和 Compose 配置中必须一致。

### 10.1 停服并保留当前数据

确认维护窗口和数据回退时点后执行：

```sh
cd /srv/team-games
timeout -k 10s 90s docker compose stop --timeout 30 app
docker compose ps -a
```

确认没有本项目应用实例继续写入数据库。再用一次性容器归档整个当前数据目录，包含可能存在的 WAL/SHM；这只是故障前保全，不代表故障数据可用：

```sh
timeout -k 10s 180s docker compose run --name team-games-archive-restore-001 --rm --no-deps app sh -c 'umask 077; test ! -e /app/backups/pre-restore-001.tar.gz && tar -czf /app/backups/pre-restore-001.tar.gz -C /app/data .'
```

如已有停止的 `app` 容器，可将归档复制到宿主机并核对校验值；全新迁移没有旧容器时，可先创建但不启动容器：

```sh
umask 077
mkdir -p /srv/team-games/backups
timeout -k 10s 60s docker compose create app
docker compose cp app:/app/backups/pre-restore-001.tar.gz /srv/team-games/backups/pre-restore-001.tar.gz
chmod 600 /srv/team-games/backups/pre-restore-001.tar.gz
timeout -k 10s 120s docker compose run --name team-games-verify-archive-restore-001 --rm --no-deps app sha256sum /app/backups/pre-restore-001.tar.gz
sha256sum /srv/team-games/backups/pre-restore-001.tar.gz
```

核对两个校验值一致。归档文件名也必须唯一，避免覆盖历史恢复材料。

### 10.2 选定备份并恢复到全新目录

例子假定选定的一致性备份已在容器备份卷 `/app/backups/before-release-001.sqlite`，可直接使用。

如果从异机传回备份或首次迁移，先验证宿主机文件及其校验值，再使用下面的导入命令。它以应用用户写入备份卷，权限为 `0600`，且拒绝覆盖同名文件，避免直接向容器复制后文件归属错误：

```sh
test -f /srv/team-games/backups/before-release-001.sqlite
sha256sum /srv/team-games/backups/before-release-001.sqlite
timeout -k 10s 120s docker compose run --name team-games-import-restore-001 --rm --no-deps -T app node --input-type=module -e '
import { createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
const hash = createHash("sha256");
process.stdin.on("data", chunk => hash.update(chunk));
await pipeline(process.stdin, createWriteStream("/app/backups/before-release-001.sqlite", {
  flags: "wx", mode: 0o600
}));
console.log(hash.digest("hex"));
' < /srv/team-games/backups/before-release-001.sqlite
```

核对导入命令打印的校验值与源文件一致。导入失败留下的文件不得视为有效备份；先确认对应容器已退出，再检查文件或换用双方确认的新文件名，不要直接覆盖重试。新建空卷或目录权限异常时，先核对容器用户和目标卷权限，不改变无关目录权限。

以下命令不启动业务服务，不执行 `init`；先校验源备份，再复制到新的专用目录。已有同名目录会失败，不能靠删除原目录重试：

```sh
timeout -k 10s 120s docker compose run --name team-games-restore-001 --rm --no-deps app node -e '
const fs = require("node:fs");
const Database = require("better-sqlite3");
const source = "/app/backups/before-release-001.sqlite";
const directory = "/app/data/restore-001";
const database = new Database(source, { readonly: true, fileMustExist: true });
try {
  const integrity = database.pragma("integrity_check");
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    throw new Error("备份完整性检查失败，停止恢复");
  }
  if (database.pragma("foreign_key_check").length) {
    throw new Error("备份外键检查失败，停止恢复");
  }
} finally {
  database.close();
}
fs.mkdirSync(directory, { mode: 0o700 });
fs.copyFileSync(source, directory + "/games.sqlite", fs.constants.COPYFILE_EXCL);
fs.chmodSync(directory + "/games.sqlite", 0o600);
console.log("已恢复到 " + directory + "/games.sqlite");
'
```

### 10.3 切换数据库路径

用编辑器在项目根目录建立 `compose.override.yaml`，默认 `docker compose` 命令会自动合并它：

```yaml
services:
  app:
    environment:
      DATABASE_PATH: /app/data/restore-001/games.sqlite
```

如果该文件已经存在，应合并到原来的 `services.app.environment`，保留其他设置，不能整份覆盖。

**此配置是后续运行所需的持久配置，需纳入安全的发布交接。不要恢复成功后删除它，否则可能重新打开原来的旧库；仅在 `.env` 中填写该路径不会生效。**

### 10.4 启动与业务核对

确认 `.env` 的镜像标签与选定备份兼容；需要旧版回退时先切换至对应旧标签和配置，不要默认重新构建旧镜像。

```sh
timeout -k 5s 20s docker compose config --quiet
timeout -k 10s 180s docker compose up -d --no-build --wait --wait-timeout 120
docker compose ps
docker compose logs --tail=100 app
```

按第 5.4 节检查 HTTPS，再由管理员核对活动数量、正式/演练标记、名单与已领取工号、上传题图、比赛成绩、奖品及领取记录。恢复后原有会话受有效期和域名影响；进行中状态按中断处理。未完成核对前不要开放活动。

本节的一次性容器均使用明确名称；超时后按第 5.2 节相同原则，检查并仅停止对应容器，确认退出后再安排下一步。

## 11. 上线验收清单

### 运维验收

- [ ] Compose 校验通过，应用健康，网关无持续错误。
- [ ] 从实际用户网络访问域名，HTTPS 证书受信任，健康接口成功。
- [ ] 没有对公网发布应用 3000 或数据库文件；没有使用开发服务、临时隧道或测试域名承载正式活动。
- [ ] 管理员和独立主持人分别登录，权限与交接账号一致。
- [ ] 手机、主持人和大屏实时同步；不是只检查首页能打开。
- [ ] 在**演练活动且无进行中轮次**时做过受控重建/重启验证，账号、已保存配置、名单和上传题图仍在。
- [ ] 已完成一致性备份、校验值核对、异机复制，并有隔离环境恢复验证记录。
- [ ] 已记录版本、域名、数据库路径、卷名、备份位置及维护负责人。

### 组织者验收

- [ ] 新建并确认正式活动，不把初始化演练活动当成正式活动。
- [ ] 正式工号按文本导入，前导零保留，人员和奖品规则核对完成。
- [ ] 题库、答案别名、题图完成审核；可选题库需明确载入并保存，不会自动替换。
- [ ] 实际 iPhone、Android、微信内置浏览器按参与范围测试入场、输入、断线重连及体感权限。
- [ ] 真机摇一摇在可信 HTTPS 下可用，且完成参数确认；不能用模拟动作代替。
- [ ] 投屏电脑使用后台生成的只读大屏链接，不使用管理员会话投屏。
- [ ] 完成答题、60 秒摇一摇、两局翻牌、人工颁奖和领取登记的完整彩排。
- [ ] 已公布断网、服务重启、比赛作废和重新开局的现场处置流程。

## 12. 接入现有 Nginx

当前 Compose 已直接适配同宿主机 Nginx，不需要额外 override 来禁用网关。配置示例在 `deploy/nginx.conf.example`，包含 HTTP 转 HTTPS、HTTPS 证书路径、整个站点代理、Socket.IO 升级、超时、上传大小和传感器策略。

由运维合并到现有配置，不能用它整体覆盖 `nginx.conf`。具体步骤：

1. 确认 Nginx 直接运行在应用宿主机上，并且 `.env` 的 `APP_PORT` 未被其他业务占用。
2. 将示例的 `games.example.com` 替换为 `.env` 中 `PUBLIC_ORIGIN` 对应的主机名；例如 `PUBLIC_ORIGIN=https://games.example.com` 时，Nginx 的 `server_name` 填 `games.example.com`，不带协议。使用非标准外部端口时，还须同步调整 Nginx 监听和 HTTP 跳转目标。
3. 将两条证书路径替换为运维实际证书及私钥；续期沿用现有流程，本项目不自动签发或续期。
4. 如调整过 `APP_PORT`，同步修改两处 `proxy_pass` 的端口；不添加子路径，不把 `/api/` 剥离。
5. `map` 必须放在 Nginx 的 `http` 上下文；通常可随站点文件放入已被 `http` 包含的 `conf.d/`。如果已有该域名的站点，应合并到原站点，不重复新增冲突的 `server_name`。
6. 按运维规范保留其 TLS、日志和安全响应头策略，同时确认没有禁止同源传感器、拦截 API 原始响应或缓存业务状态。
7. 先校验，再按现有运维流程平滑加载；下面是直接运行宿主机 Nginx 的示例，不是在开发机执行的命令：

```sh
sudo timeout -k 5s 20s nginx -t
```

只有上一步退出码为 0 才执行：

```sh
sudo timeout -k 5s 20s nginx -s reload
```

如果运维统一使用 systemd、面板或发布平台管理 Nginx，使用其对应校验、平滑加载方式。不要通过重启整台服务器、停止共享网关或覆盖其他站点来接入本项目。

网关必须满足：

| 配置项 | 要求 |
| --- | --- |
| HTTPS | 对外访问地址与 `.env` 的 `PUBLIC_ORIGIN` 一致，证书覆盖该主机名 |
| 代理范围 | 代理整个站点及 `/api/`、`/socket.io/`，不改写为子路径 |
| 上游 | 同宿主机 Nginx 对应 `http://127.0.0.1:APP_PORT`，默认端口 `3000` |
| 实时连接 | 支持 WebSocket Upgrade，并保留 Socket.IO HTTP polling 请求 |
| 请求头 | 正确传递 Host、Origin、协议和客户端地址；示例用 `$remote_addr` 覆盖不可信 `X-Forwarded-For`，不追加客户端自带值 |
| 超时 | 长连接读取超时应高于 Socket.IO 的心跳周期，建议至少 60 秒并现场验证 |
| 上传 | 网关请求体上限建议至少 3MB，避免拦截应用允许的 2MB 单图上传 |
| 传感器策略 | 示例使用 `accelerometer=(self), gyroscope=(self), magnetometer=()`；浏览器用户仍须主动授权 |
| 缓存 | 不缓存 `/api/`、鉴权响应或 Socket.IO；避免缓存入口 HTML 导致旧前端配新后端 |
| 代理层数 | 当前 `TRUST_PROXY=true` 对应代码信任一跳代理；增加 CDN、WAF、LB 链路前要复核 |

如果 Nginx 在其他容器或远端主机，`127.0.0.1` 不是本应用地址，以上模板不能原样使用。由运维建立受限容器网络或私网接入，并同步调整上游、端口绑定及防火墙，仅允许网关访问应用；不要简单改成 `0.0.0.0:3000` 对公网暴露。额外 CDN、WAF、负载均衡器或代理层须复核真实客户端地址和应用的一跳代理信任设置。

应用的对外地址统一由 `PUBLIC_ORIGIN` 指定，Nginx 配置需与它对应，不会自动读取 `.env` 来替换示例。旧 `.env` 中多余的域名变量可以移除，Compose 不再使用它。如使用恢复路径配置，保留 override 中的 `DATABASE_PATH`。如果此前已部署过旧版 Caddy，改配置不会自动停止遗留容器；先在维护窗口核对本项目标签、容器 ID 和挂载，仅停止确认属于本项目的旧 Caddy，不删除其数据卷，也不使用全局容器清理。

接入后仍须完成第 11 节全部验收，不能把示例文件或 `nginx -t` 通过视为完整部署验收。

## 13. 常见问题与停服

| 现象 | 优先检查 |
| --- | --- |
| 无法连接 Docker | Engine 是否运行、当前账号是否有 Docker 权限 |
| 构建依赖失败 | 镜像仓库、Debian/npm 网络、磁盘空间、CPU 架构，保留锁文件 |
| `app` 不健康或退出 | 限量应用日志、数据库卷写权限、生产 HTTPS 与 Cookie 配置 |
| Nginx 502 / 证书失败 | 应用健康状态、`APP_PORT` 与上游端口、Nginx 所在网络、证书路径/有效期、DNS 与防火墙 |
| 页面能开但登录/保存提示来源不允许 | 实际访问域名是否与 `PUBLIC_ORIGIN` 一致，网关是否改写 Origin |
| Socket 不连或频繁断线 | `/socket.io/`、WebSocket 升级、代理超时、缓存、额外鉴权/限流 |
| 手机无体感权限 | HTTPS 证书、用户点击授权、实际浏览器支持、Permissions-Policy |
| 改 `.env` 密码后仍不能用新密码 | 已有账号密码不会被 init 或重启覆盖，联系受控维护 |
| 工号提示已领取 | 可能是旧域名/浏览器已领取，由管理员核对后清除凭证 |
| 重建后像是空系统 | 是否改了 Compose 项目名、卷映射或丢失恢复路径 override |
| 数据库锁定/写入失败 | 是否误启多实例、磁盘/权限是否异常；不要删除 WAL/SHM 排障 |
| 重启后比赛显示中断 | 预期故障保护，由主持人确认作废再准备，不手工改库续局 |

不要因为手机共享 Wi-Fi 出口 IP 就额外使用严格单 IP 规则限制参赛者；额外 WAF、限流和人机验证策略须在现场并发入场时验证。

计划停服：

```sh
timeout -k 10s 90s docker compose stop --timeout 30
docker compose ps -a
```

移除本项目容器与网络、保留数据卷：

```sh
timeout -k 10s 90s docker compose down --timeout 30
```

以上命令只停止本项目应用，不停止共享 Nginx。长时间维护时由运维按需关闭本项目站点入口，不影响其他站点。

**不要执行 `docker compose down -v`、删除命名数据卷、对本项目运行卷清理，或在运行中覆盖数据库。** 活动结束先导出和备份，再按组织者确认的保留周期处理敏感数据。

## 14. 本次交付的验证边界

编写本文时已在 Node.js `22.22.1` 环境确认：

- `docker compose --env-file .env.example config --quiet` 通过。
- `npm run typecheck` 通过。
- `npm test`：53 项通过，0 失败，包含 SQLite 备份恢复与真实 HTTP / Socket.IO 集成回归。
- 文档中的 Shell 片段语法、SQLite 恢复路径的 Compose 覆盖配置合并结果均已检查。
- 在独立临时数据库中验证了重复初始化不重复建号、不覆盖密码，以及一致性备份、文档恢复脚本和拒绝覆盖行为；未读写项目现有 `data/`。

现有 Nginx 方案的 Compose 已检查只含 `app`、回环端口与两个数据卷。模板已按 Nginx 官方 WebSocket 代理配置核对；但本机 Docker 守护进程未运行，也没有 Nginx 可执行文件，**没有完成镜像实际构建、容器启动、数据卷权限、`nginx -t`、证书或反向代理链路验收**。本文中的服务器部署与恢复命令须由运维在目标环境执行、留存结果；正式手机体感、场地网络与容量仍须组织者实地验收。此前业务回归与备份恢复验证详见 `TESTING.md`，不能据此跳过上线清单。
