// Shift Roster — weekly Monday–Sunday calendar + 30-minute daily timeline.
// Draft-only operations (owner). Publish is a separate, confirmed action that
// never silently overwrites an existing published week (backend keeps history;
// this page confirms before republishing).

import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, ArrowLeftRight, ChevronLeft, ChevronRight, Clock, ImageIcon, List, Pin,
  Plus, RefreshCw, Send, Users,
} from "lucide-react";
import { api, friendlyError, type Branch, type DraftRoster, type RosterEntry, type ShiftTemplate, type Staff, type SwapRequest } from "../api";
import { exportNodeToPng } from "../export";
import {
  addDaysIso, Badge, Button, Card, ConfirmDialog, currentMondayIso, dayName, EmptyState, ErrorState, Field,
  hhmm, Loading, Modal, Select, useAction, useEffectOnce, useToast, weekRangeLabel,
} from "../ui";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function datesOf(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDaysIso(weekStart, i));
}

function shiftGroupName(t: ShiftTemplate): "Morning" | "Evening" | "Other" {
  const mid = (t.start + t.end) / 2;
  if (mid < 900) return "Morning";
  if (mid >= 900) return "Evening";
  return "Other";
}

export function RosterPage() {
  const [data, setData] = useState<DraftRoster | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"week" | "timeline">("week");
  const [branchFilter, setBranchFilter] = useState("all");
  const [day, setDay] = useState(0); // timeline day index
  const [busy, setBusy] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [editEntry, setEditEntry] = useState<RosterEntry | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [whatsapp, setWhatsapp] = useState<string | null>(null);
  const [swapSel, setSwapSel] = useState<RosterEntry | null>(null); // first chip of a swap pair
  const [addDate, setAddDate] = useState<string | null>(null);
  const [addShop, setAddShop] = useState<string | null>(null);

  // GUI swap: first chip selected, second clicked → confirm dialog with
  // rule warnings (same API as the old Swap modal).
  const [swapConfirm, setSwapConfirm] = useState<{ a: RosterEntry; b: RosterEntry } | null>(null);
  const doGuiSwap = (a: RosterEntry, b: RosterEntry) => {
    setSwapConfirm({ a, b });
  };
  const confirmGuiSwap = async (force?: boolean) => {
    if (!swapConfirm) return;
    try {
      await api.swap(swapConfirm.a.id, swapConfirm.b.id, force);
      await load();
      toast("success", `Swapped ${staffName(swapConfirm.a.staffId)} ↔ ${staffName(swapConfirm.b.staffId)}`);
      setSwapConfirm(null); setSwapSel(null);
    } catch (err: any) {
      if (err?.details?.violations && !force) { setSwapViolations(err.details.violations as string[]); }
      else toast("error", friendlyError(err));
    }
  };
  const [swapViolations, setSwapViolations] = useState<string[] | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const exportTableRef = useRef<HTMLDivElement>(null);

  // Render the roster as a clean TABLE image (for the WhatsApp group): one
  // column per day, staff + times per cell, hidden until requested.
  const doExportImage = async () => {
    if (!exportTableRef.current || !data) return;
    setExportBusy(true);
    try {
      await exportNodeToPng(exportTableRef.current, `shiftcover-roster-${data.weekStart}.png`);
      toast("success", "Schedule image downloaded — ready to share");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Export failed");
    } finally {
      setExportBusy(false);
    }
  };

  const toast = useToast();
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try { setData(await api.draft()); } catch (e) { setError(e instanceof Error ? e.message : "Failed to load roster"); } finally { setLoading(false); }
  }, []);
  useEffectOnce(() => { void load(); });

  const dates = data ? datesOf(data.weekStart) : [];

  // ── actions ──
  // P4-frontend: keep ungiven off-days from the generate response.
  const [ungiven, setUngiven] = useState<{ staffId: string; date: string; reason: string }[]>([]);
  const [showHours, setShowHours] = useState(false); // Yicheng's weekly-hours monitor

  // Week selection by exact dates: the current calendar week through 4 weeks
  // ahead, plus the loaded week if it falls outside that range. Picking one
  // switches the VIEW immediately — a saved draft for that week is restored
  // (no data loss); an unsaved week is generated fresh.
  const weekOptions = useMemo(() => {
    const first = currentMondayIso();
    const weeks = Array.from({ length: 5 }, (_, i) => addDaysIso(first, i * 7));
    if (data && !weeks.includes(data.weekStart)) weeks.push(data.weekStart);
    return weeks.sort();
  }, [data]);
  const doGenerate = () => run(async () => {
    setBusy(true);
    const r = await api.generate();
    setUngiven(r.ungivenOffDays ?? []);
    await load();
  }, data?.entries.length ? "Roster regenerated (pinned shifts kept)" : "Roster generated").finally(() => setBusy(false));

  const switchWeek = (target: string) => {
    if (!data || target === data.weekStart) return;
    setBusy(true);
    api.generate(undefined, target)
      .then(async (r) => {
        setUngiven(r.ungivenOffDays ?? []);
        await load();
        toast("info", r.restored ? `Switched to ${weekRangeLabel(target)} (restored saved draft)` : `Generated ${weekRangeLabel(target)}`);
      })
      .catch((e) => toast("error", friendlyError(e)))
      .finally(() => setBusy(false));
  };

  const doPublish = async () => {
    setPublishing(true);
    const ok = await run(async () => {
      await api.publish();
      await load();
    }, "Roster published — staff can now see their shifts");
    setPublishing(false);
    if (ok) setPublishOpen(false);
  };

  const togglePin = (entry: RosterEntry) => run(async () => {
    await api.editEntry(entry.id, { pinned: !entry.pinned });
    await load();
  }, entry.pinned ? "Unpinned — may move on regeneration" : "Pinned — will be kept on regeneration");

  const [removeTarget, setRemoveTarget] = useState<RosterEntry | null>(null);
  const [removing, setRemoving] = useState(false);
  const confirmRemove = async () => {
    if (!removeTarget) return;
    setRemoving(true);
    const ok = await run(async () => {
      await api.removeEntry(removeTarget.id);
      await load();
    }, "Shift removed");
    setRemoving(false);
    if (ok) setRemoveTarget(null);
  };

  const doExport = () => run(async () => {
    const r = await api.whatsappDraft();
    await navigator.clipboard.writeText(r.text);
    setWhatsapp(r.text);
    toast("info", "WhatsApp text copied to clipboard");
  });

  const showWarnings = (warnings = data?.warnings ?? []) =>
    warnings.length > 0 && (
      <div className="mb-3 space-y-1">
        {warnings.map((w, i) => (
          <div key={i} className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${w.code === "SHORT_STAFFED" || w.code === "COVERAGE_BELOW_MIN" ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-700"}`}>
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <span>{w.message}</span>
          </div>
        ))}
      </div>
    );

  if (loading) return <Loading />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return null;

  const { entries, staff, branches, templates } = data;
  const staffName = (id: string) => (id === "unassigned" ? "OPEN" : staff.find((s) => s.id === id)?.name ?? id);
  const template = (id: string) => templates.find((t) => t.id === id);
  const visibleBranches = branchFilter === "all" ? branches : branches.filter((b) => b.id === branchFilter);

  // Warnings affecting the publish decision
  const blockingWarnings = data.warnings.filter((w) => w.code === "SHORT_STAFFED" || w.code === "COVERAGE_BELOW_MIN");

  return (
    <div className="page-fade space-y-4">
      {/* Header — primary actions visible on mobile, tools grouped below */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Shift Roster</h1>
          <p className="text-xs text-slate-500">{weekRangeLabel(data.weekStart)} (Mon–Sun) · {data.published
            ? <Badge tone="green">published</Badge>
            : <Badge tone="amber">draft</Badge>}</p>
          {data.published && (
            <p className="mt-0.5 text-[11px] text-slate-500">Published weeks aren't regenerated — swap staff or assign a replacement, then Publish again.</p>
          )}
        </div>
        {/* Primary actions: always visible */}
        <div className="flex flex-wrap items-center gap-2">
          {!data.published && (
            <Button onClick={doGenerate} loading={busy}><RefreshCw size={14} /> {entries.length ? "Regenerate" : "Generate"}</Button>
          )}
          <Button variant="success" onClick={() => setPublishOpen(true)}><Send size={14} /> Publish</Button>
        </div>
      </div>

      {/* Tools: view toggle + filters, wrap cleanly on mobile */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-slate-300 p-0.5">
          <button onClick={() => setView("week")} className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${view === "week" ? "bg-navy-600 text-white" : "text-navy-600"}`}><List size={13} /> Week</button>
          <button onClick={() => setView("timeline")} className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ${view === "timeline" ? "bg-navy-600 text-white" : "text-navy-600"}`}><Clock size={13} /> Timeline</button>
        </div>
        <Select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} className="w-36">
          <option value="all">All branches</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
        <Select value={data.weekStart} onChange={(e) => switchWeek(e.target.value)} disabled={busy} className="w-52" title="Switch week (restores that week's saved draft)">
          {weekOptions.map((w) => <option key={w} value={w}>{weekRangeLabel(w)}</option>)}
        </Select>
        <Button variant="ghost" onClick={() => setShowHours(!showHours)} title="Staff weekly hours monitor">
          <Clock size={13} /> Hours
        </Button>
      </div>

      {/* Edit actions: adding opens the full form (branch, date, staff);
          swapping happens on the grid (click chip, then chip). */}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => { setAddDate(null); setAddShop(null); setAddOpen(true); }} variant="secondary"><Plus size={14} /> Add shift</Button>
        {swapSel && (
          <span className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
            Swapping {staffName(swapSel.staffId)} ({dayName(swapSel.date)} {swapSel.date.slice(5)}) — now click the shift to swap with
            <button className="ml-2 underline" onClick={() => setSwapSel(null)}>cancel</button>
          </span>
        )}
        <Button variant="secondary" onClick={doExport}>WhatsApp export</Button>
        <Button variant="secondary" onClick={doExportImage} loading={exportBusy} title="Download the roster as a table image (PNG)">
          <ImageIcon size={14} /> Export image
        </Button>
      </div>

      {showWarnings()}

      {/* Staff swap requests waiting for the owner */}
      <SwapRequestsPanel onChanged={load} />

      {/* Ungiven off-day requests (Lityang's bench, F3) — engine could not honour them */}
      {ungiven.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <p className="mb-1 font-semibold">Off-day requests not given (engine decision):</p>
          <ul className="list-inside list-disc space-y-0.5">
            {ungiven.map((u, i) => (
              <li key={i}>
                {staff.find((s) => s.id === u.staffId)?.name ?? u.staffId} — {u.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Weekly hours monitor (Yicheng's console): per-staff hours + shift count */}
      {showHours && <HoursMonitor entries={entries} staff={staff} />}

      {entries.length === 0 ? (
        <EmptyState title="No draft roster yet" hint="Generate the weekly roster from your branches, templates and staff — or add shifts manually."
          action={<Button onClick={doGenerate} loading={busy}><RefreshCw size={14} /> Generate roster</Button>} />
      ) : view === "week" ? (
        <WeekView dates={dates} entries={entries} branches={visibleBranches}
          staffName={staffName} template={template}
          onEdit={setEditEntry} onPin={togglePin} onRemove={(e) => setRemoveTarget(e)}
          onSwap={doGuiSwap} onSwapSel={setSwapSel} swapSel={swapSel} />
      ) : (
        <TimelineView dates={dates} day={day} setDay={setDay} entries={entries} branches={visibleBranches}
          staffName={staffName} />
      )}

      {/* Publish confirm — shows warnings first (never silent) */}
      <ConfirmDialog
        open={publishOpen} title="Publish roster?" busy={publishing}
        tone="success" confirmLabel="Publish"
        message={blockingWarnings.length > 0 ? (
          <div className="space-y-1.5">
            <p className="font-medium text-amber-700">There are unresolved warnings:</p>
            <ul className="list-inside list-disc text-xs">{blockingWarnings.slice(0, 4).map((w, i) => <li key={i}>{w.message}</li>)}</ul>
            <p className="text-xs">Publish anyway? Staff will see this version; you can edit the draft and publish again (history is kept).</p>
          </div>
        ) : "Staff will immediately see their shifts for this week. The draft becomes the published version; history is kept."}
        onConfirm={doPublish} onCancel={() => setPublishOpen(false)} />

      {/* Remove confirm — dangerous op, never silent */}
      <ConfirmDialog
        open={removeTarget !== null} busy={removing}
        title="Remove this shift?"
        tone="danger" confirmLabel="Remove shift"
        message={removeTarget ? (
          <div className="space-y-1">
            <p><strong>{staffName(removeTarget.staffId)}</strong> — {dayName(removeTarget.date)} {removeTarget.date}, {hhmm(removeTarget.start)}–{hhmm(removeTarget.end)}</p>
            <p className="text-xs">The shift is removed from the draft immediately. If it was part of the published roster, that version is unchanged (history is kept). You can re-add the shift or regenerate.</p>
          </div>
        ) : ""}
        onConfirm={confirmRemove} onCancel={() => setRemoveTarget(null)} />

      <EditEntryModal entry={editEntry} onClose={() => setEditEntry(null)} reload={load}
        staff={staff} templates={templates} dates={dates} branches={branches} />
      <AddEntryModal open={addOpen} onClose={() => { setAddOpen(false); setAddDate(null); setAddShop(null); }} reload={load}
        staff={staff} templates={templates} dates={dates} branches={branches}
        defaultDate={addDate ?? dates[0]!} defaultShopId={addShop ?? undefined} />

      {/* GUI swap confirmation (two chips clicked on the grid) */}
      <ConfirmDialog
        open={swapConfirm !== null} busy={busy} title="Swap these shifts?"
        confirmLabel={swapViolations ? "Swap anyway (pins + flags)" : "Swap"}
        tone={swapViolations ? "danger" : "success"}
        message={swapConfirm ? (
          <div className="space-y-1 text-xs">
            <p>{staffName(swapConfirm.a.staffId)} ({dayName(swapConfirm.a.date)} {hhmm(swapConfirm.a.start)}–{hhmm(swapConfirm.a.end)})</p>
            <p className="text-center font-bold">⇄</p>
            <p>{staffName(swapConfirm.b.staffId)} ({dayName(swapConfirm.b.date)} {hhmm(swapConfirm.b.start)}–{hhmm(swapConfirm.b.end)})</p>
            {swapViolations && (
              <div className="mt-2 rounded bg-red-50 p-2 text-red-700">
                <p className="font-semibold">Rule warnings:</p>
                <ul className="list-inside list-disc">{swapViolations.map((v) => <li key={v}>{v}</li>)}</ul>
              </div>
            )}
          </div>
        ) : ""}
        onConfirm={() => void confirmGuiSwap(Boolean(swapViolations))}
        onCancel={() => { setSwapConfirm(null); setSwapViolations(null); setSwapSel(null); }} />

      {/* Off-screen table rendered for PNG export (html2canvas captures it). */}
      <div aria-hidden={true} className="fixed left-[-9999px] top-0">
        <div ref={exportTableRef} className="bg-white p-4" style={{ width: 900 }}>
          <p className="mb-2 text-lg font-bold text-slate-900">ShiftCover Roster — {data ? weekRangeLabel(data.weekStart) : ""}</p>
          <p className="mb-3 text-xs text-slate-500">Updated {new Date().toLocaleString()}</p>
          {visibleBranches.map((b) => (
            <div key={b.id} className="mb-4">
              <p className="mb-1 text-sm font-bold" style={{ color: b.colour }}>{b.name}</p>
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr>
                    {dates.map((d) => <th key={d} className="border border-slate-300 bg-slate-100 px-1 py-1 font-semibold">{dayName(d)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {templates.filter((t) => t.shopId === b.id).map((t) => (
                    <tr key={t.id}>
                      {dates.map((d) => {
                        const dayEntries = entries.filter((e) => e.date === d && e.shopId === b.id && e.shiftTemplateId === t.id);
                        return (
                          <td key={d} className="border border-slate-300 px-1 py-1 align-top" style={{ minWidth: 100 }}>
                            <div className="font-semibold text-slate-600">{t.name} {hhmm(t.start)}–{hhmm(t.end)}</div>
                            {dayEntries.map((e) => (
                              <div key={e.id} className="text-slate-900">
                                {staffName(e.staffId)}
                                {e.breakStart !== undefined ? <span className="text-slate-500"> (break {hhmm(e.breakStart)})</span> : null}
                              </div>
                            ))}
                            {dayEntries.length === 0 && <div className="text-slate-300">—</div>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </div>

      <Modal open={whatsapp !== null} title="WhatsApp roster (draft)" onClose={() => setWhatsapp(null)}>
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs">{whatsapp}</pre>
      </Modal>

    </div>
  );
}

// ── Weekly grid ──────────────────────────────────────────────────────────────
function WeekView({ dates, entries, branches, staffName, template, onEdit, onPin, onRemove, onSwap, swapSel, onSwapSel }: {
  dates: string[]; entries: RosterEntry[]; branches: Branch[];
  staffName: (id: string) => string;
  template: (id: string) => ShiftTemplate | undefined;
  onEdit: (e: RosterEntry) => void; onPin: (e: RosterEntry) => void; onRemove: (e: RosterEntry) => void;
  onSwap: (a: RosterEntry, b: RosterEntry) => void;
  swapSel: RosterEntry | null;
  onSwapSel: (e: RosterEntry | null) => void;
}) {
  const setSwapSelLocal = (e: RosterEntry) => onSwapSel(e);
  return (
    <div className="space-y-4">
      {branches.map((branch) => (
        <Card key={branch.id} title={<span className="flex items-center gap-2"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: branch.colour }} />{branch.name}</span>}>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-7">
            {dates.map((date) => {
              const dayEntries = entries.filter((e) => e.shopId === branch.id && e.date === date && e.staffId !== undefined);
              const groups: Record<string, RosterEntry[]> = { Morning: [], Evening: [], Other: [] };
              for (const e of dayEntries) {
                const t = template(e.shiftTemplateId);
                groups[t ? shiftGroupName(t) : "Other"]!.push(e);
              }
              return (
                <div key={date} className="rounded-lg border border-slate-100 bg-slate-50/60 p-2">
                  <div className="mb-1.5 flex items-baseline justify-between">
                    <span className="text-xs font-bold text-navy-700">{WEEKDAYS[(new Date(`${date}T12:00:00`).getDay() + 6) % 7]}</span>
                    <span className="text-[10px] text-slate-400">{date.slice(5)}</span>
                  </div>
                  {["Morning", "Evening", "Other"].map((g) => groups[g]!.length > 0 && (
                    <div key={g} className="mb-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{g}</div>
                      <div className="space-y-1">
                        {groups[g]!.map((e) => {
                          const t = template(e.shiftTemplateId);
                          const open = e.staffId === "unassigned";
                          // Approved leave on this slot: the leaver is crossed out and
                          // the replacement shown under them (roster screen only —
                          // the PNG export lists just whoever works the shift).
                          const onLeave = e.leaveByStaffId && e.leaveByStaffId !== e.staffId ? e.leaveByStaffId : null;
                          return (
                            <div key={e.id} role="button" tabIndex={0}
                              onClick={() => (swapSel && swapSel.id !== e.id ? onSwap(swapSel, e) : swapSel ? setSwapSelLocal(e) : onEdit(e))}
                              onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); (swapSel && swapSel.id !== e.id ? onSwap(swapSel, e) : swapSel ? setSwapSelLocal(e) : onEdit(e)); } }}
                              className={`w-full cursor-pointer rounded-md border px-1.5 py-1 text-left text-[11px] transition-colors hover:border-navy-400
                                ${swapSel?.id === e.id ? "border-amber-400 bg-amber-50"
                                  : open ? "border-red-300 bg-red-50 text-red-700"
                                  : e.status === "replacement" ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                                  : "border-slate-200 bg-white text-navy-800"}`}>
                              {onLeave && (
                                <div className="flex items-center gap-1" title={e.changeNote}>
                                  <span className="truncate text-slate-400 line-through decoration-red-500 decoration-2">{staffName(onLeave)}</span>
                                  <span className="shrink-0 rounded bg-red-100 px-1 text-[9px] font-semibold uppercase text-red-600">leave</span>
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate font-semibold">
                                  {onLeave && <span className="font-normal text-slate-400">↳ </span>}
                                  {open && onLeave ? "OPEN — needs cover" : staffName(e.staffId)}
                                </span>
                                {e.pinned && <Pin size={10} className="shrink-0 text-navy-500" />}
                              </div>
                              <div className="text-slate-500">{hhmm(e.start)}–{hhmm(e.end)}</div>
                              {e.breakStart !== undefined && e.breakEnd !== undefined && (
                                <div className="text-amber-600">☕ {hhmm(e.breakStart)}–{hhmm(e.breakEnd)}</div>
                              )}
                              <div className="flex flex-wrap items-center gap-1">
                                {e.ruleWarning && <Badge tone="amber">⚠</Badge>}
                                {e.changeNote && !open && !onLeave && <span className="truncate text-[10px] italic text-slate-400" title={e.changeNote}>{e.changeNote}</span>}
                              </div>
                              {t && <div className="text-[10px] text-slate-400">{t.name}</div>}
                              <div className="mt-1 flex flex-wrap justify-end gap-1 border-t border-slate-100 pt-1">
                                {!open && (
                                  <button
                                    onClick={(ev) => { ev.stopPropagation(); onSwapSel(swapSel?.id === e.id ? null : e); }}
                                    className="min-h-[32px] flex-1 rounded border border-amber-200 bg-white px-1 text-[11px] font-medium text-amber-700 hover:bg-amber-50 active:bg-amber-100"
                                    title="Swap this person with another shift: click Swap, then click the other shift">
                                    {swapSel?.id === e.id ? "Cancel" : "Swap"}
                                  </button>
                                )}
                                <button
                                  onClick={(ev) => { ev.stopPropagation(); onPin(e); }}
                                  className="min-h-[32px] flex-1 rounded border border-slate-200 bg-white px-1 text-[11px] font-medium text-navy-600 hover:bg-navy-50 active:bg-navy-100"
                                  title={e.pinned ? "Unpin" : "Pin"}>
                                  {e.pinned ? "Unpin" : "Pin"}
                                </button>
                                <button
                                  onClick={(ev) => { ev.stopPropagation(); onRemove(e); }}
                                  className="min-h-[32px] flex-1 rounded border border-red-200 bg-white px-1 text-[11px] font-medium text-red-600 hover:bg-red-50 active:bg-red-100"
                                  title="Remove shift">
                                  Remove
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </Card>
      ))}

    </div>
  );
}

// ── 30-minute timeline ───────────────────────────────────────────────────────
function TimelineView({ dates, day, setDay, entries, branches, staffName }: {
  dates: string[]; day: number; setDay: (d: number) => void; entries: RosterEntry[];
  branches: Branch[]; staffName: (id: string) => string;
}) {
  const date = dates[day]!;
  const SLOT = 30;
  const slots = useMemo(() => {
    let min = 24 * 60, max = 0;
    for (const e of entries.filter((x) => x.date === date)) {
      min = Math.min(min, e.start); max = Math.max(max, e.end);
    }
    if (min > max) { min = 540; max = 1320; }
    const first = Math.floor(min / SLOT) * SLOT;
    const last = Math.ceil(max / SLOT) * SLOT;
    return Array.from({ length: (last - first) / SLOT }, (_, i) => first + i * SLOT);
  }, [entries, date]);

  const coverage = (shopId: string, slotStart: number) => {
    const working = entries.filter(
      (e) => e.date === date && e.shopId === shopId && e.staffId !== "unassigned"
        && e.start <= slotStart && slotStart < e.end
        && !(e.breakStart !== undefined && e.breakEnd !== undefined && e.breakStart <= slotStart && slotStart < e.breakEnd),
    );
    return { count: working.length, who: working.map((e) => staffName(e.staffId)) };
  };

  return (
    <Card title={<span className="flex items-center gap-2"><Clock size={14} /> 30-minute coverage — {dayName(date)} {date}</span>}
      actions={
        <div className="flex items-center gap-1">
          <Button variant="ghost" onClick={() => setDay((day + 6) % 7)}><ChevronLeft size={14} /></Button>
          <Select value={day} onChange={(e) => setDay(Number(e.target.value))} className="w-36">
            {dates.map((d, i) => <option key={d} value={i}>{WEEKDAYS[i]} {d.slice(5)}</option>)}
          </Select>
          <Button variant="ghost" onClick={() => setDay((day + 1) % 7)}><ChevronRight size={14} /></Button>
        </div>}>
      {branches.length === 0 && <EmptyState title="No branches" />}
      <div className="space-y-5">
        {branches.map((branch) => {
          return (
            <div key={branch.id}>
              <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-navy-700">
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: branch.colour }} />
                {branch.name}
              </div>
              <p className="mb-1 flex items-center gap-1 text-[11px] text-slate-400 sm:hidden">
                ← Swipe left / right to see the full 30-minute timeline →
              </p>
              <div className="overflow-x-auto">
                <table aria-label="30-minute coverage timeline" className="w-full border-collapse text-[11px]">
                  <thead>
                    <tr>
                      <th className="sticky left-0 bg-white px-1 py-1 text-left text-slate-400">Staff</th>
                      {slots.map((s) => (
                        <th key={s} className="px-0 py-1 font-normal text-slate-400" style={{ minWidth: 34 }}>{s % 60 === 0 ? hhmm(s) : ""}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {entries.filter((e) => e.date === date && e.shopId === branch.id).length === 0 && (
                      <tr><td colSpan={slots.length + 1} className="py-2 text-center text-slate-400">No shifts at this branch on {dayName(date)}</td></tr>
                    )}
                    {entries.filter((e) => e.date === date && e.shopId === branch.id).map((e) => (
                      <tr key={e.id} className="border-t border-slate-100">
                        <td className="sticky left-0 bg-white px-1 py-1 font-medium text-navy-700 whitespace-nowrap">
                          {e.leaveByStaffId && e.leaveByStaffId !== e.staffId && (
                            <span className="mr-1 font-normal text-slate-400 line-through decoration-red-500 decoration-2">{staffName(e.leaveByStaffId)}</span>
                          )}
                          {staffName(e.staffId)}
                        </td>
                        {slots.map((s) => {
                          const work = e.start <= s && s < e.end;
                          const brk = e.breakStart !== undefined && e.breakEnd !== undefined && e.breakStart <= s && s < e.breakEnd;
                          return (
                            <td key={s} className="p-0">
                              <div className={`h-4 w-full ${brk ? "bg-amber-200" : work ? "bg-navy-500" : "bg-transparent"}`}
                                title={work ? `${staffName(e.staffId)} ${hhmm(e.start)}–${hhmm(e.end)}${brk ? " (break)" : ""}` : ""} />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {/* Coverage row — any staff present = covered (green) */}
                    <tr className="border-t-2 border-slate-200">
                      <td className="sticky left-0 bg-white px-1 py-1 font-semibold text-navy-700 whitespace-nowrap">Coverage</td>
                      {slots.map((s) => {
                        const { count, who } = coverage(branch.id, s);
                        return (
                          <td key={s} className="p-0">
                            <div className={`h-4 w-full ${count > 0 ? "bg-emerald-500" : "bg-transparent"}`}
                              title={`${count} on duty${who.length ? `: ${who.join(", ")}` : ""}`} />
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="mt-1 flex gap-4 text-[10px] text-slate-500">
                <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-navy-500" /> working</span>
                <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-200" /> break</span>
                <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500" /> covered</span>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// ── Edit shift modal ─────────────────────────────────────────────────────────
function EditEntryModal({ entry, onClose, reload, staff, templates, dates, branches }: {
  entry: RosterEntry | null; onClose: () => void; reload: () => Promise<void>;
  staff: Staff[]; templates: ShiftTemplate[]; dates: string[]; branches: Branch[];
}) {
  const [staffId, setStaffId] = useState("");
  const [shiftTemplateId, setShiftTemplateId] = useState(entry?.shiftTemplateId ?? "");
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const toast = useToast();

  // reset when a new entry is opened
  const key = entry?.id ?? "";
  const [lastKey, setLastKey] = useState("");
  if (key !== lastKey) {
    setLastKey(key);
    setStaffId(entry?.staffId ?? "");
    setShiftTemplateId(entry?.shiftTemplateId ?? "");
    setPinned(entry?.pinned ?? false);
    setConfirmForce(false);
  }

  const save = async () => {
    setBusy(true);
    try {
      await api.editEntry(entry!.id, { staffId: staffId || "unassigned", shiftTemplateId, pinned });
      await reload();
      toast("success", "Shift updated");
      onClose();
    } catch (err) {
      toast("error", friendlyError(err));
    } finally { setBusy(false); }
  };

  return (
    <Modal open={entry !== null} title="Edit shift" onClose={onClose}>
      {entry && (
        <div className="space-y-3">
          <div className="flex gap-2 text-xs text-slate-500">
            <Badge tone="navy">{dates.includes(entry.date) ? `${dayName(entry.date)} ${entry.date.slice(5)}` : entry.date}</Badge>
            <Badge tone="grey">{hhmm(entry.start)}–{hhmm(entry.end)}</Badge>
            {entry.status === "replacement" && <Badge tone="green">replacement</Badge>}
          </div>
          {entry.leaveByStaffId && entry.leaveByStaffId !== entry.staffId && (
            <SwapSuggestions entry={entry} branches={branches} onApplied={async () => { await reload(); onClose(); }} />
          )}
          <Field label="Assigned staff" hint="Choose OPEN to leave the slot unassigned">
            <Select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
              <option value="unassigned">OPEN — needs replacement</option>
              {staff.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Shift template">
            <Select value={shiftTemplateId} onChange={(e) => setShiftTemplateId(e.target.value)}>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({hhmm(t.start)}–{hhmm(t.end)})</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-2 text-sm text-navy-700">
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} className="rounded" />
            <Pin size={13} /> Pinned — keep this shift when regenerating
          </label>
          {entry.pinned && !pinned && (
            <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-700">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" /> Unpinning lets the generator move this shift on the next regeneration.
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={save} loading={busy}>Save</Button>
          </div>
          {confirmForce && <span />}
        </div>
      )}
    </Modal>
  );
}

// ── Day-swap suggestions for a leave slot ────────────────────────────────────
// The system lists colleagues who can SWAP work days with the staff on leave:
// the colleague works the leave day, the leaver works the colleague's day.
// Every option already passes the hard rules; the owner picks one.
function SwapSuggestions({ entry, branches, onApplied }: {
  entry: RosterEntry; branches: Branch[]; onApplied: () => Promise<void>;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.swapOptions>> | null>(null);
  const [error, setError] = useState("");
  const [applying, setApplying] = useState<string | null>(null);
  const toast = useToast();
  const shopName = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  const day = (d: string) => `${dayName(d)} ${d.slice(8)}/${d.slice(5, 7)}`;

  const [loadedFor, setLoadedFor] = useState("");
  if (loadedFor !== entry.id) {
    setLoadedFor(entry.id);
    setData(null);
    setError("");
    api.swapOptions(entry.id).then(setData).catch((e) => setError(friendlyError(e)));
  }

  const apply = async (partnerEntryId: string, name: string) => {
    setApplying(partnerEntryId);
    try {
      await api.applyDaySwap(entry.id, partnerEntryId);
      toast("success", `Day swap applied — ${name} covers ${day(entry.date)}`);
      await onApplied();
    } catch (e) {
      toast("error", friendlyError(e));
      api.swapOptions(entry.id).then(setData).catch(() => undefined); // refresh stale list
    } finally { setApplying(null); }
  };

  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2.5">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
        <ArrowLeftRight size={13} /> Suggested day swaps{data ? ` with ${data.leaverName}` : ""}
      </p>
      {error && <p className="text-xs text-red-600">{error}</p>}
      {!data && !error && <p className="text-xs text-slate-500">Finding staff who can swap…</p>}
      {data && data.options.length === 0 && (
        <p className="text-xs text-slate-500">No legal day swap this week — pick a replacement below instead.</p>
      )}
      {data && data.options.length > 0 && (
        <ul className="space-y-1.5">
          {data.options.map((o) => (
            <li key={o.partnerEntryId} className="flex items-center justify-between gap-2 rounded-md border border-emerald-100 bg-white px-2 py-1.5 text-xs">
              <span className="text-slate-700">
                <strong className="text-navy-800">{o.staffName}</strong> works {day(entry.date)};{" "}
                <strong className="text-navy-800">{data.leaverName}</strong> takes {o.staffName}'s {day(o.date)}
                <span className="text-slate-400"> · {shopName(o.shopId)} {hhmm(o.start)}–{hhmm(o.end)}</span>
              </span>
              <Button variant="success" loading={applying === o.partnerEntryId} disabled={applying !== null}
                onClick={() => void apply(o.partnerEntryId, o.staffName)}>
                Swap
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Add shift modal ──────────────────────────────────────────────────────────
function AddEntryModal({ open, onClose, reload, staff, templates, dates, branches, defaultDate, defaultShopId }: {
  open: boolean; onClose: () => void; reload: () => Promise<void>;
  staff: Staff[]; templates: ShiftTemplate[]; dates: string[]; defaultDate: string; defaultShopId?: string;
  branches: Branch[];
}) {
  const [shopId, setShopId] = useState(defaultShopId ?? "");
  const [shiftTemplateId, setShiftTemplateId] = useState(defaultShopId ? (templates.find((t) => t.shopId === defaultShopId)?.id ?? "") : "");
  const [date, setDate] = useState(defaultDate);
  const [staffId, setStaffId] = useState("unassigned");
  const [busy, setBusy] = useState(false);
  const [violations, setViolations] = useState<string[] | null>(null);
  const toast = useToast();

  const submit = async (force?: boolean) => {
    setBusy(true);
    setViolations(null);
    try {
      await api.addEntry({ shiftTemplateId, date, staffId: staffId || "unassigned", force });
      await reload();
      toast("success", "Shift added");
      onClose();
    } catch (err: any) {
      if (err?.details?.violations) setViolations(err.details.violations as string[]);
      else toast("error", friendlyError(err));
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} title="Add shift" onClose={onClose}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Branch">
            <Select value={shopId} onChange={(e) => { setShopId(e.target.value); setShiftTemplateId(""); }}>
              <option value="">Select branch…</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Shift">
            <Select value={shiftTemplateId} onChange={(e) => setShiftTemplateId(e.target.value)} disabled={!shopId}>
              <option value="">{shopId ? "Select shift…" : "Choose a branch first"}</option>
              {templates.filter((t) => t.shopId === shopId).map((t) => (
                <option key={t.id} value={t.id}>{t.name} ({hhmm(t.start)}–{hhmm(t.end)})</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Date">
          <Select value={date} onChange={(e) => setDate(e.target.value)}>
            {dates.map((d, i) => <option key={d} value={d}>{WEEKDAYS[i]} {d}</option>)}
          </Select>
        </Field>
        <Field label="Staff">
          <Select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="unassigned">OPEN — needs replacement</option>
            {staff.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        {violations && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            <p className="mb-1 flex items-center gap-1.5 font-semibold"><AlertTriangle size={13} /> Hard-rule violations</p>
            <ul className="list-inside list-disc">{violations.map((v) => <li key={v}>{v.replaceAll("_", " ").toLowerCase()}</li>)}</ul>
            <Button className="mt-2" variant="danger" onClick={() => submit(true)} loading={busy}>Save anyway (pinned + flagged)</Button>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => submit(false)} loading={busy} disabled={!shiftTemplateId}><Users size={14} /> Add shift</Button>
        </div>
      </div>
    </Modal>
  );
}

// ── Weekly hours monitor (from Yicheng's chat console) ──────────────────────
function HoursMonitor({ entries, staff }: { entries: RosterEntry[]; staff: Staff[] }) {
  const rows = staff
    .map((s) => {
      const mine = entries.filter((e) => e.staffId === s.id);
      const hours = mine.reduce((sum, e) => {
        const breakMin = e.breakStart !== undefined && e.breakEnd !== undefined ? e.breakEnd - e.breakStart : 0;
        return sum + (e.end - e.start - breakMin) / 60;
      }, 0);
      const weekend = mine.filter((e) => [0, 6].includes(new Date(`${e.date}T12:00:00`).getDay())).length;
      return { name: s.name, hours, shifts: mine.length, weekend, max: s.maxHoursPerWeek };
    })
    .sort((a, b) => b.hours - a.hours);
  const maxScale = Math.max(1, ...rows.map((r) => r.max ?? 45));

  return (
    <Card title="Weekly hours monitor (draft week)">
      {rows.length === 0 ? (
        <p className="text-xs text-slate-400">No staff yet.</p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((r) => {
            const over = r.max !== undefined && r.hours > r.max;
            return (
              <div key={r.name} className="flex items-center gap-2 text-xs">
                <span className="w-28 truncate font-medium text-navy-700">{r.name}</span>
                <div className="h-2.5 flex-1 rounded-full bg-slate-100">
                  <div
                    className={`h-2.5 rounded-full ${over ? "bg-red-500" : r.hours / maxScale > 0.8 ? "bg-amber-400" : "bg-emerald-500"}`}
                    style={{ width: `${Math.min(100, (r.hours / maxScale) * 100)}%` }}
                  />
                </div>
                <span className={`w-24 text-right ${over ? "font-semibold text-red-600" : "text-slate-500"}`}>
                  {r.hours.toFixed(1)}h / {r.shifts} shift{r.shifts === 1 ? "" : "s"}
                </span>
                <span className="w-24 text-slate-400">{r.weekend} weekend</span>
                {over && <Badge tone="red">over limit</Badge>}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ── Swap modal (P3) ──────────────────────────────────────────────────────────

// Staff-to-staff swap requests: both staff agreed → owner approves/rejects.
// Approving trades the two shifts on the draft AND the published copy.
function SwapRequestsPanel({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const [swaps, setSwaps] = useState<SwapRequest[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [forceAsk, setForceAsk] = useState<{ swap: SwapRequest; violations: string[] } | null>(null);
  const toast = useToast();
  const load = useCallback(async () => {
    try { setSwaps((await api.ownerSwaps()).swaps); } catch { /* panel is optional */ }
  }, []);
  useEffectOnce(() => { void load(); });

  const decide = async (r: SwapRequest, action: "approve" | "reject", force?: boolean) => {
    setBusyId(r.id);
    try {
      await api.decideSwap(r.id, action, force);
      toast("success", action === "approve" ? `Swap approved: ${r.fromName} ⇄ ${r.toName}` : "Swap rejected — both staff notified");
      setForceAsk(null);
      await load(); await onChanged();
    } catch (err: any) {
      if (err?.details?.violations && !force) setForceAsk({ swap: r, violations: err.details.violations as string[] });
      else toast("error", friendlyError(err));
    } finally { setBusyId(null); }
  };

  const shift = (s: SwapRequest["fromShift"], d: string) => s ? `${dayName(s.date)} ${s.date.slice(5)} ${hhmm(s.start)}–${hhmm(s.end)} · ${s.shopId}` : d;
  const pending = swaps.filter((r) => r.status === "pending_owner");
  const waiting = swaps.filter((r) => r.status === "pending_peer");
  if (pending.length === 0 && waiting.length === 0) return null;

  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-navy-800">
      <p className="mb-1.5 flex items-center gap-1.5 font-semibold"><ArrowLeftRight size={13} /> Shift swap requests from staff</p>
      <div className="space-y-1.5">
        {pending.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-200 bg-white px-2 py-1.5">
            <span>
              <strong>{r.fromName}</strong> ({shift(r.fromShift, r.fromDate)}) ⇄ <strong>{r.toName}</strong> ({shift(r.toShift, r.toDate)})
              {r.note && <span className="ml-1 italic text-slate-400">"{r.note}"</span>}
              <Badge className="ml-1.5" tone="green">both agreed</Badge>
            </span>
            <span className="flex gap-1.5">
              <Button variant="success" loading={busyId === r.id} onClick={() => void decide(r, "approve")}>Approve</Button>
              <Button variant="secondary" disabled={busyId === r.id} onClick={() => void decide(r, "reject")}>Reject</Button>
            </span>
          </div>
        ))}
        {waiting.map((r) => (
          <div key={r.id} className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-slate-500">
            {r.fromName} ({shift(r.fromShift, r.fromDate)}) ⇄ {r.toName} ({shift(r.toShift, r.toDate)}) — waiting for {r.toName} to accept
          </div>
        ))}
      </div>
      <ConfirmDialog open={forceAsk !== null} title="Swap breaks roster rules"
        message={forceAsk ? `Rules broken: ${forceAsk.violations.join(", ")}. Approve anyway? Both shifts will be pinned and flagged.` : ""}
        confirmLabel="Approve anyway" tone="danger" busy={busyId !== null}
        onConfirm={() => { if (forceAsk) void decide(forceAsk.swap, "approve", true); }}
        onCancel={() => setForceAsk(null)} />
    </div>
  );
}
