// Zero-dependency S3-compatible / Cloudflare R2 object storage client (AWS SigV4).
// Used for CV PDFs when R2_* env vars are set; otherwise CVs fall back to Postgres.
import { createHash, createHmac } from 'node:crypto';

const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

function cfg() {
  return {
    endpoint: (process.env.R2_ENDPOINT ?? '').trim().replace(/\/+$/, ''),
    bucket: (process.env.R2_BUCKET ?? '').trim(),
    accessKeyId: (process.env.R2_ACCESS_KEY_ID ?? '').trim(),
    secretAccessKey: (process.env.R2_SECRET_ACCESS_KEY ?? '').trim(),
    region: (process.env.R2_REGION ?? 'auto').trim() || 'auto',
  };
}

export function storageConfigured() {
  const c = cfg();
  return Boolean(c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey);
}

function encodeS3Path(pathname) {
  return pathname.split('/').map((seg) => encodeURIComponent(decodeURIComponent(seg)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
}

function objectUrl(key) {
  const { endpoint, bucket } = cfg();
  const cleanKey = String(key).replace(/^\/+/, '');
  return new URL(`${endpoint}/${encodeURIComponent(bucket)}/${cleanKey.split('/').map(encodeURIComponent).join('/')}`);
}

/** Signs an S3 / R2 HTTP request using AWS Signature Version 4. */
export function signAwsV4({ method, url, headers = {}, body = Buffer.alloc(0), now = new Date() }) {
  const { accessKeyId, secretAccessKey, region } = cfg();
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // YYYYMMDDTHHMMSSZ
  const dateStamp = iso.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const norm = {};
  for (const [k, v] of Object.entries(headers)) norm[k.toLowerCase()] = String(v).trim();
  norm.host = url.host;
  norm['x-amz-content-sha256'] = payloadHash;
  norm['x-amz-date'] = iso;

  const signedKeys = Object.keys(norm).sort();
  const canonicalHeaders = signedKeys.map((k) => `${k}:${norm[k]}\n`).join('');
  const signedHeaders = signedKeys.join(';');
  const canonicalQuery = [...url.searchParams.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  const canonicalRequest = [method.toUpperCase(), encodeS3Path(url.pathname), canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', iso, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    ...norm,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export async function putObject(key, data, contentType = 'application/pdf') {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const url = objectUrl(key);
  const headers = signAwsV4({ method: 'PUT', url, headers: { 'content-type': contentType }, body });
  const res = await fetch(url, { method: 'PUT', headers, body, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`R2 PUT ${res.status}`);
}

export async function getObject(key) {
  const url = objectUrl(key);
  const headers = signAwsV4({ method: 'GET', url });
  const res = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(30000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`R2 GET ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteObject(key) {
  if (!key || !storageConfigured()) return;
  const url = objectUrl(key);
  const headers = signAwsV4({ method: 'DELETE', url });
  const res = await fetch(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok && res.status !== 404) throw new Error(`R2 DELETE ${res.status}`);
}
