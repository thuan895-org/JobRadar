const R = new URL('../src/', import.meta.url).href;
const { initDb, pool, deleteStaleJobs } = await import(R + 'db.js');
const { createUser, deleteUser } = await import(R + 'accounts.js');
const { saveProfile } = await import(R + 'profiles.js');
const { clientIp, limiter } = await import(R + 'http.js');
const { checkoutInfo } = await import(R + 'billing.js');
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
await pool.query(`INSERT INTO jobs (id, source, title, url, first_seen, last_seen, flag) VALUES ('jobradar:emp123456789','JobRadar','Emp job','https://x/e',$1,$1,'verified')`, [fresh]);
await pool.query(`INSERT INTO job_posts (id, employer_id, title, company, description, kind, status, job_id, created_at, updated_at) VALUES ('emp123456789',$1,'Emp job','Acme','desc','Full-time remote','approved','jobradar:emp123456789',$2,$2)`, [u.id, fresh]);
await pool.query(`INSERT INTO ai_usage (kind, model, user_id, input_tokens, output_tokens, at) VALUES ('score','m',$1,10,5,$2)`, [u.id, fresh]);
await saveProfile(u.id, { skills: [{ id: 'web', level: 'main' }] });
const deleted = await deleteStaleJobs(60);
const left = (await pool.query(`SELECT id FROM jobs ORDER BY id`)).rows.map((r) => r.id);
check('cleanup deletes the old unsaved job only', deleted === 1 && left.includes('old-saved') && !left.includes('old-plain'));
await deleteUser(u.id);
const rows = async (t) => Number((await pool.query(`SELECT COUNT(*)::int AS n FROM ${t} WHERE user_id = $1`, [u.id])).rows[0].n);
const empJobFlag = (await pool.query(`SELECT flag FROM jobs WHERE id = 'jobradar:emp123456789'`)).rows[0]?.flag;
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

console.log(`\n${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
