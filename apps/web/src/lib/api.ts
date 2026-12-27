export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:4000/api/v1';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId?: string;
  public readonly details?: Array<{ path: string; message: string }>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    details?: Array<{ path: string; message: string }>
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export type UserRole =
  | 'policyholder'
  | 'insurance_agent'
  | 'underwriter'
  | 'claims_officer'
  | 'finance_officer'
  | 'administrator';

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export function getDashboardRouteForRole(role: UserRole): string {
  switch (role) {
    case 'policyholder':
      return '/';
    case 'insurance_agent':
    case 'underwriter':
      return '/quotes';
    case 'claims_officer':
      return '/claims';
    case 'finance_officer':
    case 'administrator':
      return '/admin';
    default:
      return '/';
  }
}

// Keep short-lived access token in memory only (refresh token lives in an HttpOnly cookie set by the API).
let memoryAccessToken: string | null = null;
let memoryCsrfToken: string | null = null;

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export function getCsrfToken(): string | null {
  return readCookie('insurecore_csrf') || memoryCsrfToken;
}

export function setAccessSession(accessToken: string | null, csrfToken?: string | null): void {
  memoryAccessToken = accessToken;
  if (csrfToken !== undefined) {
    memoryCsrfToken = csrfToken;
  }
}

export function clearAccessSession(): void {
  memoryAccessToken = null;
  memoryCsrfToken = null;
}

let refreshingPromise: Promise<{ accessToken: string; user: SessionUser; redirectTo: string } | null> | null = null;

export async function refreshSessionViaCookie(): Promise<{
  accessToken: string;
  user: SessionUser;
  redirectTo: string;
} | null> {
  if (refreshingPromise) return refreshingPromise;
  refreshingPromise = (async () => {
    const csrf = getCsrfToken();
    if (!csrf) return null;
    try {
      const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrf,
        },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        clearAccessSession();
        return null;
      }
      const data = await res.json();
      setAccessSession(data.accessToken, data.csrfToken ?? null);
      return {
        accessToken: data.accessToken as string,
        user: data.user as SessionUser,
        redirectTo: (data.redirectTo as string) || getDashboardRouteForRole(data.user.role),
      };
    } catch {
      return null;
    } finally {
      refreshingPromise = null;
    }
  })();
  return refreshingPromise;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
  retry = true
): Promise<T> {
  const isFormData = options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { 'content-type': 'application/json' }),
    ...(memoryAccessToken ? { authorization: `Bearer ${memoryAccessToken}` } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers,
  });

  if (
    res.status === 401 &&
    retry &&
    !path.startsWith('/auth/login') &&
    !path.startsWith('/auth/refresh') &&
    !path.startsWith('/auth/register') &&
    !path.startsWith('/auth/forgot-password') &&
    !path.startsWith('/auth/reset-password')
  ) {
    const refreshed = await refreshSessionViaCookie();
    if (refreshed) {
      return apiFetch<T>(path, options, false);
    }
  }

  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }

  if (!res.ok) {
    const errObj = body.error as
      | { code?: string; message?: string; requestId?: string; details?: Array<{ path: string; message: string }> }
      | undefined;
    throw new ApiError(
      res.status,
      errObj?.code || 'REQUEST_FAILED',
      errObj?.message || `Request failed with status ${res.status}`,
      errObj?.requestId,
      errObj?.details
    );
  }

  return body as T;
}

export function formatMoney(value: string | number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '$0.00';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return String(value).slice(0, 10);
}
