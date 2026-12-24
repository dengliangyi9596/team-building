# 团建游戏 · 简明部署说明

适用：**全新数据库、单台 Linux 服务器，复用同宿主机现有 Nginx**。只启动一个应用容器，SQLite 自动建库建表，不用安装 MySQL、PostgreSQL、Redis 或 Caddy。

如果要保留本地已有活动、题库和名单，先按 [完整手册](DEPLOYMENT.md) 迁移数据库，不要直接按全新环境初始化。Nginx 在容器或另一台机器上时，也需先按完整手册调整网络。

## 1. 上传项目

服务器需安装 Docker Engine、支持 `up --wait` 的 Compose v2 和 GNU `timeout`，并能访问镜像仓库、Debian 软件源和 npm 源。

将源码放到 `/srv/team-games`，保留 `Dockerfile`、`compose.yaml`、`package*.json`、TypeScript/Vite 配置、`src/`、`web/` 和 `deploy/` 等项目文件。不要上传本机的 `node_modules/`、`dist/`、`data/` 和 `test-results/`。

本地 `.env` 通过安全渠道单独复制到服务器，不提交仓库或公开分享。

## 2. 修改服务器上的 `.env`

账号密码可以沿用，仅将对外地址改成正式 HTTPS 地址：

```dotenv
PUBLIC_ORIGIN=https://games.example.com
IMAGE_TAG=release-001
APP_PORT=3000
```

- 替换示例域名，不带路径或末尾 `/`，不需要 `DOMAIN`。
- 保留已有 `ADMIN_USERNAME`、`ADMIN_PASSWORD`；需要主持人时保留对应配置，密码至少 11 个字符。
- `APP_PORT` 默认 `3000`；如已被占用，换一个空闲端口，并同步修改 Nginx 上游。
- Compose 已设置生产 HTTPS Cookie 和代理信任，不用修改本地配置中的对应开关。

```sh
cd /srv/team-games
chmod 600 .env
```

## 3. 构建、初始化、启动

**逐条执行，任一步失败都先停止排查，不要继续下一步或直接重复启动。**

```sh
cd /srv/team-games
timeout -k 5s 20s docker compose config --quiet
timeout -k 15s 15m docker compose build app
timeout -k 10s 90s docker compose run --name team-games-init-release-001 --rm --no-deps app node dist/server/cli.js init
timeout -k 10s 180s docker compose up -d --wait --wait-timeout 120
docker compose ps
```

预期 `app` 显示运行且健康。初始化会创建管理员和独立演练活动，演练工号为 `0001`—`0030`。重新初始化不会清空数据，也不会修改已有账号密码。

应用只绑定 `127.0.0.1:3000`，不占用 Nginx 的 80/443。数据库自动保存在 Docker 命名卷中，不能靠复制 `.env` 迁移已有业务数据。

如果命令超时，先检查 `docker compose ps -a`；初始化还需检查 `docker ps -a --filter name=team-games-init-release-001`。超时不代表容器已退出，确认对应任务已结束后才能重试，详见完整手册。

## 4. 接入已有 Nginx

参考 [Nginx 配置示例](deploy/nginx.conf.example)，为本项目新增或合并站点：

- 域名与 `PUBLIC_ORIGIN` 对应，证书和私钥换成运维已有文件。
- 默认上游为 `http://127.0.0.1:3000`；修改过 `APP_PORT` 时，两处 `proxy_pass` 都要同步改。
- 保留示例中的 Socket.IO / WebSocket、上传限制、超时和传感器策略。
- `map` 放在 `http` 上下文；不要覆盖全局 `nginx.conf` 或其他业务站点。

先检查配置：

```sh
sudo timeout -k 5s 20s nginx -t
```

**只有检查成功后**，按运维现有流程平滑加载；直接运行宿主机 Nginx 时可用：

```sh
sudo timeout -k 5s 20s nginx -s reload
```

HTTPS 证书续期沿用运维现有流程。

## 5. 验收

替换成实际域名后执行，不要跳过证书校验：

```sh
curl --fail --show-error --silent --connect-timeout 5 --max-time 10 https://games.example.com/api/health
```

应返回 `{"ok":true,"service":"team-games"}`。

然后打开 `https://games.example.com/admin`，使用 `.env` 中的账号登录。先用演练活动验证手机入场、主持人、大屏实时同步及真机摇一摇，再由业务方新建正式活动、导入名单并审核题库。

## 部署后注意

- 日志：`docker compose logs --tail=100 app`。
- 只运行一个应用实例；比赛中不要升级、重启，重启会中断进行中的轮次。
- **不要执行 `docker compose down -v` 或删除数据卷。**
- 活动和升级前必须制作一致性备份并异机保存；不能直接复制正在写入的 SQLite 主文件。备份、迁移、恢复及升级步骤见 [完整手册](DEPLOYMENT.md)。

本文命令已做配置和语法检查；容器实际启动、Nginx 配置加载、证书及现场手机网络仍须运维和组织者在目标环境验收。
