'use client';

import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { getDashboardRouteForRole, type UserRole } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export function RoleGuard({
  allowedRoles,
  children,
}: {
  allowedRoles: UserRole[];
  children: React.ReactNode;
}) {
  const { user, ready } = useAuth();

  if (!ready || !user) return null;

  if (!allowedRoles.includes(user.role)) {
    const fallbackRoute = getDashboardRouteForRole(user.role);
    return (
      <div className="mx-auto my-12 max-w-lg rounded-2xl border border-rose-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="mt-4 text-xl font-bold text-slate-900">403 — Access Denied</h2>
        <p className="mt-2 text-sm text-slate-600">
          Your role (<span className="font-semibold uppercase">{user.role.replace(/_/g, ' ')}</span>) is not
          authorized to access this dashboard. Backend APIs also enforce this restriction.
        </p>
        <div className="mt-6">
          <Link href={fallbackRoute} className="btn-primary">
            Return to Your Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
