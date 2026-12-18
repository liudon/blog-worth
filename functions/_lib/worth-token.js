/**
 * Stateless HMAC-SHA256 ranking token signing & verification via Web Crypto.
 * Zero `node:*` imports.
 */

import { canonicalSiteKey, normalizeBlogUrl } from './url-safety.js';

export const RANKING_TOKEN_TTL_MS = 30 * 60 * 1000;
export const HYDRATION_TOKEN_TTL_MS = 10 * 60 * 1000;
export const MIN_SIGNING_SECRET_LENGTH = 16;

const keyCache = new Map();

export function hasValidSigningSecret(secret) {
  return typeof secret === 'string' && secret.trim().length >= MIN_SIGNING_SECRET_LENGTH;
}

async function getHmacKey(secret) {
  if (!hasValidSigningSecret(secret)) {
    throw new Error(`服务端未配置有效的 SIGNING_SECRET（至少 ${MIN_SIGNING_SECRET_LENGTH} 位随机字符串）`);
  }
  const effective = secret.trim();
  let promise = keyCache.get(effective);
  if (!promise) {
    promise = crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(effective),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    keyCache.set(effective, promise);
  }
  return promise;
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function canonicalizeRankingPayload(input) {
  const blog = canonicalSiteKey(normalizeBlogUrl(input?.blog || ''));
  const host = String(input?.host || '').trim().slice(0, 120);
  const title = String(input?.title || host).trim().slice(0, 80);
  return {
    siteId: String(input?.siteId || '').trim().toLowerCase(),
    blog,
    host,
    title,
    worth: Math.max(0, Math.round(Number(input?.worth) || 0)),
    grade: String(input?.grade || '').trim(),
    spanYears: Math.round(Math.max(0, Number(input?.spanYears) || 0) * 10) / 10,
    articleCount: Math.max(0, Math.round(Number(input?.articleCount) || 0)),
    estimatedTotalWords: Math.max(0, Math.round(Number(input?.estimatedTotalWords) || 0)),
    formulaVersion: String(input?.formulaVersion || 'v1').trim(),
    exp: Math.trunc(Number(input?.exp) || 0),
  };
}

function buildPayload(input) {
  const c = canonicalizeRankingPayload(input);
  return JSON.stringify({
    v: 1,
    scope: 'ranking',
    siteId: c.siteId,
    site: c.blog,
    host: c.host,
    title: c.title,
    worth: c.worth,
    grade: c.grade,
    spanYears: c.spanYears,
    articleCount: c.articleCount,
    estimatedTotalWords: c.estimatedTotalWords,
    formulaVersion: c.formulaVersion,
    exp: c.exp,
  });
}

export async function signRankingToken(payload, { secret }) {
  const key = await getHmacKey(secret);
  const rawPayload = buildPayload(payload);
  const raw = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawPayload));
  return Array.from(new Uint8Array(raw), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyRankingToken(payload, sig, { secret, now = Date.now() }) {
  if (!hasValidSigningSecret(secret)) {
    return { ok: false, configError: true, reason: '服务端未配置 SIGNING_SECRET' };
  }
  if (!sig || typeof sig !== 'string') {
    return { ok: false, reason: '缺少签名凭证' };
  }
  const expNum = Number(payload?.exp);
  if (!Number.isFinite(expNum) || expNum <= now) {
    return { ok: false, reason: '凭证已过期，请重新估价' };
  }
  let expected;
  try {
    expected = await signRankingToken(payload, { secret });
  } catch {
    return { ok: false, reason: '无效的凭证参数' };
  }
  if (!constantTimeEqual(sig, expected)) {
    return { ok: false, reason: '凭证校验失败' };
  }
  return { ok: true };
}

export async function signHydrationToken(payload, { secret }) {
  const key = await getHmacKey(secret);
  const rawPayload = JSON.stringify({ scope: 'hydration', payload });
  const raw = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawPayload));
  return Array.from(new Uint8Array(raw), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyHydrationToken(payload, sig, { secret, now = Date.now() }) {
  if (!hasValidSigningSecret(secret)) {
    return { ok: false, configError: true, reason: '服务端未配置 SIGNING_SECRET' };
  }
  if (!payload || typeof payload !== 'object' || !sig || typeof sig !== 'string') {
    return { ok: false, reason: '缺少签名凭证' };
  }
  const expNum = Number(payload.exp);
  if (!Number.isFinite(expNum) || expNum <= now) {
    return { ok: false, reason: '抓取任务已过期，请重新估价' };
  }
  let expected;
  try {
    expected = await signHydrationToken(payload, { secret });
  } catch {
    return { ok: false, reason: '无效的凭证参数' };
  }
  if (!constantTimeEqual(sig, expected)) {
    return { ok: false, reason: '凭证校验失败' };
  }
  return { ok: true };
}
