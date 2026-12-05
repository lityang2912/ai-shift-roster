// Staff management — search, filters, CRUD, account creation with temp
// credentials, availability and branch permissions. Uses existing staff APIs.

import { useCallback, useState } from "react";
import { ClipboardList, Eye, KeyRound, Plus, Search, UserMinus, UserPlus } from "lucide-react";
import { api, friendlyError, REQUEST_KIND_LABEL, requestKind, type Branch, type OffDayRequest, type PortalAccount, type Staff } from "../api";
import {
  Badge, Button, Card, ConfirmDialog, dayName, EmptyState, ErrorState, Field, hhmm, Input,
  Loading, Modal, Select, useAction, useEffectOnce, useToast,
} from "../ui";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function StaffPage() {
  const [staff, setStaff] = useState<(Staff & { portalAccount?: PortalAccount | null })[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [edit, setEdit] = useState<Staff | null>(null);
  const [offdays, setOffdays] = useState<OffDayRequest[]>([]);
  const [leaveDetail, setLeaveDetail] = useState<Staff | null>(null); // staff whose leave records are shown
  const [replaceFor, setReplaceFor] = useState<OffDayRequest | null>(null); // pending approval → pick replacement
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [accountEdit, setAccountEdit] = useState<(Staff & { portalAccount?: PortalAccount | null }) | null>(null);
  const toast = useToast();

  // Approve: the engine allocates the leave (regenerates the day's cover),
  // and the owner's replacement choice is recorded on the request.
  const doApprove = async (r: OffDayRequest, coverName: string) => {
    setReplaceBusy(true);
    try {
      const res = await api.allocateOffday(r.id);
      // The engine records the chosen cover as the leave's covering note.
      await api.patchOffday(r.id, { cover: coverName });
      await load();
      setReplaceFor(null); setLeaveDetail(null);
      toast("success", res.allocated
        ? `Leave approved — ${coverName} covers ${r.date}. The roster now shows both.`
        : `Engine could not fully honour ${r.date} (see roster warnings)`);
    } catch (e) {
      toast("error", friendlyError(e));
    } finally { setReplaceBusy(false); }
  };
  const doReject = async (r: OffDayRequest) => {
    setReplaceBusy(true);
    try {
      await api.patchOffday(r.id, { status: "not_given" });
      await load();
      toast("success", `${REQUEST_KIND_LABEL[requestKind(r)]} on ${r.date} rejected`);
    } catch (e) {
      toast("error", friendlyError(e));
    } finally { setReplaceBusy(false); }
  };
  const [addOpen, setAddOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<Staff | null>(null);
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState<{ username: string; tempPassword: string } | null>(null);

  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const [s, b, od] = await Promise.all([api.staff(), api.branches(), api.offdays().catch(() => ({ requests: [] as OffDayRequest[] }))]);
      setStaff(s.staff);
      setBranches(b.branches);
      setOffdays(od.requests);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load staff"); } finally { setLoading(false); }
  }, []);
  useEffectOnce(() => { void load(); });

  const filtered = staff.filter((s) => {
    if (query && !s.name.toLowerCase().includes(query.toLowerCase())) return false;
    if (typeFilter !== "all" && s.type !== typeFilter) return false;
    return true;
  });

  const toggleActive = (s: Staff) => run(async () => {
    await api.updateStaff(s.id, { active: !s.active });
    await load();
  }, s.active ? "Staff deactivated" : "Staff activated");

  const remove = async () => {
    if (!confirmRemove) return;
    setBusy(true);
    const ok = await run(async () => { await api.deleteStaff(confirmRemove.id); await load(); }, "Staff removed");
    setBusy(false);
    if (ok) setConfirmRemove(null);
  };

  if (loading) return <Loading />;
  if (error && staff.length === 0) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Staff Management</h1>
          <p className="text-xs text-slate-500">{staff.length} staff member(s)</p>
        </div>
        <Button onClick={() => setAddOpen(true)}><Plus size={14} /> Add staff</Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <div className="relative">
          <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
          <Input placeholder="Search by name…" value={query} onChange={(e) => setQuery(e.target.value)} className="w-56 pl-8" />
        </div>
        <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="w-40">
          <option value="all">All types</option>
          <option value="full_time">Full-time</option>
          <option value="part_time">Part-time</option>
        </Select>
      </div>

      {filtered.length === 0 ? (
        <EmptyState title={staff.length === 0 ? "No staff yet" : "No matches"} hint={staff.length === 0 ? "Add your first staff member to start scheduling." : "Try a different search or filter."}
          action={staff.length === 0 ? <Button onClick={() => setAddOpen(true)}><Plus size={14} /> Add staff</Button> : undefined} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((s) => (
            <Card key={s.id} className="!p-0">
              <div className="p-4">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-navy-800">{s.name}</p>
                    <p className="text-xs text-slate-500">{s.phone || "no phone"}</p>
                    {s.portalAccount ? (
                      <>
                        <button
                          className="mt-1 flex items-center gap-1 text-[11px] text-sky-700 hover:underline"
                          onClick={async () => { await navigator.clipboard.writeText(s.portalAccount!.username).catch(() => {}); }}
                          title="Click to copy the portal username">
                          <KeyRound size={11} /> Portal: <code className="rounded bg-slate-100 px-1">{s.portalAccount.username}</code>
                        </button>
                        {s.portalAccount.password !== undefined && s.portalAccount.password !== "" ? (
                          <button
                            className="mt-0.5 flex items-center gap-1 text-[11px] text-sky-700 hover:underline"
                            onClick={async () => { await navigator.clipboard.writeText(s.portalAccount!.password ?? "").catch(() => {}); }}
                            title="Click to copy the password">
                            <Eye size={11} /> Password: <code className="rounded bg-slate-100 px-1">{s.portalAccount.password}</code>
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <p className="mt-1 text-[11px] text-slate-400">no portal account — create one when adding staff via AI or Edit</p>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Badge tone={s.type === "full_time" ? "navy" : "grey"}>{s.type.replace("_", "-")}</Badge>
                    <Badge tone={s.active ? "green" : "red"}>{s.active ? "active" : "inactive"}</Badge>
                  </div>
                </div>
                <dl className="mb-3 space-y-1 text-xs text-slate-600">
                  <div><dt className="inline font-medium">Home branch: </dt><dd className="inline">{branches.find((b) => b.id === s.homeShopId)?.name ?? s.homeShopId}</dd></div>
                  <div><dt className="inline font-medium">Allowed: </dt><dd className="inline">{s.allowedShopIds.map((id) => branches.find((b) => b.id === id)?.name ?? id).join(", ") || "—"}</dd></div>
                  <div><dt className="inline font-medium">Fixed off day: </dt><dd className="inline">{s.fixedOffDay !== null && s.fixedOffDay !== undefined ? WEEKDAYS[s.fixedOffDay] : "none"}</dd></div>
                  <div><dt className="inline font-medium">Weekly max: </dt><dd className="inline">{s.maxHoursPerWeek ?? "business default"}</dd></div>
                  {s.availability.length > 0 && (
                    <div><dt className="inline font-medium">Unavailable: </dt><dd className="inline">{s.availability.map((a) => `${a.weekday !== undefined ? WEEKDAYS[a.weekday] : a.date} ${hhmm(a.from)}–${hhmm(a.to)}`).join("; ")}</dd></div>
                  )}
                </dl>
                <div className="flex flex-wrap gap-1.5">
                  <Button variant="secondary" onClick={() => setLeaveDetail(s)}>
                    <ClipboardList size={13} /> Leave {(() => { const n = offdays.filter((r) => r.staffId === s.id).length; return n > 0 ? `(${n})` : ""; })()}
                  </Button>
                  <Button variant="secondary" onClick={() => setAccountEdit(s)} title="Edit username / password / email">
                    <KeyRound size={13} /> Login
                  </Button>
                  <Button variant="secondary" onClick={() => setEdit(s)}>Edit</Button>
                  <Button variant={s.active ? "danger" : "success"} onClick={() => toggleActive(s)}>
                    {s.active ? <><UserMinus size={13} /> Deactivate</> : <><UserPlus size={13} /> Activate</>}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirmRemove(s)}><UserMinus size={13} /> Remove</Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Leave records per staff — approve here, choosing the replacement
          (another staff member, or the owner covers personally). */}
      <Modal open={leaveDetail !== null} title={leaveDetail ? `${leaveDetail.name} — leave records` : ""} onClose={() => { setLeaveDetail(null); setReplaceFor(null); }} wide>
        {leaveDetail && (() => {
          const records = offdays.filter((r) => r.staffId === leaveDetail.id);
          if (records.length === 0) return <EmptyState title="No requests" hint="This staff member has not requested any off days or leave." />;
          return (
            <div className="space-y-2">
              {records.map((r) => (
                <div key={r.id} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Badge className="mr-2" tone={requestKind(r) === "leave" ? "red" : "navy"}>{REQUEST_KIND_LABEL[requestKind(r)]}</Badge>
                      <span className="font-medium text-navy-800">{dayName(r.date)} {r.date.slice(5)}</span>
                      {r.reason && <Badge className="ml-2" tone="navy">{r.reason}</Badge>}
                      {r.note && <span className="ml-2 text-xs italic text-slate-400">"{r.note}"</span>}
                      {(r.attachments?.length ?? 0) > 0 && <span className="ml-2 text-[11px] text-sky-700">📎 {r.attachments!.length} file(s)</span>}
                    </div>
                    <div className="flex items-center gap-2">
                      {r.status === "requested" ? (
                        <>
                          <Button variant="success" onClick={() => setReplaceFor(r)}>Approve → choose replacement</Button>
                          <Button variant="danger" onClick={() => doReject(r)} loading={replaceBusy}>Reject</Button>
                        </>
                      ) : (
                        <Badge tone={r.status === "given" ? "green" : r.status === "not_given" ? "red" : "grey"}>
                          {r.status === "given" ? "approved" : r.status === "not_given" ? "rejected" : r.status}
                        </Badge>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          );
        })()}
      </Modal>

      {/* Replacement picker: another staff member OR the owner covers personally */}
      <Modal open={replaceFor !== null} title={replaceFor ? `Who covers ${replaceFor.date}?` : ""} onClose={() => setReplaceFor(null)}>
        {replaceFor && (
          <div className="space-y-2 text-sm">
            <p className="text-xs text-slate-500">
              {staff.find((x) => x.id === replaceFor.staffId)?.name} is on leave {replaceFor.date}
              {replaceFor.reason ? ` (${replaceFor.reason})` : ""}. Pick who takes over the shifts that day —
              or cover them yourself.
            </p>
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {staff.filter((x) => x.active && x.id !== replaceFor.staffId).map((x) => (
                <button key={x.id}
                  onClick={() => doApprove(replaceFor, x.name)}
                  disabled={replaceBusy}
                  className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left hover:border-navy-400 hover:bg-navy-50 disabled:opacity-50">
                  <span className="font-medium text-navy-800">{x.name}</span>
                  <span className="text-[11px] text-slate-400">staff</span>
                </button>
              ))}
              <button
                onClick={() => doApprove(replaceFor, "Owner (you)")}
                disabled={replaceBusy}
                className="flex w-full items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-left hover:border-amber-400 disabled:opacity-50">
                <span className="font-medium text-amber-900">👑 Owner covers (you)</span>
                <span className="text-[11px] text-amber-700">personal</span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Account editor: change username / password / email, or create the login */}
      <AccountEditModal staff={accountEdit} onClose={() => setAccountEdit(null)} reload={load} />

      <StaffFormModal open={addOpen} staff={null} branches={branches} onClose={() => setAddOpen(false)} reload={load} onCredentials={setCredentials} />
      <StaffFormModal open={edit !== null} staff={edit} branches={branches} onClose={() => setEdit(null)} reload={load} onCredentials={setCredentials} />

      <ConfirmDialog open={confirmRemove !== null} title={`Remove ${confirmRemove?.name}?`} busy={busy} tone="danger" confirmLabel="Remove"
        message="The staff record is deactivated (soft delete). Roster history keeps their past shifts."
        onConfirm={remove} onCancel={() => setConfirmRemove(null)} />

      {/* Temporary credentials modal (staff account creation) */}
      <Modal open={credentials !== null} title="Staff account created" onClose={() => setCredentials(null)}>
        <div className="space-y-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-navy-700"><KeyRound size={15} /> Share these credentials with the staff member:</p>
          <div className="rounded-lg bg-slate-50 p-3 text-xs">
            <p><span className="font-medium">Username:</span> {credentials?.username}</p>
            <p><span className="font-medium">Temporary password:</span> <span className="font-mono">{credentials?.tempPassword}</span></p>
          </div>
          <p className="text-xs text-slate-500">They will be asked to set a new password on first login. This password is shown once.</p>
          <div className="flex justify-end">
            <Button onClick={() => setCredentials(null)}>Done</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
function StaffFormModal({ open, staff, branches, onClose, reload, onCredentials }: {
  open: boolean; staff: Staff | null; branches: Branch[]; onClose: () => void;
  reload: () => Promise<void>; onCredentials: (c: { username: string; tempPassword: string }) => void;
}) {
  const isEdit = staff !== null;
  const [form, setForm] = useState({
    name: "", phone: "", type: "full_time", homeShopId: branches[0]?.id ?? "",
    allowedShopIds: [] as string[], fixedOffDay: "", maxHoursPerWeek: "",
  });
  const [account, setAccount] = useState({ create: false, username: "", email: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [availability, setAvailability] = useState<{ weekday: string; from: string; to: string }[]>([]);
  const toast = useToast();

  const [lastKey, setLastKey] = useState("");
  const key = `${open}-${staff?.id ?? "new"}`;
  if (key !== lastKey) {
    setLastKey(key);
    setErrors({});
    if (staff) {
      setForm({
        name: staff.name, phone: staff.phone, type: staff.type, homeShopId: staff.homeShopId,
        allowedShopIds: staff.allowedShopIds, fixedOffDay: staff.fixedOffDay?.toString() ?? "",
        maxHoursPerWeek: staff.maxHoursPerWeek?.toString() ?? "",
      });
      setAvailability(
        staff.availability
          .filter((a) => a.weekday !== undefined)
          .map((a) => ({ weekday: String(a.weekday), from: hhmm(a.from), to: hhmm(a.to) })),
      );
    } else {
      setForm({ name: "", phone: "", type: "full_time", homeShopId: branches[0]?.id ?? "", allowedShopIds: [], fixedOffDay: "", maxHoursPerWeek: "" });
      setAvailability([]);
      setAccount({ create: false, username: "", email: "" });
    }
  }

  const submit = async () => {
    const errs: Record<string, string> = {};
    if (!form.name.trim()) errs.name = "Name is required.";
    if (!form.homeShopId) errs.homeShopId = "Home branch is required.";
    if (!isEdit && account.create && !/^[a-zA-Z0-9._-]{3,40}$/.test(account.username)) errs.username = "3–40 chars: letters, digits, . _ -";
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        name: form.name.trim(), phone: form.phone, type: form.type, homeShopId: form.homeShopId,
        allowedShopIds: form.allowedShopIds.length > 0 ? form.allowedShopIds : [form.homeShopId],
        fixedOffDay: form.fixedOffDay === "" ? null : Number(form.fixedOffDay),
        maxHoursPerWeek: form.maxHoursPerWeek === "" ? undefined : Number(form.maxHoursPerWeek),
        // Availability windows: recurring weekday unavailability (from/to as minutes).
        availability: availability
          .filter((a) => a.weekday !== "" && a.from !== "" && a.to !== "")
          .map((a) => ({
            weekday: Number(a.weekday),
            from: Number(a.from.split(":")[0]) * 60 + Number(a.from.split(":")[1]),
            to: Number(a.to.split(":")[0]) * 60 + Number(a.to.split(":")[1]),
          })),
      };
      if (!isEdit && account.create) body.account = { username: account.username, email: account.email || undefined };
      if (isEdit) {
        await api.updateStaff(staff!.id, body);
        toast("success", "Staff updated");
      } else {
        const r = await api.createStaff(body);
        if (r.account) onCredentials({ username: r.account.username, tempPassword: r.account.tempPassword });
        else toast("success", "Staff added");
      }
      await reload();
      onClose();
    } catch (err) {
      toast("error", friendlyError(err));
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} title={isEdit ? `Edit ${staff!.name}` : "Add staff"} onClose={onClose} wide>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name" error={errors.name}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="012-3456789" /></Field>
        <Field label="Employment type">
          <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            <option value="full_time">Full-time</option>
            <option value="part_time">Part-time</option>
          </Select>
        </Field>
        <Field label="Home branch" error={errors.homeShopId}>
          <Select value={form.homeShopId} onChange={(e) => setForm({ ...form, homeShopId: e.target.value })}>
            <option value="">Select…</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Allowed branches" hint="Ctrl/Cmd-click for multiple; defaults to home branch">
          <Select multiple value={form.allowedShopIds} onChange={(e) => setForm({ ...form, allowedShopIds: [...e.target.selectedOptions].map((o) => o.value) })} className="h-24">
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Fixed off day" hint="Same day off every week">
          <Select value={form.fixedOffDay} onChange={(e) => setForm({ ...form, fixedOffDay: e.target.value })}>
            <option value="">None</option>
            {WEEKDAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
          </Select>
        </Field>
        <Field label="Weekly hour limit" hint="Blank = business default (from Settings)">
          <Input type="number" min={1} max={80} value={form.maxHoursPerWeek} onChange={(e) => setForm({ ...form, maxHoursPerWeek: e.target.value })} />
        </Field>
        {/* Availability editor: recurring weekday unavailable windows (engine-enforced) */}
        <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-navy-700">Unavailable times</p>
            <Button variant="ghost" onClick={() => setAvailability([...availability, { weekday: "1", from: "09:00", to: "12:00" }])}>
              + Add window
            </Button>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">The engine never schedules this staff member during these windows (hard rule 3).</p>
          {availability.length === 0 ? (
            <p className="mt-2 text-xs text-slate-400">No unavailable windows — fully schedulable.</p>
          ) : (
            <div className="mt-2 space-y-1.5">
              {availability.map((a, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Select value={a.weekday} onChange={(e) => setAvailability(availability.map((x, j) => j === i ? { ...x, weekday: e.target.value } : x))} className="w-28">
                    {WEEKDAYS.map((d, di) => <option key={di} value={di}>{d}</option>)}
                  </Select>
                  <Input type="time" value={a.from} onChange={(e) => setAvailability(availability.map((x, j) => j === i ? { ...x, from: e.target.value } : x))} className="w-28" />
                  <span className="text-xs text-slate-400">to</span>
                  <Input type="time" value={a.to} onChange={(e) => setAvailability(availability.map((x, j) => j === i ? { ...x, to: e.target.value } : x))} className="w-28" />
                  <Button variant="ghost" onClick={() => setAvailability(availability.filter((_, j) => j !== i))}>✕</Button>
                </div>
              ))}
            </div>
          )}
        </div>
        {!isEdit && (
          <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <label className="flex items-center gap-2 text-sm font-medium text-navy-700">
              <input type="checkbox" checked={account.create} onChange={(e) => setAccount({ ...account, create: e.target.checked })} />
              Create staff login account
            </label>
            {account.create && (
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <Field label="Username" error={errors.username} hint="Used to log in with the business ID">
                  <Input value={account.username} onChange={(e) => setAccount({ ...account, username: e.target.value })} placeholder="e.g. jtan" />
                </Field>
                <Field label="Email (optional)"><Input type="email" value={account.email} onChange={(e) => setAccount({ ...account, email: e.target.value })} /></Field>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={submit} loading={busy}>{isEdit ? "Save changes" : "Add staff"}</Button>
      </div>
    </Modal>
  );
}


// ── Account editor: owner sets/changes the staff member's login credentials ──
function AccountEditModal({ staff, onClose, reload }: {
  staff: (Staff & { portalAccount?: PortalAccount | null }) | null;
  onClose: () => void; reload: () => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const toast = useToast();
  const isNew = staff !== null && !staff.portalAccount;

  // Re-initialize whenever the target staff changes (or the modal re-opens):
  // unsaved edits on one card must NOT leak into another staff's editor.
  const [lastKey, setLastKey] = useState("");
  const key = `${staff !== null}-${staff?.id ?? "none"}`;
  if (key !== lastKey) {
    setLastKey(key);
    setErr("");
    setUsername(staff?.portalAccount?.username ?? "");
    setEmail(staff?.portalAccount?.email ?? "");
    // Prefill with the current password so the owner can view and edit it
    // directly (stored readable per business decision).
    setPassword(staff?.portalAccount?.password ?? "");
  }

  const submit = async () => {
    if (!staff) return;
    setErr("");
    if (isNew && !username.trim()) { setErr("Username is required to create a login."); return; }
    if (username.trim() && !/^[a-zA-Z0-9._-]{3,40}$/.test(username.trim())) { setErr("Username must be 3-40 chars: letters, digits, . _ -"); return; }
    if (password && password.length < 8) { setErr("Password must be at least 8 characters."); return; }
    setBusy(true);
    try {
      await api.updateStaff(staff.id, {
        account: {
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(password ? { password } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
        },
      });
      await reload();
      toast("success", isNew ? "Login created" : "Login updated");
      onClose();
    } catch (e) {
      setErr(friendlyError(e));
    } finally { setBusy(false); }
  };

  return (
    <Modal open={staff !== null} title={staff ? `Login — ${staff.name}` : ""} onClose={onClose}>
      {staff && (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            {isNew
              ? "This staff member has no login yet — create one so they can use the staff portal."
              : "Change the portal login details. Leave the password blank to keep the current one."}
          </p>
          <Field label="Username" hint="They log in with this + the business ID">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. ali" />
          </Field>
          <Field label="Password" hint={isNew ? "Initial password for the new login" : "Current password shown — edit and save to change"}>
            <Input type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="password" />
          </Field>
          <Field label="Email (optional)">
            <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
          </Field>
          {err && <p className="text-xs font-medium text-red-600">{err}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} loading={busy}>{isNew ? "Create login" : "Save changes"}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
