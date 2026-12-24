import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateWordCounts,
  collectBlogEvidence,
  hydrateArticleBatch,
  USER_AGENT,
  inferRssUrlProfile,
  isLikelyArticleUrl,
  parseSitemapXml,
  selectStratifiedSamples,
} from '../functions/_lib/worth-collector.js';
import { normalizeBlogUrl } from '../functions/_lib/url-safety.js';

function makeResponse(body, { status = 200, url = '', contentType = 'text/html; charset=utf-8' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: new Map([['content-type', contentType]]),
    body: null,
    async arrayBuffer() {
      return new TextEncoder().encode(body).buffer;
    },
  };
}

test('normalizeBlogUrl rejects private IP and non-http schemes', () => {
  assert.throws(() => normalizeBlogUrl('http://127.0.0.1/'), /内网/);
  assert.throws(() => normalizeBlogUrl('http://localhost:3000'), /本地|内网/);
  assert.throws(() => normalizeBlogUrl('file:///etc/passwd'), /协议/);
  assert.equal(normalizeBlogUrl('example.com'), 'https://example.com/');
});

test('aggregateWordCounts applies trimmed mean >=6, median 3..5, mean 1..2, empty 0', () => {
  assert.equal(aggregateWordCounts([]).avgWordCount, 0);
  assert.equal(aggregateWordCounts([1000, 2000]).avgWordCount, 1500);
  assert.equal(aggregateWordCounts([1000, 1500, 9000]).avgWordCount, 1500);
  const trimmed = aggregateWordCounts([200, 1000, 1100, 1200, 1300, 50000]);
  assert.equal(trimmed.method, 'trimmed-mean');
  assert.equal(trimmed.avgWordCount, 1150);
});

test('collectBlogEvidence respects 20-subrequest budget and ignores bulk lastmod as publish date', async () => {
  const now = Date.UTC(2026, 11, 18);
  const urls = Array.from({ length: 40 }, (_, i) => {
    const year = 2018 + Math.floor(i / 5);
    return `https://mockblog.test/${year}/05/0${(i % 9) + 1}/post-${i}/`;
  });

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
  <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    ${urls.map((u) => `<url><loc>${u}</loc><lastmod>2026-12-17</lastmod></url>`).join('\n')}
  </urlset>`;

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel><title>Mock Blog</title>
    <item><title>Latest</title><link>${urls[39]}</link><pubDate>Tue, 10 Nov 2026 10:00:00 GMT</pubDate></item>
  </channel></rss>`;

  let fetchCount = 0;
  const fetchImpl = async (target) => {
    fetchCount += 1;
    const u = String(target);
    if (u === 'https://mockblog.test/') {
      return makeResponse('<html><head><title>Mock Blog</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body>Hello</body></html>', { url: u });
    }
    if (u === 'https://mockblog.test/rss.xml') {
      return makeResponse(rssXml, { url: u, contentType: 'application/xml' });
    }
    if (u === 'https://mockblog.test/sitemap.xml') {
      return makeResponse(sitemapXml, { url: u, contentType: 'application/xml' });
    }
    const idx = urls.indexOf(u);
    if (idx !== -1) {
      const year = idx >= 35 ? 2026 : 2018 + Math.floor(idx / 5);
      const words = '独立博客写作记录 '.repeat(180) + `唯一编号 ${idx}`;
      return makeResponse(
        `<html><head><meta property="article:published_time" content="${year}-05-01T08:00:00Z"></head><body><article>${words}</article></body></html>`,
        { url: u },
      );
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };

  const evidence = await collectBlogEvidence('https://mockblog.test', { fetchImpl, now, budgetLimit: 20 });
  assert.ok(fetchCount <= 20, `Subrequests exceeded 20: ${fetchCount}`);
  assert.equal(evidence.grade, 'A');
  assert.equal(evidence.canRank, true);
  assert.equal(evidence.metrics.articleCount, 40);
  assert.ok(evidence.metrics.writingSpanYears >= 7.0);
  assert.ok(evidence.metrics.avgWordCount > 500);
});

test('truncated 10-post RSS without sitemap gets grade C', async () => {
  const now = Date.UTC(2026, 11, 18);
  const items = Array.from({ length: 10 }, (_, i) => ({
    url: `https://rssonly.test/posts/${i + 1}`,
    date: `2026-11-0${(i % 9) + 1}`,
  }));
  const rssXml = `<rss version="2.0"><channel><title>RSS Only</title>
    ${items.map((it) => `<item><title>Post</title><link>${it.url}</link><pubDate>${it.date}T10:00:00Z</pubDate></item>`).join('')}
  </channel></rss>`;

  const archiveHtml = `<html><body><main>${Array.from({ length: 30 }, (_, i) => `<a href="/2020/03/post-${i}">历史文章 ${i}</a>`).join('')}</main></body></html>`;

  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://rssonly.test/') {
      return makeResponse('<html><head><title>RSS Only</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body></body></html>', { url: u });
    }
    if (u === 'https://rssonly.test/rss.xml') {
      return makeResponse(rssXml, { url: u, contentType: 'application/xml' });
    }
    if (u === 'https://rssonly.test/all-posts') {
      return makeResponse(archiveHtml, { url: u });
    }
    if (u.includes('/posts/') || u.includes('/2020/03/')) {
      return makeResponse(`<html><body><article>${'写作正文内容 '.repeat(120)} ${u}</article></body></html>`, { url: u });
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };

  const gradeC = await collectBlogEvidence('https://rssonly.test', { fetchImpl, now });
  assert.equal(gradeC.grade, 'C');
  assert.equal(gradeC.canRank, false);
  assert.equal(gradeC.metrics.articleCount, 10);
});

