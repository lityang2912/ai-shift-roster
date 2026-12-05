// Staff portal — mobile-first. Own published shifts, today's shift, team
// roster, "Request an off day" (any date) and "Apply leave" (own shift, ≥1 day
// ahead) — both owner-approved — request history, replacement requests.
// Drafts and other staff's private records are never visible (server-enforced).

import { NotificationBell } from "../NotificationBell";
import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeftRight, CalendarDays, CalendarPlus, Check, LogOut, Paperclip, RefreshCw, Send, Users, X,
} from "lucide-react";
import { api, LEAVE_REASONS, REQUEST_KIND_LABEL, requestKind, type LeaveReason, type OffDayRequest, type ReplacementRequest, type RosterEntry, type SwapRequest, type SwapTarget } from "../api";
import { useAuth } from "../auth";
import {
  Badge, Button, Card, ConfirmDialog, dayName, EmptyState, ErrorState, hhmm, Loading,
  useAction, useEffectOnce, useToast,
} from "../ui";

interface PortalData {
  roster: Awaited<ReturnType<typeof api.portalRoster>> | null;
  replacements: ReplacementRequest[];
  offdays: OffDayRequest[];
}

export function PortalPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<{ request: ReplacementRequest; action: "accept" | "decline" } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const [roster, replacements, offdays] = await Promise.all([
        api.portalRoster().catch(() => null),
        api.portalReplacements(),
        api.portalOffdays().catch(() => ({ requests: [] })),
      ]);
      setData({ roster, replacements: replacements.requests, offdays: offdays.requests });
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load portal"); } finally { setLoading(false); }
  }, []);
  useEffectOnce(() => { void load(); });

  const respond = async () => {
    if (!confirm) return;
    setBusy(true);
    const ok = await run(async () => {
      await api.respondReplacement(confirm.request.id, confirm.action);
      await load();
    }, confirm.action === "accept" ? "Replacement accepted — you're confirmed for the shift" : "Replacement declined — your manager has been notified");
    setBusy(false);
    if (ok) setConfirm(null);
  };

  if (loading) return <Loading />;
  if (error) return <div className="mx-auto max-w-2xl p-6"><ErrorState message={error} onRetry={load} /></div>;
  if (!data) return null;

  const today = new Date().toISOString().slice(0, 10);
  const todayShifts = (data.roster?.entries ?? []).filter((e) => e.date === today);
  const upcoming = (data.roster?.entries ?? []).filter((e) => e.date > today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  const restDays = (data.roster ? 7 - new Set(data.roster.entries.map((e) => e.date)).size : 0);
  const pendingReps = data.replacements.filter((r) => r.status === "pending");

  return (
    <div className="mx-auto min-h-screen max-w-3xl space-y-4 p-4 pb-16 lg:p-6">
      {/* Header */}
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CalendarDays size={20} className="text-navy-600" />
          <div>
            <h1 className="text-base font-bold text-navy-800">ShiftCover</h1>
            <p className="text-xs text-slate-500">Hi {user?.name} — week {data.roster?.weekStart ?? "—"}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { void load(); }}><RefreshCw size={14} /></Button>
          <div className="flex items-center gap-1">
            <NotificationBell />
            <Button variant="ghost" onClick={() => { logout(); navigate("/staff-login"); }}><LogOut size={14} /> Log out</Button>
          </div>
        </div>
      </header>

      {/* Notification banner: pending replacement requests */}
      {pendingReps.length > 0 && (
        <div className="rounded-xl2 border border-amber-300 bg-amber-50 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-800">
            <Users size={15} /> {pendingReps.length} replacement request{pendingReps.length > 1 ? "s" : ""} awaiting your response
          </p>
        </div>
      )}

      {/* Today's shift */}
      <Card title={<span className="flex items-center gap-2"><CalendarPlus size={14} /> Today — {dayName(today)} {today.slice(5)}</span>}>
        {todayShifts.length === 0 ? (
          <EmptyState title={data.roster ? "Rest day 🎉" : "No published roster yet"} hint={data.roster ? "No shift scheduled for you today." : "Your manager hasn't published the roster yet."} />
        ) : (
          <div className="space-y-2">
            {todayShifts.map((e) => (
              <div key={e.id} className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
                <div className="text-sm">
                  <span className="font-semibold text-navy-800">{hhmm(e.start)}–{hhmm(e.end)}</span>
                  {e.breakStart !== undefined && e.breakEnd !== undefined && (
                    <span className="ml-2 text-amber-700">☕ break {hhmm(e.breakStart)}–{hhmm(e.breakEnd)}</span>
                  )}
                </div>
                {e.status === "replacement" && <Badge tone="green">replacement</Badge>}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Replacement requests */}
      <Card title="Replacement requests">
        {data.replacements.length === 0 ? (
          <EmptyState title="No replacement requests" hint="Requests appear here when cover is needed." />
        ) : (
          <div className="space-y-2">
            {data.replacements.map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "pending" ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white"}`}>
                <div>
                  <span className="font-medium text-navy-700">{dayName(r.date)} {r.date}</span>
                  <Badge className="ml-2" tone={r.status === "pending" ? "amber" : r.status === "accepted" ? "green" : r.status === "declined" ? "red" : "grey"}>{r.status}</Badge>
                </div>
                {r.status === "pending" && (
                  <div className="flex gap-2">
                    <Button variant="success" onClick={() => setConfirm({ request: r, action: "accept" })}><Check size={13} /> Accept</Button>
                    <Button variant="secondary" onClick={() => setConfirm({ request: r, action: "decline" })}><X size={13} /> Decline</Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* My weekly schedule */}
      <Card title="My weekly schedule (published)">
        {!data.roster || data.roster.entries.length === 0 ? (
          <EmptyState title="No published shifts" />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              ...data.roster.entries.map((e) => ({ kind: "work" as const, key: e.id, date: e.date, start: e.start, e })),
              ...(data.roster.leaveDays ?? []).map((l) => ({ kind: "leave" as const, key: `leave-${l.id}`, date: l.date, start: l.start, l })),
            ].sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start).map((item) => item.kind === "leave" ? (
              <div key={item.key} className="rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 text-sm">
                <div className="flex justify-between">
                  <span className="font-medium text-slate-400 line-through decoration-red-500 decoration-2">{dayName(item.l.date)} {item.l.date.slice(5)}</span>
                  <span className="text-slate-400 line-through decoration-red-500 decoration-2">{hhmm(item.l.start)}–{hhmm(item.l.end)}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge tone="red">On leave{item.l.reason ? ` · ${item.l.reason}` : ""}</Badge>
                  <span className="text-slate-600">{item.l.coverName ? `${item.l.coverName} covers` : "Cover being arranged"}</span>
                </div>
              </div>
            ) : (
              <div key={item.key} className={`rounded-lg border px-3 py-2 text-sm ${item.e.date === today ? "border-emerald-300 bg-emerald-50" : "border-slate-200 bg-white"}`}>
                <div className="flex justify-between">
                  <span className="font-medium text-navy-700">{dayName(item.e.date)} {item.e.date.slice(5)}</span>
                  <span className="text-slate-600">{hhmm(item.e.start)}–{hhmm(item.e.end)}</span>
                </div>
                {item.e.breakStart !== undefined && item.e.breakEnd !== undefined && (
                  <p className="text-xs text-amber-700">☕ {hhmm(item.e.breakStart)}–{hhmm(item.e.breakEnd)}</p>
                )}
                {item.e.status === "replacement" && <Badge tone="green" className="mt-1">replacement</Badge>}
              </div>
            ))}
            <div className="rounded-lg border border-dashed border-slate-300 px-3 py-2 text-sm text-slate-400">
              {restDays} rest day{restDays === 1 ? "" : "s"} this week
            </div>
          </div>
        )}
      </Card>

      {/* Upcoming shifts */}
      {upcoming.length > 0 && (
        <Card title="Upcoming">
          <div className="flex flex-wrap gap-1.5">
            {upcoming.slice(0, 5).map((e) => (
              <Badge key={e.id} tone="navy">{dayName(e.date)} {e.date.slice(5)} · {hhmm(e.start)}</Badge>
            ))}
          </div>
        </Card>
      )}

      {/* Two separate requests — both wait for the owner's approval */}
      <OffDayForm onDone={load} />
      <LeaveForm onDone={load} myShifts={(data.roster?.entries ?? []).filter((e) => e.staffId === user?.staffId)} />
      <SwapCard onDone={load} myStaffId={user?.staffId} myShifts={(data.roster?.entries ?? []).filter((e) => e.staffId === user?.staffId)} />

      {/* Request history (off days + leave) */}
      <Card title="My requests">
        {data.offdays.length === 0 ? (
          <EmptyState title="No requests yet" hint="Request an off day or apply for leave above. Your manager approves each one." />
        ) : (
          <div className="space-y-2">
            {data.offdays.slice().sort((a, b) => b.date.localeCompare(a.date)).map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "given" ? "border-emerald-200 bg-emerald-50" : r.status === "not_given" ? "border-red-200 bg-red-50" : r.status === "cancelled" ? "border-slate-200 bg-white" : "border-amber-200 bg-amber-50"}`}>
                <div>
                  <Badge tone={requestKind(r) === "leave" ? "red" : "navy"}>{REQUEST_KIND_LABEL[requestKind(r)]}</Badge>
                  <span className="ml-2 font-medium text-navy-700">{dayName(r.date)} {r.date}</span>
                  {r.reason && <Badge className="ml-2" tone="grey">{r.reason}</Badge>}
                  {r.note && <span className="ml-2 text-xs italic text-slate-400">"{r.note}"</span>}
                  {(r.attachments?.length ?? 0) > 0 && (
                    <span className="ml-2 text-[11px] text-slate-500"><Paperclip size={10} className="inline" /> {r.attachments!.length} file(s) attached</span>
                  )}
                </div>
                <div className="text-xs">
                  {r.status === "requested" && <Badge tone="amber">waiting for admin approval</Badge>}
                  {r.status === "given" && <Badge tone="green">approved ✓</Badge>}
                  {r.status === "not_given" && (
                    <span className="text-slate-600">
                      <Badge tone="red">not approved</Badge>
                      {r.notGivenReason && <> · {r.notGivenReason}</>}
                      {r.alternativeDate && <> · suggested instead: <strong>{r.alternativeDate}</strong></>}
                    </span>
                  )}
                  {r.status === "cancelled" && <Badge tone="grey">cancelled</Badge>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirm !== null} busy={busy}
        title={confirm?.action === "accept" ? "Accept replacement?" : "Decline replacement?"}
        message={confirm ? `Shift on ${dayName(confirm.request.date)} ${confirm.request.date}. ${confirm.action === "accept" ? "Accepting confirms you as the replacement." : "Declining notifies your manager."}` : ""}
        confirmLabel={confirm?.action === "accept" ? "Yes, accept" : "Yes, decline"}
        tone={confirm?.action === "accept" ? "success" : "danger"}
        onConfirm={respond}
        onCancel={() => setConfirm(null)} />
    </div>
  );
}

// Local (browser) dates, so "today" matches the shop's clock, not UTC.
const isoLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayIso = () => isoLocal(new Date());
const tomorrowIso = () => { const d = new Date(); d.setDate(d.getDate() + 1); return isoLocal(d); };

const selectCls = "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-sky-500";
const inputCls = "w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs focus:border-transparent focus:outline-none focus:ring-2 focus:ring-sky-500";

// ── Request an off day: ANY date, no shift needed ───────────────────────────
function OffDayForm({ onDone }: { onDone: () => Promise<void> | void }) {
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const toast = useToast();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!date) { setFormError("Choose the date you want off."); return; }
    setSubmitting(true);
    try {
      await api.requestOffday(date, { kind: "offday", note: note || undefined });
      toast("success", `Off-day request for ${date} sent — waiting for admin approval`);
      setDate(""); setNote("");
      await onDone();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card title={<span className="flex items-center gap-2"><CalendarPlus size={14} /> Request an off day</span>}>
      <form onSubmit={submit} className="space-y-2.5 text-sm">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Date you want off</span>
            <input type="date" value={date} min={todayIso()} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Note (optional)</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="e.g. family trip" className={inputCls} />
          </label>
        </div>
        {formError && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{formError}</p>}
        <Button type="submit" loading={submitting} disabled={!date || submitting}>
          <Send size={12} /> Send request
        </Button>
        <p className="text-[11px] text-slate-400">Any date is fine. Your manager approves it before it shows on the roster.</p>
      </form>
    </Card>
  );
}

// ── Apply leave: one of MY shifts, at least one day before it ───────────────
function LeaveForm({ onDone, myShifts }: { onDone: () => Promise<void> | void; myShifts: RosterEntry[] }) {
  const [date, setDate] = useState("");
  const [reason, setReason] = useState<string>("Sick/MC");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const toast = useToast();

  // Only shifts from tomorrow onwards can take leave (≥1 day notice).
  const earliest = tomorrowIso();
  const leaveable = myShifts.filter((e) => e.date >= earliest).sort((a, b) => a.date.localeCompare(b.date));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!date) { setFormError("Choose which shift you need leave for."); return; }
    setSubmitting(true);
    try {
      const res = await api.requestOffday(date, { kind: "leave", reason: reason as LeaveReason, note: note || undefined });
      if (file) await api.uploadLeaveProof(res.request.id, file);
      toast("success", `Leave for ${date} sent${file ? " with proof attached" : ""} — waiting for admin approval`);
      setDate(""); setNote(""); setFile(null);
      await onDone();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card title={<span className="flex items-center gap-2"><CalendarDays size={14} /> Apply leave</span>}>
      <form onSubmit={submit} className="space-y-2.5 text-sm">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Which shift?</span>
            <select value={date} onChange={(e) => setDate(e.target.value)} className={selectCls}>
              <option value="">Choose your shift…</option>
              {leaveable.map((e) => (
                <option key={e.id} value={e.date}>
                  {dayName(e.date)} {e.date.slice(5)} · {hhmm(e.start)}–{hhmm(e.end)}
                </option>
              ))}
            </select>
            {leaveable.length === 0 && <span className="mt-1 block text-[11px] text-slate-400">No upcoming shifts from tomorrow onwards.</span>}
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Reason</span>
            <select value={reason} onChange={(e) => setReason(e.target.value)} className={selectCls}>
              {LEAVE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Note (optional)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="Anything the admin should know" className={inputCls} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Attach MC / Proof (JPG, PNG, PDF · max 5 MB · optional)</span>
          <input type="file" accept=".jpg,.jpeg,.png,.pdf,application/pdf,image/jpeg,image/png"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="w-full cursor-pointer rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs file:mr-2 file:rounded-md file:border-0 file:bg-sky-50 file:px-2.5 file:py-1 file:text-xs file:text-sky-700 hover:file:bg-sky-100" />
          {file && (
            <span className="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
              <Paperclip size={10} /> {file.name} ({(file.size / 1024).toFixed(0)} KB)
              <button type="button" onClick={(e) => { e.preventDefault(); setFile(null); }} className="ml-1 text-red-500 hover:underline">
                <X size={10} className="inline" /> remove
              </button>
            </span>
          )}
        </label>
        {formError && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{formError}</p>}
        <Button type="submit" loading={submitting} disabled={!date || submitting}>
          <Send size={12} /> Apply leave
        </Button>
        <p className="text-[11px] text-slate-400">Apply at least one day before the shift (earliest: {earliest}). Your manager approves it and arranges cover.</p>
      </form>
    </Card>
  );
}

// ── Swap a shift with a colleague: they accept, then the admin approves ─────
const SWAP_STATUS: Record<SwapRequest["status"], { label: string; tone: "amber" | "green" | "red" | "grey" }> = {
  pending_peer: { label: "waiting for colleague", tone: "amber" },
  pending_owner: { label: "waiting for admin approval", tone: "amber" },
  approved: { label: "approved ✓", tone: "green" },
  declined: { label: "declined by colleague", tone: "red" },
  rejected: { label: "not approved", tone: "red" },
  cancelled: { label: "cancelled", tone: "grey" },
};

function SwapCard({ myShifts, myStaffId, onDone }: { myShifts: RosterEntry[]; myStaffId?: string; onDone: () => Promise<void> | void }) {
  const [targets, setTargets] = useState<SwapTarget[]>([]);
  const [swaps, setSwaps] = useState<SwapRequest[]>([]);
  const [mine, setMine] = useState("");
  const [theirs, setTheirs] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const toast = useToast();

  const load = useCallback(async () => {
    const [t, s] = await Promise.all([
      api.swapTargets().catch(() => ({ weekStart: null, targets: [] as SwapTarget[] })),
      api.portalSwaps().catch(() => ({ swaps: [] as SwapRequest[] })),
    ]);
    setTargets(t.targets); setSwaps(s.swaps);
  }, []);
  useEffectOnce(() => { void load(); });

  const earliest = tomorrowIso();
  const offerable = myShifts.filter((e) => e.date >= earliest && !e.pinned).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  const shiftLabel = (s: { date: string; start: number; end: number; shopId: string } | null, fallbackDate: string) =>
    s ? `${dayName(s.date)} ${s.date.slice(5)} · ${hhmm(s.start)}–${hhmm(s.end)} · ${s.shopId}` : fallbackDate;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!mine || !theirs) { setFormError("Choose your shift and the colleague's shift."); return; }
    setSubmitting(true);
    try {
      const res = await api.requestSwap(mine, theirs, note || undefined);
      toast("success", `Swap request sent to ${res.swap.toName} — they accept, then the admin approves`);
      setMine(""); setTheirs(""); setNote("");
      await load(); await onDone();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Request failed");
    } finally { setSubmitting(false); }
  };

  const respond = async (r: SwapRequest, action: "accept" | "decline" | "cancel") => {
    try {
      await api.respondSwap(r.id, action);
      toast("success", action === "accept" ? "Swap accepted — waiting for admin approval" : action === "decline" ? "Swap declined" : "Swap request cancelled");
      await load(); await onDone();
    } catch (err) { toast("error", err instanceof Error ? err.message : "Failed"); }
  };

  return (
    <Card title={<span className="flex items-center gap-2"><ArrowLeftRight size={14} /> Swap a shift</span>}>
      <form onSubmit={submit} className="space-y-2.5 text-sm">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">My shift to give</span>
            <select value={mine} onChange={(e) => setMine(e.target.value)} className={selectCls}>
              <option value="">Choose your shift…</option>
              {offerable.map((e) => (
                <option key={e.id} value={e.id}>{dayName(e.date)} {e.date.slice(5)} · {hhmm(e.start)}–{hhmm(e.end)} · {e.shopId}</option>
              ))}
            </select>
            {offerable.length === 0 && <span className="mt-1 block text-[11px] text-slate-400">No upcoming shifts from tomorrow onwards.</span>}
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Colleague's shift I take</span>
            <select value={theirs} onChange={(e) => setTheirs(e.target.value)} className={selectCls}>
              <option value="">Choose a colleague's shift…</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>{t.staffName} — {dayName(t.date)} {t.date.slice(5)} · {hhmm(t.start)}–{hhmm(t.end)} · {t.shopId}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Note (optional)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="e.g. doctor appointment that morning" className={inputCls} />
        </label>
        {formError && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{formError}</p>}
        <Button type="submit" loading={submitting} disabled={!mine || !theirs || submitting}>
          <Send size={12} /> Ask to swap
        </Button>
        <p className="text-[11px] text-slate-400">Your colleague accepts first, then the admin approves. Rules (hours, rest, allowed shops) are checked.</p>
      </form>

      {swaps.length > 0 && (
        <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          {swaps.map((r) => {
            const incoming = r.toStaffId === myStaffId;
            const st = SWAP_STATUS[r.status];
            return (
              <div key={r.id} className={`rounded-lg border px-3 py-2 text-sm ${incoming && r.status === "pending_peer" ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-navy-700">
                    {incoming ? `${r.fromName} asks you to swap` : `You asked ${r.toName}`}
                  </span>
                  <Badge tone={st.tone}>{st.label}</Badge>
                </div>
                <div className="mt-1 text-xs text-slate-600">
                  {incoming ? "You'd work" : "You give"}: <strong>{shiftLabel(r.fromShift, r.fromDate)}</strong><br />
                  {incoming ? "and give" : "You take"}: <strong>{shiftLabel(r.toShift, r.toDate)}</strong>
                  {r.note && <span className="ml-1 italic text-slate-400">"{r.note}"</span>}
                  {r.decisionNote && <span className="ml-1 text-slate-500">· {r.decisionNote}</span>}
                </div>
                {incoming && r.status === "pending_peer" && (
                  <div className="mt-2 flex gap-2">
                    <Button variant="success" onClick={() => void respond(r, "accept")}><Check size={13} /> Accept</Button>
                    <Button variant="secondary" onClick={() => void respond(r, "decline")}><X size={13} /> Decline</Button>
                  </div>
                )}
                {!incoming && (r.status === "pending_peer" || r.status === "pending_owner") && (
                  <div className="mt-2"><Button variant="ghost" onClick={() => void respond(r, "cancel")}>Cancel request</Button></div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
