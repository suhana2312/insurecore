'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Activity, AlertCircle, ArrowLeft, CheckCircle2, Loader2, Mail } from 'lucide-react';
import { z } from 'zod';
import { apiFetch } from '@/lib/api';

const schema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [sandboxLink, setSandboxLink] = useState<string | null>(null);
  const [sandboxNotice, setSandboxNotice] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSandboxLink(null);

    const parsed = schema.safeParse({ email });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Enter a valid email address');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{
        message: string;
        sandbox?: { sandboxResetUrl?: string; notice?: string };
      }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: parsed.data.email }),
      });
      setMessage(res.message);
      if (res.sandbox?.sandboxResetUrl) {
        setSandboxLink(res.sandbox.sandboxResetUrl);
        setSandboxNotice(res.sandbox.notice || null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process password reset request');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-950 via-brand-900 to-slate-900 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 shadow-2xl">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-700 text-white">
            <Activity className="h-5 w-5" aria-hidden="true" />
          </div>
          <span className="text-lg font-bold text-slate-900">InsureCore</span>
        </div>

        <h1 className="mt-6 text-xl font-bold text-slate-900">Forgot your password?</h1>
        <p className="mt-1.5 text-sm text-slate-500">
          Enter your email address and we will generate a time-limited, single-use reset link (valid for 30 minutes).
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
          <div>
            <label htmlFor="fp-email" className="label">Email address</label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="fp-email"
                type="email"
                className="input pl-9"
                placeholder="you@insurecore.test"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {message && (
            <div role="status" className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{message}</span>
              </div>
              {sandboxLink && (
                <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <p className="font-semibold">{sandboxNotice}</p>
                  <Link href={sandboxLink.replace(/^https?:\/\/[^/]+/, '')} className="mt-1 inline-block font-semibold text-brand-700 underline">
                    Open Sandbox Reset Link →
                  </Link>
                </div>
              )}
            </div>
          )}

          <button type="submit" disabled={loading} className="btn-primary w-full py-2.5">
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Sending reset link…
              </>
            ) : (
              'Send Reset Link'
            )}
          </button>
        </form>

        <div className="mt-6 text-center">
          <Link href="/login" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-brand-700">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Sign In
          </Link>
        </div>
      </div>
    </div>
  );
}
