'use client';

import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface PolicyOption {
  id: string;
  policy_number: string;
  product_name: string;
  status: string;
  expiry_date: string;
}

interface ClaimRow {
  id: string;
  claim_number: string;
  policy_number: string;
  insured_name: string;
  loss_type: string;
  incident_date: string;
  claimed_amount: string;
  approved_amount: string | null;
  status: string;
  completeness_status: string;
}

const claimFormSchema = z.object({
  policyId: z.string().uuid('Select a policy'),
  incidentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lossType: z.string().min(2).max(60),
  claimedAmount: z.number().positive(),
  description: z.string().min(10, 'Description must be at least 10 characters'),
});

export default function ClaimsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [policyId, setPolicyId] = useState('');
  const [incidentDate, setIncidentDate] = useState('2026-10-15');
  const [lossType, setLossType] = useState('COLLISION');
  const [claimedAmount, setClaimedAmount] = useState('3500');
  const [description, setDescription] = useState('Minor intersection damage verified with synthetic details.');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const policiesQ = useQuery({
    queryKey: ['policies'],
    queryFn: () => apiFetch<{ data: PolicyOption[] }>('/policies'),
  });
  const claimsQ = useQuery({
    queryKey: ['claims'],
    queryFn: () => apiFetch<{ data: ClaimRow[] }>('/claims'),
  });

  const policies = policiesQ.data?.data ?? [];
  const selectedPolicyId = policyId || policies.find((p) => p.status === 'ACTIVE')?.id || policies[0]?.id || '';

  const submitM = useMutation({
    mutationFn: async () => {
      setMsg(null);
      setErr(null);
      const parsed = claimFormSchema.parse({
        policyId: selectedPolicyId,
        incidentDate,
        lossType,
        claimedAmount: Number(claimedAmount),
        description,
      });
      return apiFetch<{ data: ClaimRow }>('/claims', {
        method: 'POST',
        body: JSON.stringify({
          ...parsed,
          idempotencyKey: `ui-clm-${parsed.policyId}-${parsed.incidentDate}-${parsed.lossType}-${parsed.claimedAmount}`,
        }),
      });
    },
    onSuccess: (res) => {
      setMsg(`Claim ${res.data.claim_number} submitted with status ${res.data.status}. Upload required evidence on the claim detail page.`);
      qc.invalidateQueries({ queryKey: ['claims'] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Claim submission failed'),
  });

  const canSubmit = user && ['policyholder', 'insurance_agent', 'claims_officer', 'administrator'].includes(user.role);

  return (
    <AppShell
      title="Claims & Evidence"
      subtitle="Submit synthetic claims, enforce duplicate and expiry checks, and track review decisions."
    >
      {msg && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{msg}</div>}
      {err && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{err}</div>}

      {canSubmit && (
        <section className="card mb-6 p-6">
          <h2 className="text-base font-bold text-slate-900">Submit New Claim</h2>
          <form
            className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              submitM.mutate();
            }}
          >
            <div>
              <label htmlFor="c-pol" className="label">Policy</label>
              <select id="c-pol" className="input" value={selectedPolicyId} onChange={(e) => setPolicyId(e.target.value)}>
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>{p.policy_number} ({p.status})</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="c-date" className="label">Incident Date</label>
              <input id="c-date" type="date" className="input" value={incidentDate} onChange={(e) => setIncidentDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="c-loss" className="label">Loss Type</label>
              <select id="c-loss" className="input" value={lossType} onChange={(e) => setLossType(e.target.value)}>
                <option value="COLLISION">COLLISION</option>
                <option value="GLASS">GLASS</option>
                <option value="THEFT">THEFT</option>
                <option value="STORM_DAMAGE">STORM_DAMAGE</option>
                <option value="FIRE">FIRE</option>
                <option value="HOSPITALIZATION">HOSPITALIZATION</option>
                <option value="RACING">RACING (excluded test)</option>
              </select>
            </div>
            <div>
              <label htmlFor="c-amt" className="label">Claimed Amount ($)</label>
              <input id="c-amt" type="number" step="0.01" className="input" value={claimedAmount} onChange={(e) => setClaimedAmount(e.target.value)} />
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <label htmlFor="c-desc" className="label">Incident Description</label>
              <textarea id="c-desc" rows={2} className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <button type="submit" disabled={submitM.isPending} className="btn-primary">
                {submitM.isPending ? 'Submitting…' : 'Submit Claim'}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="card overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-bold text-slate-900">Claims Queue</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Claim #</th>
                <th className="px-5 py-3">Policy / Insured</th>
                <th className="px-5 py-3">Loss / Date</th>
                <th className="px-5 py-3">Claimed</th>
                <th className="px-5 py-3">Evidence</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(claimsQ.data?.data ?? []).map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-semibold text-brand-700">{c.claim_number}</td>
                  <td className="px-5 py-3">
                    <div className="font-medium text-slate-900">{c.policy_number}</div>
                    <div className="text-xs text-slate-500">{c.insured_name}</div>
                  </td>
                  <td className="px-5 py-3 text-xs">
                    <div className="font-semibold text-slate-800">{c.loss_type}</div>
                    <div className="text-slate-500">{formatDate(c.incident_date)}</div>
                  </td>
                  <td className="px-5 py-3 font-semibold">{formatMoney(c.claimed_amount)}</td>
                  <td className="px-5 py-3"><StatusBadge status={c.completeness_status} /></td>
                  <td className="px-5 py-3"><StatusBadge status={c.status} /></td>
                  <td className="px-5 py-3">
                    <Link href={`/claims/${c.id}`} className="btn-secondary px-3 py-1.5 text-xs">
                      Open Review
                    </Link>
                  </td>
                </tr>
              ))}
              {!claimsQ.isLoading && (claimsQ.data?.data ?? []).length === 0 && (
                <tr><td colSpan={7} className="px-5 py-6 text-center text-slate-500">No claims visible.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </AppShell>
  );
}
