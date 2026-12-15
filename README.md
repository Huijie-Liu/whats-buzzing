# What's Buzzing

一个聚合多源新闻的网页应用，支持 AI 翻译与要闻总结。

## 本地运行

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
python server.py
```

默认地址是 `http://127.0.0.1:8765`。

## 阅读设置

点击底栏左侧的 `Aa` 可以选择跟随系统、日间或夜间模式，以及三档字号。浏览器禁止本地存储时，设置和已读状态在当前页面内仍然有效。

按 `T` 切换明暗，`A` 调整字号，`S` 打开或关闭简报，`?` 查看全部快捷键。简报可以使用已经收到的新闻提前生成。其他来源到达后，可以在简报内手动更新。

## 测试

```bash
. .venv/bin/activate
pip install -r requirements-dev.txt
python -m playwright install chromium
python -m unittest discover -s tests
```

GitHub Actions 在推送和提交拉取请求时运行相同的测试。浏览器测试使用模拟新闻和 AI 响应，无需生产密钥。

## Vercel 部署

项目已提供 Vercel 可识别的 Flask WSGI 入口：`server.py` 中的 `app`。

在 Vercel 导入 GitHub 仓库后，Framework Preset 选择 `Other`，Build Command 留空。

需要在 Vercel Project Settings -> Environment Variables 中配置：

```text
DEEPSEEK_API_KEY=your_api_key
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_SUMMARY_MODEL=deepseek-flash
```

- **DeepSeek** 驱动 `/api/summary` 的 AI 要闻总结，以及 `/api/translate` 的标题/摘要翻译。
  未设置时，feed 保持原文，总结接口不可用。
- 翻译和总结都默认使用 `deepseek-flash`。如果环境变量或 Claude 配置里出现
  `pro` 模型，会被自动替换为 flash，避免误用高成本模型。
- 可选：读取 `~/.claude/settings.local.json` 中的 `ANTHROPIC_BASE_URL` /
  `ANTHROPIC_AUTH_TOKEN`（指向 DeepSeek 的兼容端点）作为备用配置。

在 Vercel 配置 `UPSTASH_REDIS_REST_URL` 和 `UPSTASH_REDIS_REST_TOKEN` 后，各实例共享按 IP 的 AI 请求限流、每日模型调用次数和 3 小时简报缓存。相同新闻内容的简报会复用结果，点击「重新生成」计入一次新的模型调用。两项 Redis 配置都留空时，各进程独立计数与缓存。

`AI_DAILY_CALL_LIMIT` 默认每天 300 次模型调用，于 UTC 00:00 重置。翻译批次重试也计入，命中缓存时不调用模型。

首屏翻译立即发出，滚动时按来源在 500 毫秒内合并。服务端在单个进程内按字段和原文缓存译文 24 小时。图片预览最多并发 4 个请求。翻译和图片预览各自遵守每分钟 30 次的请求上限，遇到 429 时按 `Retry-After` 暂停。

`public/` 中的文件会作为静态资源发布，后端接口由 Flask app 提供：

- `GET  /api/feed` — 流式 NDJSON，逐源推送新闻卡片
- `GET  /api/preview?url=` — 抓取文章摘要预览
- `GET  /api/preview-image?url=` — 抓取文章 og:image
- `POST /api/translate` — 流式翻译可见卡片的标题/摘要
- `POST /api/summary` — 流式生成 AI 要闻简报
- `GET  /api/debug` — 本地默认开启，生产需 `ENABLE_DEBUG=1`
