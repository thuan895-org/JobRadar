// The personal job feed (/api/feed/*) and the user's profile (/api/profile).
// Every user sees the same jobs, scored and filtered by their own profile;
// saving, hiding, AI scores and apply kits are kept per user in user_jobs.
import { q, getJob, getJobsByIds, getMeta, setMeta, consumeDailyQuota, consumeDailyItemQuota } from './db.js';
import { aiConfigured, scoreJobs, applyKit, prepareProfile, analyzeCv, aiContext } from './ai.js';
import { addReport, REPORT_KINDS } from './reports.js';
import { highlightsFor } from './highlights.js';
import { CATALOG, LEVELS, getProfile, saveProfile, scoringConfig, scoreRow, profileText, claimLegacyData, saveCv, saveCvAnalysis, getCv, clearCv, cleanDraftSkills, cvRetentionInfo } from './profiles.js';
import { publicUser, hasPro } from './accounts.js';
import { requireUser, HttpError } from './routes-account.js';
import { send, readJson, readBytes, decodeParam, limiter } from './http.js';

const CV_MAX = 2 * 1048576;
const CV_UPLOADS_PER_DAY = 5;
const CV_ANALYSES_PER_DAY = 5;
const FREE_SUMMARIES = 20; // new job summaries a Free user can open per day
const PRO_SUMMARIES = 150; // fair-use cap for trial/Pro so a bot cannot scrape-summarize the whole DB
const AI_SCORES_PER_DAY = 200; // fair use for trial/Pro
const KITS_PER_DAY = 40;
const REPORTS_PER_DAY = 20;
const cvDownloadLimiter = limiter(30, 15 * 60000);
const aiScoreInflight = new Map(); // `${userId}:${jobId}` -> Promise<ai>
const kitInflight = new Map(); // `${userId}:${jobId}` -> Promise<kit>

function requireVerifiedForCostly(user) {
  const enforce = process.env.REQUIRE_VERIFIED_EMAIL === '1'
    || (process.env.REQUIRE_VERIFIED_EMAIL !== '0' && (process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER)));
  if (enforce && !user.email_verified) {
    throw new HttpError(403, 'Vui lòng xác minh email trước khi dùng tính năng tải CV hoặc AI (kiểm tra hộp thư đến của bạn).');
  }
}

/** Keeps letters, digits and a few safe characters from an uploaded file name. */
function cleanFileName(header) {
  let name = 'cv.pdf';
  try {
    name = decodeURIComponent(String(header ?? 'cv.pdf'));
  } catch {}
  return name.replace(/[^\p{L}\p{N}\p{Pd} ._()-]/gu, '').slice(0, 120) || 'cv.pdf';
}

const STATUSES = ['new', 'saved', 'applied', 'hidden'];
const FEED_DAYS = 21; // jobs older than this only show if the user saved or applied to them
const FEED_LIMIT = 150;
const NO_PROFILE_PREVIEW_LIMIT = 30; // new users without skills see 30 preview jobs before being asked to add skills
const now = () => new Date().toISOString();

async function setUserJob(userId, jobId, fields) {
  const keys = Object.keys(fields);
  const cols = keys.join(', ');
  const vals = keys.map((_, i) => `$${i + 3}`).join(', ');
  const updates = keys.map((k) => `${k} = excluded.${k}`).join(', ');
  await q(`
    INSERT INTO user_jobs (user_id, job_id, ${cols}, updated_at) VALUES ($1, $2, ${vals}, $${keys.length + 3})
    ON CONFLICT (user_id, job_id) DO UPDATE SET ${updates}, updated_at = excluded.updated_at
  `, [userId, jobId, ...keys.map((k) => fields[k]), now()]);
}

async function getUserJob(userId, jobId) {
  const { rows } = await q('SELECT * FROM user_jobs WHERE user_id = $1 AND job_id = $2', [userId, jobId]);
  return rows[0] ?? null;
}

