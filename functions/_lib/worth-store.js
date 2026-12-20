/**
 * KV & local-store persistence layer for BlogWorth.
 * Zero `node:*` imports — works identically with Cloudflare Workers KV and `dev-server.mjs`.
 */

import { isBlockedBlog } from './site-config.js';
import { canonicalizeRankingPayload } from './worth-token.js';

export const ESTIMATE_FRESH_TTL_MS = 24 * 60 * 60 * 1000;
export const ESTIMATE_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const FORCE_REFRESH_COOLDOWN_MS = 60 * 1000;
export const PUBLIC_UPDATE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const ESTIMATE_KEY_PREFIX = 'estimate:v1:';
export const PUBLIC_KEY_PREFIX = 'public:v1:';
export const RANKING_SNAPSHOT_KEY = 'ranking:v2:all';
export const ESTIMATED_COUNT_KEY = 'stats:v1:estimated-blogs';

export function estimateKey(siteId) {
  return `${ESTIMATE_KEY_PREFIX}${siteId}`;
}

export function publicKey(siteId) {
  return `${PUBLIC_KEY_PREFIX}${siteId}`;
}

function safeJsonParse(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function getWorthStore(env) {
  const kv = env?.WORTH_CACHE;
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') return null;
  return kv;
}

export async function readEstimateCache(store, siteId, now = Date.now()) {
  if (!store || !siteId) return { status: 'miss', data: null };
  try {
    const raw = await store.get(estimateKey(siteId));
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.worth) {
      return { status: 'miss', data: null };
    }
    const cachedAt = Number(parsed.cachedAt || parsed.sampledAt || 0);
    const ageMs = now - cachedAt;
    const isFresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ESTIMATE_FRESH_TTL_MS;
    const inForceCooldown = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < FORCE_REFRESH_COOLDOWN_MS;
    return {
      status: isFresh ? 'fresh' : 'stale',
      inForceCooldown,
      data: parsed,
    };
  } catch {
    return { status: 'miss', data: null };
  }
}

