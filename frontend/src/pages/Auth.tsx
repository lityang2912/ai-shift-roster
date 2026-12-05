// Authentication pages: owner login, owner registration, staff login
// (business id + username), and the temp-password change flow.

import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import { useAuth } from "../auth";
import { api } from "../api";
import { Button, Field, Input, useAction, useToast } from "../ui";

function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4 sm:p-6">
      <div className="w-full max-w-sm rounded-xl2 border border-slate-200 bg-white p-6 shadow-sm sm:my-auto">
        <div className="mb-5 flex items-center gap-2">
          <CalendarDays size={22} className="text-navy-600" />
          <div>
            <h1 className="text-lg font-bold text-navy-800">ShiftCover</h1>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
        </div>
        <h2 className="mb-4 text-sm font-semibold text-navy-700">{title}</h2>
        {children}
        {footer && <div className="mt-4 border-t border-slate-100 pt-3 text-center text-xs text-slate-500">{footer}</div>}
      </div>
    </div>
  );
}

export function OwnerLoginPage() {
  const { loginOwner, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = useAction();

  if (user) return <Navigate to={location.state?.from ?? "/ai"} replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!email || !password) { setError("Username/email and password are required."); return; }
    setBusy(true);
    const ok = await run(async () => { await loginOwner(email, password); });
    setBusy(false);
    if (ok) navigate("/ai", { replace: true });
  };

  return (
    <AuthShell title="Admin login" subtitle="Workforce scheduling for multi-branch retail" footer={null}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Email or username"><Input type="text" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@business.com" autoComplete="username" /></Field>
        <Field label="Password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="current-password" /></Field>
        {error && <p className="text-xs font-medium text-red-600">{error}</p>}
        <Button type="submit" loading={busy}>Log in</Button>
        <Link to="/staff-login" className="text-center text-xs text-navy-500 hover:underline">I'm a staff member →</Link>
      </form>
    </AuthShell>
  );
}

export function StaffLoginPage() {
  const { loginStaff, user } = useAuth();
  const navigate = useNavigate();
  // If a staff session exists (e.g. login committed right after navigate),
  // move on to the portal automatically.
  useEffect(() => {
    if (user?.role === "staff") navigate("/portal", { replace: true });
  }, [user, navigate]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!username.trim() || !password) {
      setError("Username and password are required.");
      return;
    }
    setBusy(true);
    try {
      // The new login replaces any existing session token — no explicit logout
      // needed (calling logout() first would null the user mid-flight and make
      // the /portal redirect bounce back to the login page).
      await loginStaff(username.trim(), password);
      navigate("/portal", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Staff login" subtitle="View your published shifts and requests" footer={<span>Not staff? <Link className="font-medium text-navy-600 hover:underline" to="/login">Admin login</Link></span>}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Username"><Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. ali" autoComplete="username" autoFocus /></Field>
        <Field label="Password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
        {error && <p className="text-xs font-medium text-red-600">{error}</p>}
        <Button type="submit" loading={busy}>Log in</Button>
      </form>
    </AuthShell>
  );
}

/** Forced temp-password change on first staff login (V11). */
export function ChangePasswordPage() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (next.length < 8) { setError("New password must be at least 8 characters."); return; }
    if (next !== confirm) { setError("Passwords do not match."); return; }
    setBusy(true);
    try {
      await api.changePassword(current, next);
      await refresh();
      toast("success", "Password updated");
      navigate(user?.role === "staff" ? "/portal" : "/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to change password");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Set a new password" subtitle="You're using a temporary password" footer={null as unknown as React.ReactNode}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Temporary password"><Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field label="New password" hint="Minimum 8 characters"><Input type="password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <Field label="Confirm new password"><Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        {error && <p className="text-xs font-medium text-red-600">{error}</p>}
        <Button type="submit" loading={busy}>Update password</Button>
      </form>
    </AuthShell>
  );
}
