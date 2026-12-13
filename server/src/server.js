import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { ROOT, loadConfig, loadEnv } from './util.js';
import { initDb, listJobs, setStatus, counts, getMeta, getJob, saveApplyKit, pruneMaintenance } from './db.js';
import { runOnce, aiScoreOne, scanRunning, appUrl, telegramQueue } from './run.js';
import { getTelegramSettings, saveTelegramSettings, inQuietHours, localTime } from './settings.js';
import { telegramConfigured, sendTelegram, formatJob, explainTelegramError, webhookSecret, setupWebhook, handleUpdate } from './telegram.js';
import { aiConfigured, applyKit } from './ai.js';
import { handleAccountRoutes } from './routes-account.js';
import { handleFeedRoutes, warmFeed, warmDescriptions } from './routes-feed.js';
import { highlightsFor } from './highlights.js';
import { serveApp } from './static.js';
import { linkChat } from './telegram-users.js';
import { handlePublicPages } from './public-pages.js';
import { handleRecruitRoutes } from './recruit.js';
import { storageConfigured } from './storage.js';
import { pruneExpiredCvs, totalCvBytes, globalCvMaxBytes } from './profiles.js';
import { clientIp, readRaw, decodeParam, checkSameOrigin, applyCors, allowedOrigins, cookieDomain, limiter } from './http.js';

loadEnv();
const config = loadConfig();
const STATUSES = new Set(['new', 'saved', 'applied', 'hidden']);

// On Render, PORT is set and the server must listen on every interface.
// Locally it stays on localhost.
const PORT = Number(process.env.PORT || config.port);
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const PUBLIC = HOST !== '127.0.0.1' && HOST !== 'localhost';
const PASSWORD = process.env.APP_PASSWORD || '';
const CRON_SECRET = process.env.CRON_SECRET || '';

if (PUBLIC && PASSWORD.length < 8) {
  console.error('APP_PASSWORD (at least 8 characters) is required when the server is reachable from the internet.');
  process.exit(1);
}

// ---- Login: one password, a signed cookie valid for 30 days ----
const COOKIE = 'njd_session';
const SESSION_DAYS = 30;
const signKey = createHash('sha256').update(`newjobday-session:${process.env.SESSION_SECRET || PASSWORD}`).digest();
const sign = (s) => createHmac('sha256', signKey).update(s).digest('base64url');
const sameText = (a, b) => {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
};

function newSession() {
  const expires = String(Date.now() + SESSION_DAYS * 864e5);
  return `${expires}.${sign(expires)}`;
}

