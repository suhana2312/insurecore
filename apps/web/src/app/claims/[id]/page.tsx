'use client';

import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Download, FileUp, ShieldCheck } from 'lucide-react';
import { AppShell } from '@/components/AppShell';
import { StatusBadge } from '@/components/StatusBadge';
import { API_BASE_URL, apiFetch, formatDate, formatMoney } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface ClaimDetail {
  id: string;
  claim_number: string;
  policy_number: string;
  product_name: string;
  loss_type: string;
  description: string;
  incident_date: string;
  claimed_amount: string;
  approved_amount: string | null;
  status: string;
  completeness_status: string;
  missing_documents: string[];
  required_evidence_types: string[];
  rule_version: string;
  documents: Array<{ id: string; document_type: string; file_name: string; classification: string; scan_status: string; sha256_checksum: string }>;
  assessments: Array<{ id: string; rule_version: string; is_policy_active_on_incident: boolean; exclusion_triggered: boolean; recommended_payout: string; findings_summary: string; sensitive_notes?: string }>;
  decisions: Array<{ id: string; decision_type: string; outcome_status: string; approved_amount: string; rationale: string; created_at: string }>;
  appeals: Array<{ id: string; appeal_number: string; status: string; grounds: string; resolution_notes?: string }>;
  settlements: Array<{ id: string; settlement_number: string; status: string; amount: string; provider_reference: string; payee_account_masked: string }>;
}

