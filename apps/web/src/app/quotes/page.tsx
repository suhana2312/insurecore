'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Plan {
  id: string;
  name: string;
  coverage_limit: string;
  deductible: string;
}

interface Product {
  id: string;
  code: string;
  name: string;
  plans: Plan[];
}

interface InsuredParty {
  id: string;
  full_name: string;
  risk_tier: string;
}

interface Quote {
  id: string;
  quote_number: string;
  insured_name: string;
  product_name: string;
  plan_name: string;
  rule_version: string;
  coverage_limit: string;
  deductible: string;
  annual_premium: string;
  total_premium: string;
  status: string;
  valid_until: string;
}

const quoteFormSchema = z.object({
  coverageLimit: z.number().positive(),
  deductible: z.number().min(0),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  insuredAge: z.number().int().min(18).max(100),
  priorClaimsCount: z.number().int().min(0).max(20),
});

export default function QuotesPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [productId, setProductId] = useState('');
  const [coveragePlanId, setCoveragePlanId] = useState('');
  const [insuredPartyId, setInsuredPartyId] = useState('');
  const [coverageLimit, setCoverageLimit] = useState('75000');
  const [deductible, setDeductible] = useState('500');
  const [effectiveDate, setEffectiveDate] = useState('2026-12-28');
  const [expiryDate, setExpiryDate] = useState('2027-12-28');
  const [insuredAge, setInsuredAge] = useState('35');
  const [priorClaimsCount, setPriorClaimsCount] = useState('0');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const productsQ = useQuery({
    queryKey: ['products'],
    queryFn: () => apiFetch<{ data: Product[] }>('/products'),
  });
  const partiesQ = useQuery({
    queryKey: ['insured-parties'],
    queryFn: () => apiFetch<{ data: InsuredParty[] }>('/insured-parties'),
  });
  const quotesQ = useQuery({
    queryKey: ['quotes'],
    queryFn: () => apiFetch<{ data: Quote[] }>('/quotes'),
  });

  const products = productsQ.data?.data ?? [];
  const selectedProduct = products.find((p) => p.id === productId) ?? products[0];
  const plans = selectedProduct?.plans ?? [];
  const selectedPlanId = coveragePlanId && plans.some((p) => p.id === coveragePlanId) ? coveragePlanId : plans[0]?.id || '';
  const parties = partiesQ.data?.data ?? [];
  const selectedPartyId = insuredPartyId || parties[0]?.id || '';

  const createQuoteM = useMutation({
    mutationFn: async () => {
      setError(null);
      setMessage(null);
      const parsed = quoteFormSchema.parse({
        coverageLimit: Number(coverageLimit),
        deductible: Number(deductible),
        effectiveDate,
        expiryDate,
        insuredAge: Number(insuredAge),
        priorClaimsCount: Number(priorClaimsCount),
      });
      return apiFetch<{ data: Quote; ratingSource: string }>('/quotes', {
        method: 'POST',
        body: JSON.stringify({
          productId: selectedProduct?.id,
          coveragePlanId: selectedPlanId,
          insuredPartyId: selectedPartyId || undefined,
          ...parsed,
        }),
      });
    },
    onSuccess: (res) => {
      setMessage(`Quote ${res.data.quote_number} rated under ${res.data.rule_version} (${formatMoney(res.data.total_premium)}) via ${res.ratingSource}.`);
      qc.invalidateQueries({ queryKey: ['quotes'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Failed to create quote'),
  });

  const decideM = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'APPROVED' | 'REJECTED' }) =>
      apiFetch(`/quotes/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, notes: `Reviewed by ${user?.role} via underwriter dashboard.` }),
      }),
    onSuccess: () => {
      setMessage('Underwriting decision recorded.');
      qc.invalidateQueries({ queryKey: ['quotes'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Decision failed'),
  });

  const convertM = useMutation({
    mutationFn: (id: string) => apiFetch(`/quotes/${id}/convert-to-policy`, { method: 'POST' }),
    onSuccess: () => {
      setMessage('Quote converted to active policy transactionally.');
      qc.invalidateQueries({ queryKey: ['quotes'] });
      qc.invalidateQueries({ queryKey: ['policies'] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Conversion failed'),
  });

  const canCreate = user && ['policyholder', 'insurance_agent', 'underwriter', 'administrator'].includes(user.role);
  const canUnderwrite = user && ['underwriter', 'administrator'].includes(user.role);

  return (
    <AppShell
      title="Quotes & Underwriting"
      subtitle="Request deterministic Decimal-rated quotes, review high-risk applications, and issue policies."
    >
      {message && (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{message}</div>
      )}
      {error && (
        <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
      )}

      {canCreate && (
        <section className="card mb-6 p-6">
          <h2 className="text-base font-bold text-slate-900">Agent / Policyholder Quote Builder</h2>
          <form
            className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              createQuoteM.mutate();
            }}
          >
            <div>
              <label htmlFor="q-party" className="label">Insured Party</label>
              <select id="q-party" className="input" value={selectedPartyId} onChange={(e) => setInsuredPartyId(e.target.value)}>
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name} ({p.risk_tier})</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="q-prod" className="label">Product</label>
              <select
                id="q-prod"
                className="input"
                value={selectedProduct?.id || ''}
                onChange={(e) => {
                  setProductId(e.target.value);
                  setCoveragePlanId('');
                }}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="q-plan" className="label">Coverage Plan</label>
              <select id="q-plan" className="input" value={selectedPlanId} onChange={(e) => setCoveragePlanId(e.target.value)}>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="q-limit" className="label">Coverage Limit ($)</label>
              <input id="q-limit" type="number" className="input" value={coverageLimit} onChange={(e) => setCoverageLimit(e.target.value)} />
            </div>
            <div>
              <label htmlFor="q-ded" className="label">Deductible ($)</label>
              <input id="q-ded" type="number" className="input" value={deductible} onChange={(e) => setDeductible(e.target.value)} />
            </div>
            <div>
              <label htmlFor="q-eff" className="label">Effective Date</label>
              <input id="q-eff" type="date" className="input" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="q-exp" className="label">Expiry Date</label>
              <input id="q-exp" type="date" className="input" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="q-age" className="label">Age</label>
                <input id="q-age" type="number" className="input" value={insuredAge} onChange={(e) => setInsuredAge(e.target.value)} />
              </div>
              <div>
                <label htmlFor="q-prior" className="label">Prior Claims</label>
                <input id="q-prior" type="number" className="input" value={priorClaimsCount} onChange={(e) => setPriorClaimsCount(e.target.value)} />
              </div>
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <button type="submit" disabled={createQuoteM.isPending} className="btn-primary">
                {createQuoteM.isPending ? 'Calculating…' : 'Calculate & Create Quote'}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="card overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-bold text-slate-900">Quotes Pipeline</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Quote #</th>
                <th className="px-5 py-3">Insured / Product</th>
                <th className="px-5 py-3">Rule Ver.</th>
                <th className="px-5 py-3">Limit</th>
                <th className="px-5 py-3">Total Premium</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(quotesQ.data?.data ?? []).map((q) => (
                <tr key={q.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-semibold text-slate-900">
                    {q.quote_number}
                    <div className="text-xs font-normal text-slate-400">Valid until {formatDate(q.valid_until)}</div>
                  </td>
                  <td className="px-5 py-3">
                    <div className="font-medium text-slate-800">{q.insured_name}</div>
                    <div className="text-xs text-slate-500">{q.product_name} — {q.plan_name}</div>
                  </td>
                  <td className="px-5 py-3 font-mono text-xs text-slate-600">{q.rule_version}</td>
                  <td className="px-5 py-3">{formatMoney(q.coverage_limit)}</td>
                  <td className="px-5 py-3 font-semibold">{formatMoney(q.total_premium)}</td>
                  <td className="px-5 py-3"><StatusBadge status={q.status} /></td>
                  <td className="px-5 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      {canUnderwrite && q.status === 'PENDING_UNDERWRITING' && (
                        <>
                          <button type="button" onClick={() => decideM.mutate({ id: q.id, decision: 'APPROVED' })} className="btn-primary px-2.5 py-1 text-xs">
                            Approve
                          </button>
                          <button type="button" onClick={() => decideM.mutate({ id: q.id, decision: 'REJECTED' })} className="btn-danger px-2.5 py-1 text-xs">
                            Reject
                          </button>
                        </>
                      )}
                      {q.status === 'APPROVED' && canCreate && (
                        <button type="button" onClick={() => convertM.mutate(q.id)} className="btn-secondary px-2.5 py-1 text-xs">
                          Issue Policy
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!quotesQ.isLoading && (quotesQ.data?.data ?? []).length === 0 && (
                <tr><td colSpan={7} className="px-5 py-6 text-center text-slate-500">No quotes yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </AppShell>
  );
}
