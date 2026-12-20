/**
 * GET / POST `/api/ranking` — public leaderboard snapshot & submission.
 */

import { buildPublicConfig, isBlockedBlog, parseBlockedBlogs } from '../_lib/site-config.js';
import {
  getWorthStore,
  readEstimateCache,
  readEstimatedCount,
  readPublicRecord,
  readRankingSnapshot,
  upsertRankingSnapshot,
  writePublicRecord,
} from '../_lib/worth-store.js';
import { verifyRankingToken } from '../_lib/worth-token.js';

function jsonResponse(status, body, cacheControl = 'no-store') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function executeRankingGet({ env = {}, store = null } = {}) {
  const effectiveStore = store ?? getWorthStore(env);
  const blockedSet = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const [snapshot, estimatedCount] = await Promise.all([
    readRankingSnapshot(effectiveStore, blockedSet),
    readEstimatedCount(effectiveStore),
  ]);
  const config = buildPublicConfig(env);
  return {
    updatedAt: snapshot.updatedAt,
    totalPublic: snapshot.totalPublic,
    totalEstimated: Math.max(estimatedCount, snapshot.totalPublic),
    items: snapshot.items.slice(0, config.rankingLimit).map((item, index) => ({
      ...item,
      rank: index + 1,
      avatar: item.avatar ?? (item.hasAvatar ? `/api/ranking?avatar=${item.id}&v=${item.updatedAt}` : ''),
    })),
    config,
  };
}

export async function rankingAvatar(id, env, store = getWorthStore(env)) {
  const entry = /^[a-f0-9]{12}$/.test(id) && await readPublicRecord(store, id);
  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-zA-Z0-9+/=]+)$/.exec(entry?.avatar);
  if (!match || isBlockedBlog(entry.blog, blocked) || isBlockedBlog(entry.host, blocked)) {
    return new Response(null, { status: 404 });
  }
  return new Response(Uint8Array.from(atob(match[2]), ch => ch.charCodeAt(0)), {
    headers: {
      'Content-Type': match[1],
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=1800',
    },
  });
}

export async function executeRankingPost({ body, env = {}, store = null, now = Date.now() } = {}) {
  const payload = body?.payload;
  const sig = body?.sig;
  if (!payload || typeof payload !== 'object' || !sig) {
    return { status: 400, body: { error: '缺少入榜凭证' } };
  }

  const verified = await verifyRankingToken(payload, sig, {
    secret: env?.SIGNING_SECRET,
    now,
  });
  if (!verified.ok) {
    return { status: verified.configError ? 500 : 403, body: { error: verified.reason || '凭证校验失败' } };
  }

  if (payload.grade !== 'A') {
    return { status: 403, body: { error: '当前完整度不足，暂不可加入排行榜' } };
  }

  const blockedSet = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  if (isBlockedBlog(payload.blog, blockedSet) || isBlockedBlog(payload.host, blockedSet)) {
    return { status: 403, body: { error: '暂不支持公开该博客' } };
  }

  const effectiveStore = store ?? getWorthStore(env);
  if (!effectiveStore) {
    return { status: 503, body: { error: '排行榜存储未配置' } };
  }

  const cachedEst = await readEstimateCache(effectiveStore, payload.siteId, now);
  const avatar = cachedEst?.data?.avatar || '';
  const writeRes = await writePublicRecord(effectiveStore, { ...payload, avatar }, now);
  if (!writeRes.ok) {
    return {
      status: writeRes.cooldown ? 429 : 500,
      body: { error: writeRes.reason || '提交失败，请重试' },
    };
  }

  const { rank } = await upsertRankingSnapshot(effectiveStore, writeRes.entry, { blockedSet, now });

  return {
    status: 200,
    body: {
      ok: true,
      entry: writeRes.entry,
      rank,
      projectedRank: rank,
      inTop: rank !== null && rank <= buildPublicConfig(env).rankingLimit,
      syncHint: '已加入排行榜',
    },
  };
}

export async function onRequestGet({ env, request }) {
  const avatar = new URL(request.url).searchParams.get('avatar');
  if (avatar) return rankingAvatar(avatar, env);
  const data = await executeRankingGet({ env });
  return jsonResponse(200, data, 'no-cache');
}

export async function onRequestPost({ request, env }) {
  let body = null;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: '请求格式有误' });
  }
  const res = await executeRankingPost({ body, env });
  return jsonResponse(res.status, res.body, 'no-store');
}
