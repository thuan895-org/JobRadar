// Tests for S3-compatible / Cloudflare R2 CV storage (AWS SigV4, upload, download, replace, delete, DB fallback).
const R = new URL('../src/', import.meta.url).href;
const { initDb, pool, consumeGlobalQuota } = await import(R + 'db.js');
const { createUser, deleteUser } = await import(R + 'accounts.js');
const { saveCv, getCv, clearCv, getProfile, cvRetentionInfo, pruneExpiredCvs } = await import(R + 'profiles.js');
const { storageConfigured, signAwsV4 } = await import(R + 'storage.js');
const { billingMode } = await import(R + 'billing.js');
const { clientIp } = await import(R + 'http.js');

await initDb();
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// 1. Off by default
delete process.env.R2_ENDPOINT;
delete process.env.R2_BUCKET;
delete process.env.R2_ACCESS_KEY_ID;
delete process.env.R2_SECRET_ACCESS_KEY;
check('storageConfigured() is false when R2_* env vars are absent', storageConfigured() === false);

// Legacy DB storage still works when R2 is off
const legacyUser = await createUser({ email: 'legacy-cv@test.vn', name: 'Legacy', acceptTerms: true });
const legacyBytes = Buffer.from('%PDF-1.4\nlegacy bytes\n%%EOF');
await saveCv(legacyUser.id, { name: 'legacy.pdf', mime: 'application/pdf', data: legacyBytes });
const legacyGot = await getCv(legacyUser.id);
check('without R2, CV is saved and read directly from Postgres', Buffer.from(legacyGot.cv_data).equals(legacyBytes));

// 2. Enable R2 with in-memory S3 mock
process.env.R2_ENDPOINT = 'https://acct.r2.cloudflarestorage.com';
process.env.R2_BUCKET = 'newjobday-cv';
process.env.R2_ACCESS_KEY_ID = 'AKIAEXAMPLE';
process.env.R2_SECRET_ACCESS_KEY = 'secret-example-key';
process.env.R2_REGION = 'auto';
check('storageConfigured() is true when R2_* env vars are set', storageConfigured() === true);

// 3. AWS SigV4 header format check
const signed = signAwsV4({
  method: 'PUT',
  url: new URL('https://acct.r2.cloudflarestorage.com/newjobday-cv/cv/u1/file.pdf'),
  headers: { 'content-type': 'application/pdf' },
  body: Buffer.from('hello'),
  now: new Date('2026-12-06T04:00:00Z'),
});
check('signAwsV4 produces valid AWS4-HMAC-SHA256 Authorization and x-amz headers',
  signed.authorization.startsWith('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261206/auto/s3/aws4_request, SignedHeaders=')
  && signed['x-amz-date'] === '20261206T040000Z'
  && /^[0-9a-f]{64}$/.test(signed['x-amz-content-sha256']));

// Mock fetch for R2 bucket operations
const bucket = new Map();
const prevFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.host === 'acct.r2.cloudflarestorage.com') {
    const auth = init.headers?.authorization || init.headers?.Authorization || '';
    if (!auth.startsWith('AWS4-HMAC-SHA256 ')) return new Response('Forbidden', { status: 403 });
    const key = u.pathname;
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'PUT') {
      bucket.set(key, Buffer.from(init.body));
      return new Response('', { status: 200 });
    }
    if (method === 'GET') {
      if (!bucket.has(key)) return new Response('Not Found', { status: 404 });
      return new Response(bucket.get(key), { status: 200, headers: { 'Content-Type': 'application/pdf' } });
    }
    if (method === 'DELETE') {
      bucket.delete(key);
      return new Response(null, { status: 204 });
    }
  }
  return prevFetch(url, init);
};

// 4. Legacy DB CV still readable even after R2 is turned on
const legacyAfterR2 = await getCv(legacyUser.id);
check('existing DB-stored CV remains readable after enabling R2', Buffer.from(legacyAfterR2.cv_data).equals(legacyBytes));

// 5. Upload -> stored in R2, cv_data in Postgres is NULL
const r2User = await createUser({ email: 'r2-cv@test.vn', name: 'R2', acceptTerms: true });
const pdf1 = Buffer.from('%PDF-1.4\nfirst r2 cv\n%%EOF');
await saveCv(r2User.id, { name: 'cv1.pdf', mime: 'application/pdf', data: pdf1 });
const row1 = (await pool.query('SELECT cv_data, cv_storage_key FROM user_profiles WHERE user_id = $1', [r2User.id])).rows[0];
check('saveCv uploads to R2 and keeps Postgres cv_data NULL', row1.cv_data === null && Boolean(row1.cv_storage_key) && bucket.size === 1, row1.cv_storage_key);

const got1 = await getCv(r2User.id);
check('getCv downloads exact bytes back from R2', got1?.cv_name === 'cv1.pdf' && Buffer.from(got1.cv_data).equals(pdf1));

