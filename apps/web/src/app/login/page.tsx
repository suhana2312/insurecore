'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { z } from 'zod';
import { ApiError, type UserRole } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Email address is required').email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
  rememberMe: z.boolean(),
});

// One-click synthetic sandbox roles (calls backend /auth/demo-login — zero hardcoded passwords in client code)
const DEMO_ROLE_CARDS: Array<{ role: UserRole; label: string; email: string }> = [
  { role: 'policyholder', label: 'Policyholder', email: 'alice@insurecore.test' },
  { role: 'insurance_agent', label: 'Insurance Agent', email: 'agent@insurecore.test' },
  { role: 'underwriter', label: 'Underwriter', email: 'underwriter@insurecore.test' },
  { role: 'claims_officer', label: 'Claims Officer', email: 'claims@insurecore.test' },
  { role: 'finance_officer', label: 'Finance Officer', email: 'finance@insurecore.test' },
  { role: 'administrator', label: 'Administrator', email: 'admin@insurecore.test' },
];

export default function LoginPage() {
  const { user, ready, login, demoLogin } = useAuth();
  const router = useRouter();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [demoLoadingRole, setDemoLoadingRole] = useState<UserRole | null>(null);

  const handleDemoSignIn = async (role: UserRole, label: string) => {
    setError(null);
    setSuccess(null);
    setFieldErrors({});
    setDemoLoadingRole(role);
    try {
      const result = await demoLogin(role);
      setSuccess(`Signed in as demo ${label}. Redirecting to your dashboard…`);
      router.replace(result.redirectTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Demo sign-in failed for ${label}.`);
    } finally {
      setDemoLoadingRole(null);
    }
  };

  // Redirect authenticated users to their role-specific dashboard
  useEffect(() => {
    if (ready && user) {
      const target =
        user.role === 'policyholder'
          ? '/'
          : user.role === 'claims_officer'
            ? '/claims'
            : user.role === 'insurance_agent' || user.role === 'underwriter'
              ? '/quotes'
              : '/admin';
      router.replace(target);
    }
  }, [ready, user, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setFieldErrors({});

    const parsed = loginSchema.safeParse({ email, password, rememberMe });
    if (!parsed.success) {
      const nextErrors: { email?: string; password?: string } = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === 'email' && !nextErrors.email) nextErrors.email = issue.message;
        if (issue.path[0] === 'password' && !nextErrors.password) nextErrors.password = issue.message;
      }
      setFieldErrors(nextErrors);
      setError('Please correct the highlighted fields and try again.');
      return;
    }

    setLoading(true);
    try {
      const result = await login(parsed.data.email, parsed.data.password, parsed.data.rememberMe);
      setSuccess(`Welcome back, ${result.user.fullName}. Redirecting to your dashboard…`);
      router.replace(result.redirectTo);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setError('Too many sign-in attempts. Please wait a few minutes and try again.');
        } else if (err.status === 423) {
          setError(err.message);
        } else if (err.details?.length) {
          const mapped: { email?: string; password?: string } = {};
          for (const d of err.details) {
            if (d.path === 'email') mapped.email = d.message;
            if (d.path === 'password') mapped.password = d.message;
          }
          setFieldErrors(mapped);
          setError(err.message);
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to reach the authentication server. Please verify the API is running.');
      }
    } finally {
      setLoading(false);
    }
  };

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 text-sm text-sky-100">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking session…
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-950 via-brand-900 to-slate-900 px-4 py-8 sm:px-6">
      <div className="grid w-full max-w-5xl overflow-hidden rounded-2xl border border-white/10 bg-white shadow-2xl md:grid-cols-12">
        {/* Left brand panel */}
        <div className="flex flex-col justify-between bg-slate-900 p-8 text-white md:col-span-5 lg:p-10">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-600 shadow-lg shadow-brand-900/40">
                <Activity className="h-6 w-6 text-white" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight">InsureCore</h1>
                <p className="text-xs font-medium text-sky-300/90">Digital Insurance Platform</p>
              </div>
            </div>

            <h2 className="mt-10 text-2xl font-bold leading-snug tracking-tight lg:text-3xl">
              Secure Policy, Underwriting &amp; Claims Portal
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Sign in to access your role-specific workspace backed by HttpOnly session cookies, CSRF
              protection, brute-force lockout, and immutable audit logging.
            </p>

            <ul className="mt-8 space-y-3 text-xs text-slate-300">
              <li className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>6 RBAC roles with backend-enforced authorization</span>
              </li>
              <li className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>Rotating refresh tokens with reuse-detection revocation</span>
              </li>
              <li className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                <span>Idempotent claims approval &amp; settlement invariants</span>
              </li>
            </ul>
          </div>

          <div className="mt-10 flex items-start gap-2.5 rounded-xl border border-white/10 bg-white/5 p-3.5 text-xs text-slate-300">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            <span>
              Synthetic evaluation environment only. Passwords are bcrypt-hashed in PostgreSQL and never
              stored in plain text.
            </span>
          </div>
        </div>

        {/* Right form panel */}
        <div className="flex flex-col justify-center p-6 sm:p-8 md:col-span-7 lg:p-10">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">Sign in to your account</h2>
            <p className="mt-1.5 text-sm text-slate-500">
              Enter your registered email and password. You will be redirected to your assigned role dashboard.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
            <div>
              <label htmlFor="email" className="label">
                Email address
              </label>
              <div className="relative">
                <Mail
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="email"
                  name="email"
                  type="email"
                  className={`input pl-9 ${fieldErrors.email ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-100' : ''}`}
                  placeholder="you@insurecore.test"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                  }}
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? 'email-error' : undefined}
                  required
                />
              </div>
              {fieldErrors.email && (
                <p id="email-error" className="mt-1 text-xs font-medium text-rose-600">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label htmlFor="password" className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Password
                </label>
                <Link
                  href="/forgot-password"
                  className="text-xs font-semibold text-brand-700 hover:text-brand-800 hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  className={`input pl-9 pr-10 ${fieldErrors.password ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-100' : ''}`}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
                  }}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'password-error' : undefined}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {fieldErrors.password && (
                <p id="password-error" className="mt-1 text-xs font-medium text-rose-600">
                  {fieldErrors.password}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-600">
                <input
                  id="rememberMe"
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-brand-700 focus:ring-brand-600"
                />
                Remember me for 30 days
              </label>
              <Link href="/register" className="text-xs font-semibold text-slate-600 hover:text-brand-700 hover:underline">
                New policyholder? Register
              </Link>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {success && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{success}</span>
              </div>
            )}

            <button type="submit" disabled={loading} className="btn-primary w-full py-2.5 text-sm font-semibold">
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                'Sign In'
              )}
            </button>
          </form>

          {/* One-click backend-controlled sandbox demo login (zero hardcoded passwords) */}
          <div className="mt-7 border-t border-slate-200 pt-5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                One-Click Demo Access (All 6 Roles)
              </p>
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                Sandbox Instant Sign-In
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {DEMO_ROLE_CARDS.map((acct) => {
                const isBusy = demoLoadingRole === acct.role;
                return (
                  <button
                    key={acct.role}
                    type="button"
                    disabled={loading || demoLoadingRole !== null}
                    onClick={() => handleDemoSignIn(acct.role, acct.label)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-left text-xs font-medium text-slate-800 transition hover:border-brand-600 hover:bg-brand-50 hover:text-brand-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600 disabled:opacity-60"
                  >
                    <div className="flex items-center justify-between gap-1 font-semibold">
                      <span>{acct.label}</span>
                      {isBusy && <Loader2 className="h-3 w-3 animate-spin text-brand-700" />}
                    </div>
                    <div className="truncate text-[10px] text-slate-500">{acct.email}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
