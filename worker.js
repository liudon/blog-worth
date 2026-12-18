/**
 * Cloudflare Workers entrypoint (with Static Assets in `public/` and 30-min Cron Trigger).
 */

import { onRequestPost as handleArticlesPost } from './functions/api/articles.js';
import { onRequestGet as handleEstimateGet, onRequestPost as handleEstimatePost } from './functions/api/estimate.js';
import { onRequestGet as handleRankingGet, onRequestPost as handleRankingPost } from './functions/api/ranking.js';
import { parseBlockedBlogs } from './functions/_lib/site-config.js';
import { getWorthStore, rebuildRankingSnapshot } from './functions/_lib/worth-store.js';

function jsonError(status, error) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const context = {
      request,
      env,
      waitUntil: (promise) => ctx?.waitUntil?.(promise),
    };

    if (url.pathname === '/api/estimate') {
      if (request.method === 'GET') return handleEstimateGet(context);
      if (request.method === 'POST') return handleEstimatePost(context);
      return jsonError(405, '不支持的请求方法');
    }

    if (url.pathname === '/api/articles') {
      if (request.method === 'POST') return handleArticlesPost(context);
      return jsonError(405, '不支持的请求方法');
    }

    if (url.pathname === '/api/ranking') {
      if (request.method === 'GET') return handleRankingGet(context);
      if (request.method === 'POST') return handleRankingPost(context);
      return jsonError(405, '不支持的请求方法');
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonError(404, 'Not Found');
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  },

  async scheduled(_event, env, ctx) {
    const store = getWorthStore(env);
    if (!store) return;
    const blockedSet = parseBlockedBlogs(env?.BLOCKED_BLOGS);
    const job = rebuildRankingSnapshot(store, { blockedSet });
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(job);
    } else {
      await job;
    }
  },
};
