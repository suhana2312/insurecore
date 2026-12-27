'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Activity, AlertCircle, Loader2 } from 'lucide-react';
import { z } from 'zod';
import { apiFetch, type SessionUser } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required'),
  email: z.string().trim().email('Enter a valid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Include an uppercase letter')
    .regex(/[a-z]/, 'Include a lowercase letter')
    .regex(/[0-9]/, 'Include a number')
    .regex(/[^A-Za-z0-9]/, 'Include a special character'),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  phone: z.string().trim().min(7, 'Phone is required'),
  addressLine: z.string().trim().min(3, 'Address is required'),
  city: z.string().trim().min(2, 'City is required'),
  state: z.string().trim().min(2, 'State is required'),
  postalCode: z.string().trim().min(3, 'Postal code is required'),
});

export default function RegisterPage() {
  const { setAuthenticatedSession } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    password: '',
    dateOfBirth: '1995-05-15',
    phone: '',
    addressLine: '',
    city: '',
    state: '',
    postalCode: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const setField = (k: keyof typeof form, v: string) => setForm((p) => ({ ...p, [k]: v }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = registerSchema.safeParse(form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Check your inputs');
      return;
    }
    setLoading(true);
    try {
      // Never sends a role field — backend strictly assigns 'policyholder'
      const res = await apiFetch<{ user: SessionUser; accessToken: string; csrfToken?: string; redirectTo?: string }>(
        '/auth/register',
        { method: 'POST', body: JSON.stringify(parsed.data) }
      );
      setAuthenticatedSession(res.user, res.accessToken, res.csrfToken ?? null);
      router.replace(res.redirectTo || '/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-950 via-brand-900 to-slate-900 px-4 py-8">
      <div className="w-full max-w-2xl rounded-2xl bg-white p-8 shadow-2xl">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-700 text-white">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Create Policyholder Account</h1>
            <p className="text-xs text-slate-500">New self-registered accounts are assigned the Policyholder role only.</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 grid gap-4 sm:grid-cols-2" noValidate>
          <div className="sm:col-span-2">
            <label htmlFor="reg-name" className="label">Full Name</label>
            <input id="reg-name" className="input" value={form.fullName} onChange={(e) => setField('fullName', e.target.value)} required />
          </div>
          <div>
            <label htmlFor="reg-email" className="label">Email</label>
            <input id="reg-email" type="email" className="input" value={form.email} onChange={(e) => setField('email', e.target.value)} required />
          </div>
          <div>
            <label htmlFor="reg-pwd" className="label">Password</label>
            <input id="reg-pwd" type="password" className="input" autoComplete="new-password" value={form.password} onChange={(e) => setField('password', e.target.value)} required />
          </div>
          <div>
            <label htmlFor="reg-dob" className="label">Date of Birth</label>
            <input id="reg-dob" type="date" className="input" value={form.dateOfBirth} onChange={(e) => setField('dateOfBirth', e.target.value)} required />
          </div>
          <div>
            <label htmlFor="reg-phone" className="label">Phone</label>
            <input id="reg-phone" className="input" placeholder="+1-555-0199" value={form.phone} onChange={(e) => setField('phone', e.target.value)} required />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="reg-addr" className="label">Address</label>
            <input id="reg-addr" className="input" value={form.addressLine} onChange={(e) => setField('addressLine', e.target.value)} required />
          </div>
          <div>
            <label htmlFor="reg-city" className="label">City</label>
            <input id="reg-city" className="input" value={form.city} onChange={(e) => setField('city', e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="reg-state" className="label">State</label>
              <input id="reg-state" className="input" value={form.state} onChange={(e) => setField('state', e.target.value)} required />
            </div>
            <div>
              <label htmlFor="reg-zip" className="label">Postal Code</label>
              <input id="reg-zip" className="input" value={form.postalCode} onChange={(e) => setField('postalCode', e.target.value)} required />
            </div>
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 sm:col-span-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between pt-2 sm:col-span-2">
            <Link href="/login" className="text-xs font-semibold text-slate-600 hover:text-brand-700 hover:underline">
              Already have an account? Sign In
            </Link>
            <button type="submit" disabled={loading} className="btn-primary px-6 py-2.5">
              {loading ? <><Loader2 className="h-4 w-4 animate-spin" /> Creating…</> : 'Create Account'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
