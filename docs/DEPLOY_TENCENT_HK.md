# 腾讯云香港轻量部署（免备案）

适用：TraceScholar 当前的 FastAPI + 文件存储架构，数据全部在容器内 `/app/data`。本文用 Docker Compose 运行应用和 Caddy（自动 HTTPS）。香港节点不需要 ICP 备案，域名已完成实名认证即可解析。

## 0. 前提

- 服务器：腾讯云轻量应用服务器，地域选 **中国香港**，2 核 2G 20M（入门型），系统 Ubuntu 22.04/24.04 或 Docker 应用镜像，时长先买 1 个月。
- 域名：`tracescholar.cn`（已注册实名）。GitHub Pages 里的 Custom domain 先 Remove，不要再按 GitHub 的 A 记录解析。
- 仓库已包含 `Dockerfile`、`compose.prod.yaml`、`Caddyfile`。
- 生产运行必须设置至少 16 位的 `DEMO_PASSWORD`；自助注册需要 `REGISTRATION_CODE`（邀请码），留空则关闭注册。
- 持久化：`/app/data` 使用命名卷，保存论文、索引、任务、`users.json` 和 `sessions.json`。**不要执行 `docker compose down -v`**。

## 1. 买机器、放行端口

1. 腾讯云控制台 → 轻量应用服务器 → 新建，地域中国香港，套餐 2 核 2G 20M，镜像 Ubuntu 22.04/24.04（或 Docker 镜像），时长 1 个月。
2. 记下公网 IP，防火墙放行 TCP 22、80、443。
3. 登录：`ssh root@<服务器公网IP>`。

## 2. 安装 Docker 和 git

如果选了 Docker 应用镜像，Docker 已安装，只需安装 git；否则：

```bash
apt-get update
apt-get install -y git ca-certificates
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
docker compose version
```

## 3. 拉代码

```bash
cd /root
git clone https://github.com/feiranh874-star/TraceScholar.git
cd TraceScholar
```

只部署已经提交到远端 `main` 的代码；本地未提交的改动不会自动上服务器，部署前先跑测试再 commit + push。

## 4. 配置 .env

**不要把 `.env` 提交到 Git。** 可以把本地 `.env` 用 scp 传上去，再补 `REGISTRATION_CODE`：

```bash
# 在本地电脑执行
scp .env root@<服务器公网IP>:/root/TraceScholar/.env

ssh root@<服务器公网IP>
cd /root/TraceScholar
chmod 600 .env
```

`.env` 至少包含：

```dotenv
APP_ENV=production
DEMO_USERNAME=viewer
DEMO_PASSWORD=<至少 16 位的随机密码>
REGISTRATION_CODE=<邀请码，建议 16 位以上随机串>
ENABLE_API_DOCS=false
STORAGE_DIR=/app/data
LLM_PROVIDER=deepseek
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=<真实密钥>
LLM_MODEL=deepseek-flash
```

- `DEMO_PASSWORD` 是保留的 Basic 演示账号，必须保留；`REGISTRATION_CODE` 发给老师/评委用于自助注册。
- 视觉接口的 `VISION_*` 按本机 `.env` 原样带上。
- `compose.prod.yaml` 会把 `APP_ENV` 强制设为 production，不必依赖 `.env` 里的值。
- 如果临时把 `REGISTRATION_CODE` 留空，注册会被关闭，但已有账号仍可登录。

## 5. 启动

```bash
cd /root/TraceScholar
docker compose -f compose.prod.yaml up -d --build
docker compose -f compose.prod.yaml ps
docker compose -f compose.prod.yaml logs -f tracescholar
```

首次构建会安装 Tesseract 和 Python 依赖，需要几分钟。服务器上不要用本地的 `compose.yaml`（它只绑定 127.0.0.1，没有 HTTPS）。

## 6. 域名解析和 HTTPS

在腾讯云 → DNS 解析 DNSPod → 我的域名 → `tracescholar.cn` → 解析记录，添加：

| 主机记录 | 类型 | 记录值 |
| --- | --- | --- |
| @ | A | `<服务器公网 IP>` |
| www | A | `<服务器公网 IP>` |

- 等解析生效（一般几分钟到半小时）。
- Caddy 会自动给 `tracescholar.cn` 和 `www.tracescholar.cn` 申请 Let's Encrypt 证书，并把 www 301 跳到根域名。
- 浏览器打开 `https://tracescholar.cn`，未登录时应跳到 `/login`。

## 7. 验收清单

1. 无痕窗口访问 `https://tracescholar.cn` → 跳到登录页。
2. 用邀请码注册一个账号 → 自动登录进工作台。
3. 上传一篇允许公开的 PDF，做一次检索/问答。
4. 重启应用：`docker compose -f compose.prod.yaml restart tracescholar`；重新打开页面，账号仍登录、论文仍在。
5. 访问 `/health` 应返回 `{"status":"ok",...}`（匿名可访问）。
6. 首页侧边栏有“退出登录”；或访问 `/logout`。
7. 检查 `/docs` 应返回 404（生产环境关闭接口文档）。

如果页面样式或 JS 缺失，先确认部署的是最新代码（本轮的 `.dockerignore` 已修复 `notes/workbench/discover/compare/login` 页面和 `assets/vendor` 的打包问题）；旧镜像会缺少这些文件。

## 8. 备份和恢复

```bash
cd /root/TraceScholar
bash scripts/backup_prod.sh
ls -lh backups/
```

会生成 `backups/tracescholar-时间.tar.gz`，包含 `/app/data` 下的论文、账号、任务。可以加到 crontab 每天执行，例如：

```bash
0 3 * * * cd /root/TraceScholar && bash scripts/backup_prod.sh >> /root/tracescholar-backup.log 2>&1
```

恢复前先停应用并确认备份文件，不要在有数据时误覆盖：

```bash
docker compose -f compose.prod.yaml stop tracescholar
docker volume ls | grep paper-data     # 确认命名卷名字
docker run --rm -v <卷名>:/data -v "$PWD/backups":/backups:ro alpine \
  sh -c 'rm -rf /data/* && tar xzf /backups/<备份文件>.tar.gz -C /data --strip-components=1'
docker compose -f compose.prod.yaml start tracescholar
```

## 9. 更新和回滚

```bash
cd /root/TraceScholar
# 先备份
bash scripts/backup_prod.sh
git pull
docker compose -f compose.prod.yaml up -d --build
```

- 更新前先跑测试并只推送已验证的提交；更新后再走一遍第 7 节验收。
- 回滚：`git checkout <上一个 commit>` → `docker compose -f compose.prod.yaml up -d --build`；数据卷不受代码更新影响。
- Render 上的旧站可以先保留作为备用；确认新站稳定、域名切换无误后再决定是否停掉。
- 旧 Render 上的论文数据不会自动迁过来（它在临时盘上），需要在新站重新导入演示论文。

## 10. 注意

- 香港节点免备案，但国内访问速度不保证；发给老师前用手机流量实测。
- 本项目目前是共享论文库：所有注册账号看到同一批论文，不要上传私密资料。
- 研究笔记只保存在浏览器 IndexedDB，不随账号跨设备同步；这是后续功能。
- 应用只支持单实例、单 Uvicorn worker；不要加 worker 或多开实例。
- 域名和服务器如改用中国大陆节点，需要先完成 ICP 备案。
