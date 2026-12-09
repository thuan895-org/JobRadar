// Unit tests for decoupled BE-FE helpers: CORS whitelist, preflight, CSRF checkSameOrigin, COOKIE_DOMAIN.
const R = new URL('../src/', import.meta.url).href;
const http = await import(R + 'http.js');

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

function mockRes() {
  const headers = new Map();
  let status = null;
  let body = '';
  return {
    _acceptsGzip: false,
    setHeader(k, v) { headers.set(k.toLowerCase(), v); },
    getHeader(k) { return headers.get(k.toLowerCase()); },
    writeHead(code, extra = {}) {
      status = code;
      for (const [k, v] of Object.entries(extra)) headers.set(k.toLowerCase(), v);
    },
    end(chunk = '') { body = Buffer.isBuffer(chunk) ? chunk : String(chunk); },
    get status() { return status; },
    get body() { return body; },
    header(k) { return headers.get(k.toLowerCase()); },
  };
}

// ---- 1. Default mode (no ALLOWED_ORIGINS, no COOKIE_DOMAIN) ----
delete process.env.ALLOWED_ORIGINS;
delete process.env.COOKIE_DOMAIN;

check('allowedOrigins() is empty when ALLOWED_ORIGINS is unset', typeof http.allowedOrigins === 'function' && http.allowedOrigins().size === 0);

const rDefault = mockRes();
const handledDefault = typeof http.applyCors === 'function'
  ? http.applyCors({ method: 'GET', headers: { origin: 'https://evil.example' } }, rDefault)
  : null;
check('applyCors ignores unwhitelisted origin on GET', handledDefault === false && !rDefault.header('access-control-allow-origin'));

// checkSameOrigin blocks cross-origin POST when ALLOWED_ORIGINS is unset
let blocked = false;
try {
  http.checkSameOrigin({ method: 'POST', headers: { host: 'api.newjobday.com', origin: 'https://app.newjobday.com', 'sec-fetch-site': 'same-site' } });
} catch (err) {
  blocked = err.status === 403;
}
check('checkSameOrigin blocks subdomain POST when ALLOWED_ORIGINS is empty', blocked);

// cookie() omits Domain by default
const cDefault = http.cookie({ headers: { 'x-forwarded-proto': 'https' } }, 'njd_user', 'tok1', 3600);
check('cookie() omits Domain when COOKIE_DOMAIN is unset', !/Domain=/i.test(cDefault) && /HttpOnly/.test(cDefault) && /SameSite=Lax/.test(cDefault) && /Secure/.test(cDefault), cDefault);

// ---- 2. Decoupled mode (ALLOWED_ORIGINS + COOKIE_DOMAIN set) ----
process.env.ALLOWED_ORIGINS = 'https://app.newjobday.com, https://admin.newjobday.com, *, not-a-url';
process.env.COOKIE_DOMAIN = '.newjobday.com';

const origins = http.allowedOrigins();
check('allowedOrigins() parses valid origins and ignores wildcard/invalid entries',
  origins.size === 2 && origins.has('https://app.newjobday.com') && origins.has('https://admin.newjobday.com') && !origins.has('*'));

// GET from whitelisted origin gets exact ACAO + credentials + Vary: Origin
const rAllowed = mockRes();
const handledGet = http.applyCors({ method: 'GET', headers: { origin: 'https://app.newjobday.com' } }, rAllowed);
check('applyCors sets exact ACAO, ACAC and Vary: Origin for whitelisted GET',
  handledGet === false
  && rAllowed.header('access-control-allow-origin') === 'https://app.newjobday.com'
  && rAllowed.header('access-control-allow-credentials') === 'true'
  && String(rAllowed.header('vary') ?? '').includes('Origin'));

// send() with gzip preserves Vary: Origin alongside Accept-Encoding
rAllowed._acceptsGzip = true;
http.send(rAllowed, 200, { payload: 'x'.repeat(1500) });
check('send() with gzip preserves both Accept-Encoding and Origin in Vary',
  /Accept-Encoding/i.test(String(rAllowed.header('vary') ?? '')) && /Origin/i.test(String(rAllowed.header('vary') ?? '')),
  String(rAllowed.header('vary') ?? ''));

// OPTIONS preflight for whitelisted origin returns 204 with CV upload headers allowed
const rPre = mockRes();
const handledPre = http.applyCors({ method: 'OPTIONS', headers: { origin: 'https://app.newjobday.com' } }, rPre);
check('applyCors handles OPTIONS preflight with 204 and allows X-File-Name & X-AI-Consent',
  handledPre === true
  && rPre.status === 204
  && rPre.header('access-control-allow-origin') === 'https://app.newjobday.com'
  && /X-File-Name/i.test(String(rPre.header('access-control-allow-headers') ?? ''))
  && /X-AI-Consent/i.test(String(rPre.header('access-control-allow-headers') ?? '')));

