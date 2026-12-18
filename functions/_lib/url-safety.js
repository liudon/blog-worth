/**
 * Pure JS URL normalization, canonicalization, site ID hashing, and SSRF IP guards.
 * Zero `node:*` imports — runs identically on Cloudflare Workers and Node.js >= 22.
 */

const IPV4_RE = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isPrivateIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  if (IPV4_RE.test(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (/^fe[89ab]/i.test(lower)) return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (IPV4_RE.test(mapped)) return isPrivateIp(mapped);
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(mapped);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIp(ipv4);
      }
      return true;
    }
    return false;
  }

  return true;
}

export function normalizeBlogUrl(rawInput) {
  let trimmed = String(rawInput || '').trim();
  if (!trimmed) throw new Error('请输入博客网址');

  const hasExplicitHttp = /^https?:\/\//i.test(trimmed);
  const looksLikeHostPort = /^[a-z0-9.-]+:\d+(?:[/?#]|$)/i.test(trimmed);
  if (!hasExplicitHttp && !looksLikeHostPort && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  if (!hasExplicitHttp) trimmed = `https://${trimmed}`;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('网址格式有误');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('网址格式有误');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('不支持本地或内网地址');
  }
  if ((IPV4_RE.test(host) || host.includes(':')) && isPrivateIp(host)) {
    throw new Error('不支持内网 IP 地址');
  }

  parsed.hash = '';
  return parsed.href;
}

export function canonicalSiteKey(normalizedUrl) {
  const parsed = new URL(normalizedUrl);
  const pathPart = parsed.pathname === '/' && !parsed.search ? '' : parsed.pathname;
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathPart}${parsed.search}`;
}

export async function computeSiteId(normalizedUrl) {
  const key = canonicalSiteKey(normalizedUrl);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function toDisplayHost(normalizedUrl) {
  const parsed = new URL(normalizedUrl);
  const host = parsed.host.toLowerCase();
  if (parsed.pathname && parsed.pathname !== '/') {
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return cleanPath ? `${host}${cleanPath}` : host;
  }
  return host;
}

export function toShareBlogParam(normalizedUrl) {
  const parsed = new URL(normalizedUrl);
  const host = parsed.host.toLowerCase();
  if (parsed.protocol === 'https:' && !parsed.port && parsed.pathname === '/' && !parsed.search) {
    return host;
  }
  const pathPart = parsed.pathname === '/' && !parsed.search ? '' : parsed.pathname;
  return `${parsed.protocol.toLowerCase()}//${host}${pathPart}${parsed.search}`;
}
