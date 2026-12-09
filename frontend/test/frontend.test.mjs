// Automated frontend unit, accessibility and quality tests (zero extra deps, Node built-in test runner).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, ApiError, apiUrl, joinUrl, clientAppUrl, siteUrl, daysLeft, setUnauthorizedHandler } from '../shared/src/api.ts';
import { readFeedCache, writeFeedCache, clearFeedCache } from '../client/src/feed-cache.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function walk(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'dist') walk(p, acc);
    } else if (/\.(ts|tsx|css)$/.test(e.name)) {
      acc.push(p);
    }
  }
  return acc;
}

// ---- 1. Shared API client & error translation ----

test('daysLeft clamps past/null dates to 0 and rounds up future days', () => {
  assert.equal(daysLeft(null), 0);
  assert.equal(daysLeft('2020-01-01T00:00:00.000Z'), 0);
  const in3Days = new Date(Date.now() + 2.5 * 864e5).toISOString();
  assert.equal(daysLeft(in3Days), 3);
});

test('api() translates backend English error codes into Vietnamese', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (path) => {
    if (path === '/pro') return new Response(JSON.stringify({ error: 'pro_required' }), { status: 402, headers: { 'Content-Type': 'application/json' } });
    if (path === '/consent') return new Response(JSON.stringify({ error: 'consent_required' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    await assert.rejects(() => api('/pro'), (err) => err instanceof ApiError && err.status === 402 && err.code === 'pro_required' && err.message.includes('gói Pro'));
    await assert.rejects(() => api('/consent'), (err) => err instanceof ApiError && err.status === 403 && err.code === 'consent_required' && err.message.includes('Điều khoản'));
    assert.deepEqual(await api('/ok'), { ok: true });
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('api() triggers unauthorized handler on mid-session 401 but not on /api/auth/*', async () => {
  const prevFetch = globalThis.fetch;
  let calls = 0;
  setUnauthorizedHandler(() => { calls++; });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'login required' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  try {
    await assert.rejects(() => api('/api/auth/me'), (err) => err instanceof ApiError && err.status === 401);
    assert.equal(calls, 0);
    await assert.rejects(() => api('/api/feed'), (err) => err instanceof ApiError && err.status === 401 && err.message.includes('Phiên đăng nhập'));
    assert.equal(calls, 1);
  } finally {
    setUnauthorizedHandler(null);
    globalThis.fetch = prevFetch;
  }
});

test('api() propagates AbortError cleanly when caller aborts request', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (_url, init) => new Promise((_res, rej) => {
    init.signal.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
  });
  try {
    const ac = new AbortController();
    const p = api('/slow', { signal: ac.signal });
    ac.abort();
    await assert.rejects(() => p, (err) => err.name === 'AbortError');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ---- 2. WCAG 2.2 AA Contrast Math on theme.css ----

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function parseTokens(cssBlock) {
  const out = {};
  for (const m of cssBlock.matchAll(/--jr-([a-z-]+)\s*:\s*(#[0-9a-fA-F]{3,6})/g)) out[m[1]] = m[2];
  return out;
}

test('theme.css light and dark tokens meet WCAG 2.2 AA (>= 4.5:1 normal text contrast)', () => {
  const css = readFileSync(join(ROOT, 'frontend', 'shared', 'src', 'theme.css'), 'utf8');
  const lightBlock = css.match(/:root\s*\{([^}]+)\}/)?.[1] ?? '';
  const darkBlock = css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/)?.[1] ?? '';
  const light = parseTokens(lightBlock);
  const dark = parseTokens(darkBlock);

  for (const [name, t] of [['light', light], ['dark', dark]]) {
    assert.ok(contrast(t.text, t.bg) >= 4.5, `${name} text/bg contrast too low`);
    assert.ok(contrast(t.text, t.surface) >= 4.5, `${name} text/surface contrast too low`);
    assert.ok(contrast(t.muted, t.bg) >= 4.5, `${name} muted/bg contrast too low: ${contrast(t.muted, t.bg).toFixed(2)}`);
    assert.ok(contrast(t.muted, t.surface) >= 4.5, `${name} muted/surface contrast too low`);
    assert.ok(contrast(t['on-brand'], t.brand) >= 4.5, `${name} on-brand/brand contrast too low`);
    assert.ok(contrast(t.good, t['good-soft']) >= 4.5, `${name} good/good-soft contrast too low: ${contrast(t.good, t['good-soft']).toFixed(2)}`);
    assert.ok(contrast(t.warn, t['warn-soft']) >= 4.5, `${name} warn/warn-soft contrast too low: ${contrast(t.warn, t['warn-soft']).toFixed(2)}`);
  }
  assert.match(css, /prefers-reduced-motion:\s*reduce/, 'theme.css must honor prefers-reduced-motion');
});

// ---- 3. Frontend UI/UX & Accessibility Static Regression Guards ----

test('no native confirm(), prompt() or alert() calls remain in frontend apps', () => {
  const files = walk(join(ROOT, 'frontend'));
  const hits = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    if (/(?:^|[^\w.])(?:confirm|prompt|alert)\s*\(/.test(src)) hits.push(file);
  }
  assert.deepEqual(hits, [], `Unexpected native browser dialogs in: ${hits.join(', ')}`);
});

test('every <dialog> element in frontend declares aria-labelledby', () => {
  const files = walk(join(ROOT, 'frontend'));
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/<dialog\b[\s\S]*?>/g)) {
      assert.match(m[0], /aria-labelledby=/, `<dialog> missing aria-labelledby in ${file}`);
    }
  }
});

test('client, admin and SSR public pages include skip links and #main-content landmarks', () => {
  const layouts = readFileSync(join(ROOT, 'frontend', 'client', 'src', 'layouts.tsx'), 'utf8');
  const admin = readFileSync(join(ROOT, 'frontend', 'admin', 'src', 'App.tsx'), 'utf8');
  const pub = readFileSync(join(ROOT, 'server', 'src', 'public-pages.js'), 'utf8');
  for (const [name, src] of [['client layouts', layouts], ['admin App', admin]]) {
    assert.match(src, /<SkipLink/, `${name} missing <SkipLink />`);
    assert.match(src, /id="main-content"/, `${name} missing #main-content landmark`);
  }
  assert.match(pub, /class="skip-link" href="#main-content"/, 'public-pages.js missing skip link');
  assert.match(pub, /<h1 class="sec">Blog NewJobDay<\/h1>/, 'blog index should use h1 heading');
});

test('built client and admin dist bundles exist with Vietnamese html lang', () => {
  for (const app of ['client', 'admin']) {
    const htmlPath = join(ROOT, 'frontend', app, 'dist', 'index.html');
    assert.ok(existsSync(htmlPath), `Missing built bundle: ${htmlPath} (run npm run build first)`);
    const html = readFileSync(htmlPath, 'utf8');
    assert.match(html, /<html[^>]+lang="vi"/, `${app} index.html must declare lang="vi"`);
  }
});

test('feed-cache compacts to 30 jobs, isolates users, expires after 24h and clears on logout', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    get length() { return store.size; },
    key: (i) => [...store.keys()][i] ?? null,
  };
  try {
    const bigJobs = Array.from({ length: 50 }, (_, i) => ({ id: `j${i}`, description: 'x'.repeat(2000) }));
    const t0 = 1_700_000_000_000;
    writeFeedCache('user-a', { jobs: bigJobs, total: 50 }, t0);
    const cached = readFeedCache('user-a', t0 + 1000);
    assert.equal(cached.jobs.length, 30);
    assert.equal(cached.jobs[0].description.length, 600);
    assert.equal(readFeedCache('user-b', t0 + 1000), null);
    assert.equal(readFeedCache('user-a', t0 + 25 * 3600 * 1000), null);

    writeFeedCache('user-a', { jobs: bigJobs, total: 50 }, t0);
    clearFeedCache();
    assert.equal(readFeedCache('user-a', t0 + 1000), null);
  } finally {
    delete globalThis.localStorage;
  }
});

test('joinUrl / apiUrl / siteUrl / clientAppUrl support both monolith and decoupled PA2 origins', () => {
  assert.equal(joinUrl('', '/api/feed'), '/api/feed');
  assert.equal(joinUrl('https://api.newjobday.com/', '/api/feed'), 'https://api.newjobday.com/api/feed');
  assert.equal(joinUrl('https://api.newjobday.com', 'healthz'), 'https://api.newjobday.com/healthz');
  assert.equal(apiUrl('/api/auth/google/start'), '/api/auth/google/start');
  assert.equal(siteUrl('/blog/hello'), '/blog/hello');
  assert.equal(clientAppUrl('/login'), '/app/login');
  assert.equal(clientAppUrl('/'), '/app/');
});

test('no raw hardcoded /api/ fetch or href calls remain in client or admin apps', () => {
  const appFiles = [
    ...walk(join(ROOT, 'frontend', 'client', 'src')),
    ...walk(join(ROOT, 'frontend', 'admin', 'src')),
  ];
  const hits = [];
  for (const file of appFiles) {
    const src = readFileSync(file, 'utf8').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    if (/(?:fetch\s*\(\s*['"`]\/api\/|href\s*=\s*(?:\{\s*['"`]|['"])\/api\/)/.test(src)) hits.push(file);
  }
  assert.deepEqual(hits, [], `Raw /api/ fetch or href should use api() or apiUrl(): ${hits.join(', ')}`);
});
