// Staff portal — mobile-first. Own published shifts, today's shift, team
// roster, off-day request history with allocation outcomes, replacement
// requests (accept/decline), attendance, published WhatsApp export.
// Drafts and other staff's private records are never visible (server-enforced).

import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CalendarDays, CalendarPlus, Check, ClipboardList, Download, LogOut, Paperclip, RefreshCw, Users, X,
} from "lucide-react";
import { api, LEAVE_REASONS, type OffDayRequest, type ReplacementRequest, type RosterEntry } from "../api";
import { useAuth } from "../auth";
import { whatsappShareUrl } from "../export";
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
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<{ request: ReplacementRequest; action: "accept" | "decline" } | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const [roster, replacements, attendance, offdays] = await Promise.all([
        api.portalRoster().catch(() => null),
        api.portalReplacements(),
        api.portalAttendance().catch(() => ({ records: [] })),
        api.portalOffdays().catch(() => ({ requests: [] })),
      ]);
      setData({ roster, replacements: replacements.requests, attendance: attendance.records, offdays: offdays.requests });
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

  const copyRoster = () => run(async () => {
    const r = await api.whatsappPublished();
    await navigator.clipboard.writeText(r.text);
    toast("info", "Published roster copied — paste into WhatsApp");
  });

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
          <Button variant="secondary" onClick={() => { void load(); }}><RefreshCw size={14} /></Button>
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

      {/* Off-day requests (engine allocation outcomes) + apply form */}
      <Card title="My off-day requests">
        <OffdayRequestForm onDone={() => { void load(); }} />
        <div className="mt-4 space-y-2">
          {data.offdays.length === 0 ? (
            <EmptyState title="No off-day requests" hint="Off-day requests are allocated automatically by the scheduling engine." />
          ) : (
            data.offdays.map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "given" ? "border-emerald-200 bg-emerald-50" : r.status === "not_given" ? "border-red-200 bg-red-50" : r.status === "requested" ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white"}`}>
                <div>
                  <span className="font-medium text-navy-700">{dayName(r.date)} {r.date}</span>
                  {r.reason && <Badge className="ml-2" tone="navy">{r.reason}</Badge>}
                  {r.note && <span className="ml-2 text-xs italic text-slate-400">"{r.note}"</span>}
                  {!!r.attachments?.length && (
                    <span className="ml-2 text-xs text-slate-500">📎 {r.attachments.length} file(s)</span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  {r.status === "requested" && (
                    <>
                      <Badge tone="amber">awaiting allocation</Badge>
                      <Button variant="ghost" onClick={() => run(async () => { await api.portalCancelOffday(r.id); await load(); }, "Request cancelled")}>
                        Cancel
                      </Button>
                    </>
                  )}
                  {r.status === "given" && <Badge tone="green">allocated ✓</Badge>}
                  {r.status === "not_given" && (
                    <span className="text-slate-600"><Badge tone="red">not given</Badge> · alternative: <strong>{r.alternativeDate ?? "none"}</strong></span>
                  )}
                  {r.status === "cancelled" && <Badge tone="grey">cancelled</Badge>}
                </div>
              </div>
            ))
          )}
        </div>
        <p className="mt-2 text-[11px] text-slate-400">Allocation happens automatically when the roster is generated — no approval needed. You can cancel a pending request before it is allocated.</p>
      </Card>

      {/* Attendance */}
      <Card title={<span className="flex items-center gap-2"><ClipboardList size={14} /> My attendance</span>}>
        {data.attendance.length === 0 ? (
          <EmptyState title="No attendance records" />
        ) : (
          <table className="w-full text-sm">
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

      {/* Export */}
      <Card title="Downloads">
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={copyRoster}><Download size={13} /> Copy roster (WhatsApp)</Button>
          {data.roster && (
            <a href={whatsappShareUrl("My ShiftCover roster")} target="_blank" rel="noreferrer">
              <Button variant="success"><Download size={13} /> Share via WhatsApp</Button>
            </a>
          )}
        </div>
        <p className="mt-2 text-[11px] text-slate-400">Nothing is sent automatically — you choose the chat and confirm before sending.</p>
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

// ── Off-day application: reason + note + proof files (JPG/PNG/PDF ≤5 MB, ≤3) ─
function OffdayRequestForm({ onDone }: { onDone: () => void }) {
  const [date, setDate] = useState("");
  const [reason, setReason] = useState<string>(LEAVE_REASONS[0]);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const run = useAction();

  const toBase64 = (f: File): Promise<string> => new Promise((res, rej) => {
    const reader = new FileReader();
    reader.onload = () => res((reader.result as string).split(",")[1] ?? "");
    reader.onerror = rej;
    reader.readAsDataURL(f);
  });

  const submit = async () => {
    setBusy(true);
    const ok = await run(async () => {
      const r = await api.portalRequestOffday(date, reason, note || undefined);
      for (const f of files.slice(0, 3)) {
        if (!["image/jpeg", "image/png", "application/pdf"].includes(f.type)) {
          throw new Error(`${f.name}: only JPG, PNG or PDF allowed`);
        }
        if (f.size > 5 * 1024 * 1024) throw new Error(`${f.name}: exceeds the 5 MB limit`);
        const base64 = await toBase64(f);
        await api.uploadOffdayAttachment(r.request.id, { fileName: f.name, mimeType: f.type, base64 });
      }
    }, files.length > 0 ? "Off-day request submitted with proof files" : "Off-day request submitted");
    setBusy(false);
    if (ok) { setDate(""); setNote(""); setFiles([]); onDone(); }
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="mb-2 text-xs font-semibold text-navy-700">Apply for an off day</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
        <select value={reason} onChange={(e) => setReason(e.target.value)}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm">
          {LEAVE_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Additional note (optional)"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
      </div>
      <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-slate-500">
        <input type="file" multiple accept=".jpg,.jpeg,.png,.pdf" className="hidden"
          onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, 3))} />
        <Paperclip size={13} />
        {files.length > 0 ? `${files.length} proof file(s) selected (MC/letters — JPG/PNG/PDF, ≤5 MB each, max 3)` : "Attach proof (optional, private — only the owner can view)"}
      </label>
      <div className="mt-2 flex justify-end">
        <Button onClick={submit} loading={busy} disabled={!date}>Submit request</Button>
      </div>
    </div>
  );
}
