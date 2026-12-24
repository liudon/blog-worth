/**
 * POST `/api/articles` — server-authorized batch hydration for recent 12-month articles.
 */

import { buildPublicConfig, isBlockedBlog, parseBlockedBlogs } from '../_lib/site-config.js';
import {
  BATCH_HYDRATE_SIZE,
  finalizeHydratedEvidence,
  hydrateArticleBatch,
} from '../_lib/worth-collector.js';
import { calculateWorth } from '../_lib/worth-engine.js';
import { getWorthStore, recordEstimatedSite, writeEstimateCache } from '../_lib/worth-store.js';
import {
  HYDRATION_TOKEN_TTL_MS,
  signHydrationToken,
  verifyHydrationToken,
} from '../_lib/worth-token.js';
import { attachAuthAndPublicState } from './estimate.js';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function executeArticlesHydrate({
  payload,
  sig,
  env = {},
  store = null,
  fetchImpl = fetch,
  assertHostname = async () => {},
  now = Date.now(),
} = {}) {
  const verified = await verifyHydrationToken(payload, sig, {
    secret: env?.SIGNING_SECRET,
    now,
  });
  if (!verified.ok) {
    const err = new Error(verified.reason || '凭证校验失败');
    err.status = verified.configError ? 500 : 403;
    throw err;
  }

  const base = payload.base;
  if (!base?.blog || !Array.isArray(payload.pendingUrls)) {
    const err = new Error('无效的补全请求参数');
    err.status = 400;
    throw err;
  }

  const blockedSet = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  if (isBlockedBlog(base.blog, blockedSet)) {
    const err = new Error('暂不支持估价该博客');
    err.status = 403;
    throw err;
  }

  const assertAllowedUrl = (targetUrl) => {
    if (isBlockedBlog(targetUrl, blockedSet)) {
      const err = new Error('暂不支持估价该博客');
      err.status = 403;
      throw err;
    }
  };

  const batchUrls = payload.pendingUrls.slice(0, BATCH_HYDRATE_SIZE);
  const batchRes = await hydrateArticleBatch(batchUrls, {
    now,
    fetchImpl,
    assertHostname,
    assertAllowedUrl,
  });

  const remainingUrls = [...batchRes.deferred, ...payload.pendingUrls.slice(BATCH_HYDRATE_SIZE)];
  const mergedHydrated = [...(payload.hydratedEntries || []), ...batchRes.hydrated];
  const finalized = finalizeHydratedEvidence(base, mergedHydrated, now);
  const worth = calculateWorth(finalized.metrics);
  const totalSubrequests = (Number(payload.subrequestsUsed) || 0) + batchRes.subrequestsUsed;

  const result = {
    siteId: payload.siteId,
    blog: base.blog,
    host: base.host,
    title: base.title,
    avatar: base.avatar || '',
    grade: finalized.grade,
    completenessNote: finalized.completenessNote,
    canRank: finalized.canRank,
    earliestYear: finalized.earliestYear,
    metrics: finalized.metrics,
    worth,
    sampledAt: base.sampledAt || now,
    subrequestsUsed: totalSubrequests,
  };

  const effectiveStore = store ?? getWorthStore(env);
  if (remainingUrls.length === 0) {
    await writeEstimateCache(effectiveStore, result.siteId, result, now);
    if (payload.requestedSiteId && payload.requestedSiteId !== result.siteId) {
      await writeEstimateCache(effectiveStore, payload.requestedSiteId, result, now);
    }
    await recordEstimatedSite(effectiveStore, result.siteId, now);
    const enriched = await attachAuthAndPublicState(result, {
      env,
      store: effectiveStore,
      now,
      syncExistingPublic: true,
    });
    return {
      ...enriched,
      hydration: null,
      fromCache: false,
      config: buildPublicConfig(env),
    };
  }

  const nextPayload = {
    ...payload,
    pendingUrls: remainingUrls,
    hydratedEntries: mergedHydrated,
    subrequestsUsed: totalSubrequests,
    exp: now + HYDRATION_TOKEN_TTL_MS,
  };
  const nextSig = await signHydrationToken(nextPayload, { secret: env.SIGNING_SECRET });
  const enriched = await attachAuthAndPublicState(result, {
    env,
    store: effectiveStore,
    now,
    allowRankingToken: false,
  });

  return {
    ...enriched,
    hydration: {
      payload: nextPayload,
      sig: nextSig,
      remainingCount: remainingUrls.length,
      totalPending: payload.totalPending || remainingUrls.length,
    },
    fromCache: false,
    config: buildPublicConfig(env),
  };
}

export async function onRequestPost({ request, env }) {
  let body = null;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: '请求格式有误' });
  }

  try {
    const data = await executeArticlesHydrate({
      payload: body?.payload,
      sig: body?.sig,
      env,
    });
    return jsonResponse(200, data);
  } catch (err) {
    return jsonResponse(err?.status || 400, { error: err?.message || '补全失败，请重试' });
  }
}
