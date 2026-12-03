// AI Assistant — chat interface over Yicheng's AI module (owner-only).
// Workflow: owner instruction → AI interpretation → backend validation →
// proposal preview (+ fairness-ranked replacement picker) → owner confirmation
// → apply. Undo reverts the last AI-applied proposal via the audit trail.

import { useRef, useState } from "react";
import {
  Check, CircleHelp, RotateCcw, Send, Sparkles, X,
} from "lucide-react";
import { api, type ChatAction, type ChatProposal } from "../api";
import { useAuth } from "../auth";
import {
  Badge, Button, Card, dayName, EmptyState, ErrorState, hhmm,
  useAction, useEffectOnce, Input,
} from "../ui";

interface Turn {
  role: "user" | "assistant";
  content: string;
  proposal?: ChatProposal;
  suggestions?: { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[];
  whatsappText?: string;
}

const EXAMPLES = [
  "Who has the highest working hours this week?",
  "Nurul cannot work on Friday, find a replacement",
  "Swap Siti's Saturday shift with Mei's Sunday shift",
  "Ali is on sick leave tomorrow, find a replacement",
  "Beri Siti cuti pada Jumaat",
  "把Ali的早班换成晚班",
];

export function AiAssistantPage() {
  const { user } = useAuth();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [chatHealth, setChatHealth] = useState<{ ilmu: { configured: boolean; model: string } } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const run = useAction();

  useEffectOnce(() => {
    api.chatHealth?.().then(setChatHealth).catch(() => {});
  });

  const scrollDown = () => setTimeout(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }), 50);

  const send = async (text?: string) => {
    const message = (text ?? input).trim();
    if (!message || sending) return;
    // Never send a template with unfilled placeholders.
    if (/\[(Staff Name|Staff A|Staff B|Day|12:30-13:00)\]/i.test(message)) return;
    setInput("");
    setSending(true);
    setError("");
    const history = turns.slice(-10).map((t) => ({ role: t.role, content: t.content }));
    setTurns((prev) => [...prev, { role: "user", content: message }]);
    scrollDown();
    try {
      const res = await api.chat(message, history);
      setTurns((prev) => [...prev, { role: "assistant", content: res.reply, proposal: res.proposal, suggestions: res.suggestions, whatsappText: res.whatsappText }]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "AI request failed";
      setError(msg);
      setTurns((prev) => [...prev, { role: "assistant", content: `⚠️ ${msg}` }]);
    } finally {
      setSending(false);
      scrollDown();
    }
  };

  const apply = async (p: ChatProposal, selectedStaffId?: string) => {
    setApplyingId(p.id);
    const ok = await run(async () => {
      await api.applyProposal(p.id, selectedStaffId);
    }, "Proposal applied — draft roster updated");
    setApplyingId(null);
    if (ok) setTurns((prev) => prev.map((t) => (t.proposal?.id === p.id ? { ...t, proposal: { ...t.proposal!, status: "applied" } } : t)));
  };

  const reject = async (p: ChatProposal) => run(async () => {
    await api.rejectProposal(p.id);
  }, "Proposal rejected").then((ok) => {
    if (ok) setTurns((prev) => prev.map((t) => (t.proposal?.id === p.id ? { ...t, proposal: { ...t.proposal!, status: "rejected" } } : t)));
  });

  const undo = async () => {
    const ok = await run(async () => {
      await api.undoLastProposal();
    }, "Last AI change undone");
    if (ok) setTurns((prev) => [...prev, { role: "assistant", content: "↩️ Last AI-applied proposal was undone. The draft roster has been restored." }]);
  };

  if (user?.role !== "owner") return <ErrorState message="AI Assistant is owner-only." />;

  return (
    <div className="flex h-[calc(100vh-2rem)] min-h-0 flex-col gap-3 overflow-hidden lg:h-[calc(100vh-5rem)] lg:flex-row">
      {/* Chat column */}
      <Card className="min-h-0 w-full flex-1 lg:max-w-[75%]" bodyClassName="flex min-h-0 flex-1 flex-col !p-0" title={<span className="flex items-center gap-2"><Sparkles size={14} className="text-navy-500" /> AI Assistant</span>}
        actions={chatHealth && <Badge tone={chatHealth.ilmu.configured ? "green" : "amber"}>{chatHealth.ilmu.configured ? `ILMU: ${chatHealth.ilmu.model}` : "ILMU key not set"}</Badge>}>
          <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {turns.length === 0 && (
              <div className="space-y-3">
                <EmptyState title="Ask your scheduling assistant" hint="It proposes changes; you review and apply them. Nothing changes without your confirmation." />
                {/* How it works — inline with the empty state so new users see the flow before chatting */}
                <details className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
                  <summary className="cursor-pointer text-xs font-semibold text-slate-500">ℹ️ How it works</summary>
                  <ol className="mt-2 space-y-1">
                    {["Instruction (EN / BM / 中文) → AI proposes → hard rules validated → you Apply"].map((t) => <li key={t}>{t}</li>)}
                  </ol>
                  <ul className="mt-2 space-y-1">
                    <li className="flex gap-1.5"><Check size={12} className="mt-0.5 text-emerald-600" /> Nothing applies without your confirmation</li>
                    <li className="flex gap-1.5"><Check size={12} className="mt-0.5 text-emerald-600" /> Blocked proposals cannot be applied</li>
                    <li className="flex gap-1.5"><RotateCcw size={12} className="mt-0.5 text-navy-500" /> Applied by mistake? Use "Undo last AI change" in the side panel</li>
                  </ul>
                </details>
                <div className="space-y-1.5">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500"><CircleHelp size={12} /> Try an example</p>
                  {EXAMPLES.map((ex) => (
                    <button key={ex} onClick={() => send(ex)} className="block w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-left text-xs text-navy-700 hover:border-navy-300">
                      {ex}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {turns.map((t, i) => (
              <div key={i} className={t.role === "user" ? "flex justify-end" : "flex justify-start"}>
                <div className={`max-w-[85%] rounded-xl2 px-3 py-2 text-sm whitespace-pre-wrap ${t.role === "user" ? "bg-navy-600 text-white" : "border border-slate-200 bg-white text-navy-800"}`}>
                  {t.content}
                  {t.proposal && <ProposalCard proposal={t.proposal} suggestions={t.suggestions} onApply={apply} onReject={reject} applying={applyingId === t.proposal.id} />}
                  {t.whatsappText && (
                    <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-xs">{t.whatsappText}</pre>
                  )}
                </div>
              </div>
            ))}
            {sending && (
              <div className="flex items-center gap-2 text-sm text-slate-500"><span className="h-2 w-2 animate-bounce rounded-full bg-navy-400" /><span className="h-2 w-2 animate-bounce rounded-full bg-navy-400 [animation-delay:120ms]" /><span className="h-2 w-2 animate-bounce rounded-full bg-navy-400 [animation-delay:240ms]" /> Thinking…</div>
            )}
          </div>
          {error && <div className="border-t border-red-100 bg-red-50 px-4 py-2 text-xs text-red-700">{error}</div>}
          <form className="flex shrink-0 gap-2 border-t border-slate-100 p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="e.g. Remove Ali's Monday shift / 把Ali的早班换成晚班" />
            <Button type="submit" loading={sending} disabled={!input.trim()}><Send size={14} /> Send</Button>
          </form>
      </Card>

      {/* Side rail (slim, collapsible — chat is the core workspace) */}
      <div className="w-full space-y-3 lg:w-60 xl:w-64">
        <details className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
          <summary className="cursor-pointer text-xs font-semibold text-slate-500">ℹ️ How it works</summary>
          <ol className="mt-2 space-y-1">
            {["Instruction (EN / BM / 中文) → AI proposes → hard rules validated → you Apply"].map((t) => <li key={t}>{t}</li>)}
          </ol>
          <ul className="mt-2 space-y-1">
            <li className="flex gap-1.5"><Check size={12} className="mt-0.5 text-emerald-600" /> Nothing applies without your confirmation</li>
            <li className="flex gap-1.5"><Check size={12} className="mt-0.5 text-emerald-600" /> Blocked proposals cannot be applied</li>
          </ul>
        </details>
        <Button variant="secondary" className="w-full" onClick={() => void undo()}>
          <RotateCcw size={12} /> Undo last AI change
        </Button>
      </div>
    </div>
  );
}

// ── Proposal preview card ────────────────────────────────────────────────────
function ProposalCard({ proposal, suggestions, onApply, onReject, applying }: {
  proposal: ChatProposal;
  suggestions?: { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[];
  onApply: (p: ChatProposal, selectedStaffId?: string) => void; onReject: (p: ChatProposal) => void; applying: boolean;
}) {
  const v = proposal.validation;
  const tone = v.status === "blocked" ? "red" : v.status === "warning" ? "amber" : "green";
  const preview = proposal.preview;

  // show the would-be roster entries touched by the actions
  const touchedIds = new Set(proposal.actions.flatMap((a) => ("entryId" in a ? [a.entryId] : "entryIdA" in a ? [a.entryIdA, a.entryIdB] : [])));

  // Fairness-ranked candidates for an open "add" slot — sent as selectedStaffId on Apply.
  const sug = suggestions?.[0];
  const openAdd = proposal.actions.find((a) => a.type === "add" && !a.staffId) as
    | { type: "add"; shopId: string; shiftTemplateId: string; date: string; staffId?: string }
    | undefined;
  const showPicker = proposal.status === "pending" && v.status !== "blocked" && openAdd && sug?.rankedStaffIds?.length;

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-semibold text-navy-700">Proposal</span>
        <Badge tone={tone}>{v.status === "ok" ? "valid" : v.status}</Badge>
      </div>
      <p className="mb-2 text-slate-700">{proposal.summary}</p>

      {/* Affected actions — one human-readable line each */}
      <div className="mb-2 space-y-1">
        {proposal.actions.map((a, i) => (
          <div key={i} className="rounded bg-white px-2 py-1 text-slate-600">
            <ActionLine action={a} />
          </div>
        ))}
      </div>

      {/* Validation issues */}
      {v.issues.length > 0 && (
        <div className="mb-2 space-y-1">
          {v.issues.map((iss, i) => (
            <p key={i} className={`rounded px-2 py-1 ${iss.violations.length > 0 ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>
              {iss.violations.length > 0 ? "⛔ " : "⚠️ "}{iss.message}
            </p>
          ))}
        </div>
      )}

      {/* Before/after preview */}
      {preview && (
        <details className="mb-2">
          <summary className="cursor-pointer text-navy-600">Preview roster after applying ({preview.entries.length} entries)</summary>
          <div className="mt-1 max-h-40 overflow-y-auto rounded bg-white p-2">
            <table aria-label="Proposed roster preview" className="w-full text-[11px]">
              <tbody>
                {preview.entries.filter((e) => touchedIds.has(e.id) || e.id.startsWith("proposed-")).slice(0, 20).map((e) => (
                  <tr key={e.id} className="border-t border-slate-100">
                    <td className="py-0.5 pr-2 font-medium">{dayName(e.date)} {e.date.slice(5)}</td>
                    <td className="py-0.5 pr-2">{e.staffId === "unassigned" ? <span className="text-red-600">OPEN</span> : e.staffId}</td>
                    <td className="py-0.5 pr-2 text-slate-500">{hhmm(e.start)}–{hhmm(e.end)}</td>
                    <td className="py-0.5 text-slate-400">{e.changeNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {/* Replacement picker for open slots */}
      {showPicker && (
        <div className="mb-2">
          <label className="mb-1 block text-[11px] font-medium text-slate-500">
            Replacement candidates (fairness-ranked) — {sug.shopId} {sug.shiftTemplateId.split("-").pop()} · {sug.date}
          </label>
          <select id="staffPick" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-sky-500"
            style={{ backgroundImage: "url(\"data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='%236b7280'%3E%3Cpath d='M4 6l4 4 4-4z'/%3E%3C/svg%3E\")", backgroundRepeat: "no-repeat", backgroundPosition: "right 0.4rem center", appearance: "none" }}>
            {sug.rankedStaffIds.map((id, i) => (
              <option key={id} value={id}>{i + 1}. {id}</option>
            ))}
          </select>
        </div>
      )}
      {proposal.status === "pending" && openAdd && !showPicker && (
        <p className="mb-2 rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-700">
          No legal replacement candidates for the open shift — consider changing constraints first.
        </p>
      )}

      {/* Actions */}
      {proposal.status === "pending" && (
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={() => onReject(proposal)}><X size={12} /> Reject</Button>
          <Button variant="success" onClick={() => {
            const el = document.getElementById("staffPick") as HTMLSelectElement | null;
            onApply(proposal, el?.value);
          }} loading={applying} disabled={v.status === "blocked"}>
            <Check size={12} /> Apply
          </Button>
        </div>
      )}
      {proposal.status === "applied" && <Badge tone="green">applied ✓</Badge>}
      {proposal.status === "rejected" && <Badge tone="grey">rejected</Badge>}
      {v.status === "blocked" && <p className="pt-1 text-[11px] text-red-600">Blocked by hard rules — adjust the request and try again.</p>}
    </div>
  );
}


// ── Human-readable action lines ─────────────────────────────────────────────
function ActionLine({ action: a }: { action: ChatAction }) {
  const label = <span className="font-medium text-navy-700">{a.type.replace("_", " ")}</span>;
  switch (a.type) {
    case "add_branch":
      return <span>{label} — 🏢 {a.name} ({a.openTime}–{a.closeTime}){a.address ? ` · ${a.address}` : ""}</span>;
    case "update_branch":
      return <span>{label} — 🏢 {a.shopId}{a.name ? ` → name "${a.name}"` : ""}{a.openTime || a.closeTime ? ` → hours ${a.openTime ?? "?"}–${a.closeTime ?? "?"}` : ""}{a.address ? ` → address "${a.address}"` : ""}</span>;
    case "delete_branch":
      return <span>{label} — 🏢 {a.shopId} (branch and its templates removed)</span>;
    case "add_staff":
      return <span>{label} — 👤 {a.name} · shops: {a.shopIds.join(", ")}{a.maxHoursPerWeek ? ` · ${a.maxHoursPerWeek}h/wk` : ""}</span>;
    case "update_staff":
      return <span>{label} — 👤 {a.staffId}{a.name ? ` → name "${a.name}"` : ""}{a.shopIds ? ` → shops ${a.shopIds.join(", ")}` : ""}{a.maxHoursPerWeek !== undefined ? ` → ${a.maxHoursPerWeek}h/wk` : ""}</span>;
    case "remove_staff":
      return <span>{label} — 👤 {a.staffId} (deactivated, draft shifts cleared)</span>;
    case "generate_roster":
      return <span>{label} — 🔄 Re-run the scheduling engine for this week (pinned shifts kept)</span>;
    case "publish_roster":
      return <span>{label} — 📢 Publish the current draft to the staff portal</span>;
    case "reject_leave":
      return <span>{label} — 🚫 Refuse off-day request {a.requestId}</span>;
    case "add":
      return <span>{label} — shift on {a.date} at {a.shopId}{a.staffId ? ` → ${a.staffId}` : " (open slot)"}</span>;
    case "remove":
      return <span>{label} — shift {a.entryId}</span>;
    case "move":
      return <span>{label} — move {a.entryId}{a.toShopId ? ` → ${a.toShopId}` : ""}{a.date ? ` @ ${a.date}` : ""}</span>;
    case "swap":
      return <span>{label} — exchange the two staff</span>;
    case "change_break":
      return <span>{label} — {a.entryId} → {a.breakStart != null ? `${String(Math.floor(a.breakStart / 60)).padStart(2, "0")}:${String(a.breakStart % 60).padStart(2, "0")}–${String(Math.floor((a.breakEnd ?? 0) / 60)).padStart(2, "0")}:${String((a.breakEnd ?? 0) % 60).padStart(2, "0")}` : "cleared"}</span>;
    case "apply_leave":
      return <span>{label} — {a.staffId} on {a.date}{a.reason ? ` (${a.reason})` : ""} + ranked replacements</span>;
    case "approve_leave":
      return <span>{label} — approve {a.requestId} (engine re-allocates)</span>;
    case "deny_leave":
      return <span>{label} — deny {a.requestId}</span>;
    default:
      return <span>{label}</span>;
  }
}