// OPTIONS preflight for unwhitelisted origin returns 204 WITHOUT ACAO
const rPreBad = mockRes();
const handledPreBad = http.applyCors({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }, rPreBad);
check('applyCors denies ACAO on OPTIONS preflight from unwhitelisted origin',
  handledPreBad === true && rPreBad.status === 204 && !rPreBad.header('access-control-allow-origin'));

// checkSameOrigin allows whitelisted origin POST (same-site) and blocks unwhitelisted origin POST
let allowedOk = true;
try {
  http.checkSameOrigin({ method: 'POST', headers: { host: 'api.newjobday.com', origin: 'https://app.newjobday.com', 'sec-fetch-site': 'same-site' } });
} catch {
  allowedOk = false;
}
check('checkSameOrigin permits POST from explicitly whitelisted origin', allowedOk);

let evilBlocked = false;
try {
  http.checkSameOrigin({ method: 'POST', headers: { host: 'api.newjobday.com', origin: 'https://evil.newjobday.com', 'sec-fetch-site': 'same-site' } });
} catch (err) {
  evilBlocked = err.status === 403;
}
check('checkSameOrigin still blocks POST from unwhitelisted sibling subdomain', evilBlocked);

let crossNoOriginBlocked = false;
try {
  http.checkSameOrigin({ method: 'POST', headers: { host: 'api.newjobday.com', 'sec-fetch-site': 'cross-site' } });
} catch (err) {
  crossNoOriginBlocked = err.status === 403;
}
check('checkSameOrigin blocks cross-site POST without Origin header', crossNoOriginBlocked);

// cookie() includes Domain=.newjobday.com when COOKIE_DOMAIN is valid
const cDomain = http.cookie({ headers: { 'x-forwarded-proto': 'https' } }, 'njd_user', 'tok2', 3600);
check('cookie() adds Domain=.newjobday.com when COOKIE_DOMAIN is set', /; Domain=\.newjobday\.com;/i.test(cDomain), cDomain);

// cookie() rejects malformed/unsafe COOKIE_DOMAIN values (CRLF or localhost)
process.env.COOKIE_DOMAIN = 'bad.domain\r\nX-Injected: 1';
const cUnsafe = http.cookie({ headers: { 'x-forwarded-proto': 'https' } }, 'njd_user', 'tok3', 3600);
check('cookie() ignores malformed COOKIE_DOMAIN containing CRLF', !/Domain=/i.test(cUnsafe) && !/\r|\n/.test(cUnsafe));

process.env.COOKIE_DOMAIN = 'localhost';
const cLocal = http.cookie({ headers: {} }, 'njd_user', 'tok4', 3600);
check('cookie() ignores single-label COOKIE_DOMAIN like localhost', !/Domain=/i.test(cLocal));

// Cleanup env
delete process.env.ALLOWED_ORIGINS;
delete process.env.COOKIE_DOMAIN;

// ---- 3. URL role helpers (monolith defaults vs decoupled PA2 env vars) ----
const util = await import(R + 'util.js');
delete process.env.CLIENT_URL;
delete process.env.SITE_URL;
delete process.env.ADMIN_URL;

check('clientBaseOf defaults to <apiUrl>/app when CLIENT_URL is unset',
  typeof util.clientBaseOf === 'function' && util.clientBaseOf('https://newjobday.onrender.com/') === 'https://newjobday.onrender.com/app');
check('clientHref defaults to relative /app/... when CLIENT_URL is unset',
  typeof util.clientHref === 'function' && util.clientHref('/signup') === '/app/signup' && util.clientHref('/') === '/app/');
check('siteUrlOf defaults to apiUrl when SITE_URL is unset',
  typeof util.siteUrlOf === 'function' && util.siteUrlOf('https://newjobday.onrender.com/') === 'https://newjobday.onrender.com');
check('adminUrl defaults to empty string when ADMIN_URL is unset',
  typeof util.adminUrl === 'function' && util.adminUrl() === '');

process.env.CLIENT_URL = 'https://app.newjobday.com/';
process.env.SITE_URL = 'https://newjobday.com/';
process.env.ADMIN_URL = 'https://admin.newjobday.com/';

check('clientBaseOf returns CLIENT_URL without trailing slash when set',
  util.clientBaseOf('https://api.newjobday.com') === 'https://app.newjobday.com');
check('clientHref returns absolute CLIENT_URL link when set',
  util.clientHref('/signup') === 'https://app.newjobday.com/signup' && util.clientHref('/') === 'https://app.newjobday.com/');
check('siteUrlOf returns SITE_URL when set',
  util.siteUrlOf('https://api.newjobday.com') === 'https://newjobday.com');
check('adminUrl returns ADMIN_URL without trailing slash when set',
  util.adminUrl() === 'https://admin.newjobday.com');

delete process.env.CLIENT_URL;
delete process.env.SITE_URL;
delete process.env.ADMIN_URL;

const passed = checks.filter(Boolean).length;
console.log(`\n${passed}/${checks.length} checks passed`);
process.exit(passed === checks.length ? 0 : 1);
