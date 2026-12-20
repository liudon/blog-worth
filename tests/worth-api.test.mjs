import worker from '../worker.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { signRankingToken, verifyRankingToken } from '../functions/_lib/worth-token.js';
import {
  estimateProjectedRank,
  rebuildRankingSnapshot,
  writePublicRecord,
} from '../functions/_lib/worth-store.js';
import { attachAuthAndPublicState } from '../functions/api/estimate.js';
import { executeRankingGet, executeRankingPost } from '../functions/api/ranking.js';

function createMemoryKv() {
  const map = new Map();
  return {
    async get(key) {
      return map.has(key) ? map.get(key).value : null;
    },
    async put(key, value, options = {}) {
      map.set(key, { value: String(value), metadata: options?.metadata ?? null });
    },
    async list({ prefix = '' } = {}) {
      const keys = [];
      for (const [name, v] of map.entries()) {
        if (name.startsWith(prefix)) keys.push({ name, metadata: v.metadata });
      }
      return { keys, list_complete: true, cursor: '' };
    },
  };
}

const SECRET = 'test-signing-secret-123456';

test('HMAC ranking token rejects tampering and expiration', async () => {
  const now = 1_700_000_000_000;
  const payload = {
    siteId: 'a1b2c3d4e5f6',
    blog: 'https://example.com/',
    host: 'example.com',
    title: 'Example',
    worth: 120000,
    grade: 'A',
    spanYears: 5,
    articleCount: 100,
    estimatedTotalWords: 150000,
    formulaVersion: 'v1',
    exp: now + 300_000,
  };
  const sig = await signRankingToken(payload, { secret: SECRET });
  assert.equal((await verifyRankingToken(payload, sig, { secret: SECRET, now })).ok, true);
  assert.equal(
    (await verifyRankingToken({ ...payload, worth: 999999 }, sig, { secret: SECRET, now })).ok,
    false,
  );
  assert.equal((await verifyRankingToken(payload, sig, { secret: SECRET, now: now + 400_000 })).ok, false);
});

test('POST /api/ranking writes public key, enforces 24h cooldown, and projects rank', async () => {
  const kv = createMemoryKv();
  const now = 1_700_000_000_000;

  await writePublicRecord(
    kv,
    { siteId: '111111111111', blog: 'https://top1.test/', host: 'top1.test', title: 'Top1', worth: 250000 },
    now - 1000,
  );
  await rebuildRankingSnapshot(kv, { now });

  const payload = {
    siteId: '222222222222',
    blog: 'https://challenger.test/',
    host: 'challenger.test',
    title: 'Challenger',
    worth: 180000,
    grade: 'A',
    spanYears: 6,
    articleCount: 120,
    estimatedTotalWords: 200000,
    formulaVersion: 'v1',
    exp: now + 300_000,
  };
  const sig = await signRankingToken(payload, { secret: SECRET });
  const env = { SIGNING_SECRET: SECRET };

  const res = await executeRankingPost({ body: { payload, sig }, env, store: kv, now });
  assert.equal(res.status, 200);
  assert.equal('badgeUrls' in res.body, false);
  assert.equal(res.body.rank, 2);
  assert.equal(res.body.projectedRank, 2);
  assert.equal(res.body.inTop, true);

  const liveBoard = await executeRankingGet({ env, store: kv });
  assert.equal(liveBoard.items.length, 2);
  assert.equal(liveBoard.items[1].host, 'challenger.test');

  // 24h cooldown blocks immediate repeat update
  const repeat = await executeRankingPost({ body: { payload, sig }, env, store: kv, now: now + 60_000 });
  assert.equal(repeat.status, 429);
});

test('projected ranks extend beyond the display limit unless the legacy snapshot is incomplete', () => {
  const snapshot = {
    items: Array.from({ length: 50 }, (_, i) => ({
      id: `id_${i}`,
      worth: 200000 - i * 1000,
      articleCount: 100,
      updatedAt: i,
    })),
  };
  const out = estimateProjectedRank(snapshot, { id: 'new_one', worth: 50000, articleCount: 10, updatedAt: 999 });
  assert.equal(out.rank, 51);
  snapshot.totalPublic = 80;
  assert.equal(estimateProjectedRank(snapshot, { id: 'new_one', worth: 50000 }).rank, null);
});

test('rebuildRankingSnapshot filters BLOCKED_BLOGS and preserves snapshot on list error', async () => {
  const kv = createMemoryKv();
  const now = 1_700_000_000_000;
  await writePublicRecord(kv, { siteId: 'aaaa11112222', blog: 'https://good.test/', host: 'good.test', title: 'Good', worth: 100000 }, now);
  await writePublicRecord(kv, { siteId: 'bbbb11112222', blog: 'https://bad.test/', host: 'bad.test', title: 'Bad', worth: 300000 }, now);

  const snap = await rebuildRankingSnapshot(kv, { blockedSet: new Set(['bad.test']), now });
  assert.equal(snap.items.length, 1);
  assert.equal(snap.items[0].host, 'good.test');

  const brokenKv = {
    get: (k) => kv.get(k),
    put: (k, v, o) => kv.put(k, v, o),
    async list() {
      throw new Error('KV transient error');
    },
  };
  const retained = await rebuildRankingSnapshot(brokenKv, { now: now + 1000 });
  assert.equal(retained.items.length, 1);
});

