'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Policy {
  id: string;
  policy_number: string;
  insured_name: string;
  product_name: string;
  plan_name: string;
  rule_version: string;
  status: string;
  effective_date: string;
  expiry_date: string;
  coverage_limit: string;
  deductible: string;
  annual_premium: string;
  total_paid_claims: string;
}

export default function PoliciesPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newLimit, setNewLimit] = useState('');
  const [reason, setReason] = useState('Adjusting coverage limit for asset valuation update');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const policiesQ = useQuery({
    queryKey: ['policies'],
    queryFn: () => apiFetch<{ data: Policy[] }>('/policies'),
  });

  const detailQ = useQuery({
    queryKey: ['policy-detail', selectedId],
    queryFn: () => apiFetch<{ data: Policy & { coverages: Array<{ coverage_name: string; exclusions: string[]; waiting_period_days: number }>; endorsements: Array<{ id: string; endorsement_number: string; endorsement_type: string; premium_delta: string; status: string }>; renewals: Array<{ id: string; renewal_number: string; offered_premium: string; status: string }> } }>(`/policies/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const endorseM = useMutation({
    mutationFn: (pol: Policy) =>
      apiFetch(`/policies/${pol.id}/endorsements`, {
        method: 'POST',
        body: JSON.stringify({
          endorsementType: 'COVERAGE_INCREASE',
          effectiveDate: new Date().toISOString().slice(0, 10),
          newCoverageLimit: Number(newLimit || Number(pol.coverage_limit) + 25000),
          reason,
        }),
      }),
    onSuccess: () => {
      setMsg('Endorsement request submitted.');
      setErr(null);
      qc.invalidateQueries({ queryKey: ['policy-detail', selectedId] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Endorsement failed'),
  });

  const applyEndorseM = useMutation({
    mutationFn: ({ policyId, endorsementId }: { policyId: string; endorsementId: string }) =>
      apiFetch(`/policies/${policyId}/endorsements/${endorsementId}/apply`, { method: 'POST' }),
    onSuccess: () => {
      setMsg('Endorsement applied to policy.');
      qc.invalidateQueries({ queryKey: ['policies'] });
      qc.invalidateQueries({ queryKey: ['policy-detail', selectedId] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Failed to apply endorsement'),
  });

  const renewM = useMutation({
    mutationFn: (policyId: string) =>
      apiFetch(`/policies/${policyId}/renewals`, { method: 'POST', body: JSON.stringify({ newTermDays: 365 }) }),
    onSuccess: () => {
      setMsg('Renewal offer generated.');
      qc.invalidateQueries({ queryKey: ['policy-detail', selectedId] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Failed to offer renewal'),
  });

  const acceptRenewM = useMutation({
    mutationFn: ({ policyId, renewalId }: { policyId: string; renewalId: string }) =>
      apiFetch(`/policies/${policyId}/renewals/${renewalId}/accept`, { method: 'POST' }),
    onSuccess: () => {
      setMsg('Renewal accepted; new policy issued.');
      qc.invalidateQueries({ queryKey: ['policies'] });
      qc.invalidateQueries({ queryKey: ['policy-detail', selectedId] });
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Failed to accept renewal'),
  });

  const policies = policiesQ.data?.data ?? [];
  const detail = detailQ.data?.data;
  const canUnderwrite = user && ['underwriter', 'administrator'].includes(user.role);

  return (
    <AppShell
      title="Policies, Endorsements & Renewals"
      subtitle="Inspect coverage limits, exclusions, waiting periods, mid-term endorsements, and renewals."
    >
      {msg && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{msg}</div>}
      {err && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{err}</div>}

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="card overflow-hidden lg:col-span-3">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">Policy Registry</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Policy #</th>
                  <th className="px-4 py-3">Insured / Plan</th>
                  <th className="px-4 py-3">Term</th>
                  <th className="px-4 py-3">Limit / Paid</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {policies.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => setSelectedId(p.id)}
                    className={`cursor-pointer transition ${selectedId === p.id ? 'bg-brand-50/70' : 'hover:bg-slate-50'}`}
                  >
                    <td className="px-4 py-3 font-semibold text-brand-700">
                      {p.policy_number}
                      <div className="font-mono text-[11px] font-normal text-slate-400">{p.rule_version}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{p.insured_name}</div>
                      <div className="text-xs text-slate-500">{p.plan_name}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {formatDate(p.effective_date)} → {formatDate(p.expiry_date)}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-semibold text-slate-900">{formatMoney(p.coverage_limit)}</div>
                      <div className="text-slate-500">Paid: {formatMoney(p.total_paid_claims)}</div>
                    </td>
                    <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card p-5 lg:col-span-2">
          {!detail ? (
            <p className="py-12 text-center text-sm text-slate-500">Select a policy row to view coverage snapshots, endorsements, and renewals.</p>
          ) : (
            <div className="space-y-5">
              <div>
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">{detail.policy_number}</h2>
                  <StatusBadge status={detail.status} />
                </div>
                <p className="text-xs text-slate-500">Rule {detail.rule_version} • Deductible {formatMoney(detail.deductible)}</p>
              </div>

              {detail.coverages?.[0] && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <p className="font-semibold text-slate-800">Exclusions ({detail.coverages[0].waiting_period_days}d waiting)</p>
                  <p className="mt-1 text-slate-600">{detail.coverages[0].exclusions.join(', ') || 'None'}</p>
                </div>
              )}

              {detail.status === 'ACTIVE' && (
                <div className="space-y-2 border-t border-slate-200 pt-4">
                  <p className="text-xs font-bold uppercase text-slate-600">Request Coverage Endorsement</p>
                  <input
                    type="number"
                    className="input"
                    placeholder={`New coverage limit (current ${detail.coverage_limit})`}
                    value={newLimit}
                    onChange={(e) => setNewLimit(e.target.value)}
                  />
                  <input
                    type="text"
                    className="input"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => endorseM.mutate(detail)} className="btn-secondary text-xs">
                      Request Endorsement
                    </button>
                    {['insurance_agent', 'underwriter', 'administrator'].includes(user?.role || '') && (
                      <button type="button" onClick={() => renewM.mutate(detail.id)} className="btn-primary text-xs">
                        Offer Renewal
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="border-t border-slate-200 pt-4">
                <p className="mb-2 text-xs font-bold uppercase text-slate-600">Endorsements</p>
                {detail.endorsements.length === 0 ? (
                  <p className="text-xs text-slate-400">No endorsements yet.</p>
                ) : (
                  <ul className="space-y-2 text-xs">
                    {detail.endorsements.map((e) => (
                      <li key={e.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-2">
                        <div>
                          <p className="font-semibold">{e.endorsement_number} ({formatMoney(e.premium_delta)})</p>
                          <p className="text-slate-500">{e.endorsement_type}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <StatusBadge status={e.status} />
                          {canUnderwrite && e.status === 'PENDING' && (
                            <button
                              type="button"
                              onClick={() => applyEndorseM.mutate({ policyId: detail.id, endorsementId: e.id })}
                              className="btn-primary px-2 py-1 text-[11px]"
                            >
                              Apply
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="border-t border-slate-200 pt-4">
                <p className="mb-2 text-xs font-bold uppercase text-slate-600">Renewals</p>
                {detail.renewals.length === 0 ? (
                  <p className="text-xs text-slate-400">No renewal offers.</p>
                ) : (
                  <ul className="space-y-2 text-xs">
                    {detail.renewals.map((r) => (
                      <li key={r.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-2">
                        <div>
                          <p className="font-semibold">{r.renewal_number}</p>
                          <p className="text-slate-500">Offered: {formatMoney(r.offered_premium)}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <StatusBadge status={r.status} />
                          {r.status === 'OFFERED' && (
                            <button
                              type="button"
                              onClick={() => acceptRenewM.mutate({ policyId: detail.id, renewalId: r.id })}
                              className="btn-primary px-2 py-1 text-[11px]"
                            >
                              Accept
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
