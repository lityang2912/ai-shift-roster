// Authentication pages: owner login, owner registration, staff login
// (business id + username), and the temp-password change flow.

import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import { useAuth } from "../auth";
import { api } from "../api";
import { Button, Field, Input, useAction, useToast } from "../ui";

function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-sm rounded-xl2 border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2">
          <CalendarDays size={22} className="text-navy-600" />
          <div>
            <h1 className="text-lg font-bold text-navy-800">ShiftCover</h1>
            <p className="text-xs text-slate-500">{subtitle}</p>
          </div>
        </div>
        <h2 className="mb-4 text-sm font-semibold text-navy-700">{title}</h2>
        {children}
        <div className="mt-4 border-t border-slate-100 pt-3 text-center text-xs text-slate-500">{footer}</div>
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

  if (user) return <Navigate to={location.state?.from ?? "/dashboard"} replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!email || !password) { setError("Email and password are required."); return; }
    setBusy(true);
    const ok = await run(async () => { await loginOwner(email, password); });
    setBusy(false);
    if (ok) navigate("/dashboard");
  };

  return (
    <AuthShell title="Owner login" subtitle="Workforce scheduling for multi-branch retail" footer={<span>New business? <Link className="font-medium text-navy-600 hover:underline" to="/register">Create an account</Link></span>}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@business.com" autoComplete="email" /></Field>
        <Field label="Password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="current-password" /></Field>
        {error && <p className="text-xs font-medium text-red-600">{error}</p>}
        <Button type="submit" loading={busy}>Log in</Button>
        <Link to="/staff-login" className="text-center text-xs text-navy-500 hover:underline">I'm a staff member →</Link>
      </form>
    </AuthShell>
  );
}

export function OwnerRegisterPage() {
  const { registerOwner } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "", businessName: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const run = useAction();

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!form.name.trim()) errs.name = "Name is required.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) errs.email = "Valid email required.";
    if (form.password.length < 8) errs.password = "At least 8 characters.";
    if (form.password !== form.confirm) errs.confirm = "Passwords do not match.";
    if (!form.businessName.trim()) errs.businessName = "Business name is required.";
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    const ok = await run(async () => {
      await registerOwner({ name: form.name, email: form.email, password: form.password, businessName: form.businessName });
    }, "Business created");
    setBusy(false);
    if (ok) navigate("/dashboard");
  };

  return (
    <AuthShell title="Create your business" subtitle="Owner account registration" footer={<span>Already registered? <Link className="font-medium text-navy-600 hover:underline" to="/login">Log in</Link></span>}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Your name" error={errors.name}><Input value={form.name} onChange={set("name")} placeholder="Jane Tan" /></Field>
        <Field label="Email" error={errors.email}><Input type="email" value={form.email} onChange={set("email")} placeholder="owner@business.com" /></Field>
        <Field label="Password" error={errors.password} hint="Minimum 8 characters"><Input type="password" value={form.password} onChange={set("password")} /></Field>
        <Field label="Confirm password" error={errors.confirm}><Input type="password" value={form.confirm} onChange={set("confirm")} /></Field>
        <Field label="Business name" error={errors.businessName}><Input value={form.businessName} onChange={set("businessName")} placeholder="Jane's Retail Group" /></Field>
        <Button type="submit" loading={busy}>Create business</Button>
        <p className="text-[11px] text-slate-400">Your business starts empty — add branches and staff from the dashboard.</p>
      </form>
    </AuthShell>
  );
}

export function StaffLoginPage() {
  const { loginStaff, user } = useAuth();
  const navigate = useNavigate();
  const [businessId, setBusinessId] = useState(localStorage.getItem("shiftcover_staff_biz") ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = useAction();

  if (user) return <Navigate to={user.role === "staff" ? "/portal" : "/dashboard"} replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!businessId.trim() || !username.trim() || !password) {
      setError("Business ID, username and password are required.");
      return;
    }
    setBusy(true);
    localStorage.setItem("shiftcover_staff_biz", businessId.trim());
    const ok = await run(async () => { await loginStaff(businessId.trim(), username.trim(), password); });
    setBusy(false);
    if (ok) navigate("/portal");
  };

  return (
    <AuthShell title="Staff login" subtitle="View your published shifts and requests" footer={<span>Not staff? <Link className="font-medium text-navy-600 hover:underline" to="/login">Owner login</Link></span>}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Business ID" hint="Ask your manager for this ID (biz-…)">
          <Input value={businessId} onChange={(e) => setBusinessId(e.target.value)} placeholder="biz-xxxx" />
        </Field>
        <Field label="Username"><Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. jtan" autoComplete="username" /></Field>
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
