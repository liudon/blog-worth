/**
 * Bounded blog evidence collector for BlogWorth.
 * Zero `node:*` imports — runs identically in Cloudflare Workers and Node.js >= 22.
 */

import { isPrivateIp, normalizeBlogUrl, toDisplayHost } from './url-safety.js';

export const USER_AGENT = 'BlogWorth/1.0 (+https://blog-worth.liudon.xyz)';
export const DEFAULT_SUBREQUEST_BUDGET = 45;
export const BATCH_HYDRATE_SIZE = 20;
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const SAMPLE_CONCURRENCY = 6;
const MAX_RECENT_HYDRATE_TOTAL = 60;

const COMMON_FEED_PATHS = ['/rss.xml', '/feed.xml', '/atom.xml', '/index.xml', '/feed/', '/feed', '/index.json'];
const COMMON_SITEMAP_PATHS = ['/sitemap.xml', '/sitemap_index.xml', '/post-sitemap.xml'];
const COMMON_SEARCH_PATHS = ['/search.json', '/index.json', '/content.json'];
const COMMON_ARCHIVE_PATHS = ['/archives/', '/archives', '/archive/', '/archive'];

const LANG_PREFIX_RE = /^(?:en|en-us|en-gb|ja|jp|ko|de|fr|es|ru|zh-tw|zh-hk)$/i;

const NON_POST_SITEMAP_RE =
  /(?:^|[/_-])(?:tags?|post_tags?|categories|category|cats?|authors?|pages?|attachments?|products?|taxonom(?:y|ies)|labels?|topics?|series|archives?)(?:[-_]sitemap|\d*\.xml)|sitemap[-_]?(?:tags?|categories|category|authors?|pages?|tax|misc)/i;

const TAXONOMY_OR_SYSTEM_SEG_RE =
  /(?:^|\/)(?:tags?|labels?|topics?|categories|category|cats?|series|collections?|columns?|authors?|users?|members?|pages?|page\/\d+|search|login|admin|wp-admin|wp-content|wp-includes|wp-json|comment-page-\d+|attachments?|feed|rss|atom|sitemap|assets?|static|cdn-cgi|api)(?:\/|$)/i;

const STATIC_PAGE_RE =
  /^\/(?:en\/)?(?:list|home|index|archives?|posts?|blog|articles?|about|about-me|aboutme|links?|friends?|search|time|timeline|privacy|terms|contact|guestbook|messages?|donate|sponsor|resume|cv|projects?|portfolio|now|uses|colophon|subscribe|changelog|summary|stats|404|movies?|films?|books?|reading|music|games?|photos?|gallery|album|daily|life|tools|products|services|memos?|talks?|moments?|bookmarks?|blogroll|gear|setup|sitemap)(?:\.html?)?\/?$/i;

const DATE_ARCHIVE_ONLY_RE = /^\/(?:archives?\/|date\/)?20\d{2}(?:\/(?:0?[1-9]|1[0-2]))?\/?$/i;

const ASSET_EXT_RE =
  /\.(?:jpg|jpeg|png|gif|webp|svg|ico|css|js|mjs|json|xml|pdf|zip|tar|gz|mp3|mp4|woff2?|ttf|eot)$/i;

const CHALLENGE_PAGE_RE =
  /(?:just a moment|attention required|checking your browser|cf-browser-verification|\/cdn-cgi\/challenge-platform|verify you are human|please enable javascript|enable javascript and cookies|access denied|安全验证|人机验证|雷池|safeline)/i;
const LOADING_SHELL_RE = /^(?:loading|please wait|加载中|正在加载|请稍候)[.…!\s]*$/i;
const SEMANTIC_BODY_RE =
  /<(?:article|main)\b[^>]*>|<div\b[^>]*(?:class|id)\s*=\s*(?:"[^"]*(?:post|entry|article|markdown|content|prose)[^"]*"|'[^']*(?:post|entry|article|markdown|content|prose)[^']*')/i;

export class BudgetExhaustedError extends Error {
  constructor(message = '单次请求预算已达上限') {
    super(message);
    this.name = 'BudgetExhaustedError';
    this.code = 'BUDGET_EXHAUSTED';
  }
}

export function createSubrequestBudget(limit = DEFAULT_SUBREQUEST_BUDGET) {
  let used = 0;
  return {
    limit,
    get used() {
      return used;
    },
    get remaining() {
      return Math.max(0, limit - used);
    },
    consume(count = 1) {
      if (used + count > limit) return false;
      used += count;
      return true;
    },
  };
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function stripHtml(html) {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<(?:script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|svg|template)>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function countTextWords(text) {
  const plain = String(text || '').trim();
  if (!plain) return 0;
  const cjk = plain.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g)?.length || 0;
  const nonCjk = plain
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ')
    .match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)?.length || 0;
  return cjk + nonCjk;
}

export function countBodyWordsWithCodeCap(fragment) {
  const raw = String(fragment || '');
  let codeWords = 0;
  const withoutPre = raw.replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, (block) => {
    codeWords += countTextWords(stripHtml(block));
    return ' ';
  });
  const proseWords = countTextWords(stripHtml(withoutPre));
  // Cap code-block contribution at 400 words per article so raw log/code dumps don't skew valuations
  return proseWords + Math.min(400, Math.round(codeWords * 0.5));
}

function extractCleanedBodyFragment(html) {
  const raw = String(html || '');
  const semanticMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(raw) ||
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(raw);
  const hasSemanticContainer = Boolean(semanticMatch) || SEMANTIC_BODY_RE.test(raw);
  const fallbackMatch = semanticMatch || /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(raw);
  const fragment = (fallbackMatch ? fallbackMatch[1] : raw)
    .replace(
      /<(?:nav|header|footer|aside|form|script|style|noscript)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form|script|style|noscript)>/gi,
      ' ',
    )
    .replace(/<div[^>]+id=["'](?:comments|twikoo|waline|giscus|disqus)[^"']*["'][^>]*>[\s\S]*$/i, ' ');
  return { fragment, hasSemanticContainer };
}

export function inspectArticleBody(html) {
  const raw = String(html || '');
  if (!raw.trim()) {
    return {
      wordCount: 0,
      hasSemanticContainer: false,
      hasMedia: false,
      isChallengePage: false,
      isLoadingShell: false,
      parseable: false,
      fingerprint: '',
    };
  }
  const { fragment, hasSemanticContainer } = extractCleanedBodyFragment(raw);
  const wordCount = countBodyWordsWithCodeCap(fragment);
  const plainBody = stripHtml(fragment);
  const hasMedia = hasSemanticContainer && /<(?:img|picture|video|audio)\b/i.test(fragment);
  const isChallengePage = wordCount < 80 && CHALLENGE_PAGE_RE.test(raw);
  const isLoadingShell = wordCount < 15 && !hasMedia && LOADING_SHELL_RE.test(plainBody);
  const parseable =
    !isChallengePage &&
    !isLoadingShell &&
    (hasSemanticContainer ? wordCount >= 10 || hasMedia : wordCount >= 40);
  const normalizedBody = plainBody.replace(/\s+/g, ' ').toLowerCase();
  const mid = Math.floor(normalizedBody.length / 2);
  const fingerprint =
    normalizedBody.length <= 240
      ? normalizedBody
      : `${normalizedBody.slice(0, 80)}|${normalizedBody.slice(mid, mid + 80)}|${normalizedBody.slice(-80)}`;
  return { wordCount, hasSemanticContainer, hasMedia, isChallengePage, isLoadingShell, parseable, fingerprint };
}

