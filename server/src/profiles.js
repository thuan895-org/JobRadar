// Per-user profiles: which skills they have (from a catalogue, or their own
// keyword groups), what to leave out, and the text the AI reads. Job scores
// are computed from the profile when a user asks for their feed, so nothing
// per-user is stored for jobs they never touched.
import { q } from './db.js';
import { scoreJob } from './score.js';
import { readProfile } from './ai.js';
import { storageConfigured, putObject, getObject, deleteObject } from './storage.js';

/** Skill groups users pick from in onboarding. Terms match whole words, case-insensitive. */
export const CATALOG = [
  { id: 'backend', label: 'Backend', terms: ['backend', 'back-end', 'node.js', 'nodejs', 'nestjs', 'express', 'java', 'spring boot', 'spring', 'python', 'django', 'fastapi', 'flask', 'golang', 'php', 'laravel', 'ruby on rails', '.net', 'c#', 'rest api', 'graphql', 'microservices', 'postgresql', 'mysql', 'mongodb', 'redis', 'kafka', 'api integration', 'webhook', 'lập trình backend'] },
  { id: 'web', label: 'Frontend / Web', terms: ['frontend', 'front-end', 'react', 'next.js', 'nextjs', 'vue', 'nuxt', 'angular', 'svelte', 'javascript', 'typescript', 'html', 'css', 'tailwind', 'full stack', 'fullstack', 'web app', 'lập trình web'] },
  { id: 'mobile', label: 'Mobile', terms: ['mobile app', 'react native', 'flutter', 'android', 'ios', 'swift', 'kotlin', 'expo', 'ứng dụng di động', 'app di động'] },
  { id: 'cms', label: 'WordPress / Shopify', terms: ['wordpress', 'woocommerce', 'shopify', 'wix', 'webflow', 'elementor', 'squarespace'] },
  { id: 'ai', label: 'AI / LLM / MCP', terms: ['ai', 'llm', 'mcp', 'model context protocol', 'openai', 'gpt', 'chatgpt', 'claude', 'anthropic', 'gemini', 'ai agent', 'ai agents', 'rag', 'langchain', 'chatbot', 'ai integration', 'machine learning', 'trí tuệ nhân tạo'] },
  { id: 'automation', label: 'Tool / Automation', terms: ['automation', 'scraper', 'scraping', 'web scraping', 'zapier', 'n8n', 'make.com', 'telegram bot', 'discord bot', 'chrome extension', 'google apps script', 'tự động hóa', 'tự động hoá'] },
  { id: 'devops', label: 'Cloud / DevOps', terms: ['devops', 'aws', 'azure', 'gcp', 'google cloud', 'docker', 'kubernetes', 'k8s', 'terraform', 'ci/cd', 'linux', 'server setup'] },
  { id: 'data', label: 'Data / Analytics', terms: ['data analyst', 'data analysis', 'data engineer', 'sql', 'power bi', 'tableau', 'excel', 'etl', 'pandas', 'dashboard', 'phân tích dữ liệu'] },
  { id: 'qa', label: 'QA / Testing', terms: ['qa', 'tester', 'testing', 'test automation', 'selenium', 'cypress', 'playwright', 'manual testing', 'kiểm thử'] },
  { id: 'telephony', label: 'Tổng đài / CPaaS', terms: ['cpaas', 'twilio', 'vonage', 'plivo', 'voip', 'sip', 'ivr', 'call center', 'contact center', 'auto dialer', 'autodialer', 'dialer', 'asterisk', 'freeswitch', 'sms', 'tổng đài'] },
  { id: 'uiux', label: 'UI/UX design', terms: ['ui/ux', 'ux', 'ui design', 'ux design', 'figma', 'product design', 'wireframe', 'prototype', 'thiết kế giao diện'] },
  { id: 'graphic', label: 'Thiết kế đồ hoạ', terms: ['graphic design', 'graphic designer', 'photoshop', 'illustrator', 'logo', 'logo design', 'canva', 'banner', 'branding', 'thiết kế đồ họa', 'thiết kế đồ hoạ'] },
  { id: 'video', label: 'Dựng video', terms: ['video editing', 'video editor', 'premiere', 'after effects', 'capcut', 'davinci resolve', 'motion graphics', 'youtube', 'dựng video'] },
  { id: 'writing', label: 'Viết nội dung', terms: ['content writing', 'content writer', 'copywriting', 'copywriter', 'blog', 'article', 'seo writing', 'ghostwriting', 'technical writing', 'viết bài', 'viết content'] },
  { id: 'marketing', label: 'Marketing / SEO', terms: ['digital marketing', 'marketing', 'seo', 'social media', 'facebook ads', 'google ads', 'tiktok', 'email marketing', 'growth'] },
  { id: 'translation', label: 'Dịch sang tiếng Việt', terms: ['vietnamese', 'tiếng việt', 'localization', 'localisation', 'translation', 'translator', 'translate', 'subtitle', 'proofreading', 'dịch thuật', 'biên dịch', 'phiên dịch', 'phụ đề'],
    requireAny: ['vietnamese', 'tiếng việt', 'vietnam', 'dịch thuật', 'biên dịch', 'phiên dịch'] },
  { id: 'support', label: 'Trợ lý ảo / CSKH', terms: ['virtual assistant', 'customer support', 'customer service', 'data entry', 'admin assistant', 'chat support', 'trợ lý ảo', 'chăm sóc khách hàng'] },
];
const BY_ID = new Map(CATALOG.map((s) => [s.id, s]));
export const LEVELS = { main: 12, good: 8, some: 4 };

