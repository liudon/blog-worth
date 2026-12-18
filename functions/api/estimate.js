/**
 * GET / POST `/api/estimate` — blog valuation endpoint.
 */

import { buildPublicConfig, isBlockedBlog, parseBlockedBlogs } from '../_lib/site-config.js';
import { computeSiteId, normalizeBlogUrl } from '../_lib/url-safety.js';
import { collectBlogEvidence } from '../_lib/worth-collector.js';
import { calculateWorth, FORMULA_VERSION } from '../_lib/worth-engine.js';
import {
  estimateProjectedRank,
  getWorthStore,
  readEstimateCache,
  readPublicRecord,
  readRankingSnapshot,
  writeEstimateCache,
} from '../_lib/worth-store.js';
import {
  HYDRATION_TOKEN_TTL_MS,
  hasValidSigningSecret,
  RANKING_TOKEN_TTL_MS,
  signHydrationToken,
  signRankingToken,
} from '../_lib/worth-token.js';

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

export async function attachAuthAndPublicState(result, { env, store, now, allowRankingToken = true }) {
  const signingSecret = env?.SIGNING_SECRET;
  const [publicRecord, snapshot] = await Promise.all([
    readPublicRecord(store, result.siteId),
    readRankingSnapshot(store, parseBlockedBlogs(env?.BLOCKED_BLOGS)),
  ]);
  const isPublic = Boolean(publicRecord);
  const index = snapshot.items.findIndex(item => item.id === result.siteId);
  const ranked = snapshot.items[index];
  const currentRank = ranked ? index + 1 : null;
  let projectedRank = null;
  if (!ranked && store && snapshot.updatedAt) {
    projectedRank = estimateProjectedRank(snapshot, {
      id: result.siteId,
      worth: result.worth.totalWorth,
      articleCount: result.metrics.articleCount,
      updatedAt: now,
    }).rank;
  }

  let rankingAuth = null;
  if (allowRankingToken && result.canRank && hasValidSigningSecret(signingSecret)) {
    const exp = now + RANKING_TOKEN_TTL_MS;
    const payload = {
      siteId: result.siteId,
      blog: result.blog,
      host: result.host,
      title: result.title,
      worth: result.worth.totalWorth,
      grade: result.grade,
      spanYears: result.metrics.writingSpanYears,
      articleCount: result.metrics.articleCount,
      estimatedTotalWords: result.worth.estimatedTotalWords,
      formulaVersion: result.worth.formulaVersion,
      exp,
    };
    const sig = await signRankingToken(payload, { secret: signingSecret });
    rankingAuth = { payload, sig };
  }
  return {
    ...result,
    isPublic,
    currentRank,
    rankedWorth: ranked?.worth ?? null,
    projectedRank,
    rankingAuth,
  };
}

export async function executeEstimate({
  blog,
  force = false,
  env = {},
  store = null,
  fetchImpl = fetch,
  assertHostname = async () => {},
  now = Date.now(),
} = {}) {
  const normalizedUrl = normalizeBlogUrl(blog);
  const blockedSet = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  if (isBlockedBlog(normalizedUrl, blockedSet)) {
    const err = new Error('暂不支持估价该博客');
    err.status = 403;
    throw err;
  }

  const siteId = await computeSiteId(normalizedUrl);
  const effectiveStore = store ?? getWorthStore(env);
  const cached = await readEstimateCache(effectiveStore, siteId, now);

  if (
    cached.status === 'fresh' &&
    cached.data?.worth?.formulaVersion === FORMULA_VERSION &&
    (!force || cached.inForceCooldown)
  ) {
    const enriched = await attachAuthAndPublicState(cached.data, {
      env,
      store: effectiveStore,
      now,
    });
    return {
      ...enriched,
      fromCache: true,
      config: buildPublicConfig(env),
    };
  }

  const assertAllowedUrl = (targetUrl) => {
    if (isBlockedBlog(targetUrl, blockedSet)) {
      const err = new Error('暂不支持估价该博客');
      err.status = 403;
      throw err;
    }
  };

  try {
    const evidence = await collectBlogEvidence(normalizedUrl, {
      fetchImpl,
      assertHostname,
      assertAllowedUrl,
      now,
    });
    const worth = calculateWorth(evidence.metrics);
    const computedId = await computeSiteId(evidence.blog);
    const result = {
      siteId: computedId,
      blog: evidence.blog,
      host: evidence.host,
      title: evidence.title,
      avatar: evidence.avatar || '',
      grade: evidence.grade,
      completenessNote: evidence.completenessNote,
      canRank: evidence.canRank,
      earliestYear: evidence.earliestYear,
      metrics: evidence.metrics,
      worth,
      sampledAt: evidence.sampledAt,
      subrequestsUsed: evidence.subrequestsUsed,
    };

    const pendingUrls = Array.isArray(evidence.pendingRecentUrls) ? evidence.pendingRecentUrls : [];
    const needsHydration =
      pendingUrls.length > 0 && evidence.hydrationBase && hasValidSigningSecret(env?.SIGNING_SECRET);

    if (needsHydration) {
      const hydrationPayload = {
        requestedSiteId: siteId,
        siteId: computedId,
        base: evidence.hydrationBase,
        pendingUrls,
        totalPending: pendingUrls.length,
        hydratedEntries: [],
        subrequestsUsed: evidence.subrequestsUsed,
        exp: now + HYDRATION_TOKEN_TTL_MS,
      };
      const hydrationSig = await signHydrationToken(hydrationPayload, { secret: env.SIGNING_SECRET });
      const enriched = await attachAuthAndPublicState(result, {
        env,
        store: effectiveStore,
        now,
        allowRankingToken: false,
      });
      return {
        ...enriched,
        hydration: {
          payload: hydrationPayload,
          sig: hydrationSig,
          remainingCount: pendingUrls.length,
          totalPending: pendingUrls.length,
        },
        fromCache: false,
        config: buildPublicConfig(env),
      };
    }

    await writeEstimateCache(effectiveStore, computedId, result, now);
    if (siteId !== computedId) {
      await writeEstimateCache(effectiveStore, siteId, result, now);
    }
    const enriched = await attachAuthAndPublicState(result, {
      env,
      store: effectiveStore,
      now,
    });
    return {
      ...enriched,
      hydration: null,
      fromCache: false,
      config: buildPublicConfig(env),
    };
  } catch (err) {
    if (cached.data) {
      const enriched = await attachAuthAndPublicState(cached.data, {
        env,
        store: effectiveStore,
        now,
        allowRankingToken: false,
      });
      return {
        ...enriched,
        fromCache: true,
        staleFallback: true,
        config: buildPublicConfig(env),
      };
    }
    throw err;
  }
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const blog = url.searchParams.get('blog') || '';
  const force = url.searchParams.get('force') === '1';

  try {
    const data = await executeEstimate({ blog, force, env });
    return jsonResponse(200, data);
  } catch (err) {
    return jsonResponse(err?.status || 400, { error: err?.message || '估价失败，请重试' });
  }
}

export async function onRequestPost({ request, env }) {
  let body = null;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: '请求格式有误' });
  }

  try {
    const data = await executeEstimate({
      blog: body?.blog || '',
      force: Boolean(body?.force),
      env,
    });
    return jsonResponse(200, data);
  } catch (err) {
    return jsonResponse(err?.status || 400, { error: err?.message || '估价失败，请重试' });
  }
}
