/**
 * Runtime site configuration parsed from Cloudflare Workers / Node environment variables.
 * Zero `node:*` imports.
 */

import { normalizeBlogUrl, toShareBlogParam } from './url-safety.js';

const MAX_EXAMPLE_BLOGS = 12;
const MAX_LABEL_LEN = 24;
const MAX_SPONSORS = 3;
const MAX_SPONSOR_TITLE_LEN = 32;
const MAX_SPONSOR_DESC_LEN = 64;
const MAX_SPONSOR_URL_LEN = 512;

export const DEFAULT_SITE_DOMAIN = 'blog-worth.liudon.xyz';
export const DEFAULT_WRAPPED_URL = 'https://blog-wrapped.liudon.xyz';
export const DEFAULT_SPONSOR_CONTACT = Object.freeze({
  title: '赞助与广告合作',
  description: '欢迎独立产品、开发者工具与社区合作投放广告位。',
  email: '',
  wechat: '',
  url: '',
});

export function normalizeSponsorUrl(rawValue, fallback = '') {
  const raw = String(rawValue || '').trim();
  if (!raw || raw.length > MAX_SPONSOR_URL_LEN) return fallback;
  const hasExplicitHttp = /^https?:\/\//i.test(raw);
  const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(raw);
  if (!hasExplicitHttp && !looksLikeHostPort && /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return fallback;
  }
  try {
    const parsed = new URL(hasExplicitHttp ? raw : `https://${raw}`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return parsed.href;
  } catch {
    return fallback;
  }
}

function normalizeSponsorLogo(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw || raw.length > MAX_SPONSOR_URL_LEN) return '';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  const hasExplicitHttp = /^https?:\/\//i.test(raw);
  const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(raw);
  if (!hasExplicitHttp && !looksLikeHostPort && /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return '';
  }
  try {
    const parsed = new URL(hasExplicitHttp ? raw : `https://${raw}`);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export function parseSponsors(rawValue) {
  const text = String(rawValue || '').trim();
  if (!text) return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const sponsors = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || '').trim().slice(0, MAX_SPONSOR_TITLE_LEN);
    const description = String(item.description || '').trim().slice(0, MAX_SPONSOR_DESC_LEN);
    const logo = normalizeSponsorLogo(item.logo);
    const rawUrl = String(item.url || '').trim();
    if (!title && !description && !logo && !rawUrl) continue;
    sponsors.push({
      logo,
      title,
      description,
      url: normalizeSponsorUrl(rawUrl, ''),
    });
    if (sponsors.length >= MAX_SPONSORS) break;
  }
  return sponsors;
}

export function parseSponsorContact(rawValue) {
  const text = String(rawValue || '').trim();
  if (!text) return { ...DEFAULT_SPONSOR_CONTACT };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...DEFAULT_SPONSOR_CONTACT };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...DEFAULT_SPONSOR_CONTACT };
  }
  return {
    title: String(parsed.title || '').trim().slice(0, 40) || DEFAULT_SPONSOR_CONTACT.title,
    description: String(parsed.description || '').trim().slice(0, 160) || DEFAULT_SPONSOR_CONTACT.description,
    email: String(parsed.email || '').trim().slice(0, 120),
    wechat: String(parsed.wechat || '').trim().slice(0, 64),
    url: normalizeSponsorUrl(parsed.url, ''),
  };
}

export function normalizeSiteDomain(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return DEFAULT_SITE_DOMAIN;
  try {
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    return new URL(withScheme).host.toLowerCase() || DEFAULT_SITE_DOMAIN;
  } catch {
    return DEFAULT_SITE_DOMAIN;
  }
}

export function normalizeWrappedUrl(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return DEFAULT_WRAPPED_URL;
  try {
    return normalizeBlogUrl(raw).replace(/\/+$/, '');
  } catch {
    return DEFAULT_WRAPPED_URL;
  }
}

function parseSingleExampleToken(token) {
  let label = '';
  let rawBlog = String(token || '').trim();
  const pipeIdx = rawBlog.indexOf('|');
  if (pipeIdx > 0) {
    label = rawBlog.slice(0, pipeIdx).trim().slice(0, MAX_LABEL_LEN);
    rawBlog = rawBlog.slice(pipeIdx + 1).trim();
  }
  if (!rawBlog) return null;

  let normalized;
  try {
    normalized = normalizeBlogUrl(rawBlog);
  } catch {
    return null;
  }

  const parsed = new URL(normalized);
  const host = parsed.host.toLowerCase();
  const blog = toShareBlogParam(normalized);
  if (!blog) return null;
  return {
    blog,
    host,
    label: label && label.toLowerCase() !== host ? label : '',
  };
}

export function parseExampleBlogs(rawValue) {
  const text = String(rawValue || '').trim();
  if (!text || text.toLowerCase() === 'none') return [];
  const tokens = text
    .split(/[,，;；\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const examples = [];
  const seen = new Set();

  for (const token of tokens) {
    const item = parseSingleExampleToken(token);
    if (!item) continue;
    const dedupKey = item.blog.toLowerCase();
    if (seen.has(dedupKey)) continue;

    seen.add(dedupKey);
    examples.push(item);
    if (examples.length >= MAX_EXAMPLE_BLOGS) break;
  }

  return examples;
}

export function parseBlockedBlogs(rawValue) {
  const blocked = new Set();
  const text = String(rawValue || '').trim();
  if (!text) return blocked;
  for (const token of text.split(/[,，;；\r\n]+/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    try {
      const normalized = normalizeBlogUrl(trimmed);
      const parsed = new URL(normalized);
      blocked.add(parsed.host.toLowerCase());
      blocked.add(parsed.hostname.toLowerCase());
      blocked.add(toShareBlogParam(normalized).toLowerCase());
    } catch {
      blocked.add(trimmed.toLowerCase());
    }
  }
  return blocked;
}

export function isBlockedBlog(blogOrUrl, blockedSet) {
  if (!blockedSet || blockedSet.size === 0 || !blogOrUrl) return false;
  const raw = String(blogOrUrl).trim();
  if (!raw) return false;
  if (blockedSet.has(raw.toLowerCase())) return true;
  try {
    const normalized = normalizeBlogUrl(raw);
    const parsed = new URL(normalized);
    return (
      blockedSet.has(parsed.host.toLowerCase()) ||
      blockedSet.has(parsed.hostname.toLowerCase()) ||
      blockedSet.has(toShareBlogParam(normalized).toLowerCase())
    );
  } catch {
    return false;
  }
}

export function buildPublicConfig(env = {}) {
  const limit = Number(env?.RANKING_LIMIT);
  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const examples = parseExampleBlogs(env?.EXAMPLE_BLOGS).filter((it) => !isBlockedBlog(it.blog, blocked));
  return {
    rankingLimit: Number.isSafeInteger(limit) && limit > 0 ? limit : 500,
    siteDomain: normalizeSiteDomain(env?.SITE_DOMAIN),
    wrappedUrl: normalizeWrappedUrl(env?.WRAPPED_URL),
    examples,
    sponsors: parseSponsors(env?.SPONSORS),
    sponsorContact: parseSponsorContact(env?.SPONSOR_CONTACT),
  };
}
