// Routes for accounts: sign up, log in (password or Google), email links,
// consent, and the user's own data (export, delete). Messages are Vietnamese
// because the apps show them as they are.
import { randomBytes, createHash } from 'node:crypto';
import {
  TERMS_VERSION, SESSION_DAYS, MIN_PASSWORD, normalizeEmail, validEmail, hashPassword, checkPassword,
  publicUser, findUserByEmail, findUserById, findUserByGoogle, createUser, updateUser, acceptTerms,
  exportUserData, deleteUser, listUsers, createSession, hasPro, userForSession, endSession, endAllSessions, createToken, useToken,
} from './accounts.js';
import { emailConfigured, sendVerifyEmail, sendResetEmail } from './email.js';
import { send, redirect, readJson, getCookie, cookie, clientIp, limiter, decodeParam } from './http.js';
import { addProDays, checkoutInfo, billingMode, listPayments, PRO_DAYS } from './billing.js';
import { telegramLink, unlinkChat, userTelegramSettings, saveUserTelegramSettings } from './telegram-users.js';
import { saveTelegramSettings as checkSettings } from './settings.js';
import { PRO_PRICE_VND } from './accounts.js';
import { listReports, resolveReport, sourceStats, aiUsageStats } from './reports.js';
import { createPost, updatePost, removePost, listPosts, getPost } from './blog.js';
import { renderMarkdown } from './markdown.js';
import { listPostsForAdmin, approvePost, rejectPost, closePost } from './recruit.js';
import { clientBaseOf, clientHref, siteUrlOf, adminUrl } from './util.js';

const SESSION_COOKIE = 'njd_user';
const OAUTH_COOKIE = 'njd_oauth';
const perIp = limiter(30, 15 * 60000); // sign up, log in, forgot password
const perEmailLogin = limiter(10, 15 * 60000); // wrong passwords per ip+email (prevents remote admin lockout)
const perEmailSend = limiter(3, 60 * 60000); // max 3 verification/reset emails per hour per address
const perUserExport = limiter(3, 60 * 60000); // max 3 full PDPD exports per hour per user
const perUserMockPay = limiter(5, 60 * 60000);

const googleEnabled = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let recentPostsCache = { at: 0, items: [] };
async function recentBlogPosts() {
  if (Date.now() - recentPostsCache.at < 5 * 60000) return recentPostsCache.items;
  const posts = await listPosts({ limit: 2 }).catch(() => []);
  recentPostsCache = { at: Date.now(), items: posts.map((p) => ({ slug: p.slug, title: p.title })) };
  return recentPostsCache.items;
}
const clearRecentPostsCache = () => { recentPostsCache = { at: 0, items: [] }; };

/** The logged-in user (database row) or null. */
export async function currentUser(req) {
  return userForSession(getCookie(req, SESSION_COOKIE));
}

export async function requireUser(req, { consent = true } = {}) {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, 'Bạn cần đăng nhập.');
  if (consent && publicUser(user).needsConsent) throw new HttpError(403, 'consent_required');
  return user;
}

async function startSession(req, user) {
  const token = await createSession(user.id);
  return cookie(req, SESSION_COOKIE, token, SESSION_DAYS * 86400);
}

function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new HttpError(400, `Mật khẩu cần ít nhất ${MIN_PASSWORD} ký tự.`);
  if (password.length > 200) throw new HttpError(400, 'Mật khẩu quá dài.');
}

function rateLimit(req) {
  if (!perIp.hit(clientIp(req))) throw new HttpError(429, 'Thử quá nhiều lần. Vui lòng đợi 15 phút.');
}

async function sendVerification(user, ctx) {
  const token = await createToken(user.id, 'verify', 48 * 60);
  return sendVerifyEmail(user.email, `${clientBaseOf(ctx.appUrl)}/verify?token=${token}`, ctx.isLocal);
}

// ---- Google sign-in (OAuth 2.0 authorization code flow with PKCE) ----

const b64url = (buf) => buf.toString('base64url');