function parseAttributes(tagStr) {
  const attrs = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = attrRe.exec(tagStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function extractDateFromUrl(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname;
    const m = /(?:^|\/)(199\d|20\d{2})\/(0?[1-9]|1[0-2])(?:\/(0?[1-9]|[12]\d|3[01]))?(?:\/|$)/.exec(pathname);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3] || '01').padStart(2, '0')}`;
    const compact = /(?:^|\/)(199\d|20\d{2})\/(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\/|$)/.exec(pathname);
    if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
    return '';
  } catch {
    return '';
  }
}

export function parseValidTimestamp(rawDate, now = Date.now()) {
  if (!rawDate) return null;
  const s = String(rawDate).trim();
  if (!s) return null;
  const ts = Date.parse(s);
  if (!Number.isFinite(ts)) return null;
  const minTs = Date.UTC(1995, 0, 1);
  const maxTs = now + 7 * 86_400_000;
  if (ts < minTs || ts > maxTs) return null;
  return ts;
}

export function extractArticleMetadata(html, urlStr, now = Date.now()) {
  const raw = String(html || '');
  let title = '';
  let pubMeta = '';
  let dateSource = '';
  let hasExplicitArticleSchema = false;

  const ldRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let lm;
  while ((lm = ldRe.exec(raw)) !== null) {
    try {
      const parsed = JSON.parse(lm[1].trim());
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const typeStr = Array.isArray(node['@type']) ? node['@type'].join(' ') : String(node['@type'] || '');
        if (/(?:Article|BlogPosting|NewsArticle)/i.test(typeStr)) {
          hasExplicitArticleSchema = true;
          if (!pubMeta && typeof node.datePublished === 'string') {
            pubMeta = node.datePublished.trim();
            dateSource = 'jsonld';
          }
          if (!title && typeof node.headline === 'string') {
            title = decodeHtmlEntities(node.headline.trim());
          }
        }
      }
    } catch {}
  }

  let ogType = '';
  const metaRe = /<meta\s+[^>]*>/gi;
  let mm;
  while ((mm = metaRe.exec(raw)) !== null) {
    const attrs = parseAttributes(mm[0]);
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    const val = (attrs.content || '').trim();
    if (!val) continue;
    if (key === 'og:type') ogType = val.toLowerCase();
    if (!title && (key === 'og:title' || key === 'twitter:title')) title = val;
    if (
      !pubMeta &&
      (key === 'article:published_time' ||
        key === 'og:published_time' ||
        key === 'publish_date' ||
        key === 'datepublished' ||
        key === 'pubdate')
    ) {
      pubMeta = val;
      dateSource = 'meta';
    }
  }

  if (!pubMeta) {
    const timeRe = /<time\s+[^>]*>/gi;
    let tm;
    while ((tm = timeRe.exec(raw)) !== null) {
      const tagStr = tm[0];
      if (/(?:update|modif|lastmod)/i.test(tagStr)) continue;
      const attrs = parseAttributes(tagStr);
      if (attrs.datetime) {
        pubMeta = attrs.datetime.trim();
        dateSource = 'time';
        break;
      }
    }
  }

  if (!pubMeta) {
    const urlDate = extractDateFromUrl(urlStr);
    if (urlDate) {
      pubMeta = urlDate;
      dateSource = 'url';
    }
  }

  if (!title) {
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(raw);
    if (h1) title = stripHtml(h1[1]);
  }
  if (!title) {
    const t = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
    if (t) title = stripHtml(t[1]);
  }

  const htmlWithoutRelated = raw
    .replace(/<(?:aside|nav|footer)\b[^>]*>[\s\S]*?<\/(?:aside|nav|footer)>/gi, ' ')
    .replace(
      /<(?:section|div)\b[^>]*(?:class|id)\s*=\s*(?:"[^"]*(?:related|recommend|similar|more-posts)[^"]*"|'[^']*(?:related|recommend|similar|more-posts)[^']*')[^>]*>[\s\S]*?<\/(?:section|div)>/gi,
      ' ',
    );
  const mainArticleTagCount = (htmlWithoutRelated.match(/<article\b/gi) || []).length;
  const distinctTimeDates = new Set();
  const bodyTimeRe = /<time\s+[^>]*>/gi;
  let btm;
  while ((btm = bodyTimeRe.exec(htmlWithoutRelated)) !== null) {
    const dt = parseAttributes(btm[0]).datetime || '';
    const dm = /\d{4}-\d{2}-\d{2}/.exec(dt);
    if (dm) distinctTimeDates.add(dm[0]);
  }
  const isListingPage =
    (!hasExplicitArticleSchema && mainArticleTagCount >= 3 && ogType !== 'article') ||
    distinctTimeDates.size >= 8;

  const publishedAt = parseValidTimestamp(pubMeta, now);
  return {
    title: title.slice(0, 140),
    publishedAt,
    dateSource: publishedAt ? dateSource : '',
    isListingPage,
  };
}

async function readResponseBytesWithLimit(res, maxBytes, signal) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    if (signal?.aborted) throw signal.reason || new Error('请求超时');
    const buf = new Uint8Array(await res.arrayBuffer());
    const truncated = buf.byteLength > maxBytes;
    return { bytes: truncated ? buf.subarray(0, maxBytes) : buf, truncated };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  const onAbort = () => reader.cancel().catch(() => {});
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason || new Error('请求超时');
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        truncated = true;
        const rem = maxBytes - total;
        if (rem > 0) {
          chunks.push(value.subarray(0, rem));
          total += rem;
        }
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { bytes: out, truncated };
}

function sameSiteHost(hostA, hostB) {
  const a = String(hostA || '').toLowerCase().replace(/^www\./, '');
  const b = String(hostB || '').toLowerCase().replace(/^www\./, '');
  return Boolean(a) && a === b;
}

function isSameSiteUrl(targetUrl, siteOrigin) {
  if (!siteOrigin) return true;
  try {
    const a = new URL(targetUrl);
    const b = new URL(siteOrigin);
    return sameSiteHost(a.hostname, b.hostname);
  } catch {
    return false;
  }
}

async function safeFetchText(
  url,
  {
    timeoutMs = 8000,
    maxBytes = 2.5 * 1024 * 1024,
    fetchImpl = fetch,
    assertHostname = async () => {},
    assertAllowedUrl = () => {},
    budget = null,
    userAgent = USER_AGENT,
    maxRedirects = 2,
  } = {},
) {
  let currentUrl = normalizeBlogUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const parsed = new URL(currentUrl);
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
      if ((/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) && isPrivateIp(host)) {
        throw new Error('不支持内网 IP 地址');
      }
      await assertAllowedUrl(currentUrl);
      await assertHostname(parsed.hostname);
      if (budget && !budget.consume(1)) throw new BudgetExhaustedError();

      const res = await fetchImpl(currentUrl, {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': userAgent,
          Accept:
            'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        res.body?.cancel?.().catch(() => {});
        if (!loc) {
          const err = new Error(`HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        if (hop >= maxRedirects) throw new Error('重定向次数过多');
        currentUrl = normalizeBlogUrl(new URL(loc, currentUrl).href);
        if (userAgent === GOOGLEBOT_UA && new URL(currentUrl).origin !== new URL(url).origin) {
          userAgent = USER_AGENT;
        }
        continue;
      }

      if (!res.ok) {
        res.body?.cancel?.().catch(() => {});
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }

      const { bytes, truncated } = await readResponseBytesWithLimit(res, maxBytes, controller.signal);
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      return {
        text,
        truncated,
        finalUrl: res.url || currentUrl,
        contentType: res.headers.get('content-type') || '',
      };
    }
    throw new Error('重定向次数过多');
  } finally {
    clearTimeout(timer);
  }
}