// 6. Re-upload uses deterministic key (zero orphan race) and keeps only 1 object
const pdf2 = Buffer.from('%PDF-1.4\nsecond r2 cv\n%%EOF');
await Promise.all([
  saveCv(r2User.id, { name: 'cv2a.pdf', mime: 'application/pdf', data: pdf2 }),
  saveCv(r2User.id, { name: 'cv2.pdf', mime: 'application/pdf', data: pdf2 }),
]);
const row2 = (await pool.query('SELECT cv_storage_key FROM user_profiles WHERE user_id = $1', [r2User.id])).rows[0];
check('concurrent re-uploads use deterministic key with zero R2 orphans', row2.cv_storage_key === `cv/${r2User.id}/current.pdf` && bucket.size === 1);
const got2 = await getCv(r2User.id);
check('getCv returns the updated CV bytes', Buffer.from(got2.cv_data).equals(pdf2));

// 6b. Global R2 storage cap blocks uploads exceeding GLOBAL_CV_MAX_BYTES
process.env.GLOBAL_CV_MAX_BYTES = '40';
let capErr = null;
try {
  await saveCv(r2User.id, { name: 'too-big.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n' + 'x'.repeat(100)) });
} catch (err) {
  capErr = err;
}
delete process.env.GLOBAL_CV_MAX_BYTES;
check('saveCv enforces GLOBAL_CV_MAX_BYTES hard cap with 503', capErr?.status === 503);

// 6c. 11-month warning and 1-year weekly CV retention pruning
const daysAgo = (d) => new Date(Date.now() - d * 864e5).toISOString();
await pool.query('UPDATE user_profiles SET cv_uploaded_at = $2 WHERE user_id = $1', [r2User.id, daysAgo(340)]);
const warnInfo = cvRetentionInfo(await getProfile(r2User.id));
check('cvRetentionInfo warns user at 11+ months (expiring_soon)', warnInfo.cvStatus === 'expiring_soon' && warnInfo.cvDaysLeft > 0 && warnInfo.cvDaysLeft <= 26);

await pool.query('UPDATE user_profiles SET cv_uploaded_at = $2 WHERE user_id = $1', [r2User.id, daysAgo(370)]);
const pruned = await pruneExpiredCvs();
const expiredProfile = await getProfile(r2User.id);
const expiredInfo = cvRetentionInfo(expiredProfile);
check('pruneExpiredCvs deletes >365d CV from R2 & DB and sets cv_expired_at',
  pruned.deleted === 1 && bucket.size === 0 && expiredProfile.cv_name === null && expiredInfo.cvStatus === 'expired');

// Re-uploading clears cv_expired_at back to ok
await saveCv(r2User.id, { name: 'fresh.pdf', mime: 'application/pdf', data: pdf1 });
const freshInfo = cvRetentionInfo(await getProfile(r2User.id));
check('uploading a fresh CV clears expired status back to ok', freshInfo.cvStatus === 'ok' && freshInfo.cvExpiredAt === null && bucket.size === 1);

// 6d. Global quota cap, production billing fail-closed, and CF-Connecting-IP
check('consumeGlobalQuota enforces atomic system-wide limit',
  (await consumeGlobalQuota('test_cap', 2, '2099-01-01')) === true
  && (await consumeGlobalQuota('test_cap', 2, '2099-01-01')) === true
  && (await consumeGlobalQuota('test_cap', 2, '2099-01-01')) === false);

const prevRender = process.env.RENDER;
const prevBilling = process.env.BILLING_MODE;
delete process.env.BILLING_MODE;
process.env.RENDER = 'true';
check('billingMode() fails closed to live on Render when BILLING_MODE is unset', billingMode() === 'live');
if (prevRender === undefined) delete process.env.RENDER; else process.env.RENDER = prevRender;
if (prevBilling === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = prevBilling;

process.env.TRUST_CLOUDFLARE = '1';
check('clientIp() reads CF-Connecting-IP when TRUST_CLOUDFLARE=1',
  clientIp({ headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1, 10.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } }) === '203.0.113.9');
delete process.env.TRUST_CLOUDFLARE;

// 7. clearCv deletes from R2
await clearCv(r2User.id);
check('clearCv removes object from R2 and clears DB key', bucket.size === 0 && (await getCv(r2User.id)) === null);

// 8. deleteUser deletes R2 CV object (PDPD cleanup)
await saveCv(r2User.id, { name: 'cv3.pdf', mime: 'application/pdf', data: pdf1 });
check('re-uploaded CV before account delete is in R2', bucket.size === 1);
await deleteUser(r2User.id);
check('deleteUser removes user CV object from R2', bucket.size === 0);

console.log(`\n${checks.filter(Boolean).length}/${checks.length} checks passed`);
process.exit(checks.every(Boolean) ? 0 : 1);
