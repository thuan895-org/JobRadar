const R = new URL('../src/', import.meta.url).href;
const { initDb, pool, deleteStaleJobs, consumeDailyQuota, consumeDailyItemQuota, pruneMaintenance, aiCandidates } = await import(R + 'db.js');
const { createUser, deleteUser } = await import(R + 'accounts.js');
const { saveProfile } = await import(R + 'profiles.js');
const { clientIp, limiter } = await import(R + 'http.js');
const { checkoutInfo } = await import(R + 'billing.js');
const { tag } = await import(R + 'sources.js');
const { feed, warmFeed, warmDescriptions } = await import(R + 'routes-feed.js');
const { loadConfig } = await import(R + 'util.js');
await initDb();
const checks = [];
const check = (name, ok) => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };
const old = new Date(Date.now() - 90 * 864e5).toISOString();
for (const id of ['old-saved', 'old-plain']) {
  await pool.query(`INSERT INTO jobs (id, source, title, url, first_seen, last_seen) VALUES ($1,'x',$1,'https://x/'||$1,$2,$2)`, [id, old]);
}
const u = await createUser({ email: 'u@test.vn', name: 'U', acceptTerms: true });
await pool.query(`INSERT INTO user_jobs (user_id, job_id, status, updated_at) VALUES ($1,'old-saved','saved',$2)`, [u.id, old]);
const fresh = new Date().toISOString();
await pool.query(`INSERT INTO jobs (id, source, title, url, first_seen, last_seen, flag) VALUES ('newjobday:emp123456789','NewJobDay','Emp job','https://x/e',$1,$1,'verified')`, [fresh]);
await pool.query(`INSERT INTO job_posts (id, employer_id, title, company, description, kind, status, job_id, created_at, updated_at) VALUES ('emp123456789',$1,'Emp job','Acme','desc','Full-time remote','approved','newjobday:emp123456789',$2,$2)`, [u.id, fresh]);
await pool.query(`INSERT INTO ai_usage (kind, model, user_id, input_tokens, output_tokens, at) VALUES ('score','m',$1,10,5,$2)`, [u.id, fresh]);
await saveProfile(u.id, { skills: [{ id: 'web', level: 'main' }] });
const deleted = await deleteStaleJobs(60);
const left = (await pool.query(`SELECT id FROM jobs ORDER BY id`)).rows.map((r) => r.id);
check('cleanup deletes the old unsaved job only', deleted === 1 && left.includes('old-saved') && !left.includes('old-plain'));
await deleteUser(u.id);
const rows = async (t) => Number((await pool.query(`SELECT COUNT(*)::int AS n FROM ${t} WHERE user_id = $1`, [u.id])).rows[0].n);
const empJobFlag = (await pool.query(`SELECT flag FROM jobs WHERE id = 'newjobday:emp123456789'`)).rows[0]?.flag;
const usageLeft = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM ai_usage WHERE user_id IS NULL`)).rows[0].n);
check('deleting the account removes their job states, profile, closes employer jobs and anonymizes ai_usage', (await rows('user_jobs')) === 0 && (await rows('user_profiles')) === 0 && empJobFlag === 'closed' && usageLeft === 1);

// clientIp ignores spoofed leading X-Forwarded-For entries
const ip1 = clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }, socket: { remoteAddress: '10.0.0.1' } });
check('clientIp picks proxy-appended IP, ignoring spoofed leading value', ip1 === '203.0.113.9');
const lim = limiter(2, 60000, 3);
for (let i = 0; i < 10; i++) lim.hit(`ip-${i}`);
check('limiter enforces per-key cap and stays bounded', lim.hit('k') && lim.hit('k') && !lim.hit('k'));

// Live checkout QR URL generation
process.env.BILLING_MODE = 'live';
process.env.BANK_NAME = 'MB Bank';
process.env.BANK_ACCOUNT = '0123 4567 89';
process.env.BANK_HOLDER = 'NGUYEN VAN A';
delete process.env.BANK_BIN;
check('live checkout without BANK_BIN returns qrUrl = null (no fake QR)', checkoutInfo(u).qrUrl === null);
process.env.BANK_BIN = 'MB';
const live = checkoutInfo(u);
check('live checkout with BANK_BIN builds VietQR image URL', live.qrUrl?.startsWith('https://img.vietqr.io/image/MB-0123456789-compact2.png?') && live.qrUrl.includes(`addInfo=${live.transferNote}`));

// Persistent daily quotas (survive Render restarts)
const qUser = await createUser({ email: 'quota@test.vn', name: 'Quota', acceptTerms: true });
check('consumeDailyQuota enforces exact daily cap in Postgres',
  (await consumeDailyQuota(qUser.id, 'cv', 2, '2026-12-06')) === true
  && (await consumeDailyQuota(qUser.id, 'cv', 2, '2026-12-06')) === true
  && (await consumeDailyQuota(qUser.id, 'cv', 2, '2026-12-06')) === false
  && (await consumeDailyQuota(qUser.id, 'cv', 2, '2026-12-07')) === true);
check('consumeDailyItemQuota allows repeats of same job and caps distinct jobs',
  (await consumeDailyItemQuota(qUser.id, 'free_highlights', 'j1', 2, '2026-12-06')) === true
  && (await consumeDailyItemQuota(qUser.id, 'free_highlights', 'j1', 2, '2026-12-06')) === true
  && (await consumeDailyItemQuota(qUser.id, 'free_highlights', 'j2', 2, '2026-12-06')) === true
  && (await consumeDailyItemQuota(qUser.id, 'free_highlights', 'j3', 2, '2026-12-06')) === false);

// Maintenance pruning removes expired sessions, old tokens, old daily_usage and >90d ai_usage
const past = '2020-01-01T00:00:00.000Z';
const future = '2099-01-01T00:00:00.000Z';
await pool.query(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('exp-s',$1,$2,$2),('live-s',$1,$2,$3)`, [qUser.id, past, future]);
await pool.query(`INSERT INTO user_tokens (token_hash, user_id, kind, expires_at, used_at) VALUES ('exp-t',$1,'verify',$2,NULL),('used-t',$1,'verify',$3,$2),('live-t',$1,'verify',$3,NULL)`, [qUser.id, past, future]);
await pool.query(`INSERT INTO daily_usage (day, kind, user_id, count) VALUES ('2020-01-01','cv',$1,1)`, [qUser.id]);
await pool.query(`INSERT INTO ai_usage (at, kind, model, user_id, input_tokens, output_tokens) VALUES ($1,'score','m',$2,1,1),($3,'score','m',$2,1,1)`, [past, qUser.id, fresh]);
const pruned = await pruneMaintenance();
const liveSessions = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM sessions WHERE token_hash = 'live-s'`)).rows[0].n);
const liveTokens = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM user_tokens WHERE token_hash = 'live-t'`)).rows[0].n);
check('pruneMaintenance removes expired/used rows and keeps live rows',
  pruned.sessions === 1 && pruned.tokens === 2 && pruned.dailyUsage === 1 && pruned.aiUsage === 1 && liveSessions === 1 && liveTokens === 1);

