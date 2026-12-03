// Schedule History — read-only published roster archive with per-branch PNG
// export and WhatsApp copy/share. Only officially published rosters appear.

import { useCallback, useRef, useState } from "react";
import { Copy, Download, History, Share2 } from "lucide-react";
import { api, type Branch, type RosterEntry, type ShiftTemplate, type Staff, type Warning } from "../api";
import { useAuth } from "../auth";
import { exportNodeToPng, whatsappShareUrl } from "../export";
import {
  Badge, Button, Card, dayName, EmptyState, ErrorState, hhmm, Loading, Modal, Select,
  useAction, useEffectOnce, useToast,
} from "../ui";

export function HistoryPage() {
  const { business } = useAuth();
  const [weeks, setWeeks] = useState<{ weekStart: string; publishedAt: string; publishedBy: string; entryCount: number }[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [detail, setDetail] = useState<{ weekStart: string; entries: RosterEntry[]; warnings: Warning[]; publishedAt: string; publishedBy: string } | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [branchFilter, setBranchFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [whatsapp, setWhatsapp] = useState<string | null>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const [h, s, b, t] = await Promise.all([api.published(), api.staff(), api.branches(), api.templates()]);
      setWeeks(h.published);
      setStaff(s.staff);
      setBranches(b.branches);
      setTemplates(t.templates);
      if (h.published.length > 0 && !selected) setSelected(h.published[h.published.length - 1]!.weekStart);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load history"); } finally { setLoading(false); }
  }, [selected]);
  useEffectOnce(() => { void load(); });

  const openWeek = useCallback(async (weekStart: string) => {
    try {
      const r = await api.publishedWeek(weekStart);
      setDetail({ weekStart: r.published.weekStart, entries: r.published.entries, warnings: r.published.warnings, publishedAt: r.published.publishedAt, publishedBy: r.published.publishedBy });
    } catch (e) { toast("error", e instanceof Error ? e.message : "Load failed"); }
  }, [toast]);

  // load the selected week on change
  const [lastOpened, setLastOpened] = useState("");
  if (selected && selected !== lastOpened) {
    setLastOpened(selected);
    void openWeek(selected);
  }

  const staffName = (id: string) => (id === "unassigned" ? "OPEN" : staff.find((s) => s.id === id)?.name ?? id);
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? id;

  const exportPng = () => run(async () => {
    if (!exportRef.current) return;
    await exportNodeToPng(exportRef.current, `shiftcover-${detail!.weekStart}${branchFilter !== "all" ? `-${branchName(branchFilter).replace(/\s+/g, "").toLowerCase()}` : ""}.png`);
    toast("success", "PNG downloaded");
  });

  const copyWhatsapp = () => run(async () => {
    const r = await api.whatsappDraft(); // same formatter; published snapshot copied server-side
    await navigator.clipboard.writeText(r.text);
    setWhatsapp(r.text);
    toast("info", "Roster text copied");
  });

  if (loading) return <Loading />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  if (weeks.length === 0) {
    return (
      <div className="space-y-4">
        <h1 className="text-lg font-bold text-navy-800">Schedule History</h1>
        <EmptyState title="No published rosters yet" hint="Publish a roster from the Shift Roster page; every publish is archived here (drafts are never archived)." />
      </div>
    );
  }

  const entries = (detail?.entries ?? []).filter((e) => branchFilter === "all" || e.shopId === branchFilter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-navy-800"><History size={17} /> Schedule History</h1>
          <p className="text-xs text-slate-500">{weeks.length} published week(s) · read-only archive</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={selected} onChange={(e) => { setSelected(e.target.value); void openWeek(e.target.value); }} className="w-44">
            {weeks.map((w) => <option key={w.weekStart} value={w.weekStart}>Week {w.weekStart}</option>)}
          </Select>
          <Select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} className="w-40">
            <option value="all">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
          <Button variant="secondary" onClick={exportPng}><Download size={13} /> Export PNG</Button>
          <Button variant="secondary" onClick={copyWhatsapp}><Copy size={13} /> Copy text</Button>
          {whatsapp && (
            <a href={whatsappShareUrl(whatsapp)} target="_blank" rel="noreferrer">
              <Button variant="success"><Share2 size={13} /> WhatsApp</Button>
            </a>
          )}
        </div>
      </div>

      {detail && (
        <div ref={exportRef} className="rounded-xl2 border border-slate-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-navy-800">{business?.name ?? "ShiftCover"}</h2>
              <p className="text-xs text-slate-500">
                Published roster · Week {detail.weekStart} (Mon–Sun){branchFilter !== "all" ? ` · ${branchName(branchFilter)}` : " · all branches"}
              </p>
            </div>
            <div className="text-right text-[11px] text-slate-400">
              <p>Published {new Date(detail.publishedAt).toLocaleString()} by {detail.publishedBy}</p>
              <p>shiftcover.app</p>
            </div>
          </div>
          <table aria-label="Published roster assignments" className="w-full text-xs">
            <thead>
              <tr className="text-left uppercase text-slate-400">
                <th className="pb-1">Branch</th><th>Day</th><th>Staff</th><th>Shift</th><th>Time</th><th>Break</th><th>Hours</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 && <tr><td colSpan={7} className="py-3 text-center text-slate-400">No shifts for this filter</td></tr>}
              {entries.map((e) => {
                const t = templates.find((x) => x.id === e.shiftTemplateId);
                const hours = ((e.end - e.start) - (e.breakStart !== undefined && e.breakEnd !== undefined ? e.breakEnd - e.breakStart : 0)) / 60;
                return (
                  <tr key={e.id} className="border-t border-slate-100">
                    <td className="py-1">{branchName(e.shopId)}</td>
                    <td>{dayName(e.date)} {e.date.slice(5)}</td>
                    <td className="font-medium text-navy-700">{staffName(e.staffId)}</td>
                    <td>{t?.name ?? e.shiftTemplateId}</td>
                    <td>{hhmm(e.start)}–{hhmm(e.end)}</td>
                    <td>{e.breakStart !== undefined && e.breakEnd !== undefined ? `${hhmm(e.breakStart)}–${hhmm(e.breakEnd)}` : "—"}</td>
                    <td>{hours.toFixed(1)}h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-[10px] text-slate-400">Official published record — excludes private leave reasons and owner-only diagnostics.</p>
        </div>
      )}

      <Card title="Published versions">
        <table aria-label="Published versions" className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase text-slate-400"><th className="pb-1">Week</th><th>Published at</th><th>By</th><th>Shifts</th><th></th></tr></thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.weekStart} className="border-t border-slate-100">
                <td className="py-1.5 font-medium text-navy-700">{w.weekStart}</td>
                <td className="text-slate-500">{new Date(w.publishedAt).toLocaleString()}</td>
                <td>{w.publishedBy}</td>
                <td>{w.entryCount}</td>
                <td className="text-right">
                  {w.weekStart === selected ? <Badge tone="navy">viewing</Badge> : <Button variant="ghost" onClick={() => { setSelected(w.weekStart); void openWeek(w.weekStart); }}>View</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal open={whatsapp !== null} title="Roster text" onClose={() => setWhatsapp(null)}>
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs">{whatsapp}</pre>
      </Modal>
    </div>
  );
}

