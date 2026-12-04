// Shared UI primitives: buttons, badges, cards, form fields, modals, state
// placeholders and toasts. Design tokens come from index.css (@theme).

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from "lucide-react";

// ── Button ───────────────────────────────────────────────────────────────────
type ButtonVariant = "primary" | "secondary" | "danger" | "ghost" | "success";
export function Button({ variant = "primary", className = "", loading, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & React.RefAttributes<HTMLButtonElement> & { variant?: ButtonVariant; loading?: boolean }) {
  const styles: Record<ButtonVariant, string> = {
    primary: "bg-navy-600 text-white hover:bg-navy-700 disabled:bg-navy-300",
    secondary: "bg-white text-navy-700 border border-slate-300 hover:bg-slate-50",
    danger: "bg-red-600 text-white hover:bg-red-700",
    success: "bg-emerald-600 text-white hover:bg-emerald-700",
    ghost: "text-navy-600 hover:bg-navy-50",
  };
  return (
    <button
      {...props}
      disabled={props.disabled || loading}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${styles[variant]} ${className}`}
    >
      {loading && <Loader2 size={14} className="animate-spin" />}
      {children}
    </button>
  );
}

// ── Card ─────────────────────────────────────────────────────────────────────
export function Card({ title, actions, children, className = "", bodyClassName = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <div className={`flex min-h-0 flex-col rounded-xl2 border border-slate-200 bg-white shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 className="text-sm font-semibold text-navy-800">{title}</h3>
          {actions}
        </div>
      )}
      <div className={`min-h-0 p-4 ${bodyClassName}`}>{children}</div>
    </div>
  );
}