export function extractHomepageDiscovery(html, baseUrl) {
  const raw = String(html || '');
  let title = '';
  const ogTitle =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(raw) ||
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i.exec(raw);
  if (ogTitle) title = decodeHtmlEntities(ogTitle[1]).trim();
  if (!title) {
    const t = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
    if (t) title = stripHtml(t[1]);
  }

  const feedLinks = [];
  const sitemapLinks = [];
  const iconEntries = [];
  const linkRe = /<link\s+[^>]*>/gi;
  let lm;
  while ((lm = linkRe.exec(raw)) !== null) {
    const attrs = parseAttributes(lm[0]);
    const rel = String(attrs.rel || '').toLowerCase();
    const type = String(attrs.type || '').toLowerCase();
    const href = attrs.href;
    if (!href) continue;
    try {
      const abs = new URL(href, baseUrl).href;
      if (rel.includes('alternate') && (type.includes('rss') || type.includes('atom') || type.includes('json') || type.includes('xml'))) {
        feedLinks.push({ url: abs, type });
      }
      if (rel.includes('sitemap')) {
        sitemapLinks.push(abs);
      }
      const relTokens = rel.split(/\s+/);
      if (relTokens.some((r) => r === 'icon' || r === 'apple-touch-icon' || r === 'apple-touch-icon-precomposed' || r === 'shortcut')) {
        const isApple = relTokens.some((r) => r.startsWith('apple-touch-icon'));
        const isMask = relTokens.includes('mask-icon');
        const isSvg = type.includes('svg') || /\.svg(?:$|\?)/i.test(abs);
        const isRaster = /\.(?:png|webp|jpe?g)(?:$|\?)/i.test(abs) || /image\/(?:png|webp|jpeg)/.test(type);
        const sizeStr = String(attrs.sizes || '');
        const dimMatch = sizeStr.match(/(\d{2,4})x(\d{2,4})/i) || abs.match(/(?:^|[-_/.])(\d{2,4})x(\d{2,4})(?:\.[a-z0-9]+)?(?:$|\?)/i);
        const dim = dimMatch ? Math.max(Number(dimMatch[1]), Number(dimMatch[2])) : 0;
        let score = 1;
        if (isMask) score = 0.5;
        else if (isApple && (dim === 0 || dim <= 220)) score = 6;
        else if ((isRaster || isApple) && dim >= 96 && dim <= 220) score = 5;
        else if (isSvg) score = 4.5;
        else if (isApple) score = 4;
        else if (isRaster && (dim === 0 || dim >= 64)) score = 3;
        iconEntries.push({ url: abs, score });
      }
    } catch {}
  }
  iconEntries.sort((a, b) => b.score - a.score);
  const faviconCandidates = [...new Set(iconEntries.map((e) => e.url))];

  const archiveHints = [];
  const anchorRe = /<a\s+[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi;
  let am;
  while ((am = anchorRe.exec(raw)) !== null) {
    const href = am[1] || am[2] || '';
    const text = stripHtml(am[3]).toLowerCase();
    if (!href || href.startsWith('#')) continue;
    try {
      const abs = new URL(href, baseUrl);
      if (abs.origin !== new URL(baseUrl).origin) continue;
      if (/^\/?(?:archives?|posts|blog)\/?$/i.test(abs.pathname) || /(?:归档|archive|全部文章|所有文章)/i.test(text)) {
        if (!archiveHints.includes(abs.href)) archiveHints.push(abs.href);
      }
    } catch {}
  }

  return {
    title: (title || toDisplayHost(baseUrl)).slice(0, 80),
    feedLinks,
    sitemapLinks,
    faviconCandidates,
    archiveHints: archiveHints.slice(0, 3),
  };
}

async function fetchFaviconDataUrl(
  faviconUrl,
  {
    fetchImpl = fetch,
    assertHostname = async () => {},
    assertAllowedUrl = () => {},
    budget = null,
    referer = '',
    timeoutMs = 4500,
    maxBytes = 64 * 1024,
  } = {},
) {
  if (!faviconUrl) return '';
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon)(?:;[^,]*)?,/i.test(faviconUrl)) {
    return faviconUrl.length <= 96 * 1024 ? faviconUrl : '';
  }
  let currentUrl;
  try {
    currentUrl = normalizeBlogUrl(faviconUrl);
  } catch {
    return '';
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
  try {
    for (let hop = 0; hop <= 2; hop += 1) {
      const parsed = new URL(currentUrl);
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
      if ((/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) && isPrivateIp(host)) return '';
      await assertAllowedUrl(currentUrl);
      await assertHostname(parsed.hostname);
      if (budget && !budget.consume(1)) return '';

      const headers = { 'User-Agent': USER_AGENT, Accept: 'image/*,*/*;q=0.8' };
      if (referer) {
        try {
          const refUrl = new URL(referer);
          if (refUrl.protocol === 'http:' || parsed.protocol === 'https:') {
            headers.Referer = `${refUrl.origin}/`;
          }
        } catch {}
      }

      const res = await fetchImpl(currentUrl, { signal: controller.signal, redirect: 'manual', headers });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        res.body?.cancel?.().catch(() => {});
        if (!loc || hop >= 2) return '';
        currentUrl = normalizeBlogUrl(new URL(loc, currentUrl).href);
        continue;
      }
      if (!res.ok) {
        res.body?.cancel?.().catch(() => {});
        return '';
      }
      const rawType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const mime = rawType.startsWith('image/')
        ? rawType
        : /\.svg(?:$|\?)/i.test(currentUrl) ? 'image/svg+xml'
        : /\.png(?:$|\?)/i.test(currentUrl) ? 'image/png'
        : /\.webp(?:$|\?)/i.test(currentUrl) ? 'image/webp'
        : /\.jpe?g(?:$|\?)/i.test(currentUrl) ? 'image/jpeg'
        : /\.ico(?:$|\?)/i.test(currentUrl) ? 'image/x-icon'
        : '';
      if (!mime) {
        res.body?.cancel?.().catch(() => {});
        return '';
      }
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > maxBytes) {
        res.body?.cancel?.().catch(() => {});
        return '';
      }
      const { bytes, truncated } = await readResponseBytesWithLimit(res, maxBytes, controller.signal);
      if (truncated || !bytes.length) return '';
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return `data:${mime};base64,${btoa(binary)}`;
    }
    return '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function firstTagContent(block, tagNames) {
  for (const name of tagNames) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<${esc}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${esc}>`, 'i');
    const m = re.exec(block);
    if (m) return decodeHtmlEntities(m[1]).trim();
  }
  return '';
}

export function parseFeed(rawText, baseUrl, now = Date.now()) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // JSON Feed 1.x
  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text);
      if (!Array.isArray(data?.items)) return null;
      const items = data.items
        .map((it) => {
          const url = it.url || it.external_url;
          if (!url) return null;
          const absUrl = new URL(url, baseUrl).href;
          const publishedAt = parseValidTimestamp(it.date_published, now) || parseValidTimestamp(extractDateFromUrl(absUrl), now);
          const bodyHtml = it.content_html || it.content_text || '';
          const bodyInfo = bodyHtml ? inspectArticleBody(`<article>${bodyHtml}</article>`) : null;
          return {
            url: absUrl,
            title: decodeHtmlEntities(it.title || ''),
            publishedAt,
            hasFullContent: Boolean(bodyInfo && bodyInfo.wordCount >= 120),
            wordCount: bodyInfo ? bodyInfo.wordCount : 0,
            fingerprint: bodyInfo ? bodyInfo.fingerprint : '',
            dateSource: parseValidTimestamp(it.date_published, now) ? 'feed' : publishedAt ? 'url' : '',
          };
        })
        .filter(Boolean);
      return { format: 'json', title: decodeHtmlEntities(data.title || ''), items };
    } catch {
      return null;
    }
  }

  // RSS 2.0
  if (/<rss\b|<channel\b/i.test(text)) {
    const channelTitle = firstTagContent(text.split(/<item\b/i)[0] || '', ['title']);
    const items = [];
    const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(text)) !== null) {
      const block = m[1];
      const link = firstTagContent(block, ['link', 'guid']);
      if (!link) continue;
      let absUrl = '';
      try {
        absUrl = new URL(link.trim(), baseUrl).href;
      } catch {
        continue;
      }
      const rawPub = firstTagContent(block, ['pubDate', 'dc:date', 'published']);
      const pubTs = parseValidTimestamp(rawPub, now) || parseValidTimestamp(extractDateFromUrl(absUrl), now);
      const encoded = firstTagContent(block, ['content:encoded']);
      const desc = firstTagContent(block, ['description']);
      const bodyHtml = encoded || desc;
      const bodyInfo = bodyHtml ? inspectArticleBody(`<article>${bodyHtml}</article>`) : null;
      items.push({
        url: absUrl,
        title: firstTagContent(block, ['title']),
        publishedAt: pubTs,
        hasFullContent: Boolean(encoded && bodyInfo && bodyInfo.wordCount >= 120),
        wordCount: bodyInfo ? bodyInfo.wordCount : 0,
        fingerprint: bodyInfo ? bodyInfo.fingerprint : '',
        dateSource: parseValidTimestamp(rawPub, now) ? 'feed' : pubTs ? 'url' : '',
      });
    }
    if (items.length > 0 || /<rss\b/i.test(text)) {
      return { format: 'rss', title: channelTitle, items };
    }
  }

  // Atom 1.0 (strictly prefer <published>; never treat <updated> as publish date)
  if (/<feed\b/i.test(text)) {
    const feedTitle = firstTagContent(text.split(/<entry\b/i)[0] || '', ['title']);
    const items = [];
    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    let m;
    while ((m = entryRe.exec(text)) !== null) {
      const block = m[1];
      let link = '';
      const linkTags = block.match(/<link\b[^>]*>/gi) || [];
      for (const lt of linkTags) {
        const attrs = parseAttributes(lt);
        if (!attrs.rel || attrs.rel === 'alternate') {
          link = attrs.href || '';
          if (link) break;
        }
      }
      if (!link) link = firstTagContent(block, ['id']);
      let absUrl = '';
      try {
        absUrl = new URL(link.trim(), baseUrl).href;
      } catch {
        continue;
      }
      const rawPub = firstTagContent(block, ['published', 'dc:date']);
      const pubTs = parseValidTimestamp(rawPub, now) || parseValidTimestamp(extractDateFromUrl(absUrl), now);
      const content = firstTagContent(block, ['content']);
      const summary = firstTagContent(block, ['summary']);
      const bodyHtml = content || summary;
      const bodyInfo = bodyHtml ? inspectArticleBody(`<article>${bodyHtml}</article>`) : null;
      items.push({
        url: absUrl,
        title: firstTagContent(block, ['title']),
        publishedAt: pubTs,
        hasFullContent: Boolean(content && bodyInfo && bodyInfo.wordCount >= 120),
        wordCount: bodyInfo ? bodyInfo.wordCount : 0,
        fingerprint: bodyInfo ? bodyInfo.fingerprint : '',
        dateSource: parseValidTimestamp(rawPub, now) ? 'feed' : pubTs ? 'url' : '',
      });
    }
    return { format: 'atom', title: feedTitle, items };
  }

  return null;
}

export function inferRssUrlProfile(items, siteOrigin) {
  const counts = new Map();
  const langPrefixes = new Set();
  let total = 0;
  for (const it of items || []) {
    const rawUrl = it?.url || it?.link;
    if (!rawUrl) continue;
    try {
      const u = new URL(rawUrl);
      if (siteOrigin && u.origin !== siteOrigin) continue;
      const segs = u.pathname.toLowerCase().split('/').filter(Boolean);
      total += 1;
      if (segs.length >= 2) {
        if (LANG_PREFIX_RE.test(segs[0])) langPrefixes.add(segs[0]);
        const key = /^(?:199\d|20\d{2})$/.test(segs[0]) ? '__YEAR__' : segs[0];
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    } catch {}
  }
  let prefix = '';
  if (total >= 3) {
    let bestKey = '';
    let bestCount = 0;
    for (const [k, c] of counts) {
      if (c > bestCount) {
        bestKey = k;
        bestCount = c;
      }
    }
    if (bestCount / total >= 0.8) prefix = bestKey;
  }
  return { prefix, hasItems: total >= 3, langPrefixes };
}

export function isLikelyArticleUrl(urlStr, siteOrigin, rssProfileOrPrefix = '') {
  try {
    const parsed = new URL(urlStr);
    if (siteOrigin && parsed.origin !== siteOrigin) return false;
    if (parsed.search && /[?&](?:tag|tags|cat|category|page|paged|s|search|author)=/i.test(parsed.search)) {
      return false;
    }
    const p = parsed.pathname.toLowerCase();
    if (!p || p === '/' || /^\/index\.html?$/i.test(p)) return false;
    if (ASSET_EXT_RE.test(p)) return false;
    if (TAXONOMY_OR_SYSTEM_SEG_RE.test(p)) return false;
    if (STATIC_PAGE_RE.test(p)) return false;
    if (DATE_ARCHIVE_ONLY_RE.test(p)) return false;

    const segments = p.split('/').filter(Boolean);
    if (!segments.length) return false;

    const profile =
      typeof rssProfileOrPrefix === 'string'
        ? { prefix: rssProfileOrPrefix, hasItems: false, langPrefixes: new Set() }
        : rssProfileOrPrefix || { prefix: '', hasItems: false, langPrefixes: new Set() };

    if (
      profile.hasItems &&
      segments.length >= 2 &&
      LANG_PREFIX_RE.test(segments[0]) &&
      !profile.langPrefixes.has(segments[0])
    ) {
      return false;
    }
    if (profile.prefix === '__YEAR__') {
      return (
        segments.length >= 2 &&
        (/^(?:199\d|20\d{2}|0000)$/.test(segments[0]) || Boolean(profile.extraPrefixes?.has(segments[0])))
      );
    }
    if (profile.prefix) {
      return (
        segments.length >= 2 &&
        (segments[0] === profile.prefix || Boolean(profile.extraPrefixes?.has(segments[0])))
      );
    }
    if (segments.length === 1 && segments[0].length < 4) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseSitemapXml(xmlText, baseUrl, siteOrigin, now = Date.now(), rssProfile = null) {
  const text = String(xmlText || '');
  if (/<sitemapindex\b/i.test(text)) {
    const subSitemaps = [];
    const smRe = /<sitemap\b[^>]*>([\s\S]*?)<\/sitemap>/gi;
    let m;
    while ((m = smRe.exec(text)) !== null) {
      const loc = firstTagContent(m[1], ['loc']);
      if (!loc) continue;
      try {
        const abs = new URL(loc, baseUrl).href;
        if (NON_POST_SITEMAP_RE.test(abs)) continue;
        subSitemaps.push(abs);
      } catch {}
    }
    return { kind: 'index', subSitemaps, urls: [] };
  }

  if (/<urlset\b/i.test(text)) {
    const rawEntries = [];
    const urlRe = /<url\b[^>]*>([\s\S]*?)<\/url>/gi;
    let m;
    while ((m = urlRe.exec(text)) !== null) {
      const loc = firstTagContent(m[1], ['loc']);
      if (!loc) continue;
      try {
        const abs = new URL(loc, baseUrl).href;
        rawEntries.push({ abs, rawLastmod: firstTagContent(m[1], ['lastmod']) });
      } catch {}
    }

    let effectiveProfile = rssProfile;
    if (rssProfile && typeof rssProfile === 'object' && rssProfile.prefix) {
      const baseProfile = {
        prefix: '',
        hasItems: Boolean(rssProfile.hasItems),
        langPrefixes: rssProfile.langPrefixes || new Set(),
      };
      const prefixCounts = new Map();
      for (const entry of rawEntries) {
        if (!isLikelyArticleUrl(entry.abs, siteOrigin, baseProfile)) continue;
        try {
          const segs = new URL(entry.abs).pathname.toLowerCase().split('/').filter(Boolean);
          if (segs.length >= 2) {
            prefixCounts.set(segs[0], (prefixCounts.get(segs[0]) || 0) + 1);
          }
        } catch {}
      }
      const extraPrefixes = new Set(rssProfile.extraPrefixes || []);
      for (const [seg, count] of prefixCounts) {
        if (count >= 10) extraPrefixes.add(seg);
      }
      if (extraPrefixes.size > 0) {
        effectiveProfile = { ...rssProfile, extraPrefixes };
      }
    }

    const urls = [];
    for (const entry of rawEntries) {
      if (!isLikelyArticleUrl(entry.abs, siteOrigin, effectiveProfile)) continue;
      const urlDateStr = extractDateFromUrl(entry.abs);
      const urlTs = parseValidTimestamp(urlDateStr, now);
      const lastmodHint = parseValidTimestamp(entry.rawLastmod, now);
      urls.push({
        url: entry.abs,
        publishedAt: urlTs,
        lastmodHint,
        dateSource: urlTs ? 'url' : '',
      });
    }
    return { kind: 'urlset', subSitemaps: [], urls };
  }

  return null;
}

export function parseSearchIndexJson(rawText, siteOrigin, now = Date.now(), rssProfile = null) {
  try {
    const parsed = JSON.parse(String(rawText || ''));
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.posts)
        ? parsed.posts
        : Array.isArray(parsed?.items)
          ? parsed.items
          : [];
    if (!list.length) return [];
    const items = [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const rawUrl = row.url || row.permalink || row.link || row.path;
      if (!rawUrl) continue;
      let absUrl = '';
      try {
        absUrl = new URL(rawUrl, siteOrigin).href;
      } catch {
        continue;
      }
      if (!isLikelyArticleUrl(absUrl, siteOrigin, rssProfile)) continue;
      const rawPub = row.date || row.datePublished || row.published || row.pubDate || '';
      const pubTs = parseValidTimestamp(rawPub, now) || parseValidTimestamp(extractDateFromUrl(absUrl), now);
      const bodyStr = row.content || row.text || '';
      const words = bodyStr ? countBodyWordsWithCodeCap(bodyStr) : 0;
      items.push({
        url: absUrl,
        title: decodeHtmlEntities(row.title || ''),
        publishedAt: pubTs,
        hasFullContent: words >= 120,
        wordCount: words,
        dateSource: parseValidTimestamp(rawPub, now) ? 'search-index' : pubTs ? 'url' : '',
      });
    }
    return items;
  } catch {
    return [];
  }
}

export function parseArchivePageHtml(html, baseUrl, siteOrigin, now = Date.now(), rssProfile = null) {
  const raw = String(html || '')
    .replace(/<(?:nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside)>/gi, ' ');
  const items = [];
  const seen = new Set();
  const anchorRe = /<a\s+[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(raw)) !== null) {
    const href = m[1] || m[2] || '';
    const title = stripHtml(m[3]);
    if (!href || href.startsWith('#') || title.length < 2) continue;
    let absUrl = '';
    try {
      absUrl = new URL(href, baseUrl).href;
    } catch {
      continue;
    }
    if (!isLikelyArticleUrl(absUrl, siteOrigin)) continue;
    const key = canonicalArticleKey(absUrl);
    if (seen.has(key)) continue;
    seen.add(key);
    const urlTs = parseValidTimestamp(extractDateFromUrl(absUrl), now);
    items.push({
      url: absUrl,
      title: title.slice(0, 120),
      publishedAt: urlTs,
      hasFullContent: false,
      wordCount: 0,
      dateSource: urlTs ? 'url' : '',
    });
  }
  return items;
}

export function canonicalArticleKey(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/^(?:utm_|fbclid|gclid|yclid|mc_cid|mc_eid|spm)/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();
    const pathPart = parsed.pathname.replace(/\/+$/, '') || '/';
    const hashPart = /^#(?:\/|!\/)/.test(parsed.hash) ? parsed.hash : '';
    return `${parsed.origin.toLowerCase()}${pathPart}${parsed.search}${hashPart}`;
  } catch {
    return String(rawUrl || '').trim();
  }
}

function stableHash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function selectStratifiedSamples(items, maxSamples = 8) {
  if (!items.length || maxSamples <= 0) return [];
  if (items.length <= maxSamples) return [...items];

  const dated = items
    .filter((it) => Number.isFinite(it.publishedAt))
    .sort((a, b) => a.publishedAt - b.publishedAt);
  const undated = items.filter((it) => !Number.isFinite(it.publishedAt));

  // If >=15% of articles lack dates (e.g. Sitemap without URL dates + truncated RSS),
  // blend dated + undated (ordered by lastmodHint or discovery order) so we sample across the whole blog.
  const useFullPool = dated.length < items.length * 0.85 && undated.length > 0;
  const pool = !useFullPool
    ? dated
    : [...items].sort((a, b) => {
        const ta = Number.isFinite(a.publishedAt) ? a.publishedAt : a.lastmodHint;
        const tb = Number.isFinite(b.publishedAt) ? b.publishedAt : b.lastmodHint;
        if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
        if (Number.isFinite(ta)) return -1;
        if (Number.isFinite(tb)) return 1;
        return canonicalArticleKey(a.url).localeCompare(canonicalArticleKey(b.url));
      });

  const chosen = [];
  const chosenKeys = new Set();
  const addItem = (item) => {
    if (!item || chosen.length >= maxSamples) return false;
    const k = canonicalArticleKey(item.url);
    if (chosenKeys.has(k)) return false;
    chosenKeys.add(k);
    chosen.push(item);
    return true;
  };

  // Earliest 2
  addItem(pool[0]);
  addItem(pool[1]);
  // Latest 2
  addItem(pool[pool.length - 1]);
  addItem(pool[pool.length - 2]);
  // Middle 2
  const mid = Math.floor(pool.length / 2);
  addItem(pool[mid]);
  addItem(pool[mid - 1]);

  // Deterministic random 2 across remaining pool
  const remaining = pool
    .filter((it) => !chosenKeys.has(canonicalArticleKey(it.url)))
    .sort((a, b) => stableHash32(a.url) - stableHash32(b.url));
  for (const item of remaining) {
    if (chosen.length >= maxSamples) break;
    addItem(item);
  }
  return chosen;
}

export function aggregateWordCounts(counts) {
  const valid = counts.filter((c) => Number.isFinite(c) && c > 0).sort((a, b) => a - b);
  if (valid.length === 0) {
    return { avgWordCount: 0, sampleCount: 0, method: 'empty' };
  }
  if (valid.length < 3) {
    const mean = Math.round(valid.reduce((sum, n) => sum + n, 0) / valid.length);
    return { avgWordCount: mean, sampleCount: valid.length, method: 'mean' };
  }
  if (valid.length < 6) {
    const mid = Math.floor(valid.length / 2);
    const med = valid.length % 2 === 1 ? valid[mid] : Math.round((valid[mid - 1] + valid[mid]) / 2);
    return { avgWordCount: med, sampleCount: valid.length, method: 'median' };
  }
  const trimmed = valid.slice(1, valid.length - 1);
  const mean = Math.round(trimmed.reduce((sum, n) => sum + n, 0) / trimmed.length);
  return { avgWordCount: mean, sampleCount: valid.length, method: 'trimmed-mean' };
}

function isRedirectedToSiteRoot(requestUrl, finalUrl) {
  try {
    const reqPath = new URL(requestUrl).pathname.replace(/\/+$/, '') || '/';
    const finPath = new URL(finalUrl).pathname.replace(/\/+$/, '') || '/';
    return reqPath !== '/' && (finPath === '/' || /^\/index\.html?$/i.test(finPath));
  } catch {
    return false;
  }
}

function formatHttpAccessError(status) {
  if (status === 403 || status === 567) {
    return `无法访问该博客（HTTP ${status}，站点防火墙拦截）`;
  }
  return `无法访问该博客（HTTP ${status}）`;
}

function isBulkLastmod(articles) {
  const dayCounts = new Map();
  let total = 0;
  for (const it of articles || []) {
    if (!Number.isFinite(it?.lastmodHint)) continue;
    total += 1;
    const day = new Date(it.lastmodHint).toISOString().slice(0, 10);
    dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
  }
  if (total < 10) return false;
  let maxCount = 0;
  for (const c of dayCounts.values()) {
    if (c > maxCount) maxCount = c;
  }
  return maxCount / total >= 0.6;
}

// Local to one collection/batch. Two successful shell conversions enable reuse for sibling URLs.
// A normal article or failed alternate view disables reuse for mixed directories.
async function fetchArticlePage(url, request, renderHints) {
  const parsed = new URL(url);
  const directory = parsed.origin + parsed.pathname.replace(/[^/]+\/?$/, '');
  const direct = renderHints.get(directory) >= 2;
  let alternate = direct;
  try {
    let res = await safeFetchText(url, { ...request, userAgent: direct ? GOOGLEBOT_UA : USER_AGENT });
    if (isRedirectedToSiteRoot(url, res.finalUrl)) {
      renderHints.set(directory, -1);
      return null;
    }
    let bodyInfo = inspectArticleBody(res.text);
    const shell = !bodyInfo.parseable && !bodyInfo.isChallengePage &&
      (bodyInfo.isLoadingShell || bodyInfo.wordCount === 0) &&
      /<(?:body|script|div)\b/i.test(res.text);
    if (!direct && shell && new URL(res.finalUrl).origin === parsed.origin &&
        !extractArticleMetadata(res.text, res.finalUrl, request.now).isListingPage) {
      alternate = true;
      res = await safeFetchText(res.finalUrl, { ...request, maxRedirects: 0, userAgent: GOOGLEBOT_UA });
      bodyInfo = inspectArticleBody(res.text);
    }
    const metadata = extractArticleMetadata(res.text, res.finalUrl, request.now);
    if (!alternate || new URL(res.finalUrl).origin !== parsed.origin || !bodyInfo.parseable || metadata.isListingPage) {
      renderHints.set(directory, -1);
    } else if (renderHints.get(directory) !== -1) {
      renderHints.set(directory, (renderHints.get(directory) || 0) + 1);
    }
    return { res, bodyInfo, metadata };
  } catch (err) {
    if (alternate) renderHints.set(directory, -1);
    throw err;
  }
}

async function fetchAndExtractArticles(
  urls,
  {
    now = Date.now(),
    fetchImpl = fetch,
    assertHostname = async () => {},
    assertAllowedUrl = () => {},
    budget,
    deferred,
    renderHints = new Map(),
    timeoutMs = 4500,
    maxRedirects = 2,
  } = {},
) {
  const extracted = [];
  for (let i = 0; i < urls.length; i += SAMPLE_CONCURRENCY) {
    if (budget && budget.remaining <= 0) {
      deferred?.push(...urls.slice(i));
      break;
    }
    const batch = urls.slice(i, i + SAMPLE_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (url) => {
        try {
          const page = await fetchArticlePage(url, {
            now, maxBytes: 1.5 * 1024 * 1024, fetchImpl, assertHostname, assertAllowedUrl, budget, timeoutMs, maxRedirects,
          }, renderHints);
          if (!page) return null;
          const { bodyInfo, metadata: meta } = page;
          if (meta.isListingPage || !bodyInfo.parseable) return null;
          return {
            url,
            publishedAt: meta.publishedAt || null,
            dateSource: meta.dateSource || '',
            wordCount: bodyInfo.wordCount || 0,
            fingerprint: bodyInfo.fingerprint || '',
          };
        } catch (err) {
          if (err?.code === 'BUDGET_EXHAUSTED') deferred?.push(url);
          return null;
        }
      }),
    );
    for (const hit of results) {
      if (hit) extracted.push(hit);
    }
  }
  return extracted;
}

export async function hydrateArticleBatch(
  urls,
  {
    now = Date.now(),
    fetchImpl = fetch,
    assertHostname = async () => {},
    assertAllowedUrl = () => {},
    budgetLimit = DEFAULT_SUBREQUEST_BUDGET,
  } = {},
) {
  const budget = createSubrequestBudget(budgetLimit);
  const targetUrls = (Array.isArray(urls) ? urls : []).slice(0, BATCH_HYDRATE_SIZE);
  const deferred = [];
  const hydrated = await fetchAndExtractArticles(targetUrls, {
    deferred,
    now,
    fetchImpl,
    assertHostname,
    assertAllowedUrl,
    budget,
  });
  return {
    hydrated,
    deferred,
    subrequestsUsed: budget.used,
  };
}

export function finalizeHydratedEvidence(base, extraHydrated = [], now = Date.now()) {
  const oneYearAgo = now - 365 * 86_400_000;
  const entryMap = new Map();

  for (const entry of base.recentEntries || []) {
    const key = canonicalArticleKey(entry.url);
    entryMap.set(key, { ...entry });
  }

  let newlyDatedCount = 0;
  let earliestTs = base.earliestTs ?? null;
  let latestTs = base.latestTs ?? null;

  for (const hit of extraHydrated || []) {
    if (!hit?.url) continue;
    const key = canonicalArticleKey(hit.url);
    const existing = entryMap.get(key);
    if (existing) {
      if (hit.publishedAt && (!existing.publishedAt || hit.dateSource === 'jsonld' || hit.dateSource === 'meta')) {
        if (!existing.wasPreDated && !existing.publishedAt) newlyDatedCount += 1;
        existing.publishedAt = hit.publishedAt;
      }
      if (hit.wordCount > 0 && !existing.wordCount) {
        existing.wordCount = hit.wordCount;
      }
      if (hit.fingerprint && !existing.fingerprint) {
        existing.fingerprint = hit.fingerprint;
      }
    } else {
      if (hit.publishedAt) newlyDatedCount += 1;
      entryMap.set(key, {
        url: hit.url,
        publishedAt: hit.publishedAt || null,
        wordCount: hit.wordCount || 0,
        fingerprint: hit.fingerprint || '',
        wasPreDated: false,
      });
    }
    if (Number.isFinite(hit.publishedAt)) {
      if (earliestTs === null || hit.publishedAt < earliestTs) earliestTs = hit.publishedAt;
      if (latestTs === null || hit.publishedAt > latestTs) latestTs = hit.publishedAt;
    }
  }

  const mergedEntries = Array.from(entryMap.values());
  const recentPosts = mergedEntries.filter(
    (it) => Number.isFinite(it.publishedAt) && it.publishedAt >= oneYearAgo && it.publishedAt <= now,
  );
  const activeMonthKeys = new Set(
    recentPosts.map((it) => {
      const d = new Date(it.publishedAt);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }),
  );

  const recentWordCounts = recentPosts.filter((it) => it.wordCount > 0).map((it) => it.wordCount);
  const wordAgg = aggregateWordCounts(recentWordCounts);

  const fingerprints = new Set(base.fallbackFingerprints || []);
  let validBodies = base.fallbackBodyCount || 0;
  for (const it of mergedEntries) {
    if (it.wordCount > 0) {
      if (!it.countedInFallback) validBodies += 1;
      if (it.fingerprint) fingerprints.add(it.fingerprint);
    }
  }
  const antiSpamPassed =
    validBodies < 4 || fingerprints.size === 0 || fingerprints.size / validBodies >= 0.5;

  const writingSpanYears =
    earliestTs && latestTs && latestTs > earliestTs
      ? Math.round(((latestTs - earliestTs) / (365.25 * 86_400_000)) * 10) / 10
      : 0;

  const trustedDateCount = (base.datedCount || 0) + newlyDatedCount;
  const hasFullIndex = Boolean(base.hasFullIndex);
  const sitemapTruncated = Boolean(base.sitemapTruncated);
  const hasRichFeedOnly = !hasFullIndex && base.feedChecked && base.feedCount > 25 && writingSpanYears >= 0.5;

  let grade = 'B';
  let completenessNote = '';
  if (!hasFullIndex && !hasRichFeedOnly) {
    grade = 'C';
    completenessNote = `目前仅发现 ${base.articleCount} 篇文章，当前为参考估值。`;
  } else if (
    (hasFullIndex || hasRichFeedOnly) &&
    !sitemapTruncated &&
    trustedDateCount >= 2 &&
    (recentPosts.length === 0 || wordAgg.sampleCount >= 1) &&
    antiSpamPassed
  ) {
    grade = 'A';
  } else {
    grade = 'B';
    if (sitemapTruncated) {
      completenessNote = '站点包含多个 Sitemap 分片，当前仅抽样部分分片估算。';
    } else if (!antiSpamPassed) {
      completenessNote = '抽样正文存在较高重复度，暂不参与公开榜单。';
    } else {
      completenessNote = '部分日期或正文抽样不足，当前为参考估值。';
    }
  }

  return {
    grade,
    completenessNote,
    canRank: grade === 'A' && antiSpamPassed,
    earliestYear: earliestTs ? new Date(earliestTs).getUTCFullYear() : null,
    metrics: {
      writingSpanYears,
      articleCount: base.articleCount,
      avgWordCount: wordAgg.avgWordCount,
      wordSampleCount: wordAgg.sampleCount,
      recent12mActiveMonths: activeMonthKeys.size,
      recent12mPosts: recentPosts.length,
      knownTotalWords: base.knownTotalWords || 0,
      trustedDateCount,
      hasFullIndex: hasFullIndex || hasRichFeedOnly,
      sitemapTruncated,
      antiSpamPassed,
    },
  };
}

export async function collectBlogEvidence(
  rawUrl,
  {
    fetchImpl = fetch,
    assertHostname = async () => {},
    assertAllowedUrl = () => {},
    budgetLimit = DEFAULT_SUBREQUEST_BUDGET,
    now = Date.now(),
  } = {},
) {
  const normalizedUrl = normalizeBlogUrl(rawUrl);
  const parsedHome = new URL(normalizedUrl);
  await assertAllowedUrl(normalizedUrl);
  await assertHostname(parsedHome.hostname);

  const budget = createSubrequestBudget(budgetLimit);
  let homepageHtml = '';
  let effectiveUrl = normalizedUrl;

  try {
    const home = await safeFetchText(normalizedUrl, {
      timeoutMs: 8000,
      fetchImpl,
      assertHostname,
      assertAllowedUrl,
      budget,
      maxRedirects: 2,
    });
    homepageHtml = home.text;
    effectiveUrl = home.finalUrl || normalizedUrl;
  } catch (err) {
    if (err?.status) throw new Error(formatHttpAccessError(err.status));
    throw new Error(`无法访问该博客（${err?.message || '网络异常'}）`);
  }

  const origin = new URL(effectiveUrl).origin;
  const directFeed = parseFeed(homepageHtml, effectiveUrl, now);
  const discovery = directFeed
    ? { title: directFeed.title || toDisplayHost(effectiveUrl), feedLinks: [], sitemapLinks: [], archiveHints: [] }
    : extractHomepageDiscovery(homepageHtml, effectiveUrl);

  const DATE_PRIORITY = { jsonld: 5, meta: 5, feed: 4, 'search-index': 3, time: 2, url: 1 };
  const articleMap = new Map();
  const mergeItem = (item) => {
    if (!item?.url || !isSameSiteUrl(item.url, origin) || !isLikelyArticleUrl(item.url, new URL(item.url).origin)) {
      return false;
    }
    const key = canonicalArticleKey(item.url);
    const existing = articleMap.get(key);
    if (!existing) {
      articleMap.set(key, { ...item });
      return true;
    }
    const existingPri = DATE_PRIORITY[existing.dateSource] || 0;
    const incomingPri = DATE_PRIORITY[item.dateSource] || 0;
    if (item.publishedAt && (!existing.publishedAt || incomingPri > existingPri)) {
      existing.publishedAt = item.publishedAt;
      existing.dateSource = item.dateSource;
    }
    if (!existing.hasFullContent && item.hasFullContent) {
      existing.hasFullContent = true;
      existing.wordCount = item.wordCount;
      existing.fingerprint = item.fingerprint || existing.fingerprint || '';
    }
    if (!existing.title && item.title) existing.title = item.title;
    return false;
  };

  let feedChecked = false;
  let feedCount = 0;
  let bestFeed = directFeed && directFeed.items.length > 0 ? directFeed : null;

  if (bestFeed) {
    feedChecked = true;
    feedCount = bestFeed.items.length;
    for (const it of bestFeed.items) mergeItem(it);
  } else {
    const declared = discovery.feedLinks.map((f) => f.url);
    const declaredSet = new Set(declared);
    const candidates = [...declared, ...COMMON_FEED_PATHS.map((p) => new URL(p, origin).href)].filter(
      (u, idx, arr) => arr.indexOf(u) === idx,
    );
    let feedAttempts = 0;
    for (const cand of candidates) {
      if (feedAttempts >= 8 || budget.remaining <= 0) break;
      if (bestFeed && bestFeed.items.length > 25) break;
      if (bestFeed && !declaredSet.has(cand)) break;
      feedAttempts += 1;
      try {
        const res = await safeFetchText(cand, {
          timeoutMs: 6000,
          fetchImpl,
          assertHostname,
          assertAllowedUrl,
          budget,
          maxRedirects: 2,
        });
        const parsed = parseFeed(res.text, res.finalUrl, now);
        if (parsed && parsed.items.length > 0) {
          feedChecked = true;
          if (!bestFeed || parsed.items.length > bestFeed.items.length) {
            bestFeed = parsed;
            feedCount = parsed.items.length;
          }
          for (const it of parsed.items) mergeItem(it);
          if (bestFeed.items.length > 25) break;
        }
      } catch (err) {
        if (err?.code === 'BUDGET_EXHAUSTED') break;
      }
    }
  }

  const rssProfile = inferRssUrlProfile(bestFeed?.items || [], origin);

  // Sitemap discovery (max 3 requests)
  let hasFullIndex = false;
  let sitemapTruncated = false;
  const sitemapCandidates = [
    ...discovery.sitemapLinks,
    ...COMMON_SITEMAP_PATHS.map((p) => new URL(p, origin).href),
  ].filter((u, idx, arr) => arr.indexOf(u) === idx);

  let sitemapRequests = 0;
  for (const smUrl of sitemapCandidates) {
    if (sitemapRequests >= 3 || budget.remaining <= 0) break;
    sitemapRequests += 1;
    try {
      const res = await safeFetchText(smUrl, {
        timeoutMs: 6000,
        fetchImpl,
        assertHostname,
        assertAllowedUrl,
        budget,
        maxRedirects: 2,
      });
      if (res.truncated) sitemapTruncated = true;
      const sm = parseSitemapXml(res.text, res.finalUrl, origin, now, rssProfile);
      if (!sm) continue;
      if (sm.kind === 'urlset' && sm.urls.length > 0) {
        hasFullIndex = true;
        for (const u of sm.urls) mergeItem(u);
        break;
      }
      if (sm.kind === 'index' && sm.subSitemaps.length > 0) {
        hasFullIndex = true;
        const shards =
          sm.subSitemaps.length <= 2
            ? sm.subSitemaps
            : [sm.subSitemaps[0], sm.subSitemaps[sm.subSitemaps.length - 1]];
        if (sm.subSitemaps.length > shards.length) sitemapTruncated = true;
        for (const shard of shards) {
          if (sitemapRequests >= 3 || budget.remaining <= 0) {
            sitemapTruncated = true;
            break;
          }
          sitemapRequests += 1;
          try {
            const subRes = await safeFetchText(shard, {
              timeoutMs: 6000,
              fetchImpl,
              assertHostname,
              assertAllowedUrl,
              budget,
              maxRedirects: 2,
            });
            if (subRes.truncated) sitemapTruncated = true;
            const subSm = parseSitemapXml(subRes.text, subRes.finalUrl, origin, now, rssProfile);
            if (subSm?.kind === 'urlset') {
              for (const u of subSm.urls) mergeItem(u);
            } else {
              sitemapTruncated = true;
            }
          } catch {
            sitemapTruncated = true;
          }
        }
        break;
      }
    } catch (err) {
      if (err?.code === 'BUDGET_EXHAUSTED') break;
    }
  }

  // Archive / search index fallback (max 3 requests: 1-2 search JSON + 1-2 archive HTML)
  const datedBeforeFallback = Array.from(articleMap.values()).filter((it) => Number.isFinite(it.publishedAt)).length;
  const needsDateEnrichment = !hasFullIndex || (articleMap.size > 20 && datedBeforeFallback < articleMap.size * 0.5);
  if (needsDateEnrichment && budget.remaining > 0) {
    const searchCandidates = COMMON_SEARCH_PATHS.map((p) => new URL(p, origin).href);
    const archiveCandidates = !hasFullIndex
      ? [...discovery.archiveHints, ...COMMON_ARCHIVE_PATHS.map((p) => new URL(p, origin).href)].filter(
          (u, idx, arr) => arr.indexOf(u) === idx,
        )
      : [];

    let searchFound = false;
    let searchAttempts = 0;
    for (const cand of searchCandidates) {
      if (searchAttempts >= 2 || budget.remaining <= 0) break;
      searchAttempts += 1;
      try {
        const res = await safeFetchText(cand, {
          timeoutMs: 5000,
          fetchImpl,
          assertHostname,
          assertAllowedUrl,
          budget,
          maxRedirects: 2,
        });
        const idxItems = parseSearchIndexJson(res.text, origin, now, rssProfile);
        if (idxItems.length > 0) {
          hasFullIndex = true;
          searchFound = true;
          for (const it of idxItems) mergeItem(it);
          break;
        }
      } catch (err) {
        if (err?.code === 'BUDGET_EXHAUSTED') break;
      }
    }

    if (!searchFound && archiveCandidates.length > 0 && budget.remaining > 0) {
      let archiveAttempts = 0;
      for (const cand of archiveCandidates) {
        if (archiveAttempts >= 2 || budget.remaining <= 0) break;
        archiveAttempts += 1;
        try {
          const res = await safeFetchText(cand, {
            timeoutMs: 5000,
            fetchImpl,
            assertHostname,
            assertAllowedUrl,
            budget,
            maxRedirects: 2,
          });
          const archItems = parseArchivePageHtml(res.text, res.finalUrl, origin, now, rssProfile);
          if (archItems.length >= Math.max(5, articleMap.size)) {
            hasFullIndex = true;
            for (const it of archItems) mergeItem(it);
            break;
          }
        } catch (err) {
          if (err?.code === 'BUDGET_EXHAUSTED') break;
        }
      }
    }
  }

  const allArticles = Array.from(articleMap.values());
  if (allArticles.length === 0) {
    throw new Error('未找到公开文章');
  }

  const oneYearAgo = now - 365 * 86_400_000;
  const bulkLastmod = isBulkLastmod(allArticles);
  const itemByKey = new Map();
  for (const it of allArticles) {
    itemByKey.set(canonicalArticleKey(it.url), it);
  }

  // Reserve 1 subrequest for favicon when iconTarget exists
  const iconTarget = discovery.faviconCandidates?.[0] || (budget.remaining >= 3 ? new URL('/favicon.ico', origin).href : '');
  const faviconReserve = iconTarget ? 1 : 0;

  // Build recent-12m candidate list (up to MAX_RECENT_HYDRATE_TOTAL = 60)
  const recentCandidates = [];
  const seenCandidateKeys = new Set();
  const datedRecent = allArticles
    .filter((it) => Number.isFinite(it.publishedAt) && it.publishedAt >= oneYearAgo && it.publishedAt <= now)
    .sort((a, b) => b.publishedAt - a.publishedAt);
  for (const it of datedRecent) {
    const key = canonicalArticleKey(it.url);
    if (seenCandidateKeys.has(key)) continue;
    seenCandidateKeys.add(key);
    recentCandidates.push(it);
    if (recentCandidates.length >= MAX_RECENT_HYDRATE_TOTAL) break;
  }
  if (!bulkLastmod && recentCandidates.length < MAX_RECENT_HYDRATE_TOTAL) {
    const lastmodRecent = allArticles
      .filter(
        (it) =>
          !Number.isFinite(it.publishedAt) &&
          Number.isFinite(it.lastmodHint) &&
          it.lastmodHint >= oneYearAgo &&
          it.lastmodHint <= now,
      )
      .sort((a, b) => b.lastmodHint - a.lastmodHint);
    for (const it of lastmodRecent) {
      const key = canonicalArticleKey(it.url);
      if (seenCandidateKeys.has(key)) continue;
      seenCandidateKeys.add(key);
      recentCandidates.push(it);
      if (recentCandidates.length >= MAX_RECENT_HYDRATE_TOTAL) break;
    }
  }

  // Also hydrate up to 2 earliest undated posts to verify writingSpanYears accurately
  const earliestToHydrate = [];
  const undatedOlder = allArticles.filter((it) => !Number.isFinite(it.publishedAt));
  if (undatedOlder.length > 0) {
    const orderedOld = !bulkLastmod
      ? [...undatedOlder].sort((a, b) => (a.lastmodHint || Infinity) - (b.lastmodHint || Infinity))
      : [...undatedOlder].reverse();
    for (const it of orderedOld) {
      if (it.url.includes('#/') || it.url.includes('#!/')) continue;
      if (seenCandidateKeys.has(canonicalArticleKey(it.url))) continue;
      earliestToHydrate.push(it);
      if (earliestToHydrate.length >= 2) break;
    }
  }

  const countedKeys = new Set();
  const fallbackWordCounts = [];
  const fallbackFingerprints = new Set();
  let fallbackBodyCount = 0;

  for (const item of allArticles) {
    if (item.hasFullContent && item.wordCount > 0) {
      const key = canonicalArticleKey(item.url);
      if (!countedKeys.has(key)) {
        countedKeys.add(key);
        fallbackWordCounts.push(item.wordCount);
        fallbackBodyCount += 1;
        if (item.fingerprint) fallbackFingerprints.add(item.fingerprint);
      }
    }
  }

  const applyHitToArticle = (hit) => {
    const key = canonicalArticleKey(hit.url);
    const target = itemByKey.get(key);
    if (target) {
      if (hit.publishedAt && (!target.publishedAt || hit.dateSource === 'jsonld' || hit.dateSource === 'meta')) {
        target.publishedAt = hit.publishedAt;
        target.dateSource = hit.dateSource;
      }
      if (hit.wordCount > 0 && !target.hasFullContent) {
        target.hasFullContent = true;
        target.wordCount = hit.wordCount;
        target.fingerprint = hit.fingerprint || target.fingerprint || '';
      }
    }
    if (hit.wordCount > 0 && !countedKeys.has(key)) {
      countedKeys.add(key);
      fallbackWordCounts.push(hit.wordCount);
      fallbackBodyCount += 1;
      if (hit.fingerprint) fallbackFingerprints.add(hit.fingerprint);
    }
  };

  // Keep the favicon reservation even when articles require redirects or a second request.
  const renderHints = new Map();
  const articleBudget = {
    get remaining() { return Math.max(0, budget.remaining - faviconReserve); },
    consume(count) { return this.remaining >= count && budget.consume(count); },
  };

  // Phase 1a: hydrate up to 2 earliest undated posts for accurate writing span
  const phase1BudgetAvail = articleBudget.remaining;
  if (earliestToHydrate.length > 0 && phase1BudgetAvail > 0) {
    const spanUrls = earliestToHydrate.slice(0, Math.min(2, phase1BudgetAvail)).map((it) => it.url);
    const spanHits = await fetchAndExtractArticles(spanUrls, {
      now,
      fetchImpl,
      assertHostname,
      assertAllowedUrl,
      budget: articleBudget,
      renderHints,
    });
    for (const hit of spanHits) applyHitToArticle(hit);
  }

  // Phase 1b: hydrate recent-12m posts with remaining Phase 1 budget; queue overflow for /api/articles
  const needRecentHydrate = recentCandidates.filter(
    (it) =>
      !(it.hasFullContent && it.wordCount > 0 && it.publishedAt) &&
      !it.url.includes('#/') &&
      !it.url.includes('#!/'),
  );
  // Shell retries and redirects also consume the budget. Queue actual overflow, up to all 60 candidates.
  const pendingRecentUrls = [];
  if (needRecentHydrate.length > 0) {
    const recentHits = await fetchAndExtractArticles(needRecentHydrate.map((it) => it.url), {
      deferred: pendingRecentUrls,
      now,
      fetchImpl,
      assertHostname,
      assertAllowedUrl,
      budget: articleBudget,
      renderHints,
    });
    for (const hit of recentHits) applyHitToArticle(hit);
  }

  // Compute writing span from trusted publish dates (with outlier guard)
  const trustedDates = allArticles
    .filter((it) => Number.isFinite(it.publishedAt))
    .map((it) => it.publishedAt)
    .sort((a, b) => a - b);

  let earliestTs = trustedDates[0] ?? null;
  const latestTs = trustedDates[trustedDates.length - 1] ?? null;
  if (trustedDates.length >= 3 && trustedDates[1] - trustedDates[0] > 6 * 365.25 * 86_400_000) {
    const earliestItem = allArticles.find((it) => it.publishedAt === trustedDates[0]);
    if (earliestItem && earliestItem.dateSource === 'url') {
      earliestTs = trustedDates[1];
    }
  }

  const knownTotalWords = allArticles.reduce((sum, it) => sum + (it.hasFullContent ? it.wordCount : 0), 0);

  // Build compact base for finalizeHydratedEvidence
  const recentEntries = [];
  const seenRecentEntries = new Set();
  for (const it of [...recentCandidates, ...allArticles]) {
    if (!Number.isFinite(it.publishedAt) || it.publishedAt < oneYearAgo || it.publishedAt > now) continue;
    const key = canonicalArticleKey(it.url);
    if (seenRecentEntries.has(key)) continue;
    seenRecentEntries.add(key);
    recentEntries.push({
      url: it.url,
      publishedAt: it.publishedAt,
      wordCount: it.wordCount || 0,
      fingerprint: it.fingerprint || '',
      wasPreDated: true,
      countedInFallback: countedKeys.has(key),
    });
  }

  // Fetch blog favicon/avatar using reserved budget
  let avatar = '';
  if (iconTarget && budget.remaining >= 1) {
    avatar = await fetchFaviconDataUrl(iconTarget, {
      fetchImpl,
      assertHostname,
      assertAllowedUrl,
      budget,
      referer: effectiveUrl,
    });
  }

  const hydrationBase = {
    blog: effectiveUrl,
    host: toDisplayHost(effectiveUrl),
    title: discovery.title,
    avatar,
    articleCount: allArticles.length,
    hasFullIndex,
    sitemapTruncated,
    feedChecked,
    feedCount,
    knownTotalWords,
    earliestTs,
    latestTs,
    datedCount: trustedDates.length,
    recentEntries,
    fallbackWordCounts,
    fallbackFingerprints: Array.from(fallbackFingerprints),
    fallbackBodyCount,
    sampledAt: now,
  };

  const finalized = finalizeHydratedEvidence(hydrationBase, [], now);

  return {
    blog: effectiveUrl,
    host: toDisplayHost(effectiveUrl),
    title: discovery.title,
    avatar,
    grade: finalized.grade,
    completenessNote: finalized.completenessNote,
    canRank: finalized.canRank,
    earliestYear: finalized.earliestYear,
    metrics: finalized.metrics,
    sampledAt: now,
    subrequestsUsed: budget.used,
    pendingRecentUrls,
    hydrationBase,
  };
}
