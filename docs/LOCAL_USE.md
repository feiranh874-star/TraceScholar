# 本地使用与线上演示

## 开始使用

1. 安装 Python 3.10+，下载并解压项目。
2. Mac 运行根目录 `启动本地版.command`；Windows 运行 `启动本地版.bat`。首次启动需要联网安装依赖。
3. 打开 http://127.0.0.1:8000，导入自己的论文。文字版 PDF 解析、证据检索、收藏夹与自动分类不需要 API Key。
4. 需要问答、翻译和视觉识别时，在本机按下文配置模型，重启服务。

服务只监听 127.0.0.1，显式 local 模式还校验客户端 IP 与 Host。停止服务请在启动窗口按 Ctrl+C。

## 模型配置（通过本机 .env）

网页填写、保存、测试 API Key 的功能已暂时移除。应用只从环境变量读取模型配置，不再读取旧的 `data/model-settings.local.json`。

把项目根目录 `.env.example` 复制为 `.env`（已有 `.env` 时直接编辑，不要覆盖），在自己的电脑上填写：

```dotenv
LLM_PROVIDER=deepseek
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=在服务商控制台核对后填写
LLM_API_KEY=在自己电脑上填写

VISION_BASE_URL=https://ark.cn-beijing.volces.com/api/v3
VISION_MODEL=支持图片输入的模型名称或接入点ID
VISION_API_KEY=在自己电脑上填写
```

文本和视觉可以分别配置，不需要的类型可留空。Key 仅放在被 Git 忽略的本机 `.env` 中，不要发到聊天、截图或提交仓库。上述启动脚本自动读取项目根目录 `.env`，修改后需要重启；手动启动请使用 `--env-file`。系统已设置的同名环境变量优先于 `.env`。

模型功能会由本机向所选服务商发送任务所需的论文文字或页面图片，并按平台规则计费；不经过 TraceScholar 的 Render 服务。视觉当前支持火山方舟 Responses；文本为 Chat Completions 兼容接口，Agent 还要求 Function Calling。

旧网页设置保存的 `model-settings.local.json` 不会自动迁移到 `.env`，也不会继续生效。此次代码修改不会删除这个文件；如需移除旧 Key，可自行删除本机旧配置文件。文件内容为明文，备份或分享时仍要排除。

## 模式规则

- `APP_ENV=production` 默认只读演示，清除运行配置中的文本与视觉 Key，不开放任何网页密钥配置入口。
- `APP_MODE=local` 只用于非生产环境；本地启动脚本会设置该模式。
- 线上保留阅读、离线证据检索和已有结果查看，禁止上传、删除、修改、付费模型调用和任务继续；自动主题追踪关闭。
- 生产演示账号密码保护继续保留；没有新增线上管理员写入入口。

## 自动分类与数据备份

在“导入论文”开启“导入后自动分类”，优先根据关键词收纳到类别收藏夹；不调用模型。详见 [自动分类说明](AUTO_CLASSIFICATION.md)。

论文和收藏夹默认保存在项目根目录 `data/`。更新代码时保留此目录，停止服务后再备份。分享前排除 `.env`、旧模型配置及个人论文。手动打包整个目录不会自动遵守 `.gitignore`。

浏览器内指南位于 `/local-guide`。

## 常见问题

- 缺少 Python：安装 Python 3.10+，Windows 勾选 Add Python to PATH。
- 安装失败：检查启动窗口中的错误和网络后重试。
- 端口被占用：先停止上一次运行的服务。
- OCR 不可用：Mac 需要系统 Vision 与 Xcode Command Line Tools；Windows 可另外安装 Tesseract 及对应语言包并加入 PATH。
- 模型不可用：核对 `.env`、系统环境变量、网络、余额与权限，然后重启服务；不要关闭证书校验。