/** What the apps get for one job in the feed. */
function feedItem(row, scored) {
  return {
    id: row.id,
    source: row.source,
    title: row.title,
    company: row.company,
    url: row.url,
    description: row.description,
    tags: row.tags ?? [],
    kind: row.kind,
    location: row.location,
    budgetText: row.budget_text,
    bidCount: row.bid_count,
    postedAt: row.posted_at || row.first_seen,
    vietnameseClient: (row.language || '') === 'vi' || (row.matched ?? []).includes('Khách Việt'),
    score: scored.score,
    matched: scored.matched,
    regionOk: scored.regionOk,
    status: row.my_status ?? 'new',
    ai: row.ai_checked_at ? { score: row.ai_score, reason: row.ai_reason, flags: row.ai_flags ?? [], scam: row.ai_scam } : null,
    hasKit: Boolean(row.has_kit),
    flag: row.flag ?? null,
    highlights: row.ai_highlights ?? null,
  };
}

// Scores depend only on the job and the user's profile, so they are kept per
// user until the profile changes (or the server restarts). Opening another tab
// or changing a filter then costs no scoring at all, and job descriptions are
// read from the database only for jobs not scored yet and for the jobs shown.
const scoreCache = new Map(); // userId -> { version, scores: Map(jobId -> { score, matched, regionOk }) }
const warmInflight = new Map(); // userId -> Promise<void>
// Shared across every user: job descriptions rarely change, so caching the first 3,000 chars
// in RAM avoids pulling ~10 MB from Neon on every user's cold first load.
const descCache = new Map(); // jobId -> string (up to 3000 chars)
const DESC_CACHE_MAX = 2000;
const DESC_LEN = 3000;
const SCORE_CACHE_USERS = 60;
const SCORE_CACHE_PER_USER = 1500;
const FEED_QUERY_LIMIT = 2000;

export function invalidateJobDescription(id) {
  if (id) descCache.delete(id);
}

function cacheDesc(id, text) {
  if (descCache.size >= DESC_CACHE_MAX && !descCache.has(id)) descCache.delete(descCache.keys().next().value);
  descCache.set(id, text);
}

/** Pre-loads recent 21-day job descriptions into RAM at server startup so the first visitor waits far less. */
export async function warmDescriptions() {
  const cutoff = new Date(Date.now() - FEED_DAYS * 864e5).toISOString();
  const { rows } = await q(
    `SELECT id, LEFT(description, ${DESC_LEN}) AS description FROM jobs WHERE COALESCE(posted_at, first_seen) >= $1 ORDER BY COALESCE(posted_at, first_seen) DESC LIMIT $2`,
    [cutoff, DESC_CACHE_MAX],
  );
  for (const r of rows) cacheDesc(r.id, r.description ?? '');
  return rows.length;
}

function scoresFor(user, profile) {
  const version = `${profile.updated_at ?? ''}`;
  let entry = scoreCache.get(user.id);
  if (!entry || entry.version !== version) {
    entry = { version, scores: new Map() };
    if (scoreCache.size >= SCORE_CACHE_USERS) scoreCache.delete(scoreCache.keys().next().value);
  }
  scoreCache.delete(user.id); // re-insert: most recently used last
  scoreCache.set(user.id, entry);
  return entry.scores;
}

async function descriptions(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const missing = [];
  for (const id of ids) {
    if (descCache.has(id)) out.set(id, descCache.get(id));
    else missing.push(id);
  }
  if (missing.length) {
    const { rows } = await q(`SELECT id, LEFT(description, ${DESC_LEN}) AS description FROM jobs WHERE id = ANY($1)`, [missing]);
    for (const r of rows) {
      const text = r.description ?? '';
      cacheDesc(r.id, text);
      out.set(r.id, text);
    }
  }
  return out;
}

/**
 * Pre-warms this user's scoreCache in the background (called on login / /api/auth/me)
 * so the subsequent /api/feed request hits warm RAM scores instead of waiting for Neon.
 */