test('selectStratifiedSamples is deterministic and returns up to 8 samples', () => {
  const list = Array.from({ length: 50 }, (_, i) => ({
    url: `https://example.com/p/${i}`,
    publishedAt: Date.UTC(2020, 0, 1) + i * 86_400_000,
  }));
  const a = selectStratifiedSamples(list, 8).map((x) => x.url);
  const b = selectStratifiedSamples(list, 8).map((x) => x.url);
  assert.deepEqual(a, b);
  assert.equal(a.length, 8);
});

test('collectBlogEvidence samples undated older sitemap URLs when RSS only covers recent posts', async () => {
  const now = Date.UTC(2026, 11, 18);
  const urls = Array.from({ length: 30 }, (_, i) => `https://slugblog.test/posts/article-${i}/`);
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
  <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    ${urls
      .map((u, i) => {
        const year = i < 10 ? 2019 : 2026;
        return `<url><loc>${u}</loc><lastmod>${year}-06-01</lastmod></url>`;
      })
      .join('\n')}
  </urlset>`;
  const rssXml = `<rss version="2.0"><channel><title>Slug Blog</title>
    ${urls
      .slice(24)
      .map((u) => `<item><title>Recent</title><link>${u}</link><pubDate>2026-11-15T08:00:00Z</pubDate></item>`)
      .join('')}
  </channel></rss>`;

  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://slugblog.test/') {
      return makeResponse('<html><head><title>Slug Blog</title></head><body></body></html>', { url: u });
    }
    if (u === 'https://slugblog.test/rss.xml') {
      return makeResponse(rssXml, { url: u, contentType: 'application/xml' });
    }
    if (u === 'https://slugblog.test/sitemap.xml') {
      return makeResponse(sitemapXml, { url: u, contentType: 'application/xml' });
    }
    const idx = urls.indexOf(u);
    if (idx !== -1) {
      const year = idx < 10 ? 2019 : 2026;
      return makeResponse(
        `<html><head><meta property="article:published_time" content="${year}-06-01T08:00:00Z"></head><body><article>${`文章 ${idx} `.repeat(100)}</article></body></html>`,
        { url: u },
      );
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };

  const evidence = await collectBlogEvidence('https://slugblog.test', { fetchImpl, now });
  assert.equal(evidence.grade, 'A');
  assert.ok(evidence.metrics.writingSpanYears >= 7.0, `Expected >= 7.0y, got ${evidence.metrics.writingSpanYears}`);
});

test('cross-origin RSS links are ignored and duplicate RSS full-text fails anti-spam', async () => {
  const now = Date.UTC(2026, 11, 18);
  const sameBody = '<p>' + '完全重复的灌水内容段落 '.repeat(60) + '</p>';
  const rssXml = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Spam</title>
    <item><title>Evil</title><link>https://evil.example/steal</link><pubDate>2026-11-01T08:00:00Z</pubDate><content:encoded><![CDATA[${sameBody}]]></content:encoded></item>
    ${Array.from({ length: 6 }, (_, i) => `<item><title>P${i}</title><link>https://spam.test/p/${i}</link><pubDate>2026-11-0${i + 1}T08:00:00Z</pubDate><content:encoded><![CDATA[${sameBody}]]></content:encoded></item>`).join('')}
  </channel></rss>`;
  const sitemapXml = `<urlset>${Array.from({ length: 6 }, (_, i) => `<url><loc>https://spam.test/p/${i}</loc></url>`).join('')}</urlset>`;
  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://spam.test/') return makeResponse('<html><head><title>Spam</title></head></html>', { url: u });
    if (u === 'https://spam.test/rss.xml') return makeResponse(rssXml, { url: u, contentType: 'application/xml' });
    if (u === 'https://spam.test/sitemap.xml') return makeResponse(sitemapXml, { url: u, contentType: 'application/xml' });
    return makeResponse('Not Found', { status: 404, url: u });
  };
  const res = await collectBlogEvidence('https://spam.test', { fetchImpl, now });
  assert.equal(res.metrics.articleCount, 6);
  assert.equal(res.metrics.antiSpamPassed, false);
  assert.equal(res.canRank, false);
});

test('failed sitemap sub-shard marks sitemapTruncated and downgrades to B', async () => {
  const now = Date.UTC(2026, 11, 18);
  const idxXml = `<sitemapindex><sitemap><loc>https://shard.test/s1.xml</loc></sitemap><sitemap><loc>https://shard.test/s2.xml</loc></sitemap></sitemapindex>`;
  const s1Xml = `<urlset>${Array.from({ length: 8 }, (_, i) => `<url><loc>https://shard.test/202${i < 4 ? 0 : 6}/05/p-${i}</loc></url>`).join('')}</urlset>`;
  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://shard.test/') return makeResponse('<html><head><title>Shard</title></head></html>', { url: u });
    if (u === 'https://shard.test/sitemap.xml') return makeResponse(idxXml, { url: u, contentType: 'application/xml' });
    if (u === 'https://shard.test/s1.xml') return makeResponse(s1Xml, { url: u, contentType: 'application/xml' });
    if (u === 'https://shard.test/s2.xml') return makeResponse('Error', { status: 500, url: u });
    if (u.includes('/p-')) {
      return makeResponse(`<html><body><article>${`真实文章 ${u} `.repeat(80)}</article></body></html>`, { url: u });
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };
  const res = await collectBlogEvidence('https://shard.test', { fetchImpl, now });
  assert.equal(res.metrics.sitemapTruncated, true);
  assert.equal(res.grade, 'B');
});