export default function ClaimDetailPage() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();
  const qc = useQueryClient();

  const [docType, setDocType] = useState('INCIDENT_PHOTO');
  const [classification, setClassification] = useState('CONFIDENTIAL');
  const [file, setFile] = useState<File | null>(null);
  const [rationale, setRationale] = useState('Verified eligibility rules and supporting evidence.');
  const [approvedAmt, setApprovedAmt] = useState('');
  const [appealGrounds, setAppealGrounds] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const detailQ = useQuery({
    queryKey: ['claim', params.id],
    queryFn: () => apiFetch<{ data: ClaimDetail }>(`/claims/${params.id}`),
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ['claim', params.id] });

  const uploadM = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a file first');
      const fd = new FormData();
      fd.append('file', file);
      fd.append('documentType', docType);
      fd.append('classification', classification);
      return apiFetch(`/claims/${params.id}/documents`, { method: 'POST', body: fd });
    },
    onSuccess: () => {
      setMsg('Evidence uploaded and completeness re-evaluated.');
      setErr(null);
      setFile(null);
      invalidate();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Upload failed'),
  });

  const assessM = useMutation({
    mutationFn: () =>
      apiFetch<{ eligibility: { eligible: boolean; recommended_payout: string; reasons: string[] } }>(`/claims/${params.id}/assess`, {
        method: 'POST',
        body: JSON.stringify({ findingsSummary: 'Automated rule check executed during staff review.' }),
      }),
    onSuccess: (res) => {
      setMsg(`Eligibility assessed: ${res.eligibility.eligible ? 'ELIGIBLE' : 'NOT ELIGIBLE'} — recommended payout ${formatMoney(res.eligibility.recommended_payout)}.`);
      setErr(null);
      invalidate();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Assessment failed'),
  });

  const decideM = useMutation({
    mutationFn: (decisionType: 'APPROVAL' | 'REJECTION') =>
      apiFetch(`/claims/${params.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decisionType,
          approvedAmount: decisionType === 'APPROVAL' && approvedAmt ? Number(approvedAmt) : undefined,
          rationale,
          idempotencyKey: `ui-dec-${params.id}-${decisionType}`,
        }),
      }),
    onSuccess: (_res, decisionType) => {
      setMsg(`Claim ${decisionType === 'APPROVAL' ? 'approved' : 'rejected'} and recorded in immutable audit trail.`);
      setErr(null);
      invalidate();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Decision failed'),
  });

  const settleM = useMutation({
    mutationFn: () =>
      apiFetch('/settlements', {
        method: 'POST',
        body: JSON.stringify({
          claimId: params.id,
          idempotencyKey: `ui-stl-${params.id}`,
        }),
      }),
    onSuccess: () => {
      setMsg('Idempotent sandbox settlement payout executed and ledger updated.');
      setErr(null);
      invalidate();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Settlement failed'),
  });

  const appealM = useMutation({
    mutationFn: () =>
      apiFetch(`/claims/${params.id}/appeals`, {
        method: 'POST',
        body: JSON.stringify({ grounds: appealGrounds }),
      }),
    onSuccess: () => {
      setMsg('Appeal filed.');
      setAppealGrounds('');
      invalidate();
    },
    onError: (e) => setErr(e instanceof Error ? e.message : 'Appeal failed'),
  });

  const downloadSigned = async (docId: string) => {
    try {
      const res = await apiFetch<{ url: string }>(`/claims/${params.id}/documents/${docId}/signed-url`);
      const fullUrl = `${API_BASE_URL.replace(/\/api\/v1$/, '')}${res.url}`;
      window.open(fullUrl, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Not authorized to download document');
    }
  };

  const claim = detailQ.data?.data;
  const isClaimsStaff = user && ['claims_officer', 'underwriter', 'administrator'].includes(user.role);
  const isFinance = user && ['finance_officer', 'administrator'].includes(user.role);

  return (
    <AppShell
      title={claim ? `Claim ${claim.claim_number}` : 'Claim Review'}
      subtitle={claim ? `${claim.policy_number} • ${claim.product_name} • Rule ${claim.rule_version}` : 'Loading…'}
    >
      {msg && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{msg}</div>}
      {err && <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{err}</div>}

      {!claim ? (
        <div className="card p-8 text-center text-sm text-slate-500">Loading claim details…</div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <section className="card p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase text-slate-500">Loss Summary</p>
                  <h2 className="text-lg font-bold text-slate-900">{claim.loss_type} — {formatMoney(claim.claimed_amount)}</h2>
                </div>
                <div className="flex gap-2">
                  <StatusBadge status={claim.completeness_status} />
                  <StatusBadge status={claim.status} />
                </div>
              </div>
              <p className="mt-3 text-sm text-slate-700">{claim.description}</p>
              <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-4">
                <div><span className="text-slate-500">Incident</span><p className="font-semibold">{formatDate(claim.incident_date)}</p></div>
                <div><span className="text-slate-500">Approved</span><p className="font-semibold">{claim.approved_amount ? formatMoney(claim.approved_amount) : '—'}</p></div>
                <div><span className="text-slate-500">Rule Ver.</span><p className="font-mono font-semibold">{claim.rule_version}</p></div>
                <div><span className="text-slate-500">Missing Docs</span><p className="font-semibold text-rose-700">{claim.missing_documents.length ? claim.missing_documents.join(', ') : 'None'}</p></div>
              </div>
            </section>

            <section className="card p-5">
              <h3 className="text-sm font-bold text-slate-900">Evidence &amp; Signed Document Vault</h3>
              <form
                className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  uploadM.mutate();
                }}
              >
                <div>
                  <label htmlFor="doc-type" className="label">Type</label>
                  <select id="doc-type" className="input py-1.5 text-xs" value={docType} onChange={(e) => setDocType(e.target.value)}>
                    {(claim.required_evidence_types?.length ? claim.required_evidence_types : ['INCIDENT_PHOTO', 'POLICE_REPORT', 'REPAIR_ESTIMATE']).map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="doc-cls" className="label">Classification</label>
                  <select id="doc-cls" className="input py-1.5 text-xs" value={classification} onChange={(e) => setClassification(e.target.value)}>
                    <option value="CONFIDENTIAL">CONFIDENTIAL</option>
                    <option value="STANDARD">STANDARD</option>
                    <option value="RESTRICTED_MEDICAL">RESTRICTED_MEDICAL</option>
                    <option value="RESTRICTED_FINANCIAL">RESTRICTED_FINANCIAL</option>
                  </select>
                </div>
                <div className="min-w-[180px] flex-1">
                  <label htmlFor="doc-file" className="label">File (PDF/PNG/JPG/TXT)</label>
                  <input id="doc-file" type="file" className="block w-full text-xs" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                </div>
                <button type="submit" disabled={uploadM.isPending || !file} className="btn-primary px-3 py-1.5 text-xs">
                  <FileUp className="h-3.5 w-3.5" /> Upload
                </button>
              </form>

              <ul className="mt-4 divide-y divide-slate-100 text-xs">
                {claim.documents.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <p className="font-semibold text-slate-900">{d.file_name}</p>
                      <p className="text-slate-500">{d.document_type} • {d.classification} • SHA-256: {d.sha256_checksum.slice(0, 12)}…</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={d.scan_status} />
                      <button type="button" onClick={() => downloadSigned(d.id)} className="btn-secondary px-2.5 py-1 text-xs">
                        <Download className="h-3 w-3" /> Signed Download
                      </button>
                    </div>
                  </li>
                ))}
                {claim.documents.length === 0 && (
                  <li className="py-4 text-slate-400">No documents uploaded yet.</li>
                )}
              </ul>
            </section>

            <section className="card p-5">
              <h3 className="text-sm font-bold text-slate-900">Eligibility Assessments &amp; Immutable Decisions</h3>
              {claim.assessments.length > 0 && (
                <div className="mt-3 space-y-2 text-xs">
                  {claim.assessments.map((a) => (
                    <div key={a.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <div className="flex justify-between font-semibold">
                        <span>Rule {a.rule_version} • Recommended Payout: {formatMoney(a.recommended_payout)}</span>
                        <span className={a.exclusion_triggered ? 'text-rose-700' : 'text-emerald-700'}>
                          {a.exclusion_triggered ? 'EXCLUSION TRIGGERED' : 'NO EXCLUSIONS'}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-600">{a.findings_summary}</p>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-3 space-y-2 text-xs">
                {claim.decisions.map((d) => (
                  <div key={d.id} className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
                    <div className="flex justify-between font-semibold">
                      <span>{d.decision_type} ({d.outcome_status})</span>
                      <span>{formatMoney(d.approved_amount)}</span>
                    </div>
                    <p className="mt-1 text-slate-700">{d.rationale}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <div className="space-y-6">
            {isClaimsStaff && (
              <section className="card space-y-3 p-5">
                <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <ShieldCheck className="h-4 w-4 text-brand-700" /> Staff Review Actions
                </h3>
                <button type="button" onClick={() => assessM.mutate()} disabled={assessM.isPending} className="btn-secondary w-full text-xs">
                  Run Deterministic Eligibility Check
                </button>
                <div>
                  <label htmlFor="dec-amt" className="label">Approved Amount Override ($)</label>
                  <input id="dec-amt" type="number" step="0.01" className="input" placeholder="Auto from policy limit - deductible" value={approvedAmt} onChange={(e) => setApprovedAmt(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="dec-rat" className="label">Decision Rationale</label>
                  <textarea id="dec-rat" rows={2} className="input" value={rationale} onChange={(e) => setRationale(e.target.value)} />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => decideM.mutate('APPROVAL')} disabled={decideM.isPending} className="btn-primary text-xs">
                    Approve Claim
                  </button>
                  <button type="button" onClick={() => decideM.mutate('REJECTION')} disabled={decideM.isPending} className="btn-danger text-xs">
                    Reject Claim
                  </button>
                </div>
              </section>
            )}

            {isFinance && claim.status === 'APPROVED' && (
              <section className="card space-y-3 p-5">
                <h3 className="text-sm font-bold text-slate-900">Finance Settlement Payout</h3>
                <p className="text-xs text-slate-600">
                  Idempotent payout of {formatMoney(claim.approved_amount)}. Protected by row-level lock and unique DB index.
                </p>
                <button type="button" onClick={() => settleM.mutate()} disabled={settleM.isPending} className="btn-primary w-full text-xs">
                  Execute Sandbox Settlement
                </button>
              </section>
            )}

            {claim.settlements.length > 0 && (
              <section className="card p-5 text-xs">
                <h3 className="mb-2 text-sm font-bold text-slate-900">Settlement Record</h3>
                {claim.settlements.map((s) => (
                  <div key={s.id} className="space-y-1 rounded-lg bg-slate-50 p-3">
                    <div className="flex justify-between font-semibold">
                      <span>{s.settlement_number}</span>
                      <StatusBadge status={s.status} />
                    </div>
                    <p>Amount: <strong>{formatMoney(s.amount)}</strong></p>
                    <p>Account: {s.payee_account_masked}</p>
                    <p className="font-mono text-[11px] text-slate-500">Ref: {s.provider_reference}</p>
                  </div>
                ))}
              </section>
            )}

            {claim.status === 'REJECTED' && (
              <section className="card space-y-3 p-5">
                <h3 className="text-sm font-bold text-slate-900">File an Appeal</h3>
                <textarea rows={3} className="input" placeholder="State grounds for appeal and any additional evidence…" value={appealGrounds} onChange={(e) => setAppealGrounds(e.target.value)} />
                <button type="button" onClick={() => appealM.mutate()} disabled={appealGrounds.length < 10} className="btn-secondary w-full text-xs">
                  Submit Appeal
                </button>
              </section>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