export function warmFeed(user, config) {
  if (!user?.id || scoreCache.has(user.id) || warmInflight.has(user.id)) return warmInflight.get(user?.id) ?? Promise.resolve();
  const job = (async () => {
    const profile = await getProfile(user.id);
    const scoring = scoringConfig(profile, config);
    const cutoff = new Date(Date.now() - FEED_DAYS * 864e5).toISOString();
    const { rows } = await q(`
      SELECT j.id, j.source, j.title, j.company, j.tags, j.kind, j.location,
        j.budget_min_usd, j.budget_max_usd, j.posted_at, j.bid_count, j.matched, j.first_seen, j.language
      FROM jobs j LEFT JOIN user_jobs uj ON uj.job_id = j.id AND uj.user_id = $1
      WHERE COALESCE(j.posted_at, j.first_seen) >= $2 OR uj.status IN ('saved', 'applied')
      ORDER BY COALESCE(j.posted_at, j.first_seen) DESC
      LIMIT $3
    `, [user.id, cutoff, FEED_QUERY_LIMIT]);
    const scores = scoresFor(user, profile);
    const unscored = rows.filter((r) => !scores.has(r.id));
    const texts = await descriptions(unscored.map((r) => r.id));
    for (const r of unscored) {
      if (scores.size >= SCORE_CACHE_PER_USER) scores.delete(scores.keys().next().value);
      scores.set(r.id, scoreRow({ ...r, description: texts.get(r.id) ?? '' }, scoring));
    }
  })().catch(() => {}).finally(() => warmInflight.delete(user.id));
  warmInflight.set(user.id, job);
  return job;
}

