// Lightweight per-user Stale-While-Revalidate cache for the default "Mới" feed.
// Gives returning users an instant 0ms paint while fresh jobs load in the background.
const PREFIX = 'njd_feed_cache_v1:';
const MAX_AGE_MS = 24 * 3600 * 1000;
const MAX_ITEMS = 30;

export function readFeedCache<T>(userId: string | null | undefined, nowMs = Date.now()): T | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
    if (!parsed?.savedAt || !parsed.data || nowMs - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(PREFIX + userId);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeFeedCache<T extends { jobs: { description?: string }[] }>(userId: string | null | undefined, data: T, nowMs = Date.now()) {
  if (!userId) return;
  try {
    const compact: T = {
      ...data,
      jobs: data.jobs.slice(0, MAX_ITEMS).map((j) => ({ ...j, description: (j.description ?? '').slice(0, 600) })),
    };
    localStorage.setItem(PREFIX + userId, JSON.stringify({ savedAt: nowMs, data: compact }));
  } catch { /* storage quota or private mode */ }
}

export function clearFeedCache(userId?: string | null) {
  try {
    if (userId) {
      localStorage.removeItem(PREFIX + userId);
      return;
    }
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
  } catch { /* private mode */ }
}