function googleStart(req, res, ctx) {
  if (!googleEnabled()) return redirect(res, clientHref('/login?error=google_off'));
  const state = b64url(randomBytes(16));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${ctx.appUrl}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${params}`, { 'Set-Cookie': cookie(req, OAUTH_COOKIE, `${state}.${verifier}`, 600) });
}

async function googleCallback(req, res, url, ctx) {
  const clear = cookie(req, OAUTH_COOKIE, '', 0);
  const fail = (why) => {
    console.error(`[google] sign-in failed: ${why}`);
    redirect(res, clientHref('/login?error=google'), { 'Set-Cookie': clear });
  };
  const [state, verifier] = (getCookie(req, OAUTH_COOKIE) ?? '').split('.');
  if (!state || !verifier || url.searchParams.get('state') !== state) return fail('state mismatch');
  if (!url.searchParams.get('code')) return fail(url.searchParams.get('error') ?? 'no code');

  let tokenRes;
  try {
    tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: url.searchParams.get('code'),
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${ctx.appUrl}/api/auth/google/callback`,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return fail(`token fetch failed: ${err?.message || err}`);
  }
  const tokens = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokens.id_token) return fail(`token endpoint HTTP ${tokenRes.status}: ${tokens.error ?? ''}`);
  // The ID token came straight from Google over TLS, in exchange for our secret,
  // so its claims can be read without checking the signature (Google's guidance).
  let claims;
  try {
    claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return fail('unreadable id_token');
  }
  if (claims.aud !== process.env.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) return fail('wrong audience or issuer');
  if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) * 1000 < Date.now() - 60000) return fail('expired id_token');
  if (!claims.sub || !claims.email || claims.email_verified !== true) return fail('email not verified by Google');

  let user = await findUserByGoogle(claims.sub);
  if (!user) {
    const existing = await findUserByEmail(claims.email);
    if (existing) {
      if (existing.email_verified) {
        user = await updateUser(existing.id, { google_sub: claims.sub });
      } else {
        // Prevent pre-account takeover: an unverified password account cannot keep access after the real Google owner claims the email.
        await endAllSessions(existing.id);
        user = await updateUser(existing.id, { google_sub: claims.sub, email_verified: true, password_hash: null });
      }
    } else {
      user = await createUser({ email: claims.email, name: claims.name ?? '', googleSub: claims.sub, emailVerified: true });
    }
  }
  ctx.onAuth?.(user);
  redirect(res, clientHref('/'), { 'Set-Cookie': [clear, await startSession(req, user)] });
}

// ---- Router ----

/** Handles /api/public/config, /api/auth/*, /api/me/* and /api/admin/*. Returns false for anything else. */
export async function handleAccountRoutes(req, res, url, ctx) {
  const path = url.pathname;
  if (!(path === '/api/public/config' || path.startsWith('/api/auth/') || path.startsWith('/api/me/') || path === '/api/me' || path.startsWith('/api/admin/') || path.startsWith('/api/billing/'))) return false;
  try {
    await route(req, res, url, path, ctx);
  } catch (err) {
    if (err.status) send(res, err.status, { error: err.message });
    else {
      console.error(err);
      send(res, 500, { error: 'Có lỗi ở server. Vui lòng thử lại.' });
    }
  }
  return true;
}

