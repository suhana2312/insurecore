'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import {
  apiFetch,
  clearAccessSession,
  getCsrfToken,
  getDashboardRouteForRole,
  refreshSessionViaCookie,
  setAccessSession,
  type SessionUser,
} from './api';

export interface LoginResult {
  user: SessionUser;
  redirectTo: string;
}

interface AuthContextValue {
  user: SessionUser | null;
  ready: boolean;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<LoginResult>;
  demoLogin: (role: SessionUser['role']) => Promise<LoginResult>;
  logout: () => Promise<void>;
  setAuthenticatedSession: (user: SessionUser, accessToken: string, csrfToken?: string | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    // Restore session silently via HttpOnly refresh cookie + CSRF double-submit header
    refreshSessionViaCookie()
      .then((refreshed) => {
        if (!active) return;
        setUser(refreshed?.user ?? null);
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const setAuthenticatedSession = (nextUser: SessionUser, accessToken: string, csrfToken?: string | null) => {
    setAccessSession(accessToken, csrfToken ?? null);
    setUser(nextUser);
  };

  const login = async (email: string, password: string, rememberMe = false): Promise<LoginResult> => {
    const data = await apiFetch<{
      user: SessionUser;
      accessToken: string;
      csrfToken?: string;
      redirectTo?: string;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, rememberMe }),
    });
    setAuthenticatedSession(data.user, data.accessToken, data.csrfToken ?? null);
    return {
      user: data.user,
      redirectTo: data.redirectTo || getDashboardRouteForRole(data.user.role),
    };
  };

  const demoLogin = async (role: SessionUser['role']): Promise<LoginResult> => {
    const data = await apiFetch<{
      user: SessionUser;
      accessToken: string;
      csrfToken?: string;
      redirectTo?: string;
    }>('/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
    setAuthenticatedSession(data.user, data.accessToken, data.csrfToken ?? null);
    return {
      user: data.user,
      redirectTo: data.redirectTo || getDashboardRouteForRole(data.user.role),
    };
  };

  const logout = async () => {
    const csrf = getCsrfToken();
    try {
      await apiFetch(
        '/auth/logout',
        {
          method: 'POST',
          headers: csrf ? { 'x-csrf-token': csrf } : undefined,
        },
        false
      );
    } catch {
      // ignore if session already revoked/expired
    }
    clearAccessSession();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, ready, login, demoLogin, logout, setAuthenticatedSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
