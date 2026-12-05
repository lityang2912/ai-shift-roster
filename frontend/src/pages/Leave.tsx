// Leave & Replacement management (owner). Off-day requests are ALLOCATED BY
// THE ENGINE (no owner approval gate per V11); replacements require staff
// acceptance; owners may cancel unanswered requests.

import { useCallback, useState } from "react";
import { Ban, CalendarX2, Eye, Paperclip, RefreshCw, RotateCcw, Send, Users, X } from "lucide-react";
import { api, REQUEST_KIND_LABEL, requestKind, type CoverOptions, type LeaveAttachment, type OffDayRequest, type ReplacementRequest, type Staff } from "../api";
import {
  Badge, Button, Card, ConfirmDialog, dayName, EmptyState, ErrorState, Field, Loading,
  hhmm, Modal, Select, useAction, useEffectOnce, useToast,
} from "../ui";

export function LeavePage() {
  const [offdays, setOffdays] = useState<OffDayRequest[]>([]);
  const [replacements, setReplacements] = useState<ReplacementRequest[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [warnings, setWarnings] = useState<{ message: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [allocatingId, setAllocatingId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ReplacementRequest | null>(null);
  const [retargetTarget, setRetargetTarget] = useState<ReplacementRequest | null>(null);
  const [retargetStaffId, setRetargetStaffId] = useState("");
  const [undoTarget, setUndoTarget] = useState<ReplacementRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [proofView, setProofView] = useState<{ url: string; fileName: string; mimeType: string } | null>(null);
  const [proofLoading, setProofLoading] = useState(false);
  const toast = useToast();
  const run = useAction();

  // Fetch a short-lived signed URL, then open the proof inline (image) or in a
  // new tab (PDF). Private: only the owner can mint the URL (server-enforced).
  const viewProof = async (att: LeaveAttachment) => {
    setProofLoading(true);
    try {
      const { url } = await api.attachmentSignedUrl(att.id);
      const abs = url.startsWith("/api") ? url : `/${url}`;
      if (att.mimeType === "application/pdf") {
        window.open(abs, "_blank", "noopener");
      } else {
        setProofView({ url: abs, fileName: att.fileName, mimeType: att.mimeType });
      }
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Could not open the file");
    } finally {
      setProofLoading(false);
    }
  };

  const load = useCallback(async (isRefresh = false) => {
    setError("");
    if (isRefresh) setRefreshing(true);
    try {
      const [od, rep, st] = await Promise.all([api.offdays(), api.replacements(), api.staff()]);
      setOffdays(od.requests);
      setReplacements(rep.requests);
      setStaff(st.staff);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load"); } finally { setLoading(false); setRefreshing(false); }
  }, []);
  useEffectOnce(() => { void load(); });

  const staffName = (id: string) => staff.find((s) => s.id === id)?.name ?? id;

  // fd7aba7: retarget a PENDING replacement to different staff (server re-checks
  // hard rules; force flag pins + flags, matching manual-add override semantics).
  const retarget = async (req: ReplacementRequest, newStaffId: string, force?: boolean) => {
    setBusy(true);
    const ok = await run(async () => {
      await api.retargetReplacement(req.id, newStaffId, force);
      await load();
    }, `Replacement retargeted to ${staffName(newStaffId)}`);
    setBusy(false);
    if (ok) setRetargetTarget(null);
  };

  // fd7aba7: undo an ACCEPTED replacement — covering staff released, slot re-opens.
  const undoAccepted = async (req: ReplacementRequest) => {
    setBusy(true);
    const ok = await run(async () => {
      await api.undoReplacement(req.id);
      await load();
    }, "Replacement undone — slot re-opened, covering staff released");
    setBusy(false);
    if (ok) setUndoTarget(null);
  };

  // Owner approval: the engine re-checks the roster with this request as a hard
  // rule. Nothing is given until the owner presses Approve (or Reject).
  const allocate = async (req: OffDayRequest) => {
    setAllocatingId(req.id);
    const ok = await run(async () => {
      const r = await api.allocateOffday(req.id);
      const w = await api.draft();
      setWarnings(w.warnings.filter((x) => x.code === "SHORT_STAFFED" || x.code === "COVERAGE_BELOW_MIN"));
      const label = REQUEST_KIND_LABEL[requestKind(req)];
      if (r.allocated) toast("success", `${label} on ${req.date} approved`);
      else toast("info", `Could not approve ${req.date} without leaving a shift short. Alternative: ${r.request.alternativeDate ?? "none"}`);
    });
    setAllocatingId(null);
    if (ok) await load();
  };

  // Approve + pick cover in ONE step: load the staff member's shift(s) that day
  // with ranked suggestions; the owner picks a staff member or covers himself.
  const [approveTarget, setApproveTarget] = useState<{ req: OffDayRequest; options: CoverOptions } | null>(null);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [approveError, setApproveError] = useState("");
  const openApprove = async (req: OffDayRequest) => {
    setAllocatingId(req.id);
    try {
      const options = await api.coverOptions(req.id);
      if (!options.keepsRoster || options.slots.length === 0) {
        // Nothing to cover (no shift that day, or the engine re-plans the week).
        setAllocatingId(null);
        await allocate(req);
        return;
      }
      setPicks(Object.fromEntries(options.slots.map((s) => [s.entryId, s.candidates[0]?.staffId ?? "owner"])));
      setApproveError("");
      setApproveTarget({ req, options });
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Could not load cover suggestions");
    } finally { setAllocatingId(null); }
  };
  const confirmApprove = async () => {
    if (!approveTarget) return;
    setBusy(true);
    setApproveError("");
    try {
      await api.allocateOffday(approveTarget.req.id, picks);
      const names = approveTarget.options.slots.map((s) => picks[s.entryId] === "owner" ? "you" : s.candidates.find((c) => c.staffId === picks[s.entryId])?.name ?? staffName(picks[s.entryId]!));
      toast("success", `${REQUEST_KIND_LABEL[requestKind(approveTarget.req)]} on ${approveTarget.req.date} approved — ${[...new Set(names)].join(", ")} cover${names.length === 1 && names[0] !== "you" ? "s" : ""} the shift`);
      setApproveTarget(null);
      await load();
    } catch (e) {
      setApproveError(e instanceof Error ? e.message : "Approval failed");
    } finally { setBusy(false); }
  };

  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const reject = async (req: OffDayRequest) => {
    setRejectingId(req.id);
    const ok = await run(async () => {
      await api.patchOffday(req.id, { status: "not_given" });
    }, `${REQUEST_KIND_LABEL[requestKind(req)]} on ${req.date} rejected — ${staffName(req.staffId)} is notified`);
    setRejectingId(null);
    if (ok) await load();
  };

  const [allocAllOpen, setAllocAllOpen] = useState(false);

  const allocateAll = async () => {
    setBusy(true);
    const pending = offdays.filter((r) => r.status === "requested");
    let given = 0, refused = 0, needCover = 0;
    for (const r of pending) {
      // Requests that open a shift need the owner to pick the cover: skip them here.
      const opts = await api.coverOptions(r.id).catch(() => null);
      if (opts && opts.keepsRoster && opts.slots.length > 0) { needCover++; continue; }
      const res = await api.allocateOffday(r.id).catch(() => null);
      if (res?.allocated) given++; else refused++;
    }
    await load();
    setBusy(false);
    setAllocAllOpen(false);
    const parts = [`Approved ${given}`];
    if (refused) parts.push(`${refused} could not be approved (alternatives suggested)`);
    if (needCover) parts.push(`${needCover} need you to pick a cover — use Approve on each`);
    toast("success", parts.join("; "));
  };

  const cancel = async () => {
    if (!cancelTarget) return;
    setBusy(true);
    const ok = await run(async () => { await api.cancelReplacement(cancelTarget.id); await load(); }, "Replacement request cancelled");
    setBusy(false);
    if (ok) setCancelTarget(null);
  };

  if (loading) return <Loading />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  const requested = offdays.filter((r) => r.status === "requested");
  const decided = offdays.filter((r) => r.status !== "requested" && r.status !== "cancelled");
  const pendingReps = replacements.filter((r) => r.status === "pending");
  const answeredReps = replacements.filter((r) => r.status !== "pending");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Leave & Replacement</h1>
          <p className="text-xs text-slate-500">{requested.length} pending off-day request(s) · {pendingReps.length} awaiting staff response</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { void load(true); }} disabled={refreshing} aria-label="Refresh leave data"><RefreshCw size={14} className={refreshing ? "animate-spin" : ""} /></Button>
          <Button onClick={() => setAllocAllOpen(true)} loading={busy} disabled={requested.length === 0}>
            <CalendarX2 size={14} /> Approve all pending
          </Button>
        </div>
      </div>

      {warnings.length > 0 && (
        <Card title="Manpower shortages in current draft">
          <ul className="space-y-1 text-xs text-red-700">{warnings.slice(0, 6).map((w, i) => <li key={i}>• {w.message}</li>)}</ul>
        </Card>
      )}

      {/* Off-day + leave requests — nothing changes until the owner approves */}
      <Card title="Off-day & leave requests (need your approval)">
        {offdays.length === 0 ? (
          <EmptyState title="No requests" hint="Staff request off days or apply for leave from their portal. Nothing changes on the roster until you approve." />
        ) : (
          <div className="space-y-2">
            {[...requested, ...decided].map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "requested" ? "border-amber-200 bg-amber-50" : r.status === "given" ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-white"}`}>
                <div>
                  <Badge className="mr-2" tone={requestKind(r) === "leave" ? "red" : "navy"}>{REQUEST_KIND_LABEL[requestKind(r)]}</Badge>
                  <span className="font-medium text-navy-700">{staffName(r.staffId)}</span>
                  <span className="ml-2 text-slate-500">{dayName(r.date)} {r.date}</span>
                  {r.reason && <Badge className="ml-2" tone="grey">{r.reason}</Badge>}
                  {r.note && <span className="ml-2 text-xs italic text-slate-400">"{r.note}"</span>}
                </div>
                <div className="flex items-center gap-2">
                  {(r.attachments?.length ?? 0) > 0 && (
                    <Button variant="ghost" onClick={() => viewProof(r.attachments![0]!)} disabled={proofLoading}>
                      <Eye size={12} /> View MC / Proof{r.attachments!.length > 1 ? ` (${r.attachments!.length})` : ""}
                    </Button>
                  )}
                  {r.status === "requested" && <Badge tone="amber">waiting for approval</Badge>}
                  {r.status === "given" && <Badge tone="green">approved</Badge>}
                  {r.status === "not_given" && <Badge tone="red">rejected</Badge>}
                  {r.status === "cancelled" && <Badge tone="grey">cancelled</Badge>}
                  {r.status === "not_given" && (
                    <span className="text-xs text-slate-500">
                      {r.notGivenReason ?? "Rejected by admin"}{r.alternativeDate ? <> · alternative: <strong>{r.alternativeDate}</strong></> : null}
                    </span>
                  )}
                  {r.status === "requested" && (
                    <>
                      <Button onClick={() => void openApprove(r)} loading={allocatingId === r.id} variant="success">
                        <Send size={12} /> Approve
                      </Button>
                      <Button onClick={() => reject(r)} loading={rejectingId === r.id} variant="danger">
                        Reject
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Replacement requests */}
      <Card title={<span className="flex items-center gap-2"><Users size={14} /> Replacement requests</span>}>
        {replacements.length === 0 ? (
          <EmptyState title="No replacement requests" hint="When a slot is open (e.g. after leave is allocated), open it on the Shift Roster page, pick a ranked suggestion, and the request will appear here for the chosen staff member to accept or decline." />
        ) : (
          <div className="space-y-2">
            {[...pendingReps, ...answeredReps].map((r) => (
              <div key={r.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${r.status === "pending" ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white"}`}>
                <div>
                  <span className="font-medium text-navy-700">{staffName(r.staffId)}</span>
                  <span className="ml-2 text-slate-500">{dayName(r.date)} {r.date}</span>
                  <Badge className="ml-2" tone={r.status === "pending" ? "amber" : r.status === "accepted" ? "green" : r.status === "declined" ? "red" : r.status === "undone" ? "amber" : "grey"}>{r.status}</Badge>
                </div>
                <div className="flex items-center gap-1.5">
                  {r.status === "pending" && (
                    <>
                      <Button variant="secondary" onClick={() => setRetargetTarget(r)}><RefreshCw size={12} /> Retarget</Button>
                      <Button variant="ghost" onClick={() => setCancelTarget(r)}><Ban size={12} /> Cancel</Button>
                    </>
                  )}
                  {r.status === "accepted" && (
                    <Button variant="ghost" onClick={() => setUndoTarget(r)}><RotateCcw size={12} /> Undo</Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="mt-2 text-[11px] text-slate-400">
          Workflow: admin selects replacement → request sent → staff accepts/declines → constraints revalidated → assignment confirmed. No automatic timeouts.
        </p>
      </Card>

      {/* MC/proof image preview modal */}
      {proofView && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setProofView(null)}>
          <div className="max-h-[85vh] w-full max-w-2xl overflow-auto rounded-xl bg-white p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-navy-700"><Paperclip size={14} /> {proofView.fileName}</span>
              <button onClick={() => setProofView(null)} aria-label="Close proof viewer" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><X size={16} /></button>
            </div>
            <img src={proofView.url} alt={proofView.fileName} className="max-h-[70vh] w-full rounded-lg object-contain" />
            <p className="mt-2 text-[11px] text-slate-400">Private attachment — signed link expires in 60 s; never shown to other staff or sent to the AI.</p>
          </div>
        </div>
      )}

      <ConfirmDialog open={cancelTarget !== null} busy={busy} title="Cancel replacement request?"
        message={cancelTarget ? `The request to ${staffName(cancelTarget.staffId)} for ${cancelTarget.date} will be cancelled. The slot stays open.` : ""}
        confirmLabel="Cancel request" tone="danger" onConfirm={cancel} onCancel={() => setCancelTarget(null)} />

      {/* Approve All confirm — the engine re-runs the whole week, so unlocked shifts may move */}
      {/* Approve + choose cover in one step */}
      <Modal open={approveTarget !== null} onClose={() => setApproveTarget(null)}
        title={approveTarget ? `Approve ${REQUEST_KIND_LABEL[requestKind(approveTarget.req)].toLowerCase()} — ${staffName(approveTarget.req.staffId)}, ${dayName(approveTarget.req.date)} ${approveTarget.req.date}` : ""}>
        {approveTarget && (
          <div className="space-y-3 text-sm">
            <p className="text-xs text-slate-500">
              Choose who covers {approveTarget.options.slots.length > 1 ? "each shift" : "the shift"}. Suggestions are ranked by fairness and pass the roster rules.
              Approving and assigning happen together, and the roster updates straight away.
            </p>
            {approveTarget.options.slots.map((slot) => {
              const choices = [
                ...slot.candidates.map((c, i) => ({ id: c.staffId, label: c.name, hint: i === 0 ? "best fit" : "" })),
                { id: "owner", label: "I'll cover it myself", hint: "admin" },
              ];
              return (
                <div key={slot.entryId} className="rounded-lg border border-slate-200 p-2.5">
                  <p className="mb-1.5 text-xs font-semibold text-navy-700">
                    {slot.shopName} · {slot.templateName} · {hhmm(slot.start)}–{hhmm(slot.end)}
                  </p>
                  {slot.candidates.length === 0 && <p className="mb-1 text-xs text-amber-700">No staff can take this shift without breaking a rule.</p>}
                  <div className="space-y-1">
                    {choices.map((o) => (
                      <label key={o.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-xs ${picks[slot.entryId] === o.id ? "border-navy-400 bg-navy-50" : "border-slate-200 hover:bg-slate-50"}`}>
                        <input type="radio" name={`cover-${slot.entryId}`} checked={picks[slot.entryId] === o.id}
                          onChange={() => setPicks((p) => ({ ...p, [slot.entryId]: o.id }))} />
                        <span className="font-medium text-navy-800">{o.label}</span>
                        {o.hint && <Badge tone={o.id === "owner" ? "navy" : "green"}>{o.hint}</Badge>}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {approveError && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{approveError}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setApproveTarget(null)} disabled={busy}>Cancel</Button>
              <Button variant="success" loading={busy} onClick={() => void confirmApprove()}><Send size={12} /> Approve &amp; assign cover</Button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog open={allocAllOpen} busy={busy} title="Approve all pending requests?"
        message={
          <div className="space-y-1.5">
            <p>Approve <strong>{requested.length}</strong> pending off-day/leave request(s).</p>
            <p className="text-xs">Requests that open a shift (leave, or anything in a <strong>published</strong> week) are skipped here: approve those one by one so you can pick who covers.</p>
            <p className="text-xs">⚠️ Off days in a week that is <strong>not yet published</strong> re-run the scheduling engine: unpinned shifts may be rearranged; pinned shifts are kept. Shortfalls are reported with alternative dates.</p>
          </div>
        }
        confirmLabel="Approve all" tone="danger" onConfirm={allocateAll} onCancel={() => setAllocAllOpen(false)} />

      {/* fd7aba7: retarget a pending replacement to a different staff member */}
      <Modal open={retargetTarget !== null} title="Retarget replacement" onClose={() => setRetargetTarget(null)}>
        {retargetTarget && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              {dayName(retargetTarget.date)} {retargetTarget.date} — currently assigned to{" "}
              <strong>{staffName(retargetTarget.staffId)}</strong> (still pending their response). Pick a different staff member;
              hard rules are re-checked by the server.
            </p>
            <Field label="New replacement staff">
              <Select value={retargetStaffId} onChange={(e) => setRetargetStaffId(e.target.value)}>
                <option value="">Select…</option>
                {staff.filter((s) => s.active && s.id !== retargetTarget.staffId).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </Select>
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRetargetTarget(null)}>Cancel</Button>
              <Button onClick={() => retarget(retargetTarget, retargetStaffId)} loading={busy} disabled={!retargetStaffId}>
                Retarget
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* fd7aba7: undo an accepted replacement (release covering staff, re-open slot) */}
      <ConfirmDialog open={undoTarget !== null} busy={busy} title="Undo accepted replacement?"
        message={undoTarget ? `${staffName(undoTarget.staffId)} will be released from covering ${dayName(undoTarget.date)} ${undoTarget.date}; the slot re-opens (still marked with the leave holder) so you can arrange other cover. Only possible while the roster hasn't been republished.` : ""}
        confirmLabel="Yes, undo" tone="danger" onConfirm={() => undoAccepted(undoTarget!)} onCancel={() => setUndoTarget(null)} />
    </div>
  );
}