// aiCandidates skips scam/closed jobs and RSS tag() handles attributes
await pool.query(`INSERT INTO jobs (id, source, title, url, score, first_seen, last_seen, region_ok, flag)
  VALUES ('cand-ok','x','ok','https://x/1',50,$1,$1,TRUE,NULL),('cand-scam','x','scam','https://x/2',90,$1,$1,TRUE,'scam'),('cand-closed','x','closed','https://x/3',90,$1,$1,TRUE,'closed')`, [fresh]);
const cands = (await aiCandidates({ minScore: 20, limit: 10 })).map((j) => j.id);
check('aiCandidates excludes scam and closed jobs', cands.includes('cand-ok') && !cands.includes('cand-scam') && !cands.includes('cand-closed'));
check('RSS tag() parses elements with attributes and CDATA', tag('<item><guid isPermaLink="false"><![CDATA[abc-123]]></guid></item>', 'guid') === 'abc-123');

// Regression: feed() must never throw when rows.length > scoreCache per-user limit
await pool.query(`
  INSERT INTO jobs (id, source, title, url, description, location, first_seen, last_seen, posted_at, region_ok)
  SELECT 'big-' || g, 'Remote OK', 'React job ' || g, 'https://x/' || g, 'react typescript frontend', 'Anywhere', $1, $1, $1, TRUE
  FROM generate_series(1, 200) g
`, [fresh]);
const bigFeed = await feed(qUser, new URLSearchParams('tab=new&minScore=-999'), loadConfig(), { cacheLimit: 50 });
check('feed() handles rows exceeding scoreCache cap without crashing feedItem', bigFeed.jobs.length === 150 && bigFeed.total >= 200);

// Pre-warm runs in background and feed() joins inflight warm cleanly
const warmUser = await createUser({ email: 'warm@test.vn', name: 'Warm', acceptTerms: true });
const [, warmedFeed] = await Promise.all([
  warmFeed(warmUser, loadConfig()),
  feed(warmUser, new URLSearchParams('tab=new&minScore=-999'), loadConfig()),
]);
check('warmFeed() + concurrent feed() resolve cleanly with full scored results', warmedFeed.jobs.length === 150 && warmedFeed.total >= 200);
check('warmDescriptions() pre-loads recent descriptions into shared RAM cache', (await warmDescriptions()) >= 200);

console.log(`\n${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
