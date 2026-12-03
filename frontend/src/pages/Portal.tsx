// Staff portal — mobile-first. Own published shifts, today's shift, team
// roster, off-day request history with allocation outcomes, replacement
// requests (accept/decline), attendance, published WhatsApp export.
// Drafts and other staff's private records are never visible (server-enforced).

import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CalendarDays, CalendarPlus, Check, ClipboardList, Clock, LogOut, Paperclip, RefreshCw, Send, Users, X,
} from "lucide-react";
import { api, friendlyError, LEAVE_REASONS, type LeaveReason, type OffDayRequest, type ReplacementRequest, type RosterEntry } from "../api";
import { useAuth } from "../auth";
import {
  Badge, Button, Card, ConfirmDialog, dayName, EmptyState, ErrorState, hhmm, Loading,
  useAction, useEffectOnce, useToast,
} from "../ui";

interface PortalData {
  roster: { weekStart: string; publishedAt: string; entries: RosterEntry[] } | null;
  replacements: ReplacementRequest[];
  attendance: { id: string; date: string; status: string; checkIn?: string; checkOut?: string }[];
  offdays: OffDayRequest[];
}

export function PortalPage() {
  const { user, business, logout } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  // Per-card loading on manual refresh: cards keep their content and dim
  // instead of the whole page collapsing to a spinner (avoids layout jump).
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<{ request: ReplacementRequest; action: "accept" | "decline" } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useAction();

  const load = useCallback(async (isRefresh = false) => {
    setError("");
    if (isRefresh) setRefreshing(true); // dim content, keep layout (no flash)
    try {
      const [roster, replacements, attendance, offdays] = await Promise.all([
        api.portalRoster().catch(() => null),
        api.portalReplacements(),
        api.portalAttendance().catch(() => ({ records: [] })),
        api.portalOffdays().catch(() => ({ requests: [] })),
      ]);
      setData({ roster, replacements: replacements.requests, attendance: attendance.records, offdays: offdays.requests });
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load portal"); } finally { setLoading(false); setRefreshing(false); }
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
  const upcoming = (data.roster?.entries ?? []).filter((e) => e.date > today);
  const restDays = (data.roster ? 7 - new Set(data.roster.entries.map((e) => e.date)).size : 0);
  const pendingReps = data.replacements.filter((r) => r.status === "pending");

  return (
    <div className="mx-auto min-h-screen max-w-3xl space-y-4 p-4 pb-16 lg:p-6">
      {/* Header */}
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CalendarDays size={20} className="text-navy-600" />
          <div>
            <h1 className="text-base font-bold text-navy-800">{business?.name ?? "ShiftCover"}</h1>
            <p className="text-xs text-slate-500">Hi {user?.name} — week {data.roster?.weekStart ?? "—"}</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { void load(true); }} disabled={refreshing} aria-label="Refresh portal data">
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
          </Button>
          <Button variant="ghost" onClick={() => { logout(); navigate("/staff-login"); }}><LogOut size={14} /> Log out</Button>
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
            {data.roster.entries.map((e) => (
              <div key={e.id} className={`rounded-lg border px-3 py-2 text-sm ${e.date === today ? "border-emerald-300 bg-emerald-50" : "border-slate-200 bg-white"}`}>
                <div className="flex justify-between">
                  <span className="font-medium text-navy-700">{dayName(e.date)} {e.date.slice(5)}</span>
                  <span className="text-slate-600">{hhmm(e.start)}–{hhmm(e.end)}</span>
                </div>
                {e.breakStart !== undefined && e.breakEnd !== undefined && (
                  <p className="text-xs text-amber-700">☕ {hhmm(e.breakStart)}–{hhmm(e.breakEnd)}</p>
                )}
                {e.status === "replacement" && <Badge tone="green" className="mt-1">replacement</Badge>}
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

      {/* Request an off day (F9: optional reason + MC/proof attachment) */}
      <OffDayRequestForm onDone={() => load(true)} />

      {/* Off-day requests (engine allocation outcomes) */}
      <Card title="My off-day requests">
        {data.offdays.length === 0 ? (
          <EmptyState title="No off-day requests" hint="Submit a request above; the scheduling engine allocates it automatically." />
        ) : (
          <div className="space-y-2">
            {data.offdays.map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "given" ? "border-emerald-200 bg-emerald-50" : r.status === "not_given" ? "border-red-200 bg-red-50" : "border-amber-200 bg-amber-50"}`}>
                <div>
                  <span className="font-medium text-navy-700">{dayName(r.date)} {r.date}</span>
                  {r.reason && <Badge className="ml-2" tone="navy">{r.reason}</Badge>}
                  {r.note && <span className="ml-2 text-xs italic text-slate-400">"{r.note}"</span>}
                  {(r.attachments?.length ?? 0) > 0 && (
                    <span className="ml-2 text-[11px] text-slate-500"><Paperclip size={10} className="inline" /> {r.attachments!.length} file(s) attached</span>
                  )}
                </div>
                <div className="text-xs">
                  {r.status === "requested" && <Badge tone="amber">awaiting allocation</Badge>}
                  {r.status === "given" && <Badge tone="green">allocated ✓</Badge>}
                  {r.status === "not_given" && (
                    <span className="text-slate-600"><Badge tone="red">not given</Badge> · alternative: <strong>{r.alternativeDate ?? "none"}</strong></span>
                  )}
                  {r.status === "cancelled" && <Badge tone="grey">cancelled</Badge>}
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="mt-2 text-[11px] text-slate-400">Allocation happens automatically when the roster is generated — no approval needed.</p>
      </Card>

      {/* Attendance */}
      <Card title={<span className="flex items-center gap-2"><ClipboardList size={14} /> My attendance</span>}>
        <ClockCard todayRecords={data.attendance.filter((a) => a.date === new Date().toISOString().slice(0, 10))} onDone={load} />
        {data.attendance.length === 0 ? (
          <EmptyState title="No attendance records" />
        ) : (
          <table aria-label="My attendance" className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase text-slate-400"><th className="pb-1">Date</th><th>Status</th><th>Check-in</th><th>Check-out</th></tr></thead>
            <tbody>
              {data.attendance.map((a) => (
                <tr key={a.id} className="border-t border-slate-100">
                  <td className="py-1.5">{a.date}</td>
                  <td><Badge tone={a.status === "present" ? "green" : a.status === "late" ? "amber" : a.status === "absent" ? "red" : "navy"}>{a.status.replace("_", " ")}</Badge></td>
                  <td>{a.checkIn ?? "—"}</td>
                  <td>{a.checkOut ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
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

// ── Off-day request form (F9: reason category + optional MC/proof upload) ────
function OffDayRequestForm({ onDone }: { onDone: () => Promise<void> | void }) {
  const [date, setDate] = useState("");
  const [reason, setReason] = useState<string>("Sick/MC");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const toast = useToast();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!date) { setFormError("Pick the day you need off."); return; }
    setSubmitting(true);
    try {
      const res = await api.requestOffday(date, { reason: reason as LeaveReason, note: note || undefined });
      if (file) await api.uploadLeaveProof(res.request.id, file);
      toast("success", `Off-day request for ${date} submitted${file ? " with proof attached" : ""}`);
      setDate(""); setNote(""); setFile(null);
      await onDone();
    } catch (err) {
      setFormError(friendlyError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card title={<span className="flex items-center gap-2"><CalendarPlus size={14} /> Request an off day</span>}>
      <form onSubmit={submit} className="space-y-2.5 text-sm">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Day off</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs focus:border-transparent focus:outline-none focus:ring-2 focus:ring-sky-500" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600">Reason</span>
            <select value={reason} onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-sky-500">
              {LEAVE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-slate-600">Note (optional)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120}
            placeholder="Anything the owner should know"
            className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs focus:border-transparent focus:outline-none focus:ring-2 focus:ring-sky-500" />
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
          <Send size={12} /> Submit request
        </Button>
        <p className="text-[11px] text-slate-400">The scheduling engine allocates requests during roster generation — within your weekly limit.</p>
      </form>
    </Card>
  );
}

// ── Clock In / Clock Out (V13) — punches today's attendance ──────────────────
function ClockCard({ todayRecords, onDone }: {
  todayRecords: { id: string; date: string; status: string; checkIn?: string; checkOut?: string; note?: string }[];
  onDone: () => Promise<void> | void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<"in" | "out" | null>(null);
  const record = todayRecords[0];
  const clockedIn = Boolean(record?.checkIn);
  const clockedOut = Boolean(record?.checkOut);
  const local = (iso?: string) => iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";

  const punch = async (kind: "in" | "out") => {
    setBusy(kind);
    try {
      if (kind === "in") {
        const r = await api.clockIn();
        toast("success", `Clocked in at ${local(r.record.checkIn)}${r.shiftStart ? ` (shift starts ${r.shiftStart})` : " — no shift scheduled today"}${r.record.status === "late" ? " — marked LATE" : ""}`);
      } else {
        const r = await api.clockOut();
        toast("success", `Clocked out at ${local(r.record.checkOut)}`);
      }
      await onDone();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Punch failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <span className="flex items-center gap-1.5 text-sm font-semibold text-navy-800"><Clock size={15} /> Today</span>
      <span className="text-xs text-slate-600">
        {clockedIn ? `In: ${local(record!.checkIn)}` : "Not clocked in"}
        {clockedOut ? ` · Out: ${local(record!.checkOut)}` : ""}
        {record?.status && <span className={record.status === "late" ? "ml-2 font-semibold text-orange-600" : "ml-2 text-slate-500"}>({record.status})</span>}
      </span>
      <div className="ml-auto flex gap-2">
        <Button onClick={() => punch("in")} loading={busy === "in"} disabled={clockedIn || busy !== null}>
          <Clock size={13} /> Clock In
        </Button>
        <Button variant="secondary" onClick={() => punch("out")} loading={busy === "out"} disabled={!clockedIn || clockedOut || busy !== null}>
          <X size={13} /> Clock Out
        </Button>
      </div>
    </div>
  );
}
