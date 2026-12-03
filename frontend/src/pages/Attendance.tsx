// Attendance management (owner). API-created records are "assumed" until the
// owner confirms/corrects them (assumed=false, verifiedBy set).

import { useCallback, useState } from "react";
import { CheckCircle2, Clock, Filter, Pencil } from "lucide-react";
import { api, type AttendanceRecord, type Staff } from "../api";
import {
  Badge, Button, Card, EmptyState, ErrorState, Field, Input, Loading, Modal,
  Select, useAction, useEffectOnce,
} from "../ui";

export function AttendancePage() {
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [fStaff, setFStaff] = useState("");
  const [fDate, setFDate] = useState("");
  const [edit, setEdit] = useState<AttendanceRecord | null>(null);
  const run = useAction();

  const load = useCallback(async (isRefresh = false) => {
    setError("");
    // Refresh: dim the existing table instead of collapsing to a spinner.
    if (isRefresh) setRefreshing(true);
    try {
      const params = new URLSearchParams();
      if (fStaff) params.set("staffId", fStaff);
      if (fDate) params.set("date", fDate);
      const [a, s] = await Promise.all([api.attendance(params.toString() ? `?${params}` : ""), api.staff()]);
      setRecords(a.records);
      setStaff(s.staff);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load attendance"); } finally { setLoading(false); setRefreshing(false); }
  }, [fStaff, fDate]);
  useEffectOnce(() => { void load(); });

  const staffName = (id: string) => staff.find((s) => s.id === id)?.name ?? id;

  const confirm = async () => {
    if (!edit) return;
    const ok = await run(async () => {
      await api.confirmAttendance(edit.id, { status: edit.status, checkIn: edit.checkIn, checkOut: edit.checkOut, note: edit.note });
      await load();
    }, "Attendance confirmed (recorded as verified)");
    if (ok) setEdit(null);
  };

  if (loading) return <Loading />;
  if (error && records.length === 0) return <ErrorState message={error} onRetry={load} />;

  const counts = {
    present: records.filter((r) => r.status === "present").length,
    late: records.filter((r) => r.status === "late").length,
    absent: records.filter((r) => r.status === "absent").length,
    on_leave: records.filter((r) => r.status === "on_leave").length,
    assumed: records.filter((r) => r.assumed).length,
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Attendance</h1>
          <p className="text-xs text-slate-500">{records.length} record(s) · {counts.assumed} awaiting confirmation</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={fStaff} onChange={(e) => setFStaff(e.target.value)} className="w-44">
            <option value="">All staff</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Input type="date" value={fDate} onChange={(e) => setFDate(e.target.value)} className="w-40" />
          <Button variant="secondary" onClick={() => { setFStaff(""); setFDate(""); }}><Filter size={13} /> Clear</Button>
          <Button variant="secondary" onClick={() => { void load(true); }} disabled={refreshing}><Clock size={13} className={refreshing ? "animate-spin" : ""} /> Refresh</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {([["Present", counts.present, "green"], ["Late", counts.late, "amber"], ["Absent", counts.absent, "red"], ["On leave", counts.on_leave, "navy"], ["Unconfirmed", counts.assumed, "grey"]] as const).map(([label, v, tone]) => (
          <div key={label} className="rounded-xl2 border border-slate-200 bg-white p-3 text-center shadow-sm">
            <div className="text-[11px] text-slate-500">{label}</div>
            <div className="text-xl font-bold text-navy-800">{v}</div>
            <Badge tone={tone} className="mt-1">{tone === "grey" ? "assumed" : ""}</Badge>
          </div>
        ))}
      </div>

      <Card title="Records">
        {records.length === 0 ? (
          <EmptyState title="No attendance records" hint="Records appear here once created (API or future attendance devices). Every record starts as ASSUMED until you confirm it." />
        ) : (
          <div className={"overflow-x-auto" + (refreshing ? " opacity-50 pointer-events-none" : "")}>
            <table aria-label="Attendance records" className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase text-slate-400">
                  <th className="pb-1">Date</th><th>Staff</th><th>Status</th><th>Check-in/out</th><th>Source</th><th></th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100">
                    <td className="py-1.5">{r.date}</td>
                    <td className="font-medium text-navy-700">{staffName(r.staffId)}</td>
                    <td><Badge tone={r.status === "present" ? "green" : r.status === "late" ? "amber" : r.status === "absent" ? "red" : "navy"}>{r.status.replace("_", " ")}</Badge></td>
                    <td className="text-slate-500">{r.checkIn ?? "—"} / {r.checkOut ?? "—"}</td>
                    <td>
                      {r.assumed
                        ? <Badge tone="grey">assumed</Badge>
                        : <Badge tone="green">verified by {r.verifiedBy ?? "owner"}</Badge>}
                    </td>
                    <td className="text-right">
                      <Button variant="secondary" onClick={() => setEdit(r)}><Pencil size={12} /> {r.assumed ? "Confirm" : "Correct"}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Confirm/correct dialog */}
      <Modal open={edit !== null} title={edit?.assumed ? "Confirm attendance" : "Correct attendance"} onClose={() => setEdit(null)}>
        {edit && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">{staffName(edit.staffId)} · {edit.date}</p>
            <Field label="Status">
              <Select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
                <option value="present">Present</option>
                <option value="late">Late</option>
                <option value="absent">Absent</option>
                <option value="on_leave">On leave</option>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Check-in"><Input value={edit.checkIn ?? ""} onChange={(e) => setEdit({ ...edit, checkIn: e.target.value })} placeholder="09:05" /></Field>
              <Field label="Check-out"><Input value={edit.checkOut ?? ""} onChange={(e) => setEdit({ ...edit, checkOut: e.target.value })} placeholder="18:00" /></Field>
            </div>
            <Field label="Note"><Input value={edit.note ?? ""} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field>
            <p className="flex items-center gap-1.5 text-[11px] text-slate-400"><CheckCircle2 size={12} /> Saving marks this record as owner-verified.</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setEdit(null)}>Cancel</Button>
              <Button onClick={confirm}>Save</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}




