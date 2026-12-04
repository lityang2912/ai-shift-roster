// Auth context: holds the logged-in user + business, exposes login/logout,
// and reacts to session expiry from the API client.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, getToken, onSessionExpired, setToken, type UserInfo } from "./api";

interface Business { id: string; name: string; weekStart: string }

interface AuthState {
  user: UserInfo | null;
  business: Business | null;
  loading: boolean;
  loginOwner: (email: string, password: string) => Promise<void>;
  loginStaff: (username: string, password: string, businessId?: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [business, setBusiness] = useState<Business | null>(null);
  const [loading, setLoading] = useState(Boolean(getToken()));

  // Request sequence guard: only the LATEST refresh may write state. A stale
  // refresh (StrictMode double-mount, or one started before a login) resolving
  // late can no longer clobber the newer session with nulls.
  const refreshSeq = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    if (!getToken()) { if (seq === refreshSeq.current) { setUser(null); setBusiness(null); } return; }
    try {
      const me = await api.me();
      if (seq !== refreshSeq.current) return; // superseded by a newer call
      setUser(me.user);
      setBusiness(me.business);
    } catch {
      if (seq !== refreshSeq.current) return; // superseded — do not clear
      setToken(null);
      setUser(null);
      setBusiness(null);
    } finally {
      if (seq === refreshSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => onSessionExpired(() => { setUser(null); setBusiness(null); }), []);

  const applyAuth = useCallback((r: { token: string; user: UserInfo; business?: Business }) => {
    refreshSeq.current++; // invalidate any in-flight refresh using the old token
    setToken(r.token);
    setUser(r.user);
    setBusiness(r.business ?? null);
  }, []);

  const loginOwner = useCallback(async (email: string, password: string) => {
    applyAuth(await api.loginOwner(email, password));
    await refresh();
  }, [applyAuth, refresh]);

  const loginStaff = useCallback(async (username: string, password: string, businessId?: string) => {
    applyAuth(await api.loginStaff(username, password, businessId));
    await refresh();
  }, [applyAuth, refresh]);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setBusiness(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, business, loading, loginOwner, loginStaff, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