/** Senior-management titles nobody in the target audience is hiring for. Everything else is per user. */
const GLOBAL_EXCLUDE = ['director', 'vp ', 'vice president', 'head of', 'chief'];

const now = () => new Date().toISOString();
const json = (v) => JSON.stringify(v);

export const CV_WARN_DAYS = 330; // ~11 months: remind user to refresh CV
export const CV_EXPIRE_DAYS = 365; // 1 year: weekly cleanup deletes stale CVs
export const globalCvMaxBytes = () => {
  const v = Number(process.env.GLOBAL_CV_MAX_BYTES);
  return Number.isFinite(v) && v > 0 ? v : 8 * 1024 ** 3; // 8 GB hard cap (2 GB safety margin below R2 10 GB free tier)
};

const EMPTY = { skills: [], exclude_terms: [], answers: {}, summary: '', region_only: true, min_budget_usd: 30, cv_name: null, cv_size: null, cv_uploaded_at: null, cv_expired_at: null };

/** Computes CV retention state for UI warnings (11-month notice & 1-year auto-deletion notice). */
export function cvRetentionInfo(profile, nowMs = Date.now()) {
  if (profile?.cv_name && profile?.cv_uploaded_at) {
    const uploadedMs = Date.parse(profile.cv_uploaded_at);
    if (Number.isFinite(uploadedMs)) {
      const expiresMs = uploadedMs + CV_EXPIRE_DAYS * 864e5;
      const ageDays = (nowMs - uploadedMs) / 864e5;
      const daysLeft = Math.max(0, Math.ceil((expiresMs - nowMs) / 864e5));
      return {
        cvStatus: ageDays >= CV_WARN_DAYS ? 'expiring_soon' : 'ok',
        cvExpiresAt: new Date(expiresMs).toISOString(),
        cvDaysLeft: daysLeft,
        cvExpiredAt: null,
      };
    }
  }
  if (profile?.cv_expired_at) {
    return { cvStatus: 'expired', cvExpiresAt: null, cvDaysLeft: 0, cvExpiredAt: profile.cv_expired_at };
  }
  return { cvStatus: 'none', cvExpiresAt: null, cvDaysLeft: null, cvExpiredAt: null };
}

/** The profile without the CV bytes. */
export async function getProfile(userId) {
  const { rows } = await q(`SELECT user_id, skills, exclude_terms, answers, summary, region_only, min_budget_usd, cv_name, cv_mime, cv_size, cv_text, cv_uploaded_at, cv_expired_at, ai_consent_at, updated_at
    FROM user_profiles WHERE user_id = $1`, [userId]);
  return rows[0] ?? { ...EMPTY, user_id: userId };
}

