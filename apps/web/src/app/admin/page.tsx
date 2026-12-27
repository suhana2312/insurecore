'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppShell } from '@/components/AppShell';
import { RoleGuard } from '@/components/RoleGuard';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, formatMoney } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function AdminPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const isAdmin = user?.role === 'administrator';

  const auditQ = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; action: string; entity_type: string; entity_id: string; actor_role: string; actor_email?: string; request_id: string; created_at: string }> }>('/admin/audit-logs?limit=50'),
  });
  const jobsQ = useQuery({
    queryKey: ['admin-jobs'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; job_type: string; status: string; attempts: number; max_attempts: number; last_error?: string }> }>('/integrations/jobs'),
    enabled: isAdmin,
  });
  const paymentsQ = useQuery({
    queryKey: ['admin-payments'],
    queryFn: () => apiFetch<{ data: Array<{ id: string; payment_number: string; direction: string; amount: string; status: string; provider_ref: string }> }>('/settlements/payments'),
    enabled: user?.role === 'administrator' || user?.role === 'finance_officer',
  });

  const retryM = useMutation({
    mutationFn: (id: string) => apiFetch(`/integrations/jobs/${id}/retry`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-jobs'] }),
  });

  return (
    <AppShell
      title="Admin Reporting & Immutable Audit Trail"
      subtitle="Append-only audit history, background job DLQ recovery, and financial ledger visibility."
    >
      <RoleGuard allowedRoles={['administrator', 'underwriter', 'claims_officer', 'finance_officer']}>
      <div className="space-y-6">
        {(user?.role === 'administrator' || user?.role === 'finance_officer') && (
          <section className="card overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-bold text-slate-900">Payments Ledger (Sandbox)</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Payment #</th>
                    <th className="px-5 py-3">Direction</th>
                    <th className="px-5 py-3">Amount</th>
                    <th className="px-5 py-3">Provider Ref</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(paymentsQ.data?.data ?? []).map((p) => (
                    <tr key={p.id}>
                      <td className="px-5 py-2.5 font-semibold">{p.payment_number}</td>
                      <td className="px-5 py-2.5">{p.direction}</td>
                      <td className="px-5 py-2.5 font-semibold">{formatMoney(p.amount)}</td>
                      <td className="px-5 py-2.5 font-mono text-slate-500">{p.provider_ref}</td>
                      <td className="px-5 py-2.5"><StatusBadge status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {isAdmin && (
          <section className="card overflow-hidden">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-bold text-slate-900">Background Jobs &amp; Dead-Letter Queue</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Type</th>
                    <th className="px-5 py-3">Attempts</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3">Error</th>
                    <th className="px-5 py-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(jobsQ.data?.data ?? []).map((j) => (
                    <tr key={j.id}>
                      <td className="px-5 py-2.5 font-semibold">{j.job_type}</td>
                      <td className="px-5 py-2.5">{j.attempts} / {j.max_attempts}</td>
                      <td className="px-5 py-2.5"><StatusBadge status={j.status} /></td>
                      <td className="px-5 py-2.5 text-rose-600">{j.last_error || '—'}</td>
                      <td className="px-5 py-2.5">
                        {(j.status === 'DEAD_LETTER' || j.status === 'RETRYING') && (
                          <button type="button" onClick={() => retryM.mutate(j.id)} className="btn-secondary px-2 py-1 text-[11px]">
                            Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="card overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-bold text-slate-900">Immutable Audit Logs (PostgreSQL Trigger Protected)</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Entity</th>
                  <th className="px-4 py-3">Request ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(auditQ.data?.data ?? []).map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">{new Date(log.created_at).toLocaleString()}</td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-800">{log.action}</td>
                    <td className="px-4 py-2.5">{log.actor_email || log.actor_role}</td>
                    <td className="px-4 py-2.5 text-slate-600">{log.entity_type} / {log.entity_id.slice(0, 8)}…</td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">{(log.request_id || '—').slice(0, 12)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      </RoleGuard>
    </AppShell>
  );
}
