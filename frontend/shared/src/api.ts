/** Talking to the NewJobDay server from either app. Cookies carry the login. */

export type User = {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'admin';
  emailVerified: boolean;
  hasPassword: boolean;
  googleLinked: boolean;
  needsConsent: boolean;
  plan: 'trial' | 'pro' | 'free';
  proFeatures: boolean;
  trialEndsAt: string | null;
  proUntil: string | null;
  telegramLinked: boolean;
  createdAt: string;
  lastLoginAt: string | null;
};

export type PublicConfig = {
  googleEnabled: boolean;
  emailEnabled: boolean;
  termsVersion: string;
  operatorName: string;
  contactEmail: string;
  priceVnd: number;
  billingMode: string;
  telegramChannel: string;
  adsenseClient: string;
  adsenseFeedSlot: string;
  recentPosts?: { slug: string; title: string }[];
  adminUrl?: string;
  siteUrl?: string;
};

const viteEnv = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {});
const trimSlash = (u?: string) => (u ?? '').trim().replace(/\/+$/, '');

/** Optional decoupled origins injected at build time (empty = monolith same-origin mode). */
export const API_BASE = trimSlash(viteEnv.VITE_API_BASE);
export const SITE_URL = trimSlash(viteEnv.VITE_SITE_URL);
export const CLIENT_URL = trimSlash(viteEnv.VITE_CLIENT_URL) || '/app';
export const ADMIN_URL = trimSlash(viteEnv.VITE_ADMIN_URL) || '/admin/';

export function joinUrl(base: string, path: string): string {
  const b = trimSlash(base);
  const p = path.startsWith('/') ? path : `/${path}`;
  return b ? `${b}${p}` : p;
}

export const apiUrl = (path: string) => joinUrl(API_BASE, path);
export const apiCredentials = (): RequestCredentials => (API_BASE ? 'include' : 'same-origin');
export const siteUrl = (path: string, fallbackBase?: string) => joinUrl(SITE_URL || fallbackBase || '', path);
export const clientAppUrl = (path = '/') => joinUrl(CLIENT_URL, path);

/** Days left until an ISO date, at least 0. */
export const daysLeft = (iso: string | null) => (iso ? Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 864e5)) : 0);

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ERROR_TEXT: Record<string, string> = {
  pro_required: 'Tính năng này dành cho gói Pro. Hãy nâng cấp trong mục Gói dịch vụ.',
  consent_required: 'Vui lòng đồng ý Điều khoản sử dụng để tiếp tục.',
  'login required': 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
};

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

/** JSON in, JSON out. Throws ApiError with the server's (Vietnamese) message. */
export async function api<T>(path: string, options: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 90000);
  const signal = options.signal
    ? (typeof AbortSignal.any === 'function' ? AbortSignal.any([options.signal, timeout]) : options.signal)
    : timeout;
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: options.body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: apiCredentials(),
      signal,
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    if ((err as Error).name === 'TimeoutError' || timeout.aborted) throw new ApiError(0, 'Server phản hồi quá chậm. Thử lại sau ít phút (máy chủ có thể đang khởi động).');
    throw new ApiError(0, 'Không kết nối được server. Kiểm tra mạng rồi thử lại.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) onUnauthorized?.();
    const raw = typeof data.error === 'string' ? data.error : '';
    throw new ApiError(res.status, ERROR_TEXT[raw] ?? (raw || `Lỗi ${res.status}`), raw || undefined);
  }
  return data as T;
}

export async function serverHealthy(): Promise<boolean> {
  try {
    const res = await fetch(apiUrl('/healthz'));
    return res.ok;
  } catch {
    return false;
  }
}