// ── Status badges ────────────────────────────────────────────────────────────
type Tone = "green" | "amber" | "red" | "navy" | "grey";
const toneClasses: Record<Tone, string> = {
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  red: "bg-red-50 text-red-700 border-red-200",
  navy: "bg-navy-50 text-navy-700 border-navy-200",
  grey: "bg-slate-100 text-slate-600 border-slate-200",
};
export function Badge({ tone = "grey", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${toneClasses[tone]} ${className}`}>{children}</span>;
}

// ── Form fields ──────────────────────────────────────────────────────────────
export function Field({ label, error, children, hint, labelClassName = "" }: { label: string; error?: string; hint?: string; children: ReactNode; labelClassName?: string }) {
  return (
    <label className="flex flex-col gap-1">
      <span className={`text-xs font-medium text-navy-700 ${labelClassName}`}>{label}</span>
      {children}
      {hint && !error && <span className="text-[11px] text-slate-400">{hint}</span>}
      {error && <span className="text-[11px] font-medium text-red-600">{error}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-navy-900 placeholder:text-slate-400 focus:border-navy-500";

export function Select({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputClass} ${props.className ?? ""}`}>{children}</select>;
}
export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputClass} ${props.className ?? ""}`} />;
}

// ── States ───────────────────────────────────────────────────────────────────
export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
      <Loader2 size={18} className="animate-spin text-navy-500" /> {label}
    </div>
  );
}
export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl2 border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
      <Info size={22} className="text-slate-400" />
      <p className="text-sm font-medium text-navy-700">{title}</p>
      {hint && <p className="max-w-sm text-xs text-slate-500">{hint}</p>}
      {action}
    </div>
  );
}
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl2 border border-red-200 bg-red-50 px-4 py-3">
      <p className="flex items-center gap-2 text-sm font-medium text-red-700"><XCircle size={16} /> {message}</p>
      {onRetry && <Button variant="secondary" onClick={onRetry}>Retry</Button>}
    </div>
  );
}

// ── Confirmation dialog ──────────────────────────────────────────────────────
export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", tone = "primary", onConfirm, onCancel, busy }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string;
  tone?: ButtonVariant; onConfirm: () => void; onCancel: () => void; busy?: boolean;
}) {
  const confirmBtn = useRef<HTMLButtonElement>(null);
  // Focus trap: focus the confirm button on open, Escape closes, Tab cycles
  // between the two dialog buttons only.
  useEffect(() => {
    if (!open) return;
    confirmBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onCancel(); }
      if (e.key === "Tab") {
        e.preventDefault();
        (document.activeElement === confirmBtn.current
          ? confirmBtn.current?.previousElementSibling as HTMLElement | null
          : confirmBtn.current)?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-900/40 p-4" onClick={onCancel}>
      <div className="w-full max-w-sm rounded-xl2 bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}
        role="alertdialog" aria-modal="true" aria-label={title}>
        <h3 className="mb-1 text-sm font-semibold text-navy-800">{title}</h3>
        <div className="mb-4 text-sm text-slate-600">{message}</div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button ref={confirmBtn} variant={tone} onClick={onConfirm} loading={busy}>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}

// ── Modal (generic form dialog) ──────────────────────────────────────────────
export function Modal({ open, title, onClose, children, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Focus trap: focus the dialog on open, Escape closes, Tab cycles inside.
  useEffect(() => {
    if (!open) return;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      if (e.key === "Tab" && ref.current) {
        const focusables = ref.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (!ref.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-navy-900/40 p-4 py-10" onClick={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className={`w-full ${wide ? "max-w-2xl" : "max-w-md"} rounded-xl2 bg-white shadow-lg outline-none`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <h3 className="text-sm font-semibold text-navy-800">{title}</h3>
          <button onClick={onClose} aria-label="Close dialog" className="rounded p-1 text-slate-400 hover:bg-slate-100"><X size={16} /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

// ── Toasts ───────────────────────────────────────────────────────────────────
type Toast = { id: number; kind: "success" | "error" | "info"; message: string };
const ToastContext = createContext<(kind: Toast["kind"], message: string) => void>(() => {});
export function useToast() { return useContext(ToastContext); }

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], message: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-80 flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} className={`pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-md ${toneClasses[t.kind === "success" ? "green" : t.kind === "error" ? "red" : "navy"]} bg-white`}>
            {t.kind === "success" ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" />
              : t.kind === "error" ? <AlertTriangle size={16} className="mt-0.5 shrink-0 text-red-600" />
              : <Info size={16} className="mt-0.5 shrink-0 text-navy-500" />}
            <span className="text-navy-800">{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** Run an async action with toast error handling; returns success boolean. */
export function useAction() {
  const toast = useToast();
  return useCallback(async (fn: () => Promise<void>, successMessage?: string) => {
    try {
      await fn();
      if (successMessage) toast("success", successMessage);
      return true;
    } catch (err) {
      toast("error", err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [toast]);
}

// ── Time helpers (minutes ⇄ HH:MM) ───────────────────────────────────────────
export function hhmm(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function dayName(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return DAY_NAMES[new Date(y!, (m ?? 1) - 1, d!, 12).getDay()] ?? "";
}
export function addDaysIso(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y!, (m ?? 1) - 1, d!, 12);
  dt.setDate(dt.getDate() + n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** Monday (ISO date) of the calendar week containing today, local time. */
export function currentMondayIso(): string {
  const now = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  return addDaysIso(today, -((now.getDay() + 6) % 7));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Exact Mon–Sun range for a week, e.g. "7 – 13 Dec 2026" or "28 Dec 2026 – 3 Jan 2027". */
export function weekRangeLabel(weekStart: string): string {
  const end = addDaysIso(weekStart, 6);
  const [y1, m1, d1] = weekStart.split("-").map(Number);
  const [y2, m2, d2] = end.split("-").map(Number);
  const mon = (m: number) => MONTHS[m - 1];
  if (y1 !== y2) return `${d1} ${mon(m1!)} ${y1} – ${d2} ${mon(m2!)} ${y2}`;
  if (m1 !== m2) return `${d1} ${mon(m1!)} – ${d2} ${mon(m2!)} ${y2}`;
  return `${d1} – ${d2} ${mon(m2!)} ${y2}`;
}

export function useEffectOnce(fn: () => void) {
  useEffect(() => { fn(); /* eslint-disable-line react-hooks/exhaustive-deps */ }, []);
}
