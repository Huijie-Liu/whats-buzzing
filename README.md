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

## 阅读与操作

底栏左侧的放大镜或 `/` 打开当前分类搜索。输入后点击水滴中的叉号可以清空关键词，点击「取消」或按 `Esc` 退出搜索。点按或拖动中间的分类栏可以切换分类，键盘聚焦分类栏后可用左右方向键、`Home` 和 `End` 选择。

按 `T` 切换明暗，`A` 调整字号，`?` 查看全部快捷键。首次点击底栏右侧的星形按钮会在后台生成 AI 简报，按钮外圈显示进度。再次点击可查看生成中的内容或已完成的简报。按 `S` 可直接打开或收起简报。简报可以使用已经收到的新闻提前生成。其他来源到达后，可以在简报内手动更新。浏览器禁止本地存储时，设置和已读状态在当前页面内仍然有效。

## 液态玻璃

底栏、搜索和对话框使用 [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass/tree/eb79ea775ff7f099145a2731c4468dc756337fbf) 的 `GlassLayer` 和 `GlassLens`。鼠标或触控板操作时，分类栏底板也会跟随光标改变折射高光，触屏底板保留系统合成的模糊效果。它们共享一个 WebGL2 上下文。没有 WebGL2 时使用 CSS，系统的减少动态效果、高对比度和减少透明度设置也会生效。

浏览器按需加载本地文件 `public/js/vendor/liquid-glass.js`。日常开发和部署无需 Node.js。更新上游版本时，用 Git、Node.js 和 npm 运行 `sh scripts/build-glass.sh` 重新打包。脚本固定上游提交及依赖版本，将许可证写入产物。更新前端资源后请同步递增 `public/sw.js` 的缓存版本。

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