test('isLikelyArticleUrl allows /archives/<post> while rejecting archive list/date/pagination pages', () => {
  const origin = 'https://laozhang.org';
  assert.equal(isLikelyArticleUrl('https://laozhang.org/archives/4586.html', origin), true);
  assert.equal(isLikelyArticleUrl('https://laozhang.org/archives/my-post', origin), true);
  assert.equal(isLikelyArticleUrl('https://laozhang.org/archives/', origin), false);
  assert.equal(isLikelyArticleUrl('https://laozhang.org/archives/2025/', origin), false);
  assert.equal(isLikelyArticleUrl('https://laozhang.org/archives/2025/01/', origin), false);
  assert.equal(isLikelyArticleUrl('https://laozhang.org/book.html', origin), false);
  assert.equal(isLikelyArticleUrl('https://laozhang.org/boyou/page/10/', origin), false);
});

test('inferRssUrlProfile learns /archives/ prefix and filters custom non-article sitemap pages', () => {
  const origin = 'https://laozhang.org';
  const profile = inferRssUrlProfile(
    [
      { url: 'https://laozhang.org/archives/4586.html' },
      { url: 'https://laozhang.org/archives/4585.html' },
      { url: 'https://laozhang.org/archives/4584.html' },
      { url: 'https://laozhang.org/archives/4569.html' },
    ],
    origin,
  );
  assert.equal(profile.prefix, 'archives');

  const smXml = `<urlset>
    <url><loc>https://laozhang.org/archives/4586.html</loc></url>
    <url><loc>https://laozhang.org/archives/4585.html</loc></url>
    <url><loc>https://laozhang.org/cloudcone.html</loc></url>
    <url><loc>https://laozhang.org/kooya.html</loc></url>
    <url><loc>https://laozhang.org/boyou/page/2/</loc></url>
  </urlset>`;
  const parsed = parseSitemapXml(smXml, `${origin}/sitemap.xml`, origin, Date.now(), profile);
  assert.deepEqual(
    parsed.urls.map((u) => u.url),
    ['https://laozhang.org/archives/4586.html', 'https://laozhang.org/archives/4585.html'],
  );
});