async function route(req, res, url, path, ctx) {
  const method = req.method;

  if (method === 'GET' && path === '/api/public/config') {
    return send(res, 200, {
      googleEnabled: googleEnabled(),
      emailEnabled: emailConfigured(),
      termsVersion: TERMS_VERSION,
      operatorName: process.env.LEGAL_OPERATOR || '',
      contactEmail: process.env.CONTACT_EMAIL || '',
      priceVnd: PRO_PRICE_VND,
      billingMode: billingMode(),
      telegramChannel: process.env.TELEGRAM_CHANNEL_URL || '',
      adsenseClient: /^ca-pub-\d{10,20}$/.test(process.env.ADSENSE_CLIENT ?? '') ? process.env.ADSENSE_CLIENT : '',
      adsenseFeedSlot: process.env.ADSENSE_SLOT_FEED || '',
      recentPosts: await recentBlogPosts(),
      adminUrl: adminUrl(),
      siteUrl: process.env.SITE_URL?.trim().replace(/\/+$/, '') || '',
    });
  }

  if (method === 'GET' && path === '/api/auth/google/start') return googleStart(req, res, ctx);
  if (method === 'GET' && path === '/api/auth/google/callback') return googleCallback(req, res, url, ctx);

  if (method === 'POST' && path === '/api/auth/signup') {
    rateLimit(req);
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) throw new HttpError(400, 'Email không hợp lệ.');
    checkNewPassword(body.password);
    if (body.acceptTerms !== true) throw new HttpError(400, 'Bạn cần đồng ý Điều khoản sử dụng và Chính sách quyền riêng tư.');
    const existing = await findUserByEmail(email);
    if (existing) {
      throw new HttpError(409, existing.password_hash ? 'Email này đã có tài khoản. Hãy đăng nhập.' : 'Email này đã đăng ký bằng Google. Hãy đăng nhập bằng Google.');
    }
    const user = await createUser({ email, name: body.name, passwordHash: await hashPassword(body.password), acceptTerms: true });
    await sendVerification(user, ctx);
    return send(res, 201, { user: publicUser(user) }, undefined, { 'Set-Cookie': await startSession(req, user) });
  }

  if (method === 'POST' && path === '/api/auth/login') {
    rateLimit(req);
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    const lockKey = `${clientIp(req)}:${email}`;
    if (!perEmailLogin.hit(lockKey)) throw new HttpError(429, 'Sai mật khẩu quá nhiều lần. Vui lòng đợi 15 phút hoặc đặt lại mật khẩu.');
    const user = await findUserByEmail(email);
    if (user && !user.password_hash) throw new HttpError(400, 'Tài khoản này đăng nhập bằng Google. Bấm "Tiếp tục với Google".');
    if (!user || !(await checkPassword(String(body.password ?? ''), user.password_hash))) throw new HttpError(401, 'Email hoặc mật khẩu không đúng.');
    perEmailLogin.reset(lockKey);
    ctx.onAuth?.(user);
    return send(res, 200, { user: publicUser(user) }, undefined, { 'Set-Cookie': await startSession(req, user) });
  }

  if (method === 'POST' && path === '/api/auth/logout') {
    await endSession(getCookie(req, SESSION_COOKIE));
    return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookie(req, SESSION_COOKIE, '', 0) });
  }

  if (method === 'GET' && path === '/api/auth/me') {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: 'Bạn chưa đăng nhập.' });
    const pub = publicUser(user);
    if (!pub.needsConsent) ctx.onAuth?.(user);
    return send(res, 200, { user: pub });
  }

  if (method === 'POST' && path === '/api/auth/consent') {
    const user = await requireUser(req, { consent: false });
    const body = await readJson(req);
    if (body.accept !== true) throw new HttpError(400, 'Bạn cần đồng ý để tiếp tục.');
    return send(res, 200, { user: publicUser(await acceptTerms(user.id)) });
  }

  if (method === 'POST' && path === '/api/auth/verify') {
    const body = await readJson(req);
    const userId = await useToken(body.token, 'verify');
    if (!userId) throw new HttpError(400, 'Liên kết xác minh không hợp lệ hoặc đã hết hạn.');
    const user = await updateUser(userId, { email_verified: true });
    return send(res, 200, { user: publicUser(user) });
  }

  if (method === 'POST' && path === '/api/auth/resend-verification') {
    rateLimit(req);
    const user = await requireUser(req, { consent: false });
    if (user.email_verified) return send(res, 200, { sent: false, alreadyVerified: true });
    if (!perEmailSend.hit(`verify:${user.email}`)) throw new HttpError(429, 'Bạn vừa yêu cầu gửi email xác minh. Vui lòng kiểm tra hộp thư hoặc thử lại sau.');
    return send(res, 200, { sent: await sendVerification(user, ctx) });
  }

  if (method === 'POST' && path === '/api/auth/forgot') {
    rateLimit(req);
    const body = await readJson(req);
    const user = await findUserByEmail(body.email);
    // Same answer whether or not the account exists, so this cannot be used to probe emails.
    if (user && perEmailSend.hit(`reset:${user.email}`)) {
      const token = await createToken(user.id, 'reset', 60);
      await sendResetEmail(user.email, `${clientBaseOf(ctx.appUrl)}/reset?token=${token}`, ctx.isLocal);
    }
    return send(res, 200, { ok: true, emailEnabled: emailConfigured() });
  }

  if (method === 'POST' && path === '/api/auth/reset') {
    rateLimit(req);
    const body = await readJson(req);
    checkNewPassword(body.password);
    const userId = await useToken(body.token, 'reset');
    if (!userId) throw new HttpError(400, 'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.');
    // The link arrived by email, so the address is proven too. Every other device is logged out.
    const user = await updateUser(userId, { password_hash: await hashPassword(body.password), email_verified: true });
    await endAllSessions(userId);
    return send(res, 200, { user: publicUser(user) }, undefined, { 'Set-Cookie': await startSession(req, user) });
  }

  // ---- The user's own account ----

  if (method === 'POST' && path === '/api/me/profile') {
    const user = await requireUser(req);
    const body = await readJson(req);
    const name = String(body.name ?? '').trim();
    if (!name || name.length > 100) throw new HttpError(400, 'Tên cần từ 1 đến 100 ký tự.');
    return send(res, 200, { user: publicUser(await updateUser(user.id, { name })) });
  }

  if (method === 'POST' && path === '/api/me/password') {
    const user = await requireUser(req);
    const body = await readJson(req);
    if (user.password_hash && !(await checkPassword(String(body.currentPassword ?? ''), user.password_hash))) {
      throw new HttpError(400, 'Mật khẩu hiện tại không đúng.');
    }
    checkNewPassword(body.newPassword);
    await updateUser(user.id, { password_hash: await hashPassword(body.newPassword) });
    await endAllSessions(user.id);
    const fresh = await findUserById(user.id);
    return send(res, 200, { user: publicUser(fresh) }, undefined, { 'Set-Cookie': await startSession(req, fresh) });
  }

  if (method === 'GET' && path === '/api/me/export') {
    const user = await requireUser(req, { consent: false });
    if (!perUserExport.hit(user.id)) throw new HttpError(429, 'Bạn vừa xuất dữ liệu. Vui lòng thử lại sau 1 giờ.');
    const data = await exportUserData(user);
    return send(res, 200, data, 'application/json; charset=utf-8', { 'Content-Disposition': 'attachment; filename="newjobday-du-lieu-cua-toi.json"' });
  }

  if (method === 'POST' && path === '/api/me/delete') {
    const user = await requireUser(req, { consent: false });
    const body = await readJson(req);
    if (normalizeEmail(body.confirmEmail) !== user.email) throw new HttpError(400, 'Email xác nhận không khớp với tài khoản.');
    await deleteUser(user.id);
    console.log(`[accounts] account deleted at the user's request`);
    return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': cookie(req, SESSION_COOKIE, '', 0) });
  }

  // ---- Plan and payment ----

  if (method === 'GET' && path === '/api/billing/checkout') {
    const user = await requireUser(req);
    return send(res, 200, checkoutInfo(user));
  }

  if (method === 'POST' && path === '/api/billing/mock-pay') {
    const user = await requireUser(req);
    if (billingMode() !== 'mock') throw new HttpError(400, 'Thanh toán thử nghiệm đã tắt.');
    if (!perUserMockPay.hit(user.id)) throw new HttpError(429, 'Thử quá nhiều lần. Vui lòng thử lại sau.');
    const fresh = await addProDays(user.id, PRO_DAYS, { method: 'mock', amountVnd: 0, note: 'test checkout' });
    return send(res, 200, { user: publicUser(fresh) });
  }

  // ---- Telegram for this account ----

  if (method === 'GET' && path === '/api/me/telegram') {
    const user = await requireUser(req);
    return send(res, 200, { linked: Boolean(user.telegram_chat_id), linkedAt: user.telegram_linked_at, settings: userTelegramSettings(user), botReady: Boolean(process.env.TELEGRAM_BOT_TOKEN) });
  }

  if (method === 'POST' && path === '/api/me/telegram/link') {
    const user = await requireUser(req);
    if (!hasPro(user)) throw new HttpError(403, 'Thông báo Telegram riêng có trong gói Pro.');
    const link = await telegramLink(user);
    if (!link) throw new HttpError(400, 'Bot Telegram chưa được cấu hình trên server.');
    return send(res, 200, link);
  }

  if (method === 'POST' && path === '/api/me/telegram/unlink') {
    const user = await requireUser(req);
    await unlinkChat(user.id);
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && path === '/api/me/telegram/settings') {
    const user = await requireUser(req);
    const body = await readJson(req);
    // Reuses the owner's validation (HH:MM, different times, real timezone) without saving there.
    let s;
    try {
      s = await checkSettings(body, { dryRun: true });
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    const minScore = Math.max(-50, Math.min(100, Math.round(Number(body.minScore ?? 20)) || 0));
    const settings = { ...userTelegramSettings(user), ...s, minScore };
    await saveUserTelegramSettings(user.id, settings);
    return send(res, 200, { settings });
  }

  // ---- Admin ----

  if (path.startsWith('/api/admin/')) {
    const user = await requireUser(req);
    if (publicUser(user).role !== 'admin') throw new HttpError(403, 'Chỉ admin mới xem được trang này.');
    if (method === 'GET' && path === '/api/admin/users') {
      return send(res, 200, { users: (await listUsers()).map(publicUser) });
    }
    if (method === 'GET' && path === '/api/admin/reports') {
      return send(res, 200, { reports: await listReports(url.searchParams.get('status') ?? 'open') });
    }
    const resolve = path.match(/^\/api\/admin\/reports\/([^/]+)\/resolve$/);
    if (method === 'POST' && resolve) {
      const { action } = await readJson(req);
      if (!['scam', 'verified', 'dismiss', 'unflag'].includes(action)) throw new HttpError(400, 'Hành động không hợp lệ.');
      if (!(await resolveReport(decodeParam(resolve[1]), action, user.email))) throw new HttpError(404, 'Không tìm thấy báo cáo.');
      return send(res, 200, { ok: true });
    }
    if (method === 'GET' && path === '/api/admin/job-posts') {
      return send(res, 200, { posts: await listPostsForAdmin(url.searchParams.get('status') ?? 'pending') });
    }
    const jp = path.match(/^\/api\/admin\/job-posts\/([a-z0-9]{12})\/(approve|reject|close)$/);
    if (method === 'POST' && jp) {
      if (jp[2] === 'approve') {
        const p = await approvePost(jp[1], siteUrlOf(ctx.appUrl));
        return p ? send(res, 200, { ok: true }) : send(res, 400, { error: 'Tin không ở trạng thái chờ duyệt.' });
      }
      if (jp[2] === 'reject') {
        const { reason } = await readJson(req);
        const why = String(reason ?? '').trim().slice(0, 500);
        if (!why) throw new HttpError(400, 'Ghi lý do để nhà tuyển dụng sửa.');
        return (await rejectPost(jp[1], why)) ? send(res, 200, { ok: true }) : send(res, 400, { error: 'Tin không ở trạng thái chờ duyệt.' });
      }
      return (await closePost(jp[1])) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Không tìm thấy tin.' });
    }
    if (method === 'GET' && path === '/api/admin/posts') {
      return send(res, 200, { posts: await listPosts({ publishedOnly: false, limit: 500 }) });
    }
    if (method === 'POST' && path === '/api/admin/posts') {
      const created = await createPost(await readJson(req, 262144), user.id);
      clearRecentPostsCache();
      return send(res, 201, { post: created });
    }
    if (method === 'POST' && path === '/api/admin/blog/preview') {
      const { body } = await readJson(req, 262144);
      return send(res, 200, { html: renderMarkdown(String(body ?? '').slice(0, 100000)) });
    }
    const post = path.match(/^\/api\/admin\/posts\/([^/]+)(\/remove)?$/);
    if (post) {
      const id = decodeParam(post[1]);
      if (method === 'GET' && !post[2]) {
        const p = await getPost({ id });
        return p ? send(res, 200, { post: p }) : send(res, 404, { error: 'Không tìm thấy bài viết.' });
      }
      if (method === 'POST' && post[2]) {
        const removed = await removePost(id);
        if (removed) clearRecentPostsCache();
        return removed ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Không tìm thấy bài viết.' });
      }
      if (method === 'POST') {
        const p = await updatePost(id, await readJson(req, 262144));
        if (p) clearRecentPostsCache();
        return p ? send(res, 200, { post: p }) : send(res, 404, { error: 'Không tìm thấy bài viết.' });
      }
    }
    if (method === 'GET' && path === '/api/admin/sources') {
      return send(res, 200, { sources: await sourceStats() });
    }
    if (method === 'GET' && path === '/api/admin/ai-usage') {
      return send(res, 200, await aiUsageStats());
    }
    if (method === 'GET' && path === '/api/admin/payments') {
      return send(res, 200, { payments: await listPayments() });
    }
    const grant = path.match(/^\/api\/admin\/users\/([^/]+)\/pro$/);
    if (method === 'POST' && grant) {
      const body = await readJson(req);
      const days = Math.round(Number(body.days));
      if (!(days >= 1 && days <= 366)) throw new HttpError(400, 'Số ngày từ 1 đến 366.');
      const updated = await addProDays(decodeParam(grant[1]), days, { method: 'admin', amountVnd: Math.max(0, Math.round(Number(body.amountVnd) || 0)), note: String(body.note ?? `by ${user.email}`) });
      if (!updated) throw new HttpError(404, 'Không tìm thấy người dùng.');
      return send(res, 200, { user: publicUser(updated) });
    }
  }

  throw new HttpError(404, 'not found');
}
