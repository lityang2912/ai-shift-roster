// Owner dashboard — live aggregates from GET /api/dashboard. No fabricated data.

import { Link } from "react-router-dom";
import { useCallback, useState } from "react";
import {
  AlertTriangle, Building2, CalendarPlus, ClipboardList, RefreshCw, Upload, Users,
} from "lucide-react";
import { api, type DashboardData } from "../api";
import { Badge, Button, Card, dayName, EmptyState, ErrorState, hhmm, Loading, useAction, useEffectOnce } from "../ui";

export function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try { setData(await api.dashboard()); } catch (e) { setError(e instanceof Error ? e.message : "Failed to load dashboard"); }
  }, []);
  useEffectOnce(() => { void load(); });

  const generate = () => run(async () => {
    setBusy(true);
    await api.generate();
    await load();
  }, "Roster generated").finally(() => setBusy(false));

  const [publishing, setPublishing] = useState(false);
  const publishDraft = () => run(async () => {
    setPublishing(true);
    await api.publish();
    await load();
  }, "Draft roster published — staff portal updated").finally(() => setPublishing(false));

  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Loading />;

  const t = data.totals;
  const stats = [
    { label: "Total staff", value: t.staff, icon: Users, to: "/staff", tone: "navy" as const },
    { label: "Active branches", value: t.branches, icon: Building2, to: "/branches", tone: "navy" as const },
    { label: "Scheduled today", value: t.scheduledToday, icon: CalendarPlus, to: "/roster", tone: "green" as const },
    { label: "Open slots", value: t.openSlots, icon: AlertTriangle, to: "/roster", tone: t.openSlots > 0 ? ("amber" as const) : ("grey" as const) },
    { label: "Shortages", value: t.shortages, icon: AlertTriangle, to: "/roster", tone: t.shortages > 0 ? ("red" as const) : ("green" as const) },
    { label: "Pending leave", value: t.pendingLeave, icon: ClipboardList, to: "/roster", tone: t.pendingLeave > 0 ? ("amber" as const) : ("grey" as const) },
    { label: "Pending replacements", value: t.pendingReplacements, icon: ClipboardList, to: "/roster", tone: t.pendingReplacements > 0 ? ("amber" as const) : ("grey" as const) },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Dashboard</h1>
          <p className="text-xs text-slate-500">
            {data.business.name} · Week {data.business.weekStart} ·{" "}
            <Badge tone={data.rosterStatus === "published" ? "green" : "amber"}>{data.rosterStatus}</Badge>
          </p>
        </div>
        <div className="flex gap-2">
          <Button onClick={generate} loading={busy}><RefreshCw size={14} /> {data.hasDraft ? "Regenerate roster" : "Generate roster"}</Button>
          {data.rosterStatus !== "published" && (
            <Button variant="secondary" onClick={() => publishDraft()} loading={publishing}>
              <Upload size={14} /> Publish draft
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        {stats.map(({ label, value, icon: Icon, to, tone }) => (
          <Link key={label} to={to} className="rounded-xl2 border border-slate-200 bg-white p-3 shadow-sm transition-colors hover:border-navy-300">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-500">{label}</span>
              <Icon size={14} className="text-slate-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-navy-800">{value}</span>
              {tone !== "grey" && value > 0 && (
                <Badge tone={tone}>{tone === "red" ? "action" : tone === "amber" ? "review" : ""}</Badge>
              )}
            </div>
          </Link>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Manpower shortages (current draft)">
          {data.shortages.length === 0 ? (
            <EmptyState title="No shortages" hint="Every shift in the draft week meets its required manpower." />
          ) : (
            <ul className="space-y-1.5 text-sm">
              {data.shortages.map((w, i) => (
                <li key={i} className="flex items-start gap-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-red-700">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {w.message}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Shifts the owner has to work: open slots nobody covers, or leave the owner took on. */}
        <Card title="Shifts you need to cover" actions={<Link to="/roster" className="text-xs font-medium text-navy-600 hover:underline">View roster</Link>}>
          {(data.ownerCover ?? []).length === 0 ? (
            <EmptyState title="Nothing to cover 🎉" hint="Every upcoming shift has staff assigned. Open slots (e.g. leave with no replacement) will show here." />
          ) : (
            <table aria-label="Shifts you need to cover" className="w-full text-sm">
              <thead><tr className="text-left text-[11px] uppercase text-slate-400"><th className="pb-1">Date</th><th>Branch</th><th>Shift</th><th>Time</th><th>Why</th></tr></thead>
              <tbody>
                {data.ownerCover!.map((s) => (
                  <tr key={s.entryId} className="border-t border-slate-100">
                    <td className="py-1.5 font-medium text-navy-700">{dayName(s.date)} {s.date.slice(5)}</td>
                    <td>{s.branchName}</td>
                    <td>{s.templateName}</td>
                    <td className="text-slate-500">{hhmm(s.start)}–{hhmm(s.end)}</td>
                    <td className="text-xs">
                      {s.reason}
                      {s.ownerChosen
                        ? <span className="ml-1.5 rounded bg-navy-50 px-1 text-[10px] font-semibold text-navy-700">you chose to cover</span>
                        : <span className="ml-1.5 rounded bg-red-50 px-1 text-[10px] font-semibold text-red-600">no cover yet</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