/** Checks what the app sent and saves it. Throws an Error with a Vietnamese message on bad input. */
export async function saveProfile(userId, input) {
  const skills = cleanSkills(input.skills);
  const exclude = cleanTerms(input.excludeTerms ?? [], 50);
  const summary = String(input.summary ?? '').slice(0, 8000);
  const answers = input.answers && typeof input.answers === 'object' && !Array.isArray(input.answers) ? input.answers : {};
  if (JSON.stringify(answers).length > 20000) throw new Error('Câu trả lời quá dài.');
  const minBudget = Math.max(0, Math.min(100000, Math.round(Number(input.minBudgetUsd ?? 30)) || 0));
  await q(`
    INSERT INTO user_profiles (user_id, skills, exclude_terms, answers, summary, region_only, min_budget_usd, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (user_id) DO UPDATE SET skills = excluded.skills, exclude_terms = excluded.exclude_terms, answers = excluded.answers,
      summary = excluded.summary, region_only = excluded.region_only, min_budget_usd = excluded.min_budget_usd, updated_at = excluded.updated_at
  `, [userId, json(skills), json(exclude), json(answers), summary, input.regionOnly !== false, minBudget, now()]);
  return getProfile(userId);
}

function cleanTerms(list, max) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter((t) => t && t.length <= 60))].slice(0, max);
}

/** Skills are either {id, level} from the catalogue or {label, level|weight, terms} written by the user. */
function cleanSkills(list) {
  if (!Array.isArray(list)) throw new Error('Danh sách kỹ năng không hợp lệ.');
  const out = [];
  for (const s of list.slice(0, 40)) {
    if (s && BY_ID.has(s.id)) {
      out.push({ id: s.id, level: LEVELS[s.level] ? s.level : 'good' });
    } else if (s && typeof s.label === 'string' && Array.isArray(s.terms)) {
      const terms = cleanTerms(s.terms, 60);
      if (!terms.length) continue;
      const weight = LEVELS[s.level] ?? Math.max(1, Math.min(20, Math.round(Number(s.weight) || LEVELS.good)));
      out.push({ label: s.label.trim().slice(0, 40) || 'Kỹ năng riêng', weight, terms, ...(Array.isArray(s.requireAny) ? { requireAny: cleanTerms(s.requireAny, 20) } : {}) });
    }
  }
  return out;
}

/** The skill groups scoreJob understands, from a stored profile. */
export function resolveSkills(profile) {
  return (profile.skills ?? []).map((s) => {
    if (s.id) {
      const c = BY_ID.get(s.id);
      return c && { label: c.label, weight: LEVELS[s.level] ?? LEVELS.good, terms: c.terms, ...(c.requireAny ? { requireAny: c.requireAny } : {}) };
    }
    return { label: s.label, weight: s.weight, terms: s.terms, ...(s.requireAny ? { requireAny: s.requireAny } : {}) };
  }).filter(Boolean);
}

/** A config for scoreJob with this user's skills, exclusions and budget floor. */
export function scoringConfig(profile, config) {
  return {
    ...config,
    skills: resolveSkills(profile),
    excludeTitleTerms: [...GLOBAL_EXCLUDE, ...(profile.exclude_terms ?? [])],
    minBudgetUsd: profile.min_budget_usd ?? config.minBudgetUsd,
  };
}

/** scoreJob works on freshly fetched jobs (camelCase); this feeds it a database row. */
export function scoreRow(row, scoring) {
  return scoreJob({
    title: row.title,
    tags: row.tags,
    description: row.description,
    location: row.location,
    kind: row.kind,
    language: row.language || ((row.matched ?? []).includes('Khách Việt') ? 'vi' : ''),
    bidCount: row.bid_count,
    budgetMinUsd: row.budget_min_usd,
    budgetMaxUsd: row.budget_max_usd,
    postedAt: row.posted_at,
  }, scoring);
}

// ---- CV ----

export async function totalCvBytes() {
  const { rows } = await q(`SELECT COALESCE(SUM(COALESCE(cv_size, octet_length(cv_data))), 0)::bigint AS total
    FROM user_profiles WHERE cv_storage_key IS NOT NULL OR cv_data IS NOT NULL`);
  return Number(rows[0]?.total ?? 0);
}