function loggedIn(req) {
  if (!PASSWORD) return true; // local use without a password
  const m = (req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [expires, mac] = m[1].split('.');
  return Boolean(expires && mac) && sameText(mac, sign(expires)) && Number(expires) > Date.now();
}

function sessionCookie(req, value, maxAgeSeconds) {
  const https = req.headers['x-forwarded-proto'] === 'https';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${https ? '; Secure' : ''}`;
}

// Slows down password guessing & single-IP floods (bounded maps prevent RAM exhaustion).
const loginLimiter = limiter(10, 15 * 60000);
const globalApiLimiter = limiter(240, 60000);

const loginPage = (error = '') => `<!doctype html><html lang="vi"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>NewJobDay</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f5f7;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;padding:28px;border-radius:12px;box-shadow:0 2px 12px #0001;width:min(320px,90vw)}
h1{margin:0 0 16px;font-size:20px}input,button{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:8px}
input{border:1px solid #ccd}button{margin-top:12px;border:0;background:#2563eb;color:#fff;cursor:pointer}
p{color:#c00;margin:10px 0 0}@media(prefers-color-scheme:dark){body{background:#111}form{background:#1d1f24;color:#eee}input{background:#111;color:#eee;border-color:#444}}</style>
</head><body><form method="post" action="/login"><h1>NewJobDay</h1>
<input type="password" name="password" placeholder="Mật khẩu" autofocus required>
<button>Đăng nhập</button>${error ? `<p>${error}</p>` : ''}</form></body></html>`;

// Apply kits: the same, so two clicks never pay for two kits.
const kitInflight = new Map(); // id -> Promise<kit>

function send(res, code, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readBody(req) {
  const raw = await readRaw(req);
  return raw ? JSON.parse(raw) : {};
}

function cronAllowed(req) {
  if (!CRON_SECRET) return false;
  const auth = req.headers.authorization ?? '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return given !== '' && sameText(given, CRON_SECRET);
}

// Sent with every response. The app and admin (built by Vite, no inline
// scripts) get strict Content-Security-Policies; admin never allows ad hosts.
const AD_HOSTS = 'https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.doubleclick.net https://*.google.com https://*.gstatic.com https://*.adtrafficquality.google';
const APP_CSP = [
  "default-src 'self'",
  `script-src 'self' ${AD_HOSTS}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  `connect-src 'self' ${AD_HOSTS}`,
  `frame-src ${AD_HOSTS}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');
const ADMIN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "connect-src 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

function setSecurityHeaders(req, res, url) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (/^\/admin(\/|$)/.test(url.pathname)) res.setHeader('Content-Security-Policy', ADMIN_CSP);
  else if (/^\/app(\/|$)/.test(url.pathname)) res.setHeader('Content-Security-Policy', APP_CSP);
}

const server = createServer(async (req, res) => {
  try {
    res._acceptsGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] ?? '');
    const url = new URL(req.url, 'http://localhost');
    setSecurityHeaders(req, res, url);
    if (applyCors(req, res)) return;

    // Open to everyone: health check, login, and the cron trigger (it has its own secret).
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, scanning: scanRunning() });

    if (url.pathname === '/api/cron/scan' && req.method === 'POST') {
      if (!cronAllowed(req)) return send(res, 401, { error: 'bad cron secret' });
      // Answer at once (cron services wait ~30s at most); the scan goes on in the background.
      const already = scanRunning();
      runOnce().catch((err) => console.error('cron scan failed:', err));
      return send(res, 202, { started: !already, alreadyRunning: already });
    }

    // Weekly maintenance: delete CVs older than 1 year (R2 + DB), prune stale DB rows, alert admin if needed.
    if (url.pathname === '/api/cron/cleanup' && req.method === 'POST') {
      if (!cronAllowed(req)) return send(res, 401, { error: 'bad cron secret' });
      const cv = await pruneExpiredCvs();
      const db = await pruneMaintenance();
      const usedBytes = await totalCvBytes();
      const maxBytes = globalCvMaxBytes();
      const pct = maxBytes > 0 ? Math.round((usedBytes / maxBytes) * 100) : 0;
      if (telegramConfigured() && (cv.deleted > 0 || pct >= 75)) {
        const mb = (usedBytes / 1048576).toFixed(1);
        const freedMb = (cv.freedBytes / 1048576).toFixed(1);
        await sendTelegram([
          `🧹 <b>Dọn dẹp định kỳ NewJobDay</b>`,
          `• CV quá 1 năm đã xóa: <b>${cv.deleted}</b> (giải phóng ${freedMb} MB)`,
          `• Dung lượng CV hiện tại: <b>${mb} MB</b> (${pct}% ngưỡng an toàn)`,
          `• DB đã dọn: ${db.staleJobs} job cũ, ${db.sessions} phiên, ${db.dailyUsage} quota`,
        ].join('\n')).catch((err) => console.error(`[cleanup] telegram alert failed: ${err.message}`));
      }
      return send(res, 200, { ok: true, cv, db, cvUsedBytes: usedBytes, cvCapPct: pct });
    }

    if (!process.env.TEST_PUBLIC_URL && !globalApiLimiter.hit(clientIp(req))) {
      return send(res, 429, { error: 'Quá nhiều yêu cầu từ địa chỉ IP này. Vui lòng thử lại sau 1 phút.' });
    }

    // Telegram calls this when someone writes to the bot. The secret header proves it is Telegram.
    if (req.method === 'POST' && url.pathname === '/api/telegram/webhook') {
      if (!process.env.TELEGRAM_BOT_TOKEN || !sameText(req.headers['x-telegram-bot-api-secret-token'] ?? '', webhookSecret())) {
        return send(res, 401, { error: 'bad webhook secret' });
      }
      try {
        await handleUpdate(JSON.parse(await readRaw(req)), appUrl(config), linkChat);
      } catch (err) {
        console.error(`[telegram] reply failed: ${err.message}`);
      }
      // Always 200: otherwise Telegram keeps resending the same message.
      return send(res, 200, { ok: true });
    }

    // Block cross-site state-changing requests uniformly across all routes.
    checkSameOrigin(req);

    // Accounts (new apps) and the built apps themselves: they have their own login.
    if (await handleAccountRoutes(req, res, url, { appUrl: appUrl(config), isLocal: !PUBLIC, onAuth: (u) => warmFeed(u, config) })) return;
    if (await handleFeedRoutes(req, res, url, { config })) return;
    if (await handleRecruitRoutes(req, res, url, { appUrl: appUrl(config), isLocal: !PUBLIC })) return;
    if (await serveApp(req, res, url)) return;
    // Landing page, blog, sitemap: public, rendered here for search engines.
    if (await handlePublicPages(req, res, url, appUrl(config))) return;

    if (url.pathname === '/login') {
      if (req.method === 'GET') return send(res, 200, loginPage(), 'text/html; charset=utf-8');
      if (req.method === 'POST') {
        const ip = clientIp(req);
        if (!loginLimiter.hit(ip)) {
          return send(res, 429, loginPage('Sai quá nhiều lần. Thử lại sau 15 phút.'), 'text/html; charset=utf-8');
        }
        const password = new URLSearchParams(await readRaw(req)).get('password') ?? '';
        if (PASSWORD && sameText(password, PASSWORD)) {
          loginLimiter.reset(ip);
          return send(res, 303, '', 'text/plain', { Location: '/classic', 'Set-Cookie': sessionCookie(req, newSession(), SESSION_DAYS * 86400) });
        }
        return send(res, 401, loginPage('Sai mật khẩu.'), 'text/html; charset=utf-8');
      }
    }
    if (req.method === 'POST' && url.pathname === '/logout') {
      return send(res, 303, '', 'text/plain', { Location: '/login', 'Set-Cookie': sessionCookie(req, '', 0) });
    }

    if (!loggedIn(req)) {
      if (req.method === 'GET' && url.pathname === '/classic') return send(res, 303, '', 'text/plain', { Location: '/login' });
      return send(res, 401, { error: 'login required' });
    }

    if (req.method === 'GET' && url.pathname === '/classic') {
      return send(res, 200, readFileSync(join(ROOT, 'public', 'index.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/jobs') {
      const p = url.searchParams;
      const rawMin = Number(p.get('minScore') ?? 0);
      const jobs = await listJobs({
        status: STATUSES.has(p.get('status')) || p.get('status') === 'all' ? p.get('status') : 'new',
        minScore: Number.isFinite(rawMin) ? rawMin : 0,
        source: p.get('source') ?? '',
        q: (p.get('q') ?? '').slice(0, 100),
        regionOnly: p.get('regionOnly') === '1',
        sort: p.get('sort') ?? 'ai',
      });
      return send(res, 200, {
        jobs: jobs.map(({ apply_kit, ...j }) => ({ ...j, has_kit: Boolean(apply_kit) })),
        counts: await counts(), lastRun: await getMeta('lastRun'), sources: (await getMeta('sourceStatus')) ?? {},
        telegram: telegramConfigured(), telegramSettings: await getTelegramSettings(), ai: aiConfigured(), aiStatus: await getMeta('aiStatus'),
        intervalMinutes: config.intervalMinutes, scanning: scanRunning(), loginEnabled: Boolean(PASSWORD),
      });
    }
    const m = url.pathname.match(/^\/api\/jobs\/(.+)\/(status|ai-score|apply-kit)$/);
    if (req.method === 'POST' && m) {
      const id = decodeParam(m[1]);
      if (m[2] === 'status') {
        const { status } = await readBody(req);
        if (!STATUSES.has(status)) return send(res, 400, { error: 'bad status' });
        return send(res, (await setStatus(id, status)) ? 200 : 404, { ok: true });
      }
      if (!aiConfigured()) return send(res, 400, { error: 'Chưa có GEMINI_API_KEY trong .env' });
      if (m[2] === 'ai-score') {
        const job = await aiScoreOne(id);
        return job ? send(res, 200, { job }) : send(res, 404, { error: 'not found' });
      }
      const job = await getJob(id);
      if (!job) return send(res, 404, { error: 'not found' });
      const { regenerate } = await readBody(req);
      if (job.apply_kit && !regenerate) return send(res, 200, { kit: job.apply_kit });
      if (!kitInflight.has(id)) {
        kitInflight.set(id, applyKit(job)
          .then(async (kit) => { await saveApplyKit(id, kit); return kit; })
          .finally(() => kitInflight.delete(id)));
      }
      return send(res, 200, { kit: await kitInflight.get(id) });
    }
    if (req.method === 'POST' && url.pathname === '/api/highlights') {
      if (!aiConfigured()) return send(res, 400, { error: 'Chưa có GEMINI_API_KEY trong .env' });
      const { ids } = await readBody(req);
      if (!Array.isArray(ids)) return send(res, 400, { error: 'ids must be a list' });
      // At most 10 per request: only what is on screen.
      return send(res, 200, await highlightsFor([...new Set(ids.map(String))].slice(0, 10)));
    }
    if (url.pathname === '/api/settings/telegram' && (req.method === 'GET' || req.method === 'POST')) {
      let settings;
      if (req.method === 'POST') {
        try {
          settings = await saveTelegramSettings(await readBody(req));
        } catch (err) {
          return send(res, 400, { error: err.message });
        }
      } else {
        settings = await getTelegramSettings();
      }
      const quietNow = inQuietHours(settings);
      return send(res, 200, {
        settings, quietNow, localNow: localTime(new Date(), settings.timezone),
        // How many jobs the morning list would hold right now.
        held: quietNow && telegramConfigured() ? (await telegramQueue(config)).sendable.length : 0,
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/telegram/test') {
      if (!telegramConfigured()) {
        const missing = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'].filter((k) => !process.env[k]).join(' và ');
        return send(res, 400, { error: `Telegram chưa cấu hình: thiếu ${missing}.` });
      }
      const [best] = await listJobs({ status: 'new', regionOnly: true, sort: 'ai', limit: 1 });
      try {
        await sendTelegram(['✅ <b>NewJobDay đã kết nối</b>',
          'Đây là tin thử. Sau mỗi lượt quét, job mới phù hợp sẽ được gửi vào chat này.',
          best ? 'Job tốt nhất hiện có:' : 'Hiện chưa có job nào để gửi kèm.'].join('\n\n'));
        if (best) await sendTelegram(formatJob(best, appUrl(config)));
        return send(res, 200, { ok: true, job: best?.title ?? null });
      } catch (err) {
        console.error(`[telegram] test failed: ${err.message}`);
        return send(res, 502, { error: explainTelegramError(err) });
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      // Waits for the scan already running, if there is one, instead of starting a second.
      return send(res, 200, await runOnce({ force: true }));
    }
    send(res, 404, { error: 'not found' });
  } catch (err) {
    if (!err.status) console.error(err);
    send(res, err.status ?? 500, { error: err.message });
  }
});

server.headersTimeout = 15000;
server.requestTimeout = 60000;
server.keepAliveTimeout = 65000;

await initDb();
server.listen(PORT, HOST, () => {
  console.log(`NewJobDay: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}${PUBLIC ? ' (public, login required)' : ''}`);
  console.log(`Login: ${PASSWORD ? 'on' : 'off (set APP_PASSWORD to turn it on)'}`);
  console.log(`Cron endpoint: ${CRON_SECRET ? 'on (/api/cron/scan)' : 'off (set CRON_SECRET to turn it on)'}`);
  console.log(`Telegram: ${telegramConfigured() ? 'on' : 'off (fill in .env to turn it on)'}`);
  setupWebhook(appUrl(config)).then((state) => console.log(`Telegram /start replies: ${state}`));
  console.log(`Gemini AI: ${aiConfigured() ? 'on' : 'off (add GEMINI_API_KEY to .env to turn it on)'}`);
  // Names only, never values: says which setting is missing when a feature is off.
  const missing = (keys) => keys.filter((k) => !process.env[k]?.trim());
  const status = (keys) => (missing(keys).length ? `off (empty or missing: ${missing(keys).join(', ')})` : 'on');
  console.log(`Google sign-in: ${status(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'])}`);
  console.log(`Account emails: ${status(['RESEND_API_KEY', 'EMAIL_FROM'])}`);
  console.log(`CV storage: ${storageConfigured() ? 'Cloudflare R2 / S3' : 'Postgres (set R2_* to offload PDFs)'}`);
  console.log(`Admins: ${process.env.ADMIN_EMAILS?.trim() ? 'set' : 'none (set ADMIN_EMAILS)'}`);
  console.log(`CORS origins: ${allowedOrigins().size ? [...allowedOrigins()].join(', ') : 'same-origin only'}`);
  if (cookieDomain()) console.log(`Cookie domain: ${cookieDomain()}`);
  // Pre-load recent job descriptions into RAM right after listening so the first user's feed is fast.
  warmDescriptions().catch((err) => console.error(`[feed] warm descriptions failed: ${err.message}`));
});

// Scans while the server is awake unless offloaded to an external scheduler (e.g. GitHub Actions).
// Delay the first scan slightly on boot so waking Render gives full CPU & DB priority to the visitor.
const disableInProcessScan = /^(1|true|yes|off)$/i.test(String(process.env.DISABLE_IN_PROCESS_SCAN ?? '').trim());
if (!disableInProcessScan) {
  const tick = () => runOnce().catch((err) => console.error('run failed:', err));
  const bootDelayMs = process.env.TEST_PUBLIC_URL ? 0 : 15000;
  if (bootDelayMs) setTimeout(tick, bootDelayMs);
  else tick();
  setInterval(tick, config.intervalMinutes * 60000);
} else {
  console.log('In-process scan: off (DISABLE_IN_PROCESS_SCAN)');
}