test('retired badge endpoints return 404', async () => {
  for (const suffix of ['', '.svg?style=1']) {
    const response = await worker.fetch(new Request('https://example.test/api/badge/1234567890ab' + suffix), {});
    assert.equal(response.status, 404);
  }
});

test('concurrent writePublicRecord allows only one write and fails closed on read error', async () => {
  const kv = createMemoryKv();
  const now = 1_700_000_000_000;
  const rec = { siteId: 'cccc11112222', blog: 'https://race.test/', host: 'race.test', title: 'Race', worth: 90000 };
  const [r1, r2] = await Promise.all([writePublicRecord(kv, rec, now), writePublicRecord(kv, rec, now)]);
  assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1);

  const failingKv = {
    async get() {
      throw new Error('KV read failure');
    },
    async put() {},
  };
  const failRes = await writePublicRecord(failingKv, rec, now);
  assert.equal(failRes.ok, false);
});

test('force refresh respects 1-minute cooldown and re-collects after 60s', async () => {
  const { executeEstimate } = await import('../functions/api/estimate.js');
  const kv = createMemoryKv();
  const baseNow = Date.UTC(2026, 11, 18, 12, 0, 0);
  let collectCount = 0;

  const makeResponse = (body, url, contentType = 'text/html; charset=utf-8') => ({
    ok: true,
    status: 200,
    url,
    headers: new Map([['content-type', contentType]]),
    body: null,
    async arrayBuffer() {
      return new TextEncoder().encode(body).buffer;
    },
  });

  const fetchImpl = async (target) => {
    const u = String(target);
    if (u === 'https://refresh.test/') {
      collectCount += 1;
      return makeResponse('<html><head><title>Refresh</title></head></html>', u);
    }
    if (u === 'https://refresh.test/rss.xml') {
      const rss = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Refresh</title>
        ${Array.from({ length: 4 }, (_, i) => `<item><title>P${i}</title><link>https://refresh.test/p/${i}</link><pubDate>2026-12-0${i + 1}T08:00:00Z</pubDate><content:encoded><![CDATA[${'缓存刷新测试正文内容 '.repeat(50)} ${i}]]></content:encoded></item>`).join('')}
      </channel></rss>`;
      return makeResponse(rss, u, 'application/xml');
    }
    if (u === 'https://refresh.test/sitemap.xml') {
      const sm = `<urlset>${Array.from({ length: 4 }, (_, i) => `<url><loc>https://refresh.test/p/${i}</loc></url>`).join('')}</urlset>`;
      return makeResponse(sm, u, 'application/xml');
    }
    return { ok: false, status: 404, url: u, headers: new Map(), async arrayBuffer() { return new ArrayBuffer(0); } };
  };

  const first = await executeEstimate({ blog: 'https://refresh.test', force: true, store: kv, fetchImpl, now: baseNow });
  assert.equal(first.fromCache, false);
  assert.equal(collectCount, 1);

  const withinCooldown = await executeEstimate({
    blog: 'https://refresh.test',
    force: true,
    store: kv,
    fetchImpl,
    now: baseNow + 30_000,
  });
  assert.equal(withinCooldown.fromCache, true);
  assert.equal(collectCount, 1);

  const afterCooldown = await executeEstimate({
    blog: 'https://refresh.test',
    force: true,
    store: kv,
    fetchImpl,
    now: baseNow + 61_000,
  });
  assert.equal(afterCooldown.fromCache, false);
  assert.equal(collectCount, 2);
});

test('full ranking includes records beyond the configurable visible list', async () => {
  const store = createMemoryKv();
  for (let i = 1; i <= 503; i++) {
    const host = i + '.test';
    await writePublicRecord(store, {
      siteId: String(i).padStart(12, '0'), blog: 'https://' + host, host,
      title: host, worth: 10000 - i, articleCount: 1,
    });
  }
  await rebuildRankingSnapshot(store);
  const top = await executeRankingGet({ store });
  assert.equal(top.items.length, 500);
  assert.equal(top.items.at(-1).rank, 500);
  assert.equal(top.totalPublic, 503);
  const env = { RANKING_LIMIT: '5', BLOCKED_BLOGS: '1.test' };
  const short = await executeRankingGet({ store, env });
  assert.equal(short.items.length, 5);
  assert.equal(short.items[0].host, '2.test');
  assert.equal(short.items[0].rank, 1);
  const data = { siteId: '000000000503', worth: { totalWorth: 9497 }, metrics: { articleCount: 1 } };
  const listed = await attachAuthAndPublicState(data, { store, env });
  assert.equal(listed.currentRank, 502);
  assert.equal(listed.rankedWorth, 9497);
  const privateBlog = await attachAuthAndPublicState({ ...data, siteId: 'different' }, { store, env, now: Date.now() + 100 });
  assert.equal(privateBlog.currentRank, null);
  assert.equal(privateBlog.projectedRank, 503);
  assert.equal(privateBlog.isPublic, false);
  assert.equal((await executeRankingGet({ store, env: { RANKING_LIMIT: '-3' } })).items.length, 500);
});

test('fresh re-estimate auto-syncs already-public blogs without 24h cooldown and leaves private blogs private', async () => {
  const { executeEstimate } = await import('../functions/api/estimate.js');
  const kv = createMemoryKv();
  const baseNow = Date.UTC(2026, 11, 20, 12, 0, 0);
  const { computeSiteId } = await import('../functions/_lib/url-safety.js');
  const publicId = await computeSiteId('https://sync.test/');
  const leaderId = 'aaaaaaaaaaaa';

  await writePublicRecord(
    kv,
    {
      siteId: leaderId,
      blog: 'https://leader.test/',
      host: 'leader.test',
      title: 'Leader',
      worth: 50000,
      spanYears: 5,
      articleCount: 50,
      estimatedTotalWords: 50000,
    },
    baseNow - 60_000,
  );
  await writePublicRecord(
    kv,
    {
      siteId: publicId,
      blog: 'https://sync.test/',
      host: 'sync.test',
      title: 'SyncOld',
      worth: 10000,
      spanYears: 1,
      articleCount: 5,
      estimatedTotalWords: 5000,
    },
    baseNow - 60_000,
  );
  await rebuildRankingSnapshot(kv, { now: baseNow - 60_000 });

  const makeFeedHtml = (host, postCount) => async (target) => {
    const u = String(target);
    if (u === `https://${host}/`) {
      return new Response(`<html><head><title>${host}</title></head></html>`, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (u === `https://${host}/rss.xml`) {
      const items = Array.from({ length: postCount }, (_, i) =>
        `<item><title>P${i}</title><link>https://${host}/p/${i}</link><pubDate>${new Date(Date.UTC(2026 - Math.floor(i / 2), 10, 1)).toUTCString()}</pubDate><content:encoded><![CDATA[${'博客正文内容测试 '.repeat(40)} ${i}]]></content:encoded></item>`,
      ).join('');
      return new Response(`<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>${host}</title>${items}</channel></rss>`, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }
    if (u === `https://${host}/sitemap.xml`) {
      const urls = Array.from({ length: postCount }, (_, i) => `<url><loc>https://${host}/p/${i}</loc></url>`).join('');
      return new Response(`<urlset>${urls}</urlset>`, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  const updated = await executeEstimate({
    blog: 'https://sync.test',
    force: true,
    store: kv,
    fetchImpl: makeFeedHtml('sync.test', 20),
    now: baseNow,
  });
  assert.equal(updated.fromCache, false);
  assert.equal(updated.isPublic, true);
  assert.equal(updated.currentRank, 1);
  assert.equal(updated.rankedWorth, updated.worth.totalWorth);
  assert.ok(updated.rankedWorth > 50000);

  const rankAfter = await executeRankingGet({ store: kv });
  assert.equal(rankAfter.items[0].host, 'sync.test');
  assert.equal(rankAfter.items[0].worth, updated.worth.totalWorth);
  assert.equal(rankAfter.items[0].rank, 1);

  const privateRes = await executeEstimate({
    blog: 'https://private.test',
    force: true,
    store: kv,
    fetchImpl: makeFeedHtml('private.test', 8),
    now: baseNow,
  });
  assert.equal(privateRes.isPublic, false);
  const rankFinal = await executeRankingGet({ store: kv });
  assert.equal(rankFinal.totalPublic, 2);
});

test('totalEstimated bootstraps deduplicated estimate/public keys and increments monotonically', async () => {
  const { readEstimatedCount, recordEstimatedSite, writeEstimateCache } = await import('../functions/_lib/worth-store.js');
  const kv = createMemoryKv();
  await writeEstimateCache(kv, 'id-a', { worth: { totalWorth: 1000 } }, 1000);
  await writeEstimateCache(kv, 'id-b', { worth: { totalWorth: 2000 } }, 1000);
  await writePublicRecord(kv, {
    siteId: 'id-b',
    blog: 'https://b.test/',
    host: 'b.test',
    title: 'B',
    worth: 2000,
    articleCount: 2,
  }, 1000);
  await writePublicRecord(kv, {
    siteId: 'id-c',
    blog: 'https://c.test/',
    host: 'c.test',
    title: 'C',
    worth: 3000,
    articleCount: 3,
  }, 1000);
  await rebuildRankingSnapshot(kv, { now: 1000 });

  assert.equal(await readEstimatedCount(kv, 1000), 3);
  assert.equal(await recordEstimatedSite(kv, 'id-b', 2000), 3);
  assert.equal(await recordEstimatedSite(kv, 'id-d', 3000), 4);

  const ranking = await executeRankingGet({ store: kv });
  assert.equal(ranking.totalPublic, 2);
  assert.equal(ranking.totalEstimated, 4);
});