test('parseSitemapXml preserves legacy /0000/ and /1999/ paths and parses /YYYY/MMDD/ dates', () => {
  const origin = 'https://kaix.in';
  const profile = inferRssUrlProfile(
    [
      { url: 'https://kaix.in/2026/1220/' },
      { url: 'https://kaix.in/2026/1209/' },
      { url: 'https://kaix.in/2026/1208/' },
      { url: 'https://kaix.in/2026/1129/' },
    ],
    origin,
  );
  assert.equal(profile.prefix, '__YEAR__');

  const smXml = `<urlset>
    <url><loc>https://kaix.in/2026/1220/</loc></url>
    <url><loc>https://kaix.in/0000/post-9/</loc></url>
    <url><loc>https://kaix.in/1999/old-post/</loc></url>
    <url><loc>https://kaix.in/subscribe/</loc></url>
    <url><loc>https://kaix.in/donation/</loc></url>
  </urlset>`;
  const parsed = parseSitemapXml(smXml, `${origin}/sitemap.xml`, origin, Date.UTC(2026, 11, 21), profile);
  assert.deepEqual(
    parsed.urls.map((u) => u.url),
    [
      'https://kaix.in/2026/1220/',
      'https://kaix.in/0000/post-9/',
      'https://kaix.in/1999/old-post/',
    ],
  );
  assert.equal(parsed.urls[0].publishedAt, Date.parse('2026-12-20'));
  assert.equal(parsed.urls[0].dateSource, 'url');
});

test('parseSitemapXml keeps migrated legacy directory prefixes with >= 10 posts', () => {
  const origin = 'https://migrated.test';
  const profile = inferRssUrlProfile(
    [
      { url: 'https://migrated.test/posts/a' },
      { url: 'https://migrated.test/posts/b' },
      { url: 'https://migrated.test/posts/c' },
    ],
    origin,
  );
  assert.equal(profile.prefix, 'posts');

  const legacyUrls = Array.from({ length: 12 }, (_, i) => `<url><loc>https://migrated.test/blog/old-${i}</loc></url>`).join('');
  const smXml = `<urlset>
    <url><loc>https://migrated.test/posts/a</loc></url>
    ${legacyUrls}
    <url><loc>https://migrated.test/promo/one</loc></url>
    <url><loc>https://migrated.test/promo/two</loc></url>
  </urlset>`;
  const parsed = parseSitemapXml(smXml, `${origin}/sitemap.xml`, origin, Date.UTC(2026, 11, 21), profile);
  assert.equal(parsed.urls.length, 13);
  assert.ok(parsed.urls.some((u) => u.url === 'https://migrated.test/posts/a'));
  assert.ok(parsed.urls.some((u) => u.url === 'https://migrated.test/blog/old-0'));
  assert.ok(!parsed.urls.some((u) => u.url.includes('/promo/')));
});

