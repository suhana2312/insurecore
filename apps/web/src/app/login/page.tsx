'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Activity, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { useAuth } from '@/lib/auth';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

const DEMO_ACCOUNTS = [
  { role: 'Policyholder (Alice)', email: 'alice@insurecore.test' },
  { role: 'Insurance Agent', email: 'agent@insurecore.test' },
  { role: 'Underwriter', email: 'underwriter@insurecore.test' },
  { role: 'Claims Officer', email: 'claims@insurecore.test' },
  { role: 'Finance Officer', email: 'finance@insurecore.test' },
  { role: 'Administrator', email: 'admin@insurecore.test' },
];

export default function LoginPage() {
  const { login } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('alice@insurecore.test');
  const [password, setPassword] = useState('InsureCore!2026');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Invalid credentials');
      return;
    }
    setLoading(true);
    try {
      await login(parsed.data.email, parsed.data.password);
      router.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-900 via-brand-800 to-slate-900 p-6">
      <div className="grid w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl md:grid-cols-2">
        <div className="flex flex-col justify-between bg-slate-900 p-8 text-white">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600">
                <Activity className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold">InsureCore</h1>
                <p className="text-xs text-slate-400">Digital Insurance Platform</p>
              </div>
            </div>
            <h2 className="mt-8 text-2xl font-bold leading-snug">
              Policy, Underwriting &amp; Claims Control Center
            </h2>
            <p className="mt-3 text-sm text-slate-300">
              Role-based access, deterministic Decimal rating, idempotent claims settlement, signed document
              security, and immutable audit history.
            </p>
          </div>
          <div className="mt-8 flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 p-3 text-xs text-slate-300">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>Synthetic demonstration environment only. No real PII, medical, or payment data.</span>
          </div>
        </div>

        <div className="p-8">
          <h2 className="text-xl font-bold text-slate-900">Sign in to InsureCore</h2>
          <p className="mt-1 text-sm text-slate-500">Use your credentials or choose a synthetic cohort role below.</p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
            <div>
              <label htmlFor="email" className="label">Email</label>
              <input
                id="email"
                type="email"
                className="input"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="password" className="label">Password</label>
              <input
                id="password"
                type="password"
                className="input"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {error}
              </div>
            )}

            <button type="submit" disabled={loading} className="btn-primary w-full py-2.5">
              {loading ? 'Signing in…' : 'Sign In'}
            </button>
          </form>

          <div className="mt-6 border-t border-slate-200 pt-5">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Quick Demo Role Switcher
            </p>
            <div className="grid grid-cols-2 gap-2">
              {DEMO_ACCOUNTS.map((acct) => (
                <button
                  key={acct.email}
                  type="button"
                  onClick={() => {
                    setEmail(acct.email);
                    setPassword('InsureCore!2026');
                  }}
                  className={`rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition ${
                    email === acct.email
                      ? 'border-brand-600 bg-brand-50 text-brand-800'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {acct.role}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