export async function writeEstimateCache(store, siteId, payload, now = Date.now()) {
  if (!store || !siteId || !payload) return false;
  try {
    const record = { ...payload, cachedAt: now };
    await store.put(estimateKey(siteId), JSON.stringify(record), {
      expirationTtl: ESTIMATE_RETENTION_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

export async function readPublicRecord(store, siteId, { throwOnError = false } = {}) {
  if (!store || !siteId) return null;
  try {
    const raw = await store.get(publicKey(siteId));
    const parsed = safeJsonParse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    if (throwOnError) throw err;
    return null;
  }
}

const publicWriteLocks = new Map();

export async function writePublicRecord(store, rawRecord, now = Date.now(), { bypassCooldown = false } = {}) {
  if (!store || !rawRecord?.siteId) return { ok: false, reason: '存储未配置' };
  const record = canonicalizeRankingPayload({ ...rawRecord, exp: now + 60_000 });
  const prevLock = publicWriteLocks.get(record.siteId) || Promise.resolve();
  let release;
  const currentLock = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prevLock.then(() => currentLock);
  publicWriteLocks.set(record.siteId, chained);

  await prevLock;
  try {
    const existing = await readPublicRecord(store, record.siteId, { throwOnError: true });
    if (existing && !bypassCooldown) {
      const lastUpdated = Number(existing.updatedAt || 0);
      if (now - lastUpdated < PUBLIC_UPDATE_COOLDOWN_MS) {
        const nextHours = Math.max(1, Math.ceil((PUBLIC_UPDATE_COOLDOWN_MS - (now - lastUpdated)) / 3_600_000));
        return {
          ok: false,
          cooldown: true,
          existing,
          reason: `同一博客 24 小时内仅可更新一次，约 ${nextHours} 小时后可再试`,
        };
      }
    }

    const publicEntry = {
      id: record.siteId,
      blog: record.blog,
      host: record.host,
      title: record.title,
      avatar: typeof rawRecord.avatar === 'string' && rawRecord.avatar.startsWith('data:image/') && rawRecord.avatar.length <= 96 * 1024 ? rawRecord.avatar : '',
      worth: record.worth,
      spanYears: record.spanYears,
      articleCount: record.articleCount,
      estimatedTotalWords: record.estimatedTotalWords,
      formulaVersion: record.formulaVersion,
      updatedAt: now,
    };

    const compactMeta = {
      id: publicEntry.id,
      hasAvatar: !!publicEntry.avatar,
      blog: publicEntry.blog.slice(0, 140),
      host: publicEntry.host.slice(0, 80),
      title: publicEntry.title.slice(0, 60),
      worth: publicEntry.worth,
      articleCount: publicEntry.articleCount,
      updatedAt: publicEntry.updatedAt,
    };

    await store.put(publicKey(record.siteId), JSON.stringify(publicEntry), {
      metadata: compactMeta,
    });
    return { ok: true, entry: publicEntry };
  } catch {
    return { ok: false, reason: '写入失败，请重试' };
  } finally {
    release();
    if (publicWriteLocks.get(record.siteId) === chained) {
      publicWriteLocks.delete(record.siteId);
    }
  }
}

export function compareRankingItems(a, b) {
  const worthDiff = (Number(b?.worth) || 0) - (Number(a?.worth) || 0);
  if (worthDiff !== 0) return worthDiff;
  const countDiff = (Number(b?.articleCount) || 0) - (Number(a?.articleCount) || 0);
  if (countDiff !== 0) return countDiff;
  return (Number(a?.updatedAt) || 0) - (Number(b?.updatedAt) || 0);
}

export async function readRankingSnapshot(store, blockedSet = new Set()) {
  if (!store) {
    return { updatedAt: 0, totalPublic: 0, items: [] };
  }
  try {
    const raw = await store.get(RANKING_SNAPSHOT_KEY) ?? await store.get('ranking:v1:top50');
    const parsed = safeJsonParse(raw);
    if (!parsed || !Array.isArray(parsed.items)) {
      return { updatedAt: 0, totalPublic: 0, items: [] };
    }
    if (blockedSet.size) {
      const before = parsed.items.length;
      parsed.items = parsed.items.filter(it => !isBlockedBlog(it.blog, blockedSet) && !isBlockedBlog(it.host, blockedSet));
      parsed.totalPublic -= before - parsed.items.length;
    }
    return parsed;
  } catch {
    return { updatedAt: 0, totalPublic: 0, items: [] };
  }
}

export async function rebuildRankingSnapshot(store, { blockedSet = new Set(), now = Date.now() } = {}) {
  if (!store || typeof store.list !== 'function') {
    return null;
  }
  const previous = await readRankingSnapshot(store);
  try {
    const entries = [];
    let cursor = undefined;
    let guard = 0;

    do {
      const page = await store.list({
        prefix: PUBLIC_KEY_PREFIX,
        ...(cursor ? { cursor } : {}),
      });
      const keys = Array.isArray(page?.keys) ? page.keys : [];
      for (const keyInfo of keys) {
        let entry = keyInfo?.metadata && typeof keyInfo.metadata === 'object' ? keyInfo.metadata : null;
        if (!entry || !entry.id || !entry.blog) {
          const fallbackRaw = await store.get(keyInfo.name);
          entry = safeJsonParse(fallbackRaw);
        }
        if (!entry || !entry.id || !entry.blog) continue;
        if (isBlockedBlog(entry.blog, blockedSet) || isBlockedBlog(entry.host, blockedSet)) continue;
        entries.push({
          id: entry.id,
          hasAvatar: entry.hasAvatar ?? true,
          blog: entry.blog,
          host: entry.host,
          title: entry.title || entry.host,
          worth: Math.round(Number(entry.worth) || 0),
          spanYears: Number(entry.spanYears) || 0,
          articleCount: Math.round(Number(entry.articleCount) || 0),
          estimatedTotalWords: Math.round(Number(entry.estimatedTotalWords) || 0),
          updatedAt: Number(entry.updatedAt) || 0,
        });
      }
      cursor = page?.list_complete ? undefined : page?.cursor;
      guard += 1;
    } while (cursor && guard < 1000);

    // Do not overwrite snapshot if pagination did not complete
    if (cursor) {
      return previous;
    }

    entries.sort(compareRankingItems);
    // Keep the complete order, but load avatar bytes separately on demand.
    const snapshot = {
      updatedAt: now,
      totalPublic: entries.length,
      items: entries,
    };
    await store.put(RANKING_SNAPSHOT_KEY, JSON.stringify(snapshot));
    return snapshot;
  } catch {
    // Preserve previous valid snapshot if Cron scan encounters an error
    return previous;
  }
}

export function estimateProjectedRank(snapshot, candidate) {
  const items = snapshot.items;
  const ahead = items.filter(item => item.id !== candidate.id && compareRankingItems(item, candidate) <= 0);
  // A legacy truncated snapshot cannot resolve positions below its last row.
  if (snapshot.totalPublic > items.length && ahead.length === items.length) return { rank: null };
  return { rank: ahead.length + 1 };
}

export async function upsertRankingSnapshot(store, entry, { blockedSet = new Set(), now = Date.now() } = {}) {
  if (!store || !entry?.id) {
    return { snapshot: null, rank: null };
  }
  const existing = await readRankingSnapshot(store, blockedSet);
  const compactEntry = {
    id: entry.id,
    hasAvatar: Boolean(entry.avatar),
    blog: entry.blog,
    host: entry.host,
    title: entry.title || entry.host,
    worth: Number(entry.worth) || 0,
    articleCount: Number(entry.articleCount) || 0,
    updatedAt: Number(entry.updatedAt) || now,
  };
  const items = (Array.isArray(existing.items) ? existing.items : [])
    .filter((it) => it && it.id !== compactEntry.id);
  items.push(compactEntry);
  items.sort(compareRankingItems);

  const snapshot = {
    updatedAt: now,
    totalPublic: items.length,
    items,
  };
  await store.put(RANKING_SNAPSHOT_KEY, JSON.stringify(snapshot));
  const idx = items.findIndex((it) => it.id === compactEntry.id);
  return {
    snapshot,
    rank: idx !== -1 ? idx + 1 : null,
  };
}

async function listKeysByPrefix(store, prefix) {
  const names = [];
  if (!store || typeof store.list !== 'function') return names;
  let cursor = undefined;
  let guard = 0;
  do {
    const page = await store.list({
      prefix,
      ...(cursor ? { cursor } : {}),
    });
    const keys = Array.isArray(page?.keys) ? page.keys : [];
    for (const k of keys) {
      if (k?.name) names.push(k.name);
    }
    cursor = page?.list_complete ? undefined : page?.cursor;
    guard += 1;
  } while (cursor && guard < 1000);
  return names;
}

async function bootstrapEstimatedStats(store, now = Date.now()) {
  const idSet = new Set();
  const [estKeys, pubKeys] = await Promise.all([
    listKeysByPrefix(store, ESTIMATE_KEY_PREFIX),
    listKeysByPrefix(store, PUBLIC_KEY_PREFIX),
  ]);
  for (const name of estKeys) {
    const id = name.slice(ESTIMATE_KEY_PREFIX.length);
    if (id) idSet.add(id);
  }
  for (const name of pubKeys) {
    const id = name.slice(PUBLIC_KEY_PREFIX.length);
    if (id) idSet.add(id);
  }
  const ids = Array.from(idSet);
  const stats = { ids, count: ids.length, updatedAt: now };
  try {
    await store.put(ESTIMATED_COUNT_KEY, JSON.stringify(stats));
  } catch {}
  return stats;
}

export async function readEstimatedCount(store, now = Date.now()) {
  if (!store) return 0;
  try {
    const raw = await store.get(ESTIMATED_COUNT_KEY);
    const parsed = safeJsonParse(raw);
    if (parsed && typeof parsed === 'object' && Number.isFinite(Number(parsed.count))) {
      return Math.max(0, Math.floor(Number(parsed.count)));
    }
    if (typeof store.list === 'function') {
      const bootstrapped = await bootstrapEstimatedStats(store, now);
      return bootstrapped.count;
    }
    return 0;
  } catch {
    return 0;
  }
}

export async function recordEstimatedSite(store, siteId, now = Date.now()) {
  if (!store || !siteId) return 0;
  const cleanId = String(siteId).trim();
  if (!cleanId) return 0;
  try {
    const raw = await store.get(ESTIMATED_COUNT_KEY);
    let stats = safeJsonParse(raw);
    if (!stats || typeof stats !== 'object' || !Array.isArray(stats.ids)) {
      if (typeof store.list === 'function') {
        stats = await bootstrapEstimatedStats(store, now);
      } else {
        stats = { ids: [], count: 0, updatedAt: now };
      }
    }
    const prevCount = Math.max(0, Math.floor(Number(stats.count) || 0));
    const idSet = new Set(stats.ids.filter((id) => typeof id === 'string' && id));
    if (idSet.has(cleanId)) return Math.max(prevCount, idSet.size);
    idSet.add(cleanId);
    const nextIds = Array.from(idSet);
    const nextCount = Math.max(prevCount, nextIds.length);
    await store.put(
      ESTIMATED_COUNT_KEY,
      JSON.stringify({ ids: nextIds, count: nextCount, updatedAt: now }),
    );
    return nextCount;
  } catch {
    return 0;
  }
}