test('avgWordCount prefers recent-12m articles when >= 3 and falls back for inactive blogs', async () => {
  const now = Date.UTC(2026, 11, 18);
  const rssXml = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>RecentDepth</title>
    ${Array.from({ length: 4 }, (_, i) => `<item><title>R${i}</title><link>https://recent.test/p/r${i}</link><pubDate>2026-11-0${i + 1}T08:00:00Z</pubDate><content:encoded><![CDATA[${'最近一年深度长文内容 '.repeat(90)} ${i}]]></content:encoded></item>`).join('')}
  </channel></rss>`;
  const sitemapXml = `<urlset>
    ${Array.from({ length: 4 }, (_, i) => `<url><loc>https://recent.test/p/r${i}</loc></url>`).join('')}
    ${Array.from({ length: 4 }, (_, i) => `<url><loc>https://recent.test/p/old${i}</loc></url>`).join('')}
  </urlset>`;
  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://recent.test/') return makeResponse('<html><head><title>RecentDepth</title></head></html>', { url: u });
    if (u === 'https://recent.test/rss.xml') return makeResponse(rssXml, { url: u, contentType: 'application/xml' });
    if (u === 'https://recent.test/sitemap.xml') return makeResponse(sitemapXml, { url: u, contentType: 'application/xml' });
    if (u.includes('/p/old')) {
      return makeResponse(`<html><head><meta property="article:published_time" content="2020-05-01T08:00:00Z"></head><body><article>${'短篇 '.repeat(60)} ${u}</article></body></html>`, { url: u });
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };
  const ev = await collectBlogEvidence('https://recent.test', { fetchImpl, now });
  assert.equal(ev.metrics.wordSampleCount, 4);
  assert.ok(ev.metrics.avgWordCount > 600, `Expected recent-12m avgWordCount > 600, got ${ev.metrics.avgWordCount}`);
});

async function verifyBatchHydration(count, spa, redirect = false) {
  const { executeEstimate } = await import('../functions/api/estimate.js');
  const { executeArticlesHydrate } = await import('../functions/api/articles.js');
  const now = Date.UTC(2026, 11, 18);
  const kvMap = new Map();
  const store = {
    async get(k) { return kvMap.get(k) ?? null; },
    async put(k, v) { kvMap.set(k, v); },
    async list() { return { keys: [], list_complete: true, cursor: '' }; },
  };
  const urls = Array.from({ length: count }, (_, i) => `https://batch.test/p/${i + 1}`);
  const rssXml = `<rss version="2.0"><channel><title>Batch</title>
    ${urls.slice(0, 5).map((u, i) => `<item><title>P${i}</title><link>${u}</link><pubDate>2026-12-0${i + 1}T08:00:00Z</pubDate></item>`).join('')}
  </channel></rss>`;
  const sitemapXml = `<urlset>${urls.map((u, i) => `<url><loc>${u}</loc><lastmod>2026-11-${String((i % 28) + 1).padStart(2, '0')}T08:00:00Z</lastmod></url>`).join('')}</urlset>`;
  const fetchImpl = async (target, { headers }) => {
    const u = String(target);
    if (u === 'https://batch.test/') return makeResponse('<html><head><title>Batch</title></head></html>', { url: u });
    if (u === 'https://batch.test/rss.xml') return makeResponse(rssXml, { url: u, contentType: 'application/xml' });
    if (u === 'https://batch.test/sitemap.xml') return makeResponse(sitemapXml, { url: u, contentType: 'application/xml' });
    if (redirect && urls.includes(u)) return new Response(null, { status: 301, headers: { location: u + '/' } });
    const idx = urls.indexOf(redirect ? u.replace(/\/$/, '') : u);
    if (idx !== -1) {
      if (spa && headers['User-Agent'] === USER_AGENT) {
        return makeResponse('<body><div id="app"></div></body>', { url: u });
      }
      return makeResponse(
        `<html><head><meta property="article:published_time" content="2026-${String((idx % 6) + 6).padStart(2, '0')}-10T08:00:00Z"></head><body><article>${`批量补全正文内容 ${idx} `.repeat(80)}</article></body></html>`,
        { url: u },
      );
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };

  const env = { SIGNING_SECRET: 'test-signing-secret-123456' };
  let res = await executeEstimate({ blog: 'https://batch.test', env, store, fetchImpl, now });
  assert.ok(res.hydration?.payload, 'Expected Phase 1 to return hydration payload');
  assert.equal(kvMap.size, 0, 'Phase 1 should not write partial cache before hydration finishes');

  let rounds = 0;
  while (res.hydration?.payload) {
    assert.ok(++rounds <= (redirect ? 6 : 3), 'Must finish in bounded batches');
    res = await executeArticlesHydrate({
      payload: res.hydration.payload,
      sig: res.hydration.sig,
      env,
      store,
      fetchImpl,
      now,
    });
  }
  assert.equal(res.hydration, null);
  assert.equal(res.grade, 'A');
  assert.equal(res.metrics.recent12mPosts, count);
  assert.equal(res.metrics.wordSampleCount, count);
  assert.ok(kvMap.size >= 1, 'Final Phase 2 batch should write estimate cache');
}

test('Phase 1 -> Phase 2 /api/articles batch hydration completes recent-12m posts and caches result',
  () => verifyBatchHydration(48, false));

test('SPA retries preserve all 60 articles across the initial budget and signed batches',
  () => verifyBatchHydration(60, true));

test('collectBlogEvidence discovers /feed/ even when earlier fallback paths return SPA HTML shells', async () => {
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const spaHtml = '<!doctype html><html><head><title>SPA Blog</title></head><body><div id="app"></div></body></html>';
  const rssXml = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>SPA Blog</title>
    <item><title>Post 1</title><link>https://spa.test/post/1/</link><pubDate>Thu, 24 Dec 2026 08:00:00 GMT</pubDate><description>Summary 1</description></item>
    <item><title>Post 2</title><link>https://spa.test/post/2/</link><pubDate>Tue, 22 Dec 2026 08:00:00 GMT</pubDate><description>Summary 2</description></item>
    <item><title>Post 3</title><link>https://spa.test/post/3/</link><pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate><description>Summary 3</description></item>
  </channel></rss>`;
  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://spa.test/feed/') {
      return makeResponse(rssXml, { url: u, contentType: 'application/rss+xml; charset=utf-8' });
    }
    if (u === 'https://spa.test/sitemap.xml') {
      return makeResponse('<urlset><url><loc>https://spa.test/post/1/</loc></url><url><loc>https://spa.test/post/2/</loc></url><url><loc>https://spa.test/post/3/</loc></url></urlset>', { url: u, contentType: 'application/xml' });
    }
    if (u.startsWith('https://spa.test/')) {
      return makeResponse(spaHtml, { url: u, contentType: 'text/html; charset=utf-8' });
    }
    return makeResponse('Not Found', { status: 404, url: u });
  };

  const ev = await collectBlogEvidence('https://spa.test', { fetchImpl, now });
  assert.equal(ev.metrics.articleCount, 3);
  assert.equal(ev.metrics.recent12mPosts, 3);
  assert.equal(ev.metrics.recent12mActiveMonths, 2);
  assert.equal(ev.metrics.trustedDateCount, 3);
});

test('SPA articles retry once with Googlebot within the batch budget', async () => {
  const urls = Array.from({ length: 20 }, (_, i) => 'https://spa.test/post/' + i + '/');
  const shell = '<body><div id="app"></div><script type="module" src="/app.js"></script></body>';
  const article = '<meta property="article:published_time" content="2026-12-24T08:32:15Z"><article>这是一篇真实的博客文章，记录今天发生的事情。</article>';
  const now = Date.UTC(2026, 11, 25);
  const calls = new Map();
  const fetchImpl = async (url, { headers }) => {
    const uas = calls.get(url) || [];
    uas.push(headers['User-Agent']);
    calls.set(url, uas);
    return makeResponse(headers['User-Agent'] === USER_AGENT ? shell : article, { url });
  };
  const result = await hydrateArticleBatch(urls, { now, fetchImpl });
  assert.equal(result.hydrated.length, 20);
  assert.equal(result.subrequestsUsed, 26);
  for (const hit of result.hydrated) {
    assert.equal(hit.publishedAt, Date.parse('2026-12-24T08:32:15Z'));
    assert.ok(hit.wordCount > 10);
    const uas = calls.get(hit.url);
    if (uas.length === 2) assert.equal(uas[0], USER_AGENT);
    assert.match(uas.at(-1), /Googlebot\/2\.1/);
  }

  for (const [body, status, budgetLimit, expected] of [
    [article, 200, 5, 1], ['<body>Checking your browser</body>', 200, 5, 1],
    [shell, 403, 5, 1], [shell, 200, 1, 1], [shell, 200, 5, 2],
  ]) {
    const batch = await hydrateArticleBatch([urls[0]], {
      now, budgetLimit, fetchImpl: async (url) => makeResponse(body, { url, status }),
    });
    assert.equal(batch.subrequestsUsed, expected);
    assert.equal(batch.hydrated.length, body === article ? 1 : 0);
  }
});

test('redirected SPA articles survive Phase 2 overflow and finish before caching',
  () => verifyBatchHydration(60, true, true));
