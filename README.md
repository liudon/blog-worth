# Blog Worth

> 你的博客值多少钱？
> 输入博客网址，基于公开 RSS、Sitemap、归档页与近一年正文，给出五维估价并生成分享图片。

- 在线体验：**[blog-worth.liudon.xyz](https://blog-worth.liudon.xyz)**
- 姐妹项目：**[Blog Wrapped](https://blog-wrapped.liudon.xyz)**
- 介绍与反馈：**[你的博客值多少钱？Blog Worth](https://liudon.com/posts/blog-worth/)**
- 作者博客：**[流动 · liudon.com](https://liudon.com)**

## 特性

- **零依赖 · 零数据库**：纯原生 HTML / CSS / ES Modules + Cloudflare Workers & KV；Phase 1 在 45 次子请求预算内完成全站索引与并发采集，超出配额的近一年文章通过 HMAC 签名的 `/api/articles` 分批补全。
- **五维透明公式**：起步价（`¥3,000`）、写作跨度（`¥8,000 × √年`）、文章数（`¥3,600 × √篇数`）、篇均字数（`¥1,000 × √字数`，按最近 12 个月实际发文统计）与近一年活跃（`¥3,500 × 活跃月`，上限 12 个月），顶部提供「计算规则」弹窗，结果页明细可展开查看计算式。
- **单人估价 & 博客对战**：支持单人博客估价与双人博客对战 PK、挑战链接分享，并提供古铜 / 月银 / 鎏金三套主题与原生 Canvas `1200×630` 横版分享图导出。
- **智能采集与缓存策略**：自动探测公开 RSS、Sitemap、搜索索引与归档页，支持 RSS 路由白名单学习与数据完整度校验；分享链接与榜单点击默认读取 24 小时缓存，通过输入框提交在 1 分钟冷却后触发重采刷新。
- **全量排行榜**：默认私密，数据完整且通过校验的博客可确认加入公开排行榜，提交后实时更新榜单立即可见，全量计算真实排名并默认展示前 500 名；Workers Cron 每 30 分钟全量校准快照。

## 本地开发

```bash
npm run dev
# 默认监听 http://127.0.0.1:4321
```

运行单元测试：

```bash
npm test
```

## Cloudflare Workers 部署

1. 创建 KV Namespace，记录 `Namespace ID`。
2. 在 Cloudflare Workers 构建配置中设置部署命令：`node scripts/cf-deploy.mjs`。
3. 配置环境变量：
   - `WORTH_CACHE_KV_ID`：KV Namespace ID（必填，用于缓存与排行榜）
   - `SIGNING_SECRET`：至少 16 位随机字符串（必填，用于入榜凭证与分批补全签名）
   - `SITE_DOMAIN`：自定义域名，默认 `blog-worth.liudon.xyz`
   - `WRAPPED_URL`：Blog Wrapped 地址，默认 `https://blog-wrapped.liudon.xyz`
   - `RANKING_LIMIT`：排行榜展示条数上限（须为正整数），默认 `500`；不影响全榜真实排名
   - `EXAMPLE_BLOGS`：可选，示例博客列表（支持 `名称|域名`，逗号分隔）；未配置时不显示单人示例；对战模式优先展示排行榜 Top 1 vs Top 2（不足 2 名时回退取 `EXAMPLE_BLOGS` 前两个）
   - `BLOCKED_BLOGS`：可选，逗号分隔的屏蔽域名列表
   - `SPONSOR_CONTACT`：可选，广告位招租弹窗联系方式 JSON 对象（支持 `title` / `description` / `email` / `wechat` / `url`）
   - `SPONSORS`：可选，广告位 JSON 数组（最多 3 项，支持 `logo` / `title` / `description` / `url`）

## License

MIT