export async function feed(user, params, config, { cacheLimit = SCORE_CACHE_PER_USER } = {}) {
  // If login / /api/auth/me already started warming this user's scores, join it instead of duplicating work.
  if (warmInflight.has(user.id)) await warmInflight.get(user.id);
  const profile = await getProfile(user.id);
  const scoring = scoringConfig(profile, config);
  const cutoff = new Date(Date.now() - FEED_DAYS * 864e5).toISOString();
  // Text search runs in the database, over the full description too.
  const searchText = (params.get('q') ?? '').trim().slice(0, 100);
  const { rows } = await q(`
    SELECT j.id, j.source, j.title, j.company, j.url, j.tags, j.kind, j.location,
      j.budget_text, j.budget_min_usd, j.budget_max_usd, j.posted_at, j.bid_count, j.matched, j.first_seen, j.language, j.ai_highlights, j.flag,
      uj.status AS my_status, uj.ai_score, uj.ai_reason, uj.ai_flags, uj.ai_scam, uj.ai_checked_at, (uj.apply_kit IS NOT NULL) AS has_kit
    FROM jobs j LEFT JOIN user_jobs uj ON uj.job_id = j.id AND uj.user_id = $1
    WHERE (COALESCE(j.posted_at, j.first_seen) >= $2 OR uj.status IN ('saved', 'applied'))
      AND ($3 = '' OR j.title ILIKE $4 OR j.company ILIKE $4 OR j.description ILIKE $4)
    ORDER BY COALESCE(j.posted_at, j.first_seen) DESC
    LIMIT $5
  `, [user.id, cutoff, searchText, `%${searchText.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, FEED_QUERY_LIMIT]);

  // A job the admin marked as a scam disappears from New; if the user saved it, it stays there with a warning.
  // Scam or closed jobs leave New; anyone who saved or applied keeps them, with a mark.
  const scores = scoresFor(user, profile);
  const rowScores = new Map();
  const unscored = [];
  for (const r of rows) {
    const cached = scores.get(r.id);
    if (cached) rowScores.set(r.id, cached);
    else unscored.push(r);
  }
  const texts = await descriptions(unscored.map((r) => r.id));
  for (const r of unscored) {
    const scored = scoreRow({ ...r, description: texts.get(r.id) ?? '' }, scoring);
    rowScores.set(r.id, scored);
    if (scores.size >= cacheLimit) scores.delete(scores.keys().next().value);
    scores.set(r.id, scored);
  }
  const items = rows.map((r) => feedItem(r, rowScores.get(r.id))).filter((it) => !((it.flag === 'scam' || it.flag === 'closed') && it.status === 'new'));
  const hasProfile = scoring.skills.length > 0;
  const tab = STATUSES.includes(params.get('tab')) || params.get('tab') === 'all' ? params.get('tab') : 'new';
  const regionOnly = (params.get('regionOnly') ?? (profile.region_only ? '1' : '0')) === '1';
  // New jobs below 0 do not fit the profile at all; when the user has not set skills yet,
  // show up to NO_PROFILE_PREVIEW_LIMIT newest jobs so they see an active feed right away.
  const rawMin = params.get('minScore');
  const parsedMin = rawMin !== null && rawMin !== '' ? Number(rawMin) : NaN;
  const minScore = Number.isFinite(parsedMin) ? parsedMin : (tab === 'new' && hasProfile ? 0 : -999);

  // Tab counts follow the same region filter and fit threshold as the list, so the numbers match what is shown.
  const counts = Object.fromEntries([...STATUSES, 'all'].map((s) => [s, 0]));
  for (const it of items) {
    if (regionOnly && !it.regionOk && it.status === 'new') continue;
    if (hasProfile && it.status === 'new' && it.score < 0) continue;
    counts[it.status]++;
    counts.all++;
  }
  const source = params.get('source') ?? '';
  const shown = items.filter((it) =>
    (tab === 'all' || it.status === tab)
    && (!regionOnly || it.regionOk || it.status !== 'new') // the region filter is for discovering; saved/applied jobs always show
    && it.score >= minScore
    && (!source || it.source === source));

  const sort = params.get('sort') ?? (hasProfile ? 'fit' : 'new');
  const date = (it) => Date.parse(it.postedAt) || 0;
  shown.sort(sort === 'new' ? (a, b) => date(b) - date(a)
    : sort === 'score' ? (a, b) => b.score - a.score || date(b) - date(a)
    : (a, b) => (b.ai?.score ?? -1) - (a.ai?.score ?? -1) || b.score - a.score || date(b) - date(a));

  const limit = !hasProfile && tab === 'new' ? NO_PROFILE_PREVIEW_LIMIT : FEED_LIMIT;
  const page = shown.slice(0, limit);
  const missingTexts = page.filter((it) => !texts.has(it.id)).map((it) => it.id);
  const extraTexts = await descriptions(missingTexts);
  for (const it of page) it.description = texts.get(it.id) ?? extraTexts.get(it.id) ?? '';
  return {
    jobs: page,
    total: shown.length,
    counts,
    sources: [...new Set(items.map((it) => it.source))].sort(),
    hasProfile,
    previewLimited: !hasProfile && tab === 'new' && shown.length > NO_PROFILE_PREVIEW_LIMIT,
    regionOnly,
    ai: aiConfigured(),
    cvRetention: cvRetentionInfo(profile),
  };
}

/** Handles /api/feed* and /api/profile. Returns false for anything else. */
export async function handleFeedRoutes(req, res, url, ctx) {
  const path = url.pathname;
  if (!(path === '/api/feed' || path.startsWith('/api/feed/') || path === '/api/profile' || path.startsWith('/api/profile/'))) return false;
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
  const user = await requireUser(req);
  return aiContext.run({ userId: user.id }, () => routeFor(user, req, res, url, path, ctx));
}

async function routeFor(user, req, res, url, path, ctx) {
  if (publicUser(user).role === 'admin') await claimLegacyData(user, ctx.config, getMeta, setMeta);

  if (req.method === 'GET' && path === '/api/profile') {
    const profile = await getProfile(user.id);
    return send(res, 200, { profile: { ...profile, ...cvRetentionInfo(profile) }, catalog: CATALOG.map(({ id, label }) => ({ id, label })), levels: Object.keys(LEVELS) });
  }
  if (req.method === 'POST' && path === '/api/profile') {
    try {
      const saved = await saveProfile(user.id, await readJson(req, 65536));
      return send(res, 200, { profile: { ...saved, ...cvRetentionInfo(saved) } });
    } catch (err) {
      throw err.status ? err : new HttpError(400, err.message);
    }
  }

  if (req.method === 'POST' && path === '/api/profile/cv') {
    requireVerifiedForCostly(user);
    // Raw PDF bytes; the file name comes in a header. Analysis by the AI only with the user's explicit consent.
    if (!String(req.headers['content-type'] ?? '').startsWith('application/pdf')) throw new HttpError(415, 'Chỉ nhận CV dạng PDF.');
    const data = await readBytes(req, CV_MAX);
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Tệp này không phải PDF.');
    if (!(await consumeDailyQuota(user.id, 'cv_upload', CV_UPLOADS_PER_DAY))) throw new HttpError(429, `Bạn đã tải CV lên ${CV_UPLOADS_PER_DAY} lần hôm nay. Thử lại vào ngày mai nhé.`);
    const name = cleanFileName(req.headers['x-file-name']);
    if (url.searchParams.get('analyze') !== '1') {
      await saveCv(user.id, { name, mime: 'application/pdf', data });
      const p = await getProfile(user.id);
      return send(res, 200, { profile: { ...p, ...cvRetentionInfo(p) }, draft: null });
    }
    if (req.headers['x-ai-consent'] !== 'yes') throw new HttpError(400, 'Bạn cần đồng ý gửi CV cho AI để phân tích.');
    if (!aiConfigured()) throw new HttpError(400, 'AI chưa được bật trên server. Bạn có thể điền bảng hỏi giúp nhé.');
    if (!(await consumeDailyQuota(user.id, 'cv_analyze', CV_ANALYSES_PER_DAY))) throw new HttpError(429, 'Bạn đã phân tích CV 5 lần hôm nay. Thử lại vào ngày mai nhé.');
    const result = await analyzeCv(data.toString('base64'), CATALOG);
    if (!result?.is_cv) throw new HttpError(400, 'Tệp này có vẻ không phải CV. Hãy tải lên CV của bạn hoặc điền bảng hỏi.');
    await saveCv(user.id, { name, mime: 'application/pdf', data });
    await saveCvAnalysis(user.id, result.cv_text);
    const p = await getProfile(user.id);
    return send(res, 200, {
      profile: { ...p, ...cvRetentionInfo(p) },
      draft: {
        skills: cleanDraftSkills(result.skills),
        extraKeywords: (Array.isArray(result.extra_keywords) ? result.extra_keywords : []).map((k) => String(k).toLowerCase().trim()).filter(Boolean).slice(0, 20),
        years: result.years, english: result.english, intro: String(result.intro_vi ?? '').slice(0, 2000), headline: result.headline ?? '',
      },
    });
  }
  if (req.method === 'GET' && path === '/api/profile/cv') {
    if (!cvDownloadLimiter.hit(user.id)) throw new HttpError(429, 'Bạn vừa tải CV quá nhiều lần. Vui lòng thử lại sau ít phút.');
    const cv = await getCv(user.id);
    if (!cv) throw new HttpError(404, 'Bạn chưa tải CV lên.');
    res.writeHead(200, { 'Content-Type': cv.cv_mime, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(cv.cv_name)}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(cv.cv_data);
  }
  if (req.method === 'POST' && path === '/api/profile/cv/remove') {
    await clearCv(user.id);
    const p = await getProfile(user.id);
    return send(res, 200, { profile: { ...p, ...cvRetentionInfo(p) } });
  }

  if (req.method === 'GET' && path === '/api/feed') return send(res, 200, await feed(user, url.searchParams, ctx.config));

  if (req.method === 'POST' && path === '/api/feed/highlights') {
    if (!aiConfigured()) throw new HttpError(400, 'AI chưa được bật trên server.');
    const { ids } = await readJson(req);
    if (!Array.isArray(ids)) throw new HttpError(400, 'ids must be a list');
    const wanted = [...new Set(ids.map(String))].slice(0, 10);
    const existing = new Map((await getJobsByIds(wanted)).map((j) => [j.id, j]));
    const isPro = hasPro(user);
    const maxSummaries = isPro ? PRO_SUMMARIES : FREE_SUMMARIES;
    const quotaKind = isPro ? 'pro_highlights' : 'free_highlights';
    const allowed = [];
    let limited = false;
    for (const id of wanted) {
      const job = existing.get(id);
      if (!job) continue;
      if (job.ai_highlights || (await consumeDailyItemQuota(user.id, quotaKind, id, maxSummaries))) allowed.push(id);
      else limited = true;
    }
    const result = await highlightsFor(allowed);
    return send(res, 200, { ...result, limited });
  }

  const m = path.match(/^\/api\/feed\/(.+)\/(status|ai-score|apply-kit|report)$/);
  if (req.method === 'POST' && m) {
    const id = decodeParam(m[1]);
    const job = await getJob(id);
    if (!job) throw new HttpError(404, 'Không tìm thấy job.');
    if (m[2] === 'status') {
      const { status } = await readJson(req);
      if (!STATUSES.includes(status)) throw new HttpError(400, 'Trạng thái không hợp lệ.');
      await setUserJob(user.id, id, { status });
      return send(res, 200, { ok: true, status });
    }
    if (m[2] === 'report') {
      const { kind, note } = await readJson(req);
      if (!REPORT_KINDS.includes(kind)) throw new HttpError(400, 'Loại báo cáo không hợp lệ.');
      if (!(await consumeDailyQuota(user.id, 'report', REPORTS_PER_DAY))) throw new HttpError(429, 'Bạn đã gửi 20 báo cáo hôm nay. Cảm ơn bạn, thử lại vào ngày mai.');
      await addReport(user.id, id, kind, String(note ?? '').trim().slice(0, 1000));
      return send(res, 200, { ok: true });
    }
    if (!aiConfigured()) throw new HttpError(400, 'AI chưa được bật trên server.');
    requireVerifiedForCostly(user);
    if (!hasPro(user)) throw new HttpError(402, 'pro_required');
    const text = prepareProfile(profileText(await getProfile(user.id), user));
    const mine = await getUserJob(user.id, id);
    const key = `${user.id}:${id}`;
    if (m[2] === 'ai-score') {
      if (mine?.ai_checked_at) return send(res, 200, { ai: { score: mine.ai_score, reason: mine.ai_reason, flags: mine.ai_flags, scam: mine.ai_scam } });
      if (!aiScoreInflight.has(key)) {
        if (!(await consumeDailyQuota(user.id, 'ai_score', AI_SCORES_PER_DAY))) throw new HttpError(429, 'Bạn đã dùng AI chấm 200 lần hôm nay. Thử lại vào ngày mai.');
        aiScoreInflight.set(key, scoreJobs([job], text)
          .then(async ([r]) => {
            if (!r) throw new HttpError(502, 'AI không trả lời được. Thử lại sau.');
            await setUserJob(user.id, id, { ai_score: r.fit, ai_reason: r.reason_vi, ai_flags: JSON.stringify(r.red_flags_vi ?? []), ai_scam: r.scam_risk, ai_checked_at: now() });
            return { score: r.fit, reason: r.reason_vi, flags: r.red_flags_vi ?? [], scam: r.scam_risk };
          })
          .finally(() => aiScoreInflight.delete(key)));
      }
      return send(res, 200, { ai: await aiScoreInflight.get(key) });
    }
    const { regenerate } = await readJson(req);
    if (mine?.apply_kit && !regenerate) return send(res, 200, { kit: mine.apply_kit });
    if (kitInflight.has(key)) return send(res, 200, { kit: await kitInflight.get(key) });
    if (!(await consumeDailyQuota(user.id, 'apply_kit', KITS_PER_DAY))) throw new HttpError(429, 'Bạn đã soạn 40 bộ apply hôm nay. Thử lại vào ngày mai.');
    const pending = applyKit(job, text)
      .then(async (kit) => { await setUserJob(user.id, id, { apply_kit: JSON.stringify(kit) }); return kit; })
      .finally(() => { if (kitInflight.get(key) === pending) kitInflight.delete(key); });
    kitInflight.set(key, pending);
    return send(res, 200, { kit: await pending });
  }

  throw new HttpError(404, 'not found');
}
