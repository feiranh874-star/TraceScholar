# 使用 Backblaze B2 保留论文库资料

本应用把 Backblaze B2 作为私有对象存储，保存 `STORAGE_DIR` 下的服务器资料。服务启动时先从 B2 恢复本地缓存；上传、论文解析、OCR、视觉结果、翻译、收藏夹与任务记录发生变化时同步回 B2。模型密钥、`.env` 和浏览器 IndexedDB 笔记不会上传。

## 费用与使用边界

Backblaze 目前提供前 10 GB 存储免费额度，且注册探索服务不要求付款方式。下载流量也有免费范围，免费范围和超额计费会按 Backblaze 当前规则变化。建议在 B2 控制台查看 Caps & Alerts，尽量设定每日开销上限并开启提醒。服务的 Render 免费实例冷启动时会从 B2 下载资料，因此大库频繁冷启动可能增加下载流量。请以 [Backblaze B2 当前价格](https://www.backblaze.com/cloud-storage/pricing) 和账户控制台为准。

## 环境变量

本项目默认关闭 B2。Render 和本地 `.env` 需要配置以下变量：

```text
B2_ENABLED=true
B2_ENDPOINT_URL=https://s3.us-east-005.backblazeb2.com
B2_REGION=us-east-005
B2_BUCKET=tracescholar-hfr874
B2_KEY_ID=<专用 Application Key ID>
B2_APPLICATION_KEY=<专用 Application Key>
B2_PREFIX=tracescholar/production
```

`B2_KEY_ID` 和 `B2_APPLICATION_KEY` 来自专用 Application Key。不要使用 Master Application Key。访问密钥只应保存在本机未跟踪的 `.env` 和 Render Environment，不要提交到 GitHub、截图或聊天。

## 初次启用

1. 创建私有 bucket，并创建限制到此 bucket 与 `tracescholar/production/` 前缀的 Read and Write Application Key。
2. 本地将上述变量加入项目根目录 `.env`，保留文件中已有的其他设置。
3. 在 `backend` 目录使用项目虚拟环境启动服务，并带上 `--env-file ../.env`。启动时会把 `STORAGE_DIR` 里现有资料上传到 B2。
4. 在 B2 的 Browse Files 页面确认出现 `tracescholar/production/` 对象后，再将相同的 B2 环境变量加到 Render。
5. 推送代码并等待 Render 构建成功。应用启动时会从 B2 恢复资料。用测试论文确认上传、检索、删除和重启后恢复正常。

## 注意

- 首次本地同步以本地资料填充新的远程前缀。若远程已有相同对象路径，启动时远程对象会覆盖本地缓存。不要让多套实例同时写同一前缀。
- Render 免费实例的本地文件可能因休眠、重启或重新部署而消失。资料是否保留取决于 B2 已成功同步，而不能只看网页上传成功。
- Render 每次冷启动可能需要重新下载全部资料，可能变慢，也会消耗 B2 免费下载额度。
- B2 写入失败时，关键写操作会返回错误。检查 B2 环境变量、bucket 权限与 Caps & Alerts 后再重试。
- 当前架构按单个应用实例和单个 worker 设计。
- Notes 页面使用浏览器 IndexedDB 保存的笔记不属于 `STORAGE_DIR`，不会被此功能同步。