export async function saveCv(userId, { name, mime, data }) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const prev = await q('SELECT cv_storage_key, COALESCE(cv_size, octet_length(cv_data), 0)::int AS prev_size FROM user_profiles WHERE user_id = $1', [userId]);
  const prevKey = prev.rows[0]?.cv_storage_key ?? null;
  const prevSize = Number(prev.rows[0]?.prev_size ?? 0);
  const maxBytes = globalCvMaxBytes();
  const usedBytes = await totalCvBytes();
  if (usedBytes - prevSize + buf.length > maxBytes) {
    throw Object.assign(new Error('Hệ thống lưu trữ CV đang đạt giới hạn an toàn. Vui lòng thử lại sau.'), { status: 503 });
  }
  let storageKey = null;
  let dbData = buf;
  if (storageConfigured()) {
    // Deterministic key per user eliminates orphan objects from concurrent uploads.
    storageKey = `cv/${userId}/current.pdf`;
    await putObject(storageKey, buf, mime);
    dbData = null;
  }
  await q(`
    INSERT INTO user_profiles (user_id, cv_name, cv_mime, cv_data, cv_storage_key, cv_size, cv_uploaded_at, cv_expired_at, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $7)
    ON CONFLICT (user_id) DO UPDATE SET cv_name = excluded.cv_name, cv_mime = excluded.cv_mime, cv_data = excluded.cv_data,
      cv_storage_key = excluded.cv_storage_key, cv_size = excluded.cv_size, cv_text = NULL,
      cv_uploaded_at = excluded.cv_uploaded_at, cv_expired_at = NULL, updated_at = excluded.updated_at
  `, [userId, name, mime, dbData, storageKey, buf.length, now()]);
  if (prevKey && prevKey !== storageKey) {
    await deleteObject(prevKey).catch((err) => console.error(`[storage] failed to delete replaced CV: ${err.message}`));
  }
}

export async function saveCvAnalysis(userId, cvText) {
  await q('UPDATE user_profiles SET cv_text = $2, ai_consent_at = $3 WHERE user_id = $1', [userId, String(cvText ?? '').slice(0, 20000), now()]);
}

export async function getCv(userId) {
  const { rows } = await q('SELECT cv_name, cv_mime, cv_data, cv_storage_key FROM user_profiles WHERE user_id = $1 AND (cv_data IS NOT NULL OR cv_storage_key IS NOT NULL)', [userId]);
  const row = rows[0];
  if (!row) return null;
  if (row.cv_storage_key) {
    const bytes = await getObject(row.cv_storage_key);
    if (!bytes) return null;
    return { cv_name: row.cv_name, cv_mime: row.cv_mime, cv_data: bytes };
  }
  return { cv_name: row.cv_name, cv_mime: row.cv_mime, cv_data: row.cv_data };
}

/** Forgets the CV file and the text read from it. */
export async function clearCv(userId) {
  const { rows } = await q('SELECT cv_storage_key FROM user_profiles WHERE user_id = $1', [userId]);
  const key = rows[0]?.cv_storage_key ?? null;
  await q('UPDATE user_profiles SET cv_name = NULL, cv_mime = NULL, cv_data = NULL, cv_storage_key = NULL, cv_size = NULL, cv_text = NULL, cv_uploaded_at = NULL, cv_expired_at = NULL WHERE user_id = $1', [userId]);
  if (key) await deleteObject(key).catch((err) => console.error(`[storage] failed to delete CV: ${err.message}`));
}

/** Weekly retention cleanup: deletes CVs older than CV_EXPIRE_DAYS (365d) from R2 & DB and marks cv_expired_at. */
export async function pruneExpiredCvs(nowIso = new Date().toISOString()) {
  const cutoff = new Date(Date.parse(nowIso) - CV_EXPIRE_DAYS * 864e5).toISOString();
  const { rows } = await q(`
    SELECT user_id, cv_storage_key, COALESCE(cv_size, octet_length(cv_data), 0)::int AS bytes
    FROM user_profiles
    WHERE (cv_storage_key IS NOT NULL OR cv_data IS NOT NULL) AND cv_uploaded_at IS NOT NULL AND cv_uploaded_at <= $1
  `, [cutoff]);
  let deleted = 0;
  let freedBytes = 0;
  for (const row of rows) {
    if (row.cv_storage_key) {
      try {
        await deleteObject(row.cv_storage_key);
      } catch (err) {
        console.error(`[cleanup] failed to delete R2 CV for ${row.user_id}: ${err.message}`);
        continue; // retry next week rather than orphaning the R2 object
      }
    }
    await q(`UPDATE user_profiles SET cv_name = NULL, cv_mime = NULL, cv_data = NULL, cv_storage_key = NULL, cv_size = NULL,
      cv_text = NULL, cv_uploaded_at = NULL, cv_expired_at = $2, updated_at = $2 WHERE user_id = $1`, [row.user_id, nowIso]);
    deleted += 1;
    freedBytes += Number(row.bytes ?? 0);
  }
  return { deleted, freedBytes };
}

