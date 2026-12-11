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

## 测试

```bash
. .venv/bin/activate
pip install -r requirements-dev.txt
python -m playwright install chromium
python -m unittest discover -s tests
```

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

`public/` 中的文件会作为静态资源发布，后端接口由 Flask app 提供：

- `GET  /api/feed` — 流式 NDJSON，逐源推送新闻卡片
- `GET  /api/preview?url=` — 抓取文章摘要预览
- `GET  /api/preview-image?url=` — 抓取文章 og:image
- `POST /api/translate` — 流式翻译可见卡片的标题/摘要
- `POST /api/summary` — 流式生成 AI 要闻简报
- `GET  /api/debug` — 本地默认开启，生产需 `ENABLE_DEBUG=1`
