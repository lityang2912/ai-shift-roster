// Branch management — branches with opening hours/colours and per-branch shift
// templates (times, break windows, staffing requirements). Uses existing APIs.

import { useCallback, useState } from "react";
import { Building2, Clock, Trash2 } from "lucide-react";
import { api, friendlyError, type Branch, type ShiftTemplate } from "../api";
import {
  Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, hhmm, Input,
  Loading, Modal, Select, useAction, useEffectOnce, useToast,
} from "../ui";
const MIN_TO_HM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const HM_TO_MIN = (s: string) => { const [h, m] = s.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };

export function BranchesPage() {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [editBranch, setEditBranch] = useState<Branch | null>(null);
  const [editTemplate, setEditTemplate] = useState<ShiftTemplate | null>(null);
  const [templateBranchId, setTemplateBranchId] = useState<string | null>(null);
  const [confirmRemoveBranch, setConfirmRemoveBranch] = useState<Branch | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const [b, t] = await Promise.all([api.branches(), api.templates()]);
      setBranches(b.branches);
      setTemplates(t.templates);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load branches"); } finally { setLoading(false); }
  }, []);
  useEffectOnce(() => { void load(); });

  const removeBranch = async () => {
    if (!confirmRemoveBranch) return;
    setBusy(true);
    const ok = await run(async () => { await api.deleteBranch(confirmRemoveBranch.id); await load(); }, "Branch removed");
    setBusy(false);
    if (ok) setConfirmRemoveBranch(null);
  };

  const deleteTemplate = (t: ShiftTemplate) => run(async () => { await api.deleteTemplate(t.id); await load(); }, "Shift template deleted");

  if (loading) return <Loading />;
  if (error && branches.length === 0) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Branch Management</h1>
          <p className="text-xs text-slate-500">{branches.length} branch(es) · {templates.length} shift template(s)</p>
        </div>
        <Button onClick={() => setAddOpen(true)}><Building2 size={14} /> Add branch</Button>
      </div>

      {branches.length === 0 ? (
        <EmptyState title="No branches yet" hint="Add your first branch, then create its shift templates (morning/evening) so the scheduler can plan shifts."
          action={<Button onClick={() => setAddOpen(true)}><Building2 size={14} /> Add branch</Button>} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {branches.map((b) => {
            const bTemplates = templates.filter((t) => t.shopId === b.id);
            return (
              <Card key={b.id} title={
                <span className="flex items-center gap-2">
                  <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: b.colour }} />
                  {b.name}
                </span>}
                actions={
                  <div className="flex gap-1.5">
                    <Button variant="secondary" onClick={() => setEditBranch(b)}>Edit</Button>
                    <Button variant="ghost" onClick={() => setConfirmRemoveBranch(b)}><Trash2 size={13} /></Button>
                  </div>}>
                <div className="mb-3 text-xs text-slate-600">
                  <p className="mb-1"><span className="font-medium">Opening hours (default):</span> {MIN_TO_HM(b.openingHours[1]?.open ?? 540)}–{MIN_TO_HM(b.openingHours[1]?.close ?? 1320)} (per-day overrides supported)</p>
                  <p><span className="font-medium">Coverage floor (warning-only):</span> <Badge tone="navy">{b.minPeopleInShop}</Badge> <span className="text-slate-400">— staffing per day is set on each shift template ("need X/weekday")</span></p>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Shift templates</h4>
                    <button className="text-xs font-medium text-navy-600 hover:underline" onClick={() => { setTemplateBranchId(b.id); setEditTemplate(null); }}>+ add template</button>
                  </div>
                  {bTemplates.length === 0 ? (
                    <p className="text-xs text-slate-400">No templates yet — add morning/evening shifts.</p>
                  ) : bTemplates.map((t) => (
                    <div key={t.id} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5">
                      <div className="text-xs">
                        <span className="font-semibold text-navy-700">{t.name}</span>
                        <span className="ml-2 text-slate-500">{hhmm(t.start)}–{hhmm(t.end)}</span>
                        <span className="ml-2 text-amber-600">☕ {hhmm(t.breakWindowStart)}–{hhmm(t.breakWindowEnd)}</span>
                        <span className="ml-2 text-slate-400">need {t.staffNeeded[1] ?? 1}/weekday</span>
                      </div>
                      <div className="flex gap-1">
                        <button className="text-xs font-medium text-navy-600 hover:underline" onClick={() => setEditTemplate(t)}>edit</button>
                        <button className="text-xs font-medium text-red-500 hover:underline" onClick={() => deleteTemplate(t)}>delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <BranchFormModal open={addOpen || editBranch !== null} branch={editBranch} onClose={() => { setAddOpen(false); setEditBranch(null); }} reload={load} />
      <TemplateFormModal open={editTemplate !== null || templateBranchId !== null} template={editTemplate} shopId={editTemplate?.shopId ?? templateBranchId ?? ""} branches={branches}
        onClose={() => { setEditTemplate(null); setTemplateBranchId(null); }} reload={load} />

      <ConfirmDialog open={confirmRemoveBranch !== null} title={`Remove ${confirmRemoveBranch?.name}?`} busy={busy} tone="danger" confirmLabel="Remove branch"
        message="The branch is hidden from scheduling. Its shift templates stay (delete them separately if needed)."
        onConfirm={removeBranch} onCancel={() => setConfirmRemoveBranch(null)} />
    </div>
  );
}

function BranchFormModal({ open, branch, onClose, reload }: { open: boolean; branch: Branch | null; onClose: () => void; reload: () => Promise<void> }) {
  const isEdit = branch !== null;
  const [name, setName] = useState("");
  const [colour, setColour] = useState("#1f3f63");
  const [openTime, setOpenTime] = useState("09:00");
  const [closeTime, setCloseTime] = useState("22:00");
  // Per-day overrides: weekday → {open, close} as HH:MM; a day absent here uses the default.
  const [dayOverrides, setDayOverrides] = useState<Record<number, { open: string; close: string }>>({});
  const [minPeople, setMinPeople] = useState("1");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const toast = useToast();

  const [lastKey, setLastKey] = useState("");
  const key = `${open}-${branch?.id ?? "new"}`;
  if (key !== lastKey) {
    setLastKey(key);
    setErrors({});
    if (branch) {
      setName(branch.name); setColour(branch.colour);
      setOpenTime(MIN_TO_HM(branch.openingHours[1]?.open ?? 540));
      setCloseTime(MIN_TO_HM(branch.openingHours[1]?.close ?? 1320));
      setMinPeople(String(branch.minPeopleInShop));
      // Load per-day overrides that differ from the default.
      const overrides: Record<number, { open: string; close: string }> = {};
      for (let d = 0; d < 7; d++) {
        const day = branch.openingHours[d];
        if (day && (day.open !== (branch.openingHours[1]?.open ?? 540) || day.close !== (branch.openingHours[1]?.close ?? 1320))) {
          overrides[d] = { open: MIN_TO_HM(day.open), close: MIN_TO_HM(day.close) };
        }
      }
      setDayOverrides(overrides);
    } else { setName(""); setColour("#1f3f63"); setOpenTime("09:00"); setCloseTime("22:00"); setMinPeople("1"); setDayOverrides({}); }
  }

  const submit = async () => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = "Branch name is required.";
    if (HM_TO_MIN(closeTime) <= HM_TO_MIN(openTime)) errs.closeTime = "Closing time must be after opening time.";
    for (const [d, ov] of Object.entries(dayOverrides)) {
      if (HM_TO_MIN(ov.close) <= HM_TO_MIN(ov.open)) errs[`day${d}`] = "Override closing must be after opening.";
    }
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    try {
      const openingHours: Record<string, { open: number; close: number }> = {};
      for (let d = 0; d < 7; d++) {
        const ov = dayOverrides[d];
        openingHours[d] = ov ? { open: HM_TO_MIN(ov.open), close: HM_TO_MIN(ov.close) } : { open: HM_TO_MIN(openTime), close: HM_TO_MIN(closeTime) };
      }
      const body = { name, colour, minPeopleInShop: Number(minPeople) || 1, openingHours };
      if (isEdit) await api.updateBranch(branch!.id, body);
      else await api.createBranch(body);
      await reload();
      toast("success", isEdit ? "Branch updated" : "Branch added");
      onClose();
    } catch (err) { toast("error", friendlyError(err)); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} title={isEdit ? `Edit ${branch!.name}` : "Add branch"} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Branch name" error={errors.name}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Shop A" /></Field>
        <Field label="Colour" hint="Used to colour-code the roster">
          <input type="color" value={colour} onChange={(e) => setColour(e.target.value)} className="h-9 w-20 cursor-pointer rounded border border-slate-300" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Opening time (default)"><Input type="time" value={openTime} onChange={(e) => setOpenTime(e.target.value)} /></Field>
          <Field label="Closing time (default)" error={errors.closeTime}><Input type="time" value={closeTime} onChange={(e) => setCloseTime(e.target.value)} /></Field>
        </div>
        {/* Per-day overrides: any weekday set here ignores the default hours */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="text-sm font-medium text-navy-700">Per-day overrides (optional)</p>
          <p className="mt-0.5 text-[11px] text-slate-400">Days left blank use the default hours above.</p>
          <div className="mt-2 space-y-1.5">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((dName, d) => {
              const ov = dayOverrides[d];
              return (
                <div key={d} className="flex items-center gap-2 text-xs">
                  <span className="w-10 font-medium text-navy-700">{dName}</span>
                  {ov ? (
                    <>
                      <Input type="time" value={ov.open}
                        onChange={(e) => setDayOverrides({ ...dayOverrides, [d]: { ...ov, open: e.target.value } })} className="w-24" />
                      <span className="text-slate-400">to</span>
                      <Input type="time" value={ov.close}
                        onChange={(e) => setDayOverrides({ ...dayOverrides, [d]: { ...ov, close: e.target.value } })} className="w-24" />
                      {errors[`day${d}`] && <span className="text-[11px] font-medium text-red-600">{errors[`day${d}`]}</span>}
                      <Button variant="ghost" onClick={() => setDayOverrides({ ...dayOverrides, [d]: undefined as never })}>✕</Button>
                    </>
                  ) : (
                    <>
                      <span className="text-slate-400">default {openTime}–{closeTime}</span>
                      <Button variant="ghost" onClick={() => setDayOverrides({ ...dayOverrides, [d]: { open: openTime, close: closeTime } })}>
                        Override
                      </Button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <Field label="Coverage safety floor" hint="Warning-only: flags when the shop drops below this level (e.g. during breaks). Staffing is controlled by 'Staff needed' on each shift template.">
          <Input type="number" min={0} max={20} value={minPeople} onChange={(e) => setMinPeople(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!name.trim()}>{isEdit ? "Save" : "Add branch"}</Button>
        </div>
      </div>
    </Modal>
  );
}

function TemplateFormModal({ open, template, shopId, branches, onClose, reload }: {
  open: boolean; template: ShiftTemplate | null; shopId: string; branches: Branch[];
  onClose: () => void; reload: () => Promise<void>;
}) {
  const isEdit = template !== null;
  const [form, setForm] = useState({ name: "Morning", shopId: "", start: "09:00", end: "15:30", breakName: "Lunch", breakStart: "12:00", breakEnd: "14:00", neededWeekday: "2", neededWeekend: "2" });
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const [lastKey, setLastKey] = useState("");
  const key = `${open}-${template?.id ?? shopId}`;
  if (key !== lastKey) {
    setLastKey(key);
    if (template) {
      setForm({
        name: template.name, shopId: template.shopId, start: MIN_TO_HM(template.start), end: MIN_TO_HM(template.end),
        breakName: template.breakName, breakStart: MIN_TO_HM(template.breakWindowStart), breakEnd: MIN_TO_HM(template.breakWindowEnd),
        neededWeekday: String(template.staffNeeded[1] ?? 1), neededWeekend: String(template.staffNeeded[0] ?? template.staffNeeded[6] ?? 1),
      });
    } else {
      setForm({ name: "Morning", shopId, start: "09:00", end: "15:30", breakName: "Lunch", breakStart: "12:00", breakEnd: "14:00", neededWeekday: "2", neededWeekend: "2" });
    }
  }

  const submit = async () => {
    setBusy(true);
    try {
      const staffNeeded: Record<number, number> = {};
      for (const d of [0, 6]) staffNeeded[d] = Number(form.neededWeekend) || 1;
      for (const d of [1, 2, 3, 4, 5]) staffNeeded[d] = Number(form.neededWeekday) || 1;
      const body = {
        shopId: form.shopId, name: form.name,
        start: HM_TO_MIN(form.start), end: HM_TO_MIN(form.end),
        breakName: form.breakName, breakWindowStart: HM_TO_MIN(form.breakStart), breakWindowEnd: HM_TO_MIN(form.breakEnd),
        staffNeeded,
      };
      if (isEdit) await api.updateTemplate(template!.id, body);
      else await api.createTemplate(body);
      await reload();
      toast("success", isEdit ? "Template updated" : "Template added");
      onClose();
    } catch (err) { toast("error", friendlyError(err)); } finally { setBusy(false); }
  };

  return (
    <Modal open={open} title={isEdit ? `Edit template: ${template!.name}` : "Add shift template"} onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Morning" /></Field>
        <Field label="Branch">
          <Select value={form.shopId} onChange={(e) => setForm({ ...form, shopId: e.target.value })} disabled={isEdit}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Start"><Input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field>
        <Field label="End"><Input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
        {/* Break name on its own row; the two window times side by side in a
            dedicated 2-col grid with nowrap labels so nothing wraps/misaligns */}
        <Field label="Break name" hint="e.g. Lunch / Dinner"><Input value={form.breakName} onChange={(e) => setForm({ ...form, breakName: e.target.value })} /></Field>
        <div className="sm:col-span-2 grid grid-cols-2 gap-3 items-end">
          <Field label="Break window from" labelClassName="whitespace-nowrap"><Input type="time" value={form.breakStart} onChange={(e) => setForm({ ...form, breakStart: e.target.value })} /></Field>
          <Field label="Break window to" labelClassName="whitespace-nowrap"><Input type="time" value={form.breakEnd} onChange={(e) => setForm({ ...form, breakEnd: e.target.value })} /></Field>
        </div>
        <Field label="Staff needed (weekdays)" hint="Mon–Fri"><Input type="number" min={0} max={20} value={form.neededWeekday} onChange={(e) => setForm({ ...form, neededWeekday: e.target.value })} /></Field>
        <Field label="Staff needed (weekend)" hint="Sat & Sun"><Input type="number" min={0} max={20} value={form.neededWeekend} onChange={(e) => setForm({ ...form, neededWeekend: e.target.value })} /></Field>
        <p className="sm:col-span-2 flex items-center gap-1.5 text-[11px] text-slate-400"><Clock size={12} /> Shifts must fit inside the branch opening hours to be schedulable.</p>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={submit} loading={busy}>{isEdit ? "Save" : "Add template"}</Button>
      </div>
    </Modal>
  );
}
