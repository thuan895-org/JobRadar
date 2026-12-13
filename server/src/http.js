// Small HTTP helpers shared by every route module.
import { createHash, timingSafeEqual } from 'node:crypto';
import { gzip, gzipSync } from 'node:zlib';

const COMPRESSIBLE = /^(application\/(json|xml|javascript)|text\/)/i;

function mergeVary(...values) {
  const seen = new Map();
  for (const v of values) {
    for (const part of String(v ?? '').split(',')) {
      const t = part.trim();
      if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    }
  }
  return [...seen.values()].join(', ');
}

export function send(res, code, body, type = 'application/json; charset=utf-8', headers = {}) {
  const payload = type.startsWith('application/json') ? JSON.stringify(body) : body;
  const existingVary = typeof res.getHeader === 'function' ? res.getHeader('Vary') : '';
  const extraVary = headers.Vary ?? headers.vary ?? '';
  if (res._acceptsGzip && typeof payload === 'string' && COMPRESSIBLE.test(type) && !headers['Content-Encoding'] && Buffer.byteLength(payload) >= 1024) {
    const vary = mergeVary(existingVary, extraVary, 'Accept-Encoding');
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Encoding': 'gzip', ...headers, Vary: vary });
    if (Buffer.byteLength(payload) >= 16384) {
      gzip(payload, (err, buf) => {
        if (!res.writableEnded) res.end(err ? gzipSync(payload) : buf);
      });
      return;
    }
    return res.end(gzipSync(payload));
  }
  const vary = mergeVary(existingVary, extraVary);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers, ...(vary ? { Vary: vary } : {}) });
  res.end(payload);
}

export function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...headers });
  res.end();
}

export async function readRaw(req, limit = 16384, timeoutMs = 15000) {
  const chunks = [];
  let size = 0;
  const deadline = Date.now() + timeoutMs;
  for await (const chunk of req) {
    if (Date.now() > deadline) throw Object.assign(new Error('Request body timeout'), { status: 408 });
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Reads a JSON body. Requiring the JSON content type also blocks cross-site
 * form posts: a browser cannot send it to another site without CORS approval.
 */
export async function readJson(req, limit = 16384) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw Object.assign(new Error('Content-Type must be application/json'), { status: 415 });
  }
  const raw = await readRaw(req, limit);
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

/** Compares secrets in constant time, whatever their length. */
export function sameText(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

export function getCookie(req, name) {
  const m = (req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

const VALID_COOKIE_DOMAIN = /^\.?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/** Returns a validated COOKIE_DOMAIN (e.g. ".newjobday.com") or "" when unset/invalid. */
export function cookieDomain() {
  const raw = String(process.env.COOKIE_DOMAIN ?? '').trim();
  if (!raw || raw.length > 253 || !VALID_COOKIE_DOMAIN.test(raw)) return '';
  return raw.toLowerCase();
}

export function cookie(req, name, value, maxAgeSeconds) {
  const https = req.headers['x-forwarded-proto'] === 'https';
  const dom = cookieDomain();
  return `${name}=${encodeURIComponent(value)}; Path=/;${dom ? ` Domain=${dom};` : ''} HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${https ? '; Secure' : ''}`;
}

let cachedOriginsRaw = null;
let cachedOriginsSet = new Set();

/** Explicit CORS origin whitelist from ALLOWED_ORIGINS (comma-separated). Never accepts "*". */
export function allowedOrigins() {
  const raw = String(process.env.ALLOWED_ORIGINS ?? '');
  if (raw === cachedOriginsRaw) return cachedOriginsSet;
  const set = new Set();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'http:' || u.protocol === 'https:') set.add(u.origin.toLowerCase());
    } catch { /* ignore invalid entry */ }
  }
  cachedOriginsRaw = raw;
  cachedOriginsSet = set;
  return set;
}

export function isOriginAllowed(origin) {
  if (!origin) return false;
  try {
    return allowedOrigins().has(new URL(origin).origin.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Applies credentialed CORS headers for whitelisted origins and answers OPTIONS preflight.
 * Returns true if the request was fully handled (OPTIONS preflight).
 */
export function applyCors(req, res) {
  const allowed = allowedOrigins();
  const origin = req.headers.origin;
  const ok = Boolean(origin && isOriginAllowed(origin));
  if (allowed.size > 0 || ok) {
    const prevVary = typeof res.getHeader === 'function' ? res.getHeader('Vary') : '';
    res.setHeader('Vary', mergeVary(prevVary, 'Origin'));
  }
  if (ok) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') {
    if (ok) {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-File-Name, X-AI-Consent');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

export function clientIp(req) {
  if (process.env.TRUST_CLOUDFLARE === '1') {
    const cfIp = String(req.headers['cf-connecting-ip'] ?? '').trim();
    if (cfIp) return cfIp;
  }
  const hops = Math.max(0, Number(process.env.TRUST_PROXY_HOPS ?? 1) || 0);
  const xff = String(req.headers['x-forwarded-for'] ?? '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (hops > 0 && xff.length) return xff[Math.max(0, xff.length - hops)];
  return req.socket?.remoteAddress || '';
}

/** Counts attempts per key; `hit` returns false once `max` is reached within the window. */
export function limiter(max, windowMs, maxKeys = 5000) {
  const seen = new Map(); // key -> { n, until }
  return {
    hit(key) {
      const now = Date.now();
      const e = seen.get(key);
      if (e && e.until > now) {
        e.n++;
        return e.n <= max;
      }
      if (e) seen.delete(key);
      if (seen.size >= maxKeys) {
        for (const [k, v] of seen) if (v.until <= now) seen.delete(k);
        while (seen.size >= maxKeys) seen.delete(seen.keys().next().value);
      }
      seen.set(key, { n: 1, until: now + windowMs });
      return true;
    },
    reset(key) {
      seen.delete(key);
    },
  };
}

/** Decodes a URL path segment, throwing 400 instead of 500 on malformed percent-encoding. */
export function decodeParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw Object.assign(new Error('bad url'), { status: 400 });
  }
}

/**
 * Blocks cross-site state-changing requests even on bodyless POST endpoints
 * that do not go through readJson(). Non-browser clients omit Origin/Sec-Fetch-Site.
 */
export function checkSameOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) return;
  const fetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
  if (fetchSite === 'cross-site') {
    throw Object.assign(new Error('Cross-site request blocked.'), { status: 403 });
  }
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      throw Object.assign(new Error('Invalid Origin header.'), { status: 403 });
    }
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim().toLowerCase();
    if (host && originHost !== host) {
      throw Object.assign(new Error('Cross-site request blocked.'), { status: 403 });
    }
  }
}

/** Reads a binary body (an uploaded file) up to `limit` bytes with a slow-upload timeout. */
export async function readBytes(req, limit, timeoutMs = 25000) {
  const chunks = [];
  let size = 0;
  const deadline = Date.now() + timeoutMs;
  for await (const chunk of req) {
    if (Date.now() > deadline) throw Object.assign(new Error('Tải tệp lên quá chậm, vui lòng thử lại.'), { status: 408 });
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error(`Tệp quá lớn (tối đa ${Math.round(limit / 1048576)} MB).`), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
