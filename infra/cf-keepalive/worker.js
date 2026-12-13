// Cloudflare Worker (0đ) — keeps Render Free API warm every 10 minutes
// and optionally triggers /api/cron/scan once per hour if GitHub Actions scanner is off.
//
// Required Wrangler secret/var:
//   API_URL  (e.g. https://api.newjobday.com)
// Optional Wrangler secret/var:
//   TRIGGER_SCAN_CRON ("1" to call /api/cron/scan at minute 00 each hour)
//   CRON_SECRET       (must match CRON_SECRET on the API server)

export default {
  async fetch() {
    return new Response(JSON.stringify({ ok: true, service: 'newjobday-keepalive' }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  },

  async scheduled(event, env) {
    const base = String(env.API_URL ?? '').trim().replace(/\/+$/, '');
    if (!base) {
      console.error('[keepalive] API_URL is not configured');
      return;
    }

    const t0 = Date.now();
    try {
      const res = await fetch(`${base}/healthz`, {
        headers: { 'User-Agent': 'NewJobDay-KeepAlive/1.0' },
        signal: AbortSignal.timeout(25000),
      });
      await res.body?.cancel();
      console.log(`[keepalive] GET /healthz -> ${res.status} (${Date.now() - t0}ms)`);
    } catch (err) {
      console.error(`[keepalive] GET /healthz failed: ${err?.message || err}`);
    }

    const shouldScan = env.TRIGGER_SCAN_CRON === '1' && Boolean(env.CRON_SECRET);
    const minute = new Date(event.scheduledTime || Date.now()).getUTCMinutes();
    if (shouldScan && minute < 10) {
      try {
        const scanRes = await fetch(`${base}/api/cron/scan`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.CRON_SECRET}`,
            'User-Agent': 'NewJobDay-KeepAlive/1.0',
          },
          signal: AbortSignal.timeout(25000),
        });
        await scanRes.body?.cancel();
        console.log(`[keepalive] POST /api/cron/scan -> ${scanRes.status}`);
      } catch (err) {
        console.error(`[keepalive] POST /api/cron/scan failed: ${err?.message || err}`);
      }
    }
  },
};
