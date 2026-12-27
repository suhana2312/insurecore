'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  BarChart3,
  FileCheck2,
  FilePlus2,
  LayoutDashboard,
  LogOut,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import { useEffect } from 'react';
import { useAuth } from '@/lib/auth';

const NAV = [
  { href: '/', label: 'Overview', icon: LayoutDashboard, roles: 'all' as const },
  { href: '/quotes', label: 'Quotes & Underwriting', icon: FilePlus2, roles: 'all' as const },
  { href: '/policies', label: 'Policies & Renewals', icon: Shield, roles: 'all' as const },
  { href: '/claims', label: 'Claims & Evidence', icon: FileCheck2, roles: 'all' as const },
  {
    href: '/analytics',
    label: 'Claims Analytics',
    icon: BarChart3,
    roles: ['administrator', 'underwriter', 'claims_officer', 'finance_officer'],
  },
  {
    href: '/admin',
    label: 'Admin & Audit Trail',
    icon: ShieldAlert,
    roles: ['administrator', 'underwriter', 'claims_officer', 'finance_officer'],
  },
];

export function AppShell({ children, title, subtitle }: { children: React.ReactNode; title: string; subtitle?: string }) {
  const { user, ready, logout } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (ready && !user) {
      router.replace('/login');
    }
  }, [ready, user, router]);

  if (!ready || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading InsureCore workspace…
      </div>
    );
  }

  const visibleNav = NAV.filter((item) => item.roles === 'all' || item.roles.includes(user.role));

  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-brand-900 text-white lg:flex">
        <div className="flex items-center gap-2.5 border-b border-white/10 px-5 py-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/15">
            <Activity className="h-5 w-5 text-sky-200" />
          </div>
          <div>
            <p className="text-base font-bold tracking-tight">InsureCore</p>
            <p className="text-[11px] text-sky-200/80">Policy &amp; Claims Platform</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Primary navigation">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                  active ? 'bg-white/15 text-white' : 'text-sky-100/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-4">
          <p className="truncate text-sm font-semibold">{user.fullName}</p>
          <p className="mb-3 truncate text-xs uppercase tracking-wider text-sky-200/80">
            {user.role.replace(/_/g, ' ')}
          </p>
          <button
            type="button"
            onClick={async () => {
              await logout();
              router.replace('/login');
            }}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/10"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-slate-200 bg-white px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-slate-900">{title}</h1>
              {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded-full border border-sky-200 bg-sky-50 px-3 py-1 font-semibold uppercase tracking-wide text-brand-800">
                {user.role.replace(/_/g, ' ')}
              </span>
              <span className="hidden rounded-full border border-slate-200 bg-slate-100 px-3 py-1 font-medium text-slate-600 sm:inline">
                Synthetic Sandbox Data
              </span>
            </div>
          </div>
          <nav className="mt-3 flex gap-2 overflow-x-auto lg:hidden" aria-label="Mobile navigation">
            {visibleNav.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                  (item.href === '/' ? pathname === '/' : pathname.startsWith(item.href))
                    ? 'bg-brand-700 text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-6">{children}</main>
      </div>
    </div>
  );
}