/** Keeps only catalogue skills with a known level from what the AI suggested. */
export function cleanDraftSkills(list) {
  return (Array.isArray(list) ? list : []).filter((s) => BY_ID.has(s?.id)).map((s) => ({ id: s.id, level: LEVELS[s.level] ? s.level : 'good' }));
}

const ANSWER_TEXT = {
  years: { '0-1': 'under 1 year', '1-3': '1-3 years', '3-5': '3-5 years', '5-10': '5-10 years', '10+': 'over 10 years' },
  english: { basic: 'basic', reading: 'reads and writes well', conversational: 'conversational', fluent: 'fluent' },
  workTypes: { project: 'fixed-price projects', hourly: 'hourly freelance', parttime: 'part-time remote', fulltime: 'full-time remote' },
};

/** The text the AI reads about a user: skills, quiz answers, what they wrote, and their CV text. */
export function profileText(profile, user) {
  const skills = resolveSkills(profile).map((s) => `${s.label} (${s.weight >= LEVELS.main ? 'main skill' : s.weight >= LEVELS.good ? 'good' : 'some experience'})`);
  const a = profile.answers ?? {};
  return [
    `Name: ${user.name || '(not given)'}`,
    'Based in Vietnam (GMT+7).',
    skills.length ? `Skills: ${skills.join(', ')}` : '',
    a.years ? `Experience: ${ANSWER_TEXT.years[a.years] ?? a.years}` : '',
    a.english ? `English: ${ANSWER_TEXT.english[a.english] ?? a.english}` : '',
    Array.isArray(a.workTypes) && a.workTypes.length ? `Looking for: ${a.workTypes.map((w) => ANSWER_TEXT.workTypes[w] ?? w).join(', ')}` : '',
    a.hourlyRate ? `Expected rate: about $${a.hourlyRate}/hour` : '',
    profile.summary ? `About me:\n${profile.summary}` : '',
    profile.cv_text ? `CV:\n${profile.cv_text.slice(0, 12000)}` : '',
  ].filter(Boolean).join('\n\n');
}

// ---- Moving the single-user data to the owner's account, once ----

/**
 * The tool started single-user: job statuses, AI scores and apply kits are on
 * the jobs table, skills in config.json, the profile in profile.md. The first
 * admin to open the new app gets all of it, so nothing is lost.
 */
let legacyClaimed = false;

export async function claimLegacyData(user, config, getMeta, setMeta) {
  if (legacyClaimed) return false;
  if (await getMeta('legacyOwner')) {
    legacyClaimed = true;
    return false;
  }
  await setMeta('legacyOwner', { userId: user.id, at: now() });
  legacyClaimed = true;
  const { rowCount } = await q(`
    INSERT INTO user_jobs (user_id, job_id, status, ai_score, ai_reason, ai_flags, ai_scam, ai_checked_at, apply_kit, notified, updated_at)
    SELECT $1, id, status, ai_score, ai_reason, ai_flags, ai_scam, ai_checked_at, apply_kit, TRUE, $2 FROM jobs
    WHERE status <> 'new' OR ai_checked_at IS NOT NULL OR apply_kit IS NOT NULL
    ON CONFLICT (user_id, job_id) DO NOTHING
  `, [user.id, now()]);
  const existing = await getProfile(user.id);
  if (!existing.updated_at) {
    const legacy = readProfile();
    await saveProfile(user.id, {
      skills: config.skills.map((s) => ({ label: s.label, weight: s.weight, terms: s.terms, ...(s.requireAny ? { requireAny: s.requireAny } : {}) })),
      excludeTerms: config.excludeTitleTerms.map((t) => t.trim()).filter((t) => !GLOBAL_EXCLUDE.includes(t)),
      summary: legacy.startsWith('(no profile') ? '' : legacy,
      minBudgetUsd: config.minBudgetUsd,
      regionOnly: true,
    });
  }
  console.log(`[accounts] legacy data moved to the first admin account (${rowCount} jobs with a status or AI result)`);
  return true;
}
