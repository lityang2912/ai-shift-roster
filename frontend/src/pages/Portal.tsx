// Staff portal (P2 minimal): published roster (own shifts), replacement
// requests with accept/decline, own attendance, published WhatsApp export.
// Drafts are never visible to staff (server-enforced).

import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarDays, Check, ClipboardList, Download, LogOut, RefreshCw, X } from "lucide-react";
import { api, type ReplacementRequest, type RosterEntry } from "../api";
import { useAuth } from "../auth";
import {
  Badge, Button, Card, ConfirmDialog, dayName, EmptyState, ErrorState, hhmm, Loading,
  useAction, useEffectOnce, useToast,
} from "../ui";

export function PortalPage() {
  const { user, business, logout } = useAuth();
  const navigate = useNavigate();
  const [roster, setRoster] = useState<{ weekStart: string; publishedAt: string; entries: RosterEntry[] } | null>(null);
  const [replacements, setReplacements] = useState<ReplacementRequest[]>([]);
  const [attendance, setAttendance] = useState<{ id: string; date: string; status: string; checkIn?: string; checkOut?: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [confirmAccept, setConfirmAccept] = useState<ReplacementRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const [r, rep, att] = await Promise.all([
        api.portalRoster().catch(() => null),
        api.portalReplacements(),
        api.portalAttendance().catch(() => ({ records: [] })),
      ]);
      setRoster(r);
      setReplacements(rep.requests);
      setAttendance(att.records);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load portal"); } finally { setLoading(false); }
  }, []);
  useEffectOnce(() => { void load(); });

  const respond = async (action: "accept" | "decline") => {
    if (!confirmAccept) return;
    setBusy(true);
    const ok = await run(async () => {
      await api.respondReplacement(confirmAccept.id, action);
      await load();
    }, action === "accept" ? "Replacement accepted — you're confirmed for the shift" : "Replacement declined");
    setBusy(false);
    if (ok) setConfirmAccept(null);
  };

  const exportWhatsapp = () => run(async () => {
    const r = await api.whatsappPublished();
    await navigator.clipboard.writeText(r.text);
    toast("info", "Published roster copied for WhatsApp");
  });

  if (loading) return <Loading />;
  if (error) return <div className="mx-auto max-w-2xl p-6"><ErrorState message={error} onRetry={load} /></div>;

  return (
    <div className="mx-auto min-h-screen max-w-3xl space-y-4 p-4 lg:p-6">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CalendarDays size={20} className="text-navy-600" />
          <div>
            <h1 className="text-base font-bold text-navy-800">{business?.name ?? "ShiftCover"}</h1>
            <p className="text-xs text-slate-500">Hi {user?.name} — your published schedule</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { void load(); }}><RefreshCw size={14} /></Button>
          <Button variant="ghost" onClick={() => { logout(); navigate("/staff-login"); }}><LogOut size={14} /> Log out</Button>
        </div>
      </header>

      <Card title="My shifts (latest published week)"
        actions={roster && <Badge tone="green">published {new Date(roster.publishedAt).toLocaleDateString()}</Badge>}>
        {!roster || roster.entries.length === 0 ? (
          <EmptyState title="No published shifts yet" hint="Your manager hasn't published a roster yet — check back later." />
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase text-slate-400"><th className="pb-1">Day</th><th>Time</th><th>Break</th><th>Status</th></tr></thead>
            <tbody>
              {roster.entries.map((e) => (
                <tr key={e.id} className="border-t border-slate-100">
                  <td className="py-1.5 font-medium text-navy-700">{dayName(e.date)} {e.date.slice(5)}</td>
                  <td>{hhmm(e.start)}–{hhmm(e.end)}</td>
                  <td>{e.breakStart !== undefined && e.breakEnd !== undefined ? `${hhmm(e.breakStart)}–${hhmm(e.breakEnd)}` : "—"}</td>
                  <td>{e.status === "replacement" ? <Badge tone="green">replacement</Badge> : e.changeNote ? <Badge tone="amber">{e.changeNote}</Badge> : <Badge tone="grey">normal</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title="Replacement requests"
        actions={roster && <Button variant="secondary" onClick={exportWhatsapp}><Download size={13} /> Copy roster (WhatsApp)</Button>}>
        {replacements.length === 0 ? (
          <EmptyState title="No replacement requests" hint="You'll see requests here when your manager needs cover for a shift." />
        ) : (
          <div className="space-y-2">
            {replacements.map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "pending" ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white"}`}>
                <div>
                  <span className="font-medium text-navy-700">{dayName(r.date)} {r.date}</span>
                  <span className="ml-2 text-slate-500">{r.shopId} · {r.shiftTemplateId}</span>
                </div>
                {r.status === "pending" ? (
                  <div className="flex gap-2">
                    <Button variant="success" onClick={() => setConfirmAccept(r)}><Check size={13} /> Accept</Button>
                    <Button variant="secondary" onClick={() => { setConfirmAccept(r); }}><X size={13} /> Decline</Button>
                  </div>
                ) : (
                  <Badge tone={r.status === "accepted" ? "green" : r.status === "declined" ? "red" : "grey"}>{r.status}</Badge>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={<span className="flex items-center gap-2"><ClipboardList size={14} /> My attendance</span>}>
        {attendance.length === 0 ? (
          <EmptyState title="No attendance records" />
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase text-slate-400"><th className="pb-1">Date</th><th>Status</th><th>Check-in</th><th>Check-out</th></tr></thead>
            <tbody>
              {attendance.map((a) => (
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

      {/* Accept / decline confirmation */}
      <ConfirmDialog
        open={confirmAccept !== null} busy={busy}
        title="Confirm response"
        message={confirmAccept ? `Shift on ${dayName(confirmAccept.date)} ${confirmAccept.date}. Accepting confirms you as the replacement; declining notifies your manager.` : ""}
        confirmLabel="Yes, confirm" tone="success"
        onConfirm={() => respond("accept")}
        onCancel={() => setConfirmAccept(null)} />
    </div>
  );
}
