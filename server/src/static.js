// Serves the built frontends: frontend/client/dist at /app/, frontend/admin/dist at /admin/.
// Unknown paths without a file extension get index.html, so each app's own
// routing works on reload. Built assets have hashed names and are cached for a year.
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { ROOT } from './util.js';
import { send } from './http.js';

const APPS = {
  '/app': join(ROOT, '..', 'frontend', 'client', 'dist'),
  '/admin': join(ROOT, '..', 'frontend', 'admin', 'dist'),
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webp': 'image/webp',
};
const COMPRESS_EXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt']);
// Hashed Vite assets never change between restarts: cache raw + gzipped buffers in RAM.
const assetCache = new Map(); // file -> { raw: Buffer, gz: Buffer | null }

async function fileIfExists(path) {
  try {
    return (await stat(path)).isFile() ? path : null;
  } catch {
    return null;
  }
}

/** Returns true when the request was for /app or /admin (served, redirected or 404). */
export async function serveApp(req, res, url) {
  const prefix = Object.keys(APPS).find((p) => url.pathname === p || url.pathname.startsWith(`${p}/`));
  if (!prefix || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  if (url.pathname === prefix) {
    res.writeHead(301, { Location: `${prefix}/` });
    res.end();
    return true;
  }
  const dist = APPS[prefix];
  let rel;
  try {
    rel = decodeURIComponent(url.pathname.slice(prefix.length + 1));
  } catch {
    return send(res, 400, { error: 'bad path' }), true;
  }
  const target = normalize(join(dist, rel));
  if (target !== dist && !target.startsWith(dist + sep)) return send(res, 400, { error: 'bad path' }), true;

  let file = rel ? await fileIfExists(target) : null;
  if (!file && !extname(rel)) file = await fileIfExists(join(dist, 'index.html'));
  if (!file) {
    if (!(await fileIfExists(join(dist, 'index.html')))) {
      send(res, 503, `<p style="font-family:sans-serif">Giao diện ${prefix} chưa được build. Chạy <code>npm run build</code> (trên Render: Build Command <code>npm ci &amp;&amp; npm run build</code>).</p>`, 'text/html; charset=utf-8');
    } else {
      send(res, 404, { error: 'not found' });
    }
    return true;
  }
  const isAsset = file.includes(`${sep}assets${sep}`);
  const ext = extname(file);
  const acceptsGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] ?? '');
  let entry = isAsset ? assetCache.get(file) : null;
  if (!entry) {
    const raw = await readFile(file);
    const gz = COMPRESS_EXT.has(ext) && raw.length >= 512 ? gzipSync(raw) : null;
    entry = { raw, gz };
    if (isAsset && assetCache.size < 100) assetCache.set(file, entry);
  }
  const useGzip = Boolean(acceptsGzip && entry.gz);
  const body = useGzip ? entry.gz : entry.raw;
  res.writeHead(200, {
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(useGzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
