// Auth context: holds the logged-in user + business, exposes login/logout,
// and reacts to session expiry from the API client.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getToken, onSessionExpired, setToken, type UserInfo } from "./api";

interface Business { id: string; name: string; weekStart: string }

interface AuthState {
  user: UserInfo | null;
  business: Business | null;
  loading: boolean;
  loginOwner: (email: string, password: string) => Promise<void>;
  loginStaff: (businessId: string, username: string, password: string) => Promise<void>;
  registerOwner: (b: { name: string; email: string; password: string; businessName: string; demo?: boolean }) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [business, setBusiness] = useState<Business | null>(null);
  const [loading, setLoading] = useState(Boolean(getToken()));

  const refresh = useCallback(async () => {
    if (!getToken()) { setUser(null); setBusiness(null); return; }
    try {
      const me = await api.me();
      setUser(me.user);
      setBusiness(me.business);
    } catch {
      setToken(null);
      setUser(null);
      setBusiness(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => onSessionExpired(() => { setUser(null); setBusiness(null); }), []);

  const applyAuth = useCallback((r: { token: string; user: UserInfo; business?: Business }) => {
    setToken(r.token);
    setUser(r.user);
    setBusiness(r.business ?? null);
  }, []);

  const loginOwner = useCallback(async (email: string, password: string) => {
    applyAuth(await api.loginOwner(email, password));
    await refresh();
  }, [applyAuth, refresh]);

  const loginStaff = useCallback(async (businessId: string, username: string, password: string) => {
    applyAuth(await api.loginStaff(businessId, username, password));
    await refresh();
  }, [applyAuth, refresh]);

  const registerOwner = useCallback(async (b: { name: string; email: string; password: string; businessName: string; demo?: boolean }) => {
    applyAuth(await api.register(b));
    await refresh();
  }, [applyAuth, refresh]);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setBusiness(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, business, loading, loginOwner, loginStaff, registerOwner, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
