'use client';

export function StatusBadge({ status }: { status: string }) {
  const s = (status || '').toUpperCase();
  let cls = 'bg-slate-100 text-slate-700 border-slate-200';
  if (['ACTIVE', 'APPROVED', 'SETTLED', 'PAID', 'COMPLETE', 'VERIFIED', 'CLEAN', 'SUCCEEDED', 'CONVERTED', 'OVERTURNED'].includes(s)) {
    cls = 'bg-emerald-50 text-emerald-700 border-emerald-200';
  } else if (['UNDER_REVIEW', 'PENDING', 'PENDING_UNDERWRITING', 'OFFERED', 'SUBMITTED', 'QUEUED', 'SETTLEMENT_PENDING', 'OPEN'].includes(s)) {
    cls = 'bg-amber-50 text-amber-800 border-amber-200';
  } else if (['REJECTED', 'FAILED', 'DEAD_LETTER', 'EXPIRED', 'CANCELLED', 'INCOMPLETE', 'QUARANTINED', 'UPHELD'].includes(s)) {
    cls = 'bg-rose-50 text-rose-700 border-rose-200';
  } else if (['APPEALED', 'RENEWED', 'RETRYING', 'PROCESSING'].includes(s)) {
    cls = 'bg-indigo-50 text-indigo-700 border-indigo-200';
  }

  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${cls}`}>
      {s.replace(/_/g, ' ')}
    </span>
  );
}
