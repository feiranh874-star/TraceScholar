# 数据库第一步：本地服务器结构彩排

本阶段只准备数据库服务、数据卷和可重复执行的建表升级脚本，并在本机 Docker 中验证应用能连接数据库、重启后数据库记录仍保留。**现有论文、Render、域名 DNS 都不迁移或更改。**

## 本地启动

1. 启动 Docker Desktop。
2. 在仓库根目录运行 `scripts/local_server.sh up -d --build`。
3. 打开 `http://127.0.0.1:8018/`。登录资料首次运行时写入仓库根目录 `.env.rehearsal`，该文件被 Git 忽略。保管好里面的随机密码和邀请码，不要截图或提交。
4. 查看状态：`scripts/local_server.sh ps`。
5. 看日志：`scripts/local_server.sh logs -f tracescholar`。
6. 停止容器但保留数据：`scripts/local_server.sh down`。不要加 `-v`。

本机彩排使用单独 Docker 项目、单独数据卷和 8018 端口，不会替换 8000 上的本地开发服务，也不会触碰 Render。

## 目前的数据层边界

- `postgres-data` 保存 PostgreSQL 数据。
- `paper-data` 仍保存 PDF、页面解析文件以及现有 JSON 账号/会话。当前论文 CRUD 还没有迁到 PostgreSQL，现阶段不能宣称“每个账号资料隔离”。
- `backend/app/migrations/001_core.sql` 定义后续账号、论文、收藏夹、收藏关系、笔记和任务的基础表。
- `002_indexes.sql` 添加基础查询索引。
- 应用设置 `TS_POSTGRES=1` 后启动时自动运行数据库升级。已执行脚本按 SHA-256 校验，版本顺序异常或已执行脚本被改写时会停止启动并报错。

## 安全和部署提醒

数据库只加入 Docker 私有网络，不映射公网端口。数据库密码由启动脚本首次生成在本机忽略文件 `.env.rehearsal`。正式服务器上应单独生成强密码，放在服务器的私有环境变量中，不复用彩排密码。

数据库卷能跨容器重建保留数据，但不是备份。当前步骤没有修改 Render 或域名解析，也没有切换线上论文存储。服务器正式切换需要完成账号归属隔离、对象/PDF 持久化设计、备份恢复演练和数据迁移方案后再做。
