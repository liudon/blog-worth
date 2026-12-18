#!/usr/bin/env node
/**
 * Zero-dependency local dev server for BlogWorth (`public/` + `/api/*` + local KV store).
 */

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPrivateIp } from '../functions/_lib/url-safety.js';
import { parseBlockedBlogs } from '../functions/_lib/site-config.js';
import { rebuildRankingSnapshot } from '../functions/_lib/worth-store.js';
import { executeArticlesHydrate } from '../functions/api/articles.js';
import { executeEstimate } from '../functions/api/estimate.js';
import { executeRankingGet, executeRankingPost, rankingAvatar } from '../functions/api/ranking.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CACHE_DIR = path.resolve(process.env.CACHE_DIR || path.join(ROOT, '.cache'));
const STORE_FILE = path.join(CACHE_DIR, 'worth-store.json');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4321);

const SIGNING_SECRET =
  process.env.SIGNING_SECRET && process.env.SIGNING_SECRET.trim().length >= 16
    ? process.env.SIGNING_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const ENV = {
  ...process.env,
  SIGNING_SECRET,
};

function readStoreMap() {
  try {
    if (!fs.existsSync(STORE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoreMap(map) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tmp = `${STORE_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, STORE_FILE);
}

const localKvStore = {
  async get(key) {
    const map = readStoreMap();
    const entry = map[key];
    if (!entry) return null;
    if (entry.expiresAt && Date.now() > entry.expiresAt) {
      delete map[key];
      writeStoreMap(map);
      return null;
    }
    return entry.value;
  },
  async put(key, value, options = {}) {
    const map = readStoreMap();
    const ttlSec = Number(options?.expirationTtl || 0);
    map[key] = {
      value: String(value),
      metadata: options?.metadata ?? null,
      expiresAt: ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0,
    };
    writeStoreMap(map);
  },
  async list({ prefix = '', cursor = '' } = {}) {
    const map = readStoreMap();
    const offset = Number(cursor || 0);
    const all = Object.entries(map)
      .filter(([k, v]) => k.startsWith(prefix) && (!v.expiresAt || Date.now() <= v.expiresAt))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, v]) => ({ name, metadata: v.metadata || null }));
    const slice = all.slice(offset, offset + 500);
    const nextCursor = offset + 500 < all.length ? String(offset + 500) : '';
    return { keys: slice, list_complete: !nextCursor, cursor: nextCursor };
  },
};

async function assertPublicHostname(hostname) {
  const host = String(hostname || '').trim().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('不支持本地或内网地址');
  if (isPrivateIp(host) && (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':'))) {
    throw new Error('不支持内网 IP 地址');
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const r of records) {
      if (isPrivateIp(r.address)) throw new Error('不支持内网 IP 地址');
    }
  } catch (err) {
    if (err?.message?.includes('内网')) throw err;
    throw new Error('域名解析失败，无法访问该博客');
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function sendJson(res, status, body, cacheControl = 'no-store') {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.byteLength;
    if (total > 256 * 1024) throw new Error('请求体过大');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (url.pathname === '/api/estimate') {
    try {
      let blog = url.searchParams.get('blog') || '';
      let force = url.searchParams.get('force') === '1';
      if (req.method === 'POST') {
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}');
        blog = body.blog || '';
        force = Boolean(body.force);
      } else if (req.method !== 'GET') {
        return sendJson(res, 405, { error: '不支持的请求方法' });
      }
      const data = await executeEstimate({
        blog,
        force,
        env: ENV,
        store: localKvStore,
        assertHostname: assertPublicHostname,
      });
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, err?.status || 400, { error: err?.message || '估价失败，请重试' });
    }
  }

  if (url.pathname === '/api/articles') {
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: '不支持的请求方法' });
    }
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const data = await executeArticlesHydrate({
        payload: body?.payload,
        sig: body?.sig,
        env: ENV,
        store: localKvStore,
        assertHostname: assertPublicHostname,
      });
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, err?.status || 400, { error: err?.message || '补全失败，请重试' });
    }
  }

  if (url.pathname === '/api/ranking') {
    if (req.method === 'GET') {
      const avatar = url.searchParams.get('avatar');
      if (avatar) {
        const image = await rankingAvatar(avatar, ENV, localKvStore);
        res.writeHead(image.status, Object.fromEntries(image.headers));
        return res.end(Buffer.from(await image.arrayBuffer()));
      }
      const data = await executeRankingGet({ env: ENV, store: localKvStore });
      return sendJson(res, 200, data, 'no-cache');
    }
    if (req.method === 'POST') {
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const out = await executeRankingPost({ body, env: ENV, store: localKvStore });
        return sendJson(res, out.status, out.body);
      } catch {
        return sendJson(res, 400, { error: '请求格式有误' });
      }
    }
    return sendJson(res, 405, { error: '不支持的请求方法' });
  }

  const relPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, relPath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
});

const blockedSet = parseBlockedBlogs(ENV.BLOCKED_BLOGS);
await rebuildRankingSnapshot(localKvStore, { blockedSet });
const timer = setInterval(() => {
  rebuildRankingSnapshot(localKvStore, { blockedSet }).catch(() => {});
}, 30 * 60 * 1000);
timer.unref();

server.listen(PORT, HOST, () => {
  console.log(`BlogWorth dev server listening at http://${HOST}:${PORT}`);
});
