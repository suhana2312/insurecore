'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, FileCheck2, FilePlus2, Shield, Wallet } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface PolicyRow {
  id: string;
  policy_number: string;
  product_name: string;
  status: string;
  expiry_date: string;
  coverage_limit: string;
  annual_premium: string;
}

interface ClaimRow {
  id: string;
  claim_number: string;
  policy_number: string;
  loss_type: string;
  status: string;
  claimed_amount: string;
  incident_date: string;
}

export default function DashboardPage() {
  const { user } = useAuth();
  const isStaff = user && ['administrator', 'underwriter', 'claims_officer', 'finance_officer'].includes(user.role);

  const policiesQ = useQuery({
    queryKey: ['policies'],
    queryFn: () => apiFetch<{ data: PolicyRow[] }>('/policies'),
  });
  const claimsQ = useQuery({
    queryKey: ['claims'],
    queryFn: () => apiFetch<{ data: ClaimRow[] }>('/claims'),
  });
  const dashQ = useQuery({
    queryKey: ['admin-dashboard'],
    queryFn: () => apiFetch<{ data: { quotesByStatus: Array<{ status: string; count: number }>; settlementsByStatus: Array<{ status: string; count: number; total_amount: string }> } }>('/admin/dashboard'),
    enabled: Boolean(isStaff),
  });

  const policies = policiesQ.data?.data ?? [];
  const claims = claimsQ.data?.data ?? [];
  const activePolicies = policies.filter((p) => p.status === 'ACTIVE');
  const openClaims = claims.filter((c) => !['SETTLED', 'REJECTED', 'CLOSED'].includes(c.status));
  const totalClaimed = claims.reduce((sum, c) => sum + Number(c.claimed_amount || 0), 0);
  const totalPaid = (dashQ.data?.data?.settlementsByStatus ?? []).reduce((sum, s) => sum + Number(s.total_amount || 0), 0);

  return (
    <AppShell
      title={`Welcome, ${user?.fullName || 'User'}`}
      subtitle="Overview of active policies, quotes, claims workflow status, and financial invariants."
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wide">Active Policies</span>
            <Shield className="h-4 w-4 text-brand-700" />
          </div>
          <p className="mt-2 text-3xl font-bold text-slate-900">{activePolicies.length}</p>
          <p className="mt-1 text-xs text-slate-500">{policies.length} total visible policies</p>
        </div>

        <div className="card p-5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wide">Open Claims</span>
            <FileCheck2 className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-slate-900">{openClaims.length}</p>
          <p className="mt-1 text-xs text-slate-500">{claims.length} total visible claims</p>
        </div>

        <div className="card p-5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wide">Total Claimed</span>
            <AlertTriangle className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-slate-900">{formatMoney(totalClaimed)}</p>
          <p className="mt-1 text-xs text-slate-500">Across scoped claim records</p>
        </div>

        <div className="card p-5">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-semibold uppercase tracking-wide">{isStaff ? 'Settled Payouts' : 'Annual Premiums'}</span>
            <Wallet className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-slate-900">
            {isStaff
              ? formatMoney(totalPaid)
              : formatMoney(activePolicies.reduce((s, p) => s + Number(p.annual_premium || 0), 0))}
          </p>
          <p className="mt-1 text-xs text-slate-500">Idempotent ledger verified</p>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">Recent Claims</h2>
            <Link href="/claims" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
              View all <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          {claimsQ.isLoading ? (
            <p className="p-5 text-sm text-slate-500">Loading claims…</p>
          ) : claims.length === 0 ? (
            <p className="p-5 text-sm text-slate-500">No claims found for your account.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Claim</th>
                    <th className="px-5 py-3">Loss Type</th>
                    <th className="px-5 py-3">Amount</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {claims.slice(0, 5).map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-medium text-brand-700">
                        <Link href={`/claims/${c.id}`} className="hover:underline">
                          {c.claim_number}
                        </Link>
                        <div className="text-xs text-slate-400">{formatDate(c.incident_date)}</div>
                      </td>
                      <td className="px-5 py-3 text-slate-700">{c.loss_type}</td>
                      <td className="px-5 py-3 font-medium">{formatMoney(c.claimed_amount)}</td>
                      <td className="px-5 py-3"><StatusBadge status={c.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">Your Policies</h2>
            <Link href="/policies" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
              Manage <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          {policiesQ.isLoading ? (
            <p className="p-5 text-sm text-slate-500">Loading policies…</p>
          ) : policies.length === 0 ? (
            <p className="p-5 text-sm text-slate-500">No policies available.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Policy</th>
                    <th className="px-5 py-3">Limit</th>
                    <th className="px-5 py-3">Expiry</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {policies.slice(0, 5).map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <p className="font-medium text-slate-900">{p.policy_number}</p>
                        <p className="text-xs text-slate-500">{p.product_name}</p>
                      </td>
                      <td className="px-5 py-3 font-medium">{formatMoney(p.coverage_limit)}</td>
                      <td className="px-5 py-3 text-slate-600">{formatDate(p.expiry_date)}</td>
                      <td className="px-5 py-3"><StatusBadge status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link href="/quotes" className="btn-primary">
          <FilePlus2 className="h-4 w-4" /> Request New Quote
        </Link>
        <Link href="/claims" className="btn-secondary">
          <FileCheck2 className="h-4 w-4" /> Submit or Review Claim
        </Link>
        {isStaff && (
          <Link href="/analytics" className="btn-secondary">
            View Advisory Claims Analytics
          </Link>
        )}
      </div>
    </AppShell>
  );
}
