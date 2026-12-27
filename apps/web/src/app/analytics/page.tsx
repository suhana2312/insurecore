'use client';

import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { RoleGuard } from '@/components/RoleGuard';
import { apiFetch, formatMoney } from '@/lib/api';

interface AnalyticsData {
  advisory_only: boolean;
  auto_decision: boolean;
  degraded?: boolean;
  message?: string;
  disclaimer?: string;
  total_claims?: number;
  total_claimed_amount?: string;
  total_approved_amount?: string;
  loss_ratio_pct?: number;
  processing_time_hours?: { avg: number; p50: number; p90: number; p95: number };
  anomaly_summary?: {
    flagged_count: number;
    high_risk_count: number;
    top_anomalies: Array<{ claim_id: string; product_code: string; loss_type: string; claimed_amount: string; risk_score: number; flags: string[] }>;
  };
}

export default function AnalyticsPage() {
  const q = useQuery({
    queryKey: ['admin-analytics'],
    queryFn: () => apiFetch<{ data: AnalyticsData }>('/admin/analytics'),
  });
  const a = q.data?.data;

  return (
    <AppShell
      title="Advisory Claims Analytics"
      subtitle="Claim volumes, processing time percentiles, loss ratio, and anomaly indicators from FastAPI."
    >
      <RoleGuard allowedRoles={['administrator', 'underwriter', 'claims_officer', 'finance_officer']}>
      <div className="mb-6 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <Info className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <p className="font-bold">Advisory Indicators Only — No Automated Underwriting Decisions</p>
          <p className="mt-0.5 text-xs text-amber-800">
            {a?.disclaimer || 'All risk scores and anomaly indicators are synthetic advisory signals requiring human review.'}
          </p>
        </div>
      </div>

      {q.isLoading ? (
        <div className="card p-8 text-center text-sm text-slate-500">Running FastAPI analytics aggregation…</div>
      ) : a?.degraded ? (
        <div className="card p-8 text-center text-sm text-slate-600">{a.message}</div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="card p-5">
              <p className="text-xs font-semibold uppercase text-slate-500">Claims Analyzed</p>
              <p className="mt-2 text-3xl font-bold">{a?.total_claims ?? 0}</p>
            </div>
            <div className="card p-5">
              <p className="text-xs font-semibold uppercase text-slate-500">Loss Ratio</p>
              <p className="mt-2 text-3xl font-bold">{a?.loss_ratio_pct ?? 0}%</p>
            </div>
            <div className="card p-5">
              <p className="text-xs font-semibold uppercase text-slate-500">Processing p50 / p95</p>
              <p className="mt-2 text-2xl font-bold">{a?.processing_time_hours?.p50 ?? 0}h / {a?.processing_time_hours?.p95 ?? 0}h</p>
            </div>
            <div className="card p-5">
              <p className="text-xs font-semibold uppercase text-slate-500">Flagged Anomalies</p>
              <p className="mt-2 text-3xl font-bold text-amber-700">{a?.anomaly_summary?.flagged_count ?? 0}</p>
            </div>
          </div>

          <section className="card mt-6 overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-bold text-slate-900">Top Flagged Claims (Human Review Required)</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Claim</th>
                    <th className="px-5 py-3">Product / Loss</th>
                    <th className="px-5 py-3">Claimed</th>
                    <th className="px-5 py-3">Advisory Score</th>
                    <th className="px-5 py-3">Flags</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(a?.anomaly_summary?.top_anomalies ?? []).map((item) => (
                    <tr key={item.claim_id}>
                      <td className="px-5 py-3 font-semibold">{item.claim_id}</td>
                      <td className="px-5 py-3 text-xs">{item.product_code} / {item.loss_type}</td>
                      <td className="px-5 py-3">{formatMoney(item.claimed_amount)}</td>
                      <td className="px-5 py-3 font-bold text-amber-700">{item.risk_score}</td>
                      <td className="px-5 py-3 text-xs text-slate-600">{item.flags.join(', ')}</td>
                    </tr>
                  ))}
                  {(a?.anomaly_summary?.top_anomalies ?? []).length === 0 && (
                    <tr><td colSpan={5} className="px-5 py-6 text-center text-slate-500">No anomalies flagged in current synthetic dataset.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      </RoleGuard>
    </AppShell>
  );
}
