// AI Assistant — chat interface over Yicheng's AI module (owner-only).
// Workflow: owner instruction → AI interpretation → backend validation →
// proposal preview (+ fairness-ranked replacement picker) → owner confirmation
// → apply. Undo reverts the last AI-applied proposal via the audit trail.
//
// Visualization enhancements (frontend-only, approved A1–A10): safe Markdown
// rendering, copy button, real message timestamps, generic thinking indicator
// only, IME-safe Enter/Shift+Enter input, per-action proposal cards from real
// structured data, before/after from real apply snapshots, weekly-hours stats
// card reusing the Roster page's calculation. No backend/AI changes.

import { useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import type { Components } from "react-markdown";
import {
  ArrowRightLeft,
  BedDouble,
  CalendarDays,
  Check,
  CircleHelp,
  ClipboardList,
  Copy,
  FilePlus2,
  ListPlus,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Store,
  Users,
  X,
} from "lucide-react";
import {
  api,
  friendlyError,
  type ChatAction,
  type ChatProposal,
  type RosterEntry,
} from "../api";
import { useAuth } from "../auth";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  hhmm,
  useAction,
  useEffectOnce,
} from "../ui";

interface Turn {
  role: "user" | "assistant";
  content: string;
  at: number;
  proposal?: ChatProposal;
  suggestions?: { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[];
  whatsappText?: string;
  beforeAfter?: { before: RosterEntry[]; after: RosterEntry[] };
}

const EXAMPLES = [
  "Who has the highest working hours this week?",
  "Nurul cannot work on Friday, find a replacement",
  "Swap Siti's Saturday shift with Mei's Sunday shift",
  "Ali is on sick leave tomorrow, find a replacement",
  "Beri Siti cuti pada Jumaat",
  "把Ali的早班换成晚班",
];

// ── A1: Safe Markdown ────────────────────────────────────────────────────────
// rehype-sanitize strips all raw HTML/JS from AI replies; links are forced to
// https and get target/rel so nothing unsafe renders. Tables/code/headings are
// styled to match the existing navy/slate design.
const markdownComponents: Components = {
  a: ({ href, children }) => {
    const safe = typeof href === "string" && /^https:\/\//i.test(href) ? href : undefined;
    if (!safe) return <span>{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer" className="text-navy-600 underline">
        {children}
      </a>
    );
  },
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-slate-200 bg-navy-50 px-2 py-1 text-left font-semibold text-navy-700">{children}</th>
  ),
  td: ({ children }) => <td className="border border-slate-200 px-2 py-1 align-top">{children}</td>,
  code: ({ className, children }) =>
    className ? (
      <code className={`${className} block overflow-x-auto rounded-lg bg-slate-900 p-2 text-xs text-slate-100`}>{children}</code>
    ) : (
      <code className="rounded bg-slate-100 px-1 text-xs">{children}</code>
    ),
  h1: ({ children }) => <h3 className="mt-2 text-sm font-bold text-navy-800">{children}</h3>,
  h2: ({ children }) => <h3 className="mt-2 text-sm font-bold text-navy-800">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-2 text-xs font-bold text-navy-700">{children}</h4>,
  ul: ({ children }) => <ul className="my-1 list-disc space-y-0.5 pl-4">{children}</ul>,
  ol: ({ children }) => <ol className="my-1 list-decimal space-y-0.5 pl-4">{children}</ol>,
  p: ({ children }) => <p className="my-1 first:mt-0 last:mb-0">{children}</p>,
};

function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="text-sm leading-relaxed">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]} components={markdownComponents}>
        {content}
      </ReactMarkdown>
    </div>
  );
}

// ── A2/A3: Copy button (works on mobile + keyboard; real clipboard only) ─────
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable (e.g. insecure context) — nothing to fake.
    }
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label="Copy message"
      title="Copy message"
      className="rounded p-0.5 text-slate-400 hover:text-navy-600 focus:outline focus:outline-2 focus:outline-navy-400"
    >
      {copied ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
    </button>
  );
}

// ── A7: Before/after from real snapshots ─────────────────────────────────────
// before = proposal.preview.entries (pre-apply proposal state), after = the
// roster returned by the apply response (post-apply). Only real changed rows
// are shown; anything not present in the data is never fabricated.
function BeforeAfterCard({ before, after }: { before: RosterEntry[]; after: RosterEntry[] }) {
  const key = (e: RosterEntry) => `${e.date}|${e.shopId}|${e.shiftTemplateId}`;
  const beforeMap = new Map(before.map((e) => [key(e), e]));
  const afterMap = new Map(after.map((e) => [key(e), e]));

  const timeOf = (e: RosterEntry | null) => (e ? `${hhmm(e.start)}–${hhmm(e.end)}` : "—");
  const changed: { date: string; label: string; beforeRow: RosterEntry | null; afterRow: RosterEntry | null }[] = [];
  for (const [k, b] of beforeMap) {
    const a = afterMap.get(k) ?? null;
    if ((b.staffId ?? "") !== (a?.staffId ?? "") || timeOf(b) !== timeOf(a)) {
      changed.push({ date: b.date, label: k, beforeRow: b, afterRow: a });
    }
  }
  for (const [k, a] of afterMap) {
    if (!beforeMap.has(k)) changed.push({ date: a.date, label: k, beforeRow: null, afterRow: a });
  }
  changed.sort((x, y) => x.date.localeCompare(y.date) || x.label.localeCompare(y.label));
  if (changed.length === 0) return null;

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
      <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
        <ArrowRightLeft size={12} /> Roster changes (before → after)
      </p>
      <div className="space-y-1">
        {changed.map((c) => (
          <div key={c.label} className="grid grid-cols-[auto_1fr_1fr] items-center gap-2 text-[11px]">
            <span className="w-20 shrink-0 text-slate-500">{c.date}</span>
            <span className={`rounded px-1.5 py-0.5 ${c.beforeRow ? "bg-slate-200 text-slate-600 line-through" : "bg-slate-100 text-slate-400"}`}>
              {c.beforeRow ? `${c.beforeRow.staffId} · ${timeOf(c.beforeRow)}` : "— (new)"}
            </span>
            <span className={`rounded px-1.5 py-0.5 ${c.afterRow ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600"}`}>
              {c.afterRow ? `${c.afterRow.staffId} · ${timeOf(c.afterRow)}` : "— (removed)"}
            </span>
          </div>
        ))}
      </div>
      <p className="mt-1 text-[10px] text-slate-400">From real pre/post-apply roster snapshots.</p>
    </div>
  );
}

// ── A8: Weekly hours stats — reuses api.draft() + the Roster page's exact
// hours calculation (break minutes subtracted, weekend count). Independent of
// AI replies; labelled with the real week and draft status.
function HoursStatsCard() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [weekStart, setWeekStart] = useState<string | null>(null);
  const [rows, setRows] = useState<{ name: string; hours: number; shifts: number; weekend: number; max?: number }[]>([]);
  const [staffCount, setStaffCount] = useState(0);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const d = await api.draft();
      setWeekStart(d.weekStart);
      setStaffCount(d.staff.length);
      setRows(
        d.staff
          .map((s) => {
            const mine = d.entries.filter((e) => e.staffId === s.id);
            const hours = mine.reduce((sum, e) => {
              const breakMin = e.breakStart !== undefined && e.breakEnd !== undefined ? e.breakEnd - e.breakStart : 0;
              return sum + (e.end - e.start - breakMin) / 60;
            }, 0);
            const weekend = mine.filter((e) => [0, 6].includes(new Date(`${e.date}T12:00:00`).getDay())).length;
            return { name: s.name, hours, shifts: mine.length, weekend, max: s.maxHoursPerWeek };
          })
          .sort((a, b) => b.hours - a.hours),
      );
    } catch (e) {
      setError(friendlyError(e, "Loading roster stats"));
    } finally {
      setLoading(false);
    }
  };

  useEffectOnce(() => {
    void load();
  });

  const maxScale = Math.max(1, ...rows.map((r) => r.max ?? 45));

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <ClipboardList size={14} className="text-navy-500" /> This week's hours
        </span>
      }
      actions={
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh stats"
          title="Refresh stats"
          className="rounded p-1 text-slate-400 hover:text-navy-600"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
        </button>
      }
    >
      {error ? (
        <p className="text-xs text-red-600">{error}</p>
      ) : (
        <>
          <p className="mb-2 text-[11px] text-slate-400">
            Week {weekStart ?? "…"} · draft · same calculation as the Roster hours panel
          </p>
          {staffCount === 0 ? (
            <p className="text-xs text-slate-400">No staff yet.</p>
          ) : (
            <div className="space-y-1.5">
              {rows.map((r) => {
                const over = r.max !== undefined && r.hours > r.max;
                return (
                  <div key={r.name} className="flex items-center gap-2 text-xs">
                    <span className="w-24 truncate font-medium text-navy-700">{r.name}</span>
                    <div className="h-2.5 flex-1 rounded-full bg-slate-100">
                      <div
                        className={`h-2.5 rounded-full ${over ? "bg-red-500" : r.hours / maxScale > 0.8 ? "bg-amber-400" : "bg-emerald-500"}`}
                        style={{ width: `${Math.min(100, (r.hours / maxScale) * 100)}%` }}
                      />
                    </div>
                    <span className={`w-20 text-right ${over ? "font-semibold text-red-600" : "text-slate-500"}`}>
                      {r.hours.toFixed(1)}h / {r.shifts} shift{r.shifts === 1 ? "" : "s"}
                    </span>
                    {over && <Badge tone="red">over limit</Badge>}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ── A6: Per-action proposal rows (icons + real structured details) ───────────
function actionIcon(a: ChatAction, size = 14) {
  switch (a.type) {
    case "swap":
    case "move":
      return <ArrowRightLeft size={size} className="text-navy-500" />;
    case "add":
      return <ListPlus size={size} className="text-emerald-600" />;
    case "remove":
      return <X size={size} className="text-red-500" />;
    case "apply_leave":
    case "approve_leave":
      return <BedDouble size={size} className="text-amber-500" />;
    case "reject_leave":
    case "deny_leave":
      return <X size={size} className="text-red-500" />;
    case "change_break":
      return <ClipboardList size={size} className="text-navy-500" />;
    case "add_staff":
    case "update_staff":
      return <Users size={size} className="text-navy-500" />;
    case "remove_staff":
      return <Users size={size} className="text-red-500" />;
    case "generate_roster":
      return <FilePlus2 size={size} className="text-navy-500" />;
    case "publish_roster":
      return <CalendarDays size={size} className="text-navy-500" />;
    case "add_branch":
    case "update_branch":
      return <Store size={size} className="text-navy-500" />;
    case "delete_branch":
      return <Store size={size} className="text-red-500" />;
    default:
      return <CircleHelp size={size} className="text-slate-400" />;
  }
}

function fmtTime(t?: number | null): string {
  return t === undefined || t === null ? "" : hhmm(t);
}

function actionDetails(a: ChatAction): string {
  switch (a.type) {
    case "swap":
      return `Swap entries ${a.entryIdA} ↔ ${a.entryIdB}`;
    case "move": {
      const parts: string[] = [];
      if (a.toShopId) parts.push(`to shop ${a.toShopId}`);
      if (a.toShiftTemplateId) parts.push(`to shift ${a.toShiftTemplateId}`);
      if (a.date) parts.push(`on ${a.date}`);
      return `Move entry ${a.entryId}${parts.length ? ` ${parts.join(", ")}` : ""}`;
    }
    case "add":
      return `Add shift ${a.shiftTemplateId} at shop ${a.shopId} on ${a.date}${a.staffId ? ` — ${a.staffId}` : " (unassigned slot)"}`;
    case "remove":
      return `Remove entry ${a.entryId}`;
    case "change_break": {
      const s = fmtTime(a.breakStart);
      const e = fmtTime(a.breakEnd);
      return `Change break on entry ${a.entryId}${s && e ? ` to ${s}–${e}` : ""}`;
    }
    case "apply_leave":
      return `Leave for ${a.staffId} on ${a.date}${a.reason ? ` (${a.reason})` : ""}`;
    case "approve_leave":
      return `Approve leave request ${a.requestId}`;
    case "reject_leave":
    case "deny_leave":
      return `Reject leave request ${a.requestId}`;
    case "add_staff":
      return `Add staff ${a.name}${a.maxHoursPerWeek ? ` (max ${a.maxHoursPerWeek}h/wk)` : ""} — shops: ${a.shopIds.join(", ")}`;
    case "update_staff":
      return `Update staff ${a.staffId}${a.maxHoursPerWeek ? ` (max ${a.maxHoursPerWeek}h/wk)` : ""}`;
    case "remove_staff":
      return `Remove staff ${a.staffId}`;
    case "generate_roster":
      return "Generate a new draft roster";
    case "publish_roster":
      return "Publish the current draft roster";
    case "add_branch":
      return `Add branch ${a.name}${a.address ? ` (${a.address})` : ""}, open ${a.openTime}–${a.closeTime}`;
    case "update_branch": {
      const parts: string[] = [];
      if (a.name) parts.push(`name → ${a.name}`);
      if (a.address) parts.push(`address → ${a.address}`);
      if (a.openTime) parts.push(`open → ${a.openTime}`);
      if (a.closeTime) parts.push(`close → ${a.closeTime}`);
      return `Update branch ${a.shopId}${parts.length ? `: ${parts.join(", ")}` : ""}`;
    }
    case "delete_branch":
      return `Delete branch ${a.shopId}`;
    default:
      return "";
  }
}

interface ProposalCardProps {
  proposal: ChatProposal;
  suggestions?: { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[];
  onApply: (p: ChatProposal, selectedStaffId?: string) => void;
  onReject: (p: ChatProposal) => void;
  applying: boolean;
}

function ProposalCard({ proposal, suggestions, onApply, onReject, applying }: ProposalCardProps) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const blocked = proposal.validation.status === "blocked";
  const warning = proposal.validation.status === "warning";

  return (
    <div className={`mt-2 rounded-xl border p-2.5 ${blocked ? "border-red-200 bg-red-50" : warning ? "border-amber-200 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-navy-800">
          <ClipboardList size={14} /> Proposed change
        </p>
        <Badge tone={blocked ? "red" : warning ? "amber" : "green"}>
          {blocked ? "Blocked by hard rules" : warning ? "Warnings" : "Validation passed"}
        </Badge>
      </div>
      <p className="mb-2 text-xs text-navy-700">{proposal.summary}</p>
      <ul className="mb-2 space-y-1">
        {proposal.actions.map((a, i) => (
          <li key={i} className="flex items-start gap-1.5 text-[11px] text-navy-700">
            <span className="mt-0.5 shrink-0">{actionIcon(a)}</span>
            <span>{actionDetails(a)}</span>
          </li>
        ))}
      </ul>
      {suggestions && suggestions.length > 0 && (
        <div className="mb-2 rounded-lg bg-white p-2">
          <p className="mb-1 text-[11px] font-semibold text-slate-600">Suggested replacements (fairness-ranked)</p>
          {suggestions.map((s, si) => {
            const k = `${s.date}|${s.shopId}|${s.shiftTemplateId}`;
            return (
              <div key={si} className="mb-1 text-[11px] text-slate-600">
                <span className="mr-1 font-medium text-navy-700">
                  {s.date} · {s.shopId}/{s.shiftTemplateId}:
                </span>
                <select
                  aria-label="Choose replacement staff"
                  className="rounded border border-slate-300 bg-white px-1 py-0.5 text-[11px]"
                  value={selected[k] ?? ""}
                  onChange={(e) => setSelected((prev) => ({ ...prev, [k]: e.target.value }))}
                >
                  <option value="">— pick staff —</option>
                  {s.rankedStaffIds.map((id, ri) => (
                    <option key={id} value={id}>
                      #{ri + 1} {id}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      )}
      {proposal.validation.issues.length > 0 && (
        <ul className="mb-2 space-y-1">
          {proposal.validation.issues.map((iss, i) => (
            <li
              key={i}
              className={`rounded px-1.5 py-0.5 text-[11px] ${
                blocked ? "bg-red-100 text-red-700" : warning ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"
              }`}
            >
              {iss.message}
              {iss.violations.length > 0 && <span className="ml-1 text-[10px] opacity-75">[{iss.violations.join("; ")}]</span>}
            </li>
          ))}
        </ul>
      )}
      {proposal.status === "pending" && !blocked && (
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => onApply(proposal, Object.values(selected).filter(Boolean)[0])}
            loading={applying}
            className="min-h-[44px] px-4 text-xs"
          >
            <Check size={14} className="mr-1" /> Apply to draft
          </Button>
          <Button variant="ghost" onClick={() => onReject(proposal)} disabled={applying} className="min-h-[44px] px-4 text-xs">
            <X size={14} className="mr-1" /> Reject
          </Button>
        </div>
      )}
      {proposal.status === "applied" && (
        <p className="flex items-center gap-1 text-xs font-medium text-emerald-700">
          <Check size={12} /> Applied to draft roster
        </p>
      )}
      {proposal.status === "rejected" && <p className="text-xs font-medium text-slate-500">Rejected</p>}
      {blocked && <p className="text-[11px] text-red-600">Blocked proposals cannot be applied.</p>}
    </div>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────
export function AiAssistantPage() {
  const { user } = useAuth();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [chatHealth, setChatHealth] = useState<{ ok: boolean; ilmu: { configured: boolean; model: string }; pendingProposals: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true); // smart autoscroll: only follow when user is at the bottom
  const composingRef = useRef(false); // IME composition guard (中文 / 马来文 input methods)
  const run = useAction();

  useEffectOnce(() => {
    api.chatHealth().then(setChatHealth).catch(() => {});
  });

  // Smart autoscroll (A5): follow new messages only while the user is already
  // reading at the bottom; never yank the view while they scroll history.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };
  const scrollDown = (force = false) => {
    if (!force && !atBottomRef.current) return;
    setTimeout(() => {
      const el = scrollRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }, 50);
  };

  const pushTurn = (t: Omit<Turn, "at">) => {
    setTurns((prev) => [...prev, { ...t, at: Date.now() }]);
    scrollDown();
  };

  const send = async (text?: string) => {
    const message = (text ?? input).trim();
    if (!message || sending) return;
    // Never send a template with unfilled placeholders.
    if (/\[(Staff Name|Staff A|Staff B|Day|12:30-13:00)\]/i.test(message)) return;
    setInput("");
    setSending(true);
    setError("");
    pushTurn({ role: "user", content: message });
    const history = turns.slice(-10).map((t) => ({ role: t.role, content: t.content }));
    try {
      const res = await api.chat(message, history);
      pushTurn({
        role: "assistant",
        content: res.reply,
        proposal: res.proposal,
        suggestions: res.suggestions,
        whatsappText: res.whatsappText,
      });
    } catch (e) {
      const msg = friendlyError(e, "AI request");
      setError(msg);
      pushTurn({ role: "assistant", content: `Error: ${msg}` });
    } finally {
      setSending(false);
      scrollDown();
    }
  };

  const apply = async (p: ChatProposal, selectedStaffId?: string) => {
    setApplyingId(p.id);
    const ok = await run(async () => {
      // A7: before = the real draft roster captured immediately BEFORE the
      // apply call (verified live: preview.entries already reflects the
      // proposal's post-change state, so it is not a valid "before").
      // after = the real post-apply roster the backend returns.
      const draftBefore = await api.draft();
      const res = await api.applyProposal(p.id, selectedStaffId);
      if (res.roster) {
        pushTurn({
          role: "assistant",
          content: "Roster updated — here is what changed.",
          beforeAfter: { before: draftBefore.entries, after: res.roster.entries },
        });
      }
      // Auto-provisioned portal logins (add_staff) — credentials shown once.
      if (res.createdAccounts && res.createdAccounts.length > 0) {
        const lines = res.createdAccounts
          .map((a) => `👤 ${a.name} — username: ${a.username} · password: ${a.tempPassword}`)
          .join("\n");
        pushTurn({ role: "assistant", content: `🔑 Staff portal logins created (password is temporary, shown only here):\n${lines}` });
      }
    }, "Proposal applied — draft roster updated");
    setApplyingId(null);
    if (ok) {
      setTurns((prev) => prev.map((t) => (t.proposal?.id === p.id ? { ...t, proposal: { ...t.proposal!, status: "applied" } } : t)));
      scrollDown(true);
    }
  };

  const reject = async (p: ChatProposal) => {
    const ok = await run(async () => {
      await api.rejectProposal(p.id);
    }, "Proposal rejected");
    if (ok) {
      setTurns((prev) => prev.map((t) => (t.proposal?.id === p.id ? { ...t, proposal: { ...t.proposal!, status: "rejected" } } : t)));
    }
  };

  const undo = async () => {
    const ok = await run(async () => {
      await api.undoLastProposal();
      pushTurn({ role: "assistant", content: "↩︎ Last AI-applied proposal was undone. The draft roster has been restored." });
    }, "Last AI change undone");
    if (ok) scrollDown(true);
  };

  if (user?.role !== "owner") return <ErrorState message="AI Assistant is owner-only." />;

  return (
    <div className="flex h-[calc(100vh-2rem)] min-h-0 flex-col gap-3 overflow-hidden lg:h-[calc(100vh-5rem)] lg:flex-row">
      {/* Chat column */}
      <Card
        className="min-h-0 w-full flex-1 lg:max-w-[75%]"
        bodyClassName="flex min-h-0 flex-1 flex-col !p-0"
        title={
          <span className="flex items-center gap-2">
            <Sparkles size={14} className="text-navy-500" /> AI Assistant
          </span>
        }
        actions={
          chatHealth && (
            <Badge tone={chatHealth.ilmu.configured ? "green" : "amber"}>
              {chatHealth.ilmu.configured ? `ILMU: ${chatHealth.ilmu.model}` : "ILMU key not set"}
            </Badge>
          )
        }
      >
        <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {turns.length === 0 && (
            <div className="space-y-3">
              <EmptyState
                title="Ask your scheduling assistant"
                hint="It proposes changes; you review and apply them. Nothing changes without your confirmation."
              />
              <details className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
                <summary className="cursor-pointer text-xs font-semibold text-slate-500">How it works</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-4">
                  <li>Instruction (EN / BM / 中文)</li>
                  <li>AI proposes a change</li>
                  <li>Hard rules validate it</li>
                  <li>You apply or reject — nothing applies without your confirmation</li>
                </ol>
              </details>
              <div className="space-y-1.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                  <CircleHelp size={12} /> Try an example
                </p>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    onClick={() => void send(ex)}
                    className="block w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-left text-xs text-navy-700 hover:border-navy-300"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) => (
            <div key={i} className={t.role === "user" ? "flex justify-end" : "flex justify-start"}>
              <div className={`group max-w-[92%] rounded-xl2 px-3 py-2 text-sm sm:max-w-[85%] ${t.role === "user" ? "bg-navy-600 text-white" : "border border-slate-200 bg-white text-navy-800"}`}>
                <div className={`mb-1 flex items-center gap-1.5 text-[10px] ${t.role === "user" ? "text-navy-200" : "text-slate-400"}`}>
                  {t.role === "assistant" && <Sparkles size={10} className="text-navy-400" />}
                  <span>{t.role === "assistant" ? "AI Assistant" : user?.name ?? "You"}</span>
                  <span>· {new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  {t.role === "assistant" && <CopyButton text={t.content} />}
                </div>
                {t.role === "user" ? <p className="whitespace-pre-wrap">{t.content}</p> : <MarkdownContent content={t.content} />}
                {t.beforeAfter && <BeforeAfterCard before={t.beforeAfter.before} after={t.beforeAfter.after} />}
                {t.proposal && (
                  <ProposalCard proposal={t.proposal} suggestions={t.suggestions} onApply={apply} onReject={reject} applying={applyingId === t.proposal.id} />
                )}
                {t.whatsappText && (
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-2 text-xs">{t.whatsappText}</pre>
                )}
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex justify-start">
              <div className="flex items-center gap-2 rounded-xl2 border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500">
                <Sparkles size={14} className="animate-pulse text-navy-400" />
                Analyzing your request…
              </div>
            </div>
          )}
        </div>
        {error && <p className="border-t border-slate-100 bg-red-50 px-4 py-1.5 text-xs text-red-600">{error}</p>}
        {/* A5: Enter sends, Shift+Enter = newline, IME-safe */}
        <div className="border-t border-slate-100 p-3">
          <div className="flex items-end gap-2">
            <textarea
              aria-label="Message the AI assistant"
              className="max-h-32 min-h-[44px] flex-1 resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-navy-400 focus:outline-none"
              placeholder="Type an instruction… (Enter to send, Shift+Enter for a new line)"
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !composingRef.current) {
                  e.preventDefault();
                  if (e.shiftKey) {
                    // Shift+Enter: insert a newline explicitly (reliable even
                    // where the browser's default insertion is suppressed).
                    const el = e.currentTarget;
                    const start = el.selectionStart ?? input.length;
                    const end = el.selectionEnd ?? input.length;
                    setInput(input.slice(0, start) + "\n" + input.slice(end));
                    requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 1;
                    });
                  } else {
                    void send();
                  }
                }
              }}
            />
            <Button onClick={() => void send()} loading={sending} aria-label="Send message" className="min-h-[44px] px-4">
              <Send size={14} />
            </Button>
          </div>
        </div>
      </Card>

      {/* Side column: stats + undo */}
      <div className="flex max-h-[45%] w-full shrink-0 flex-col gap-3 overflow-y-auto lg:max-h-none lg:w-[25%]">
        <HoursStatsCard />
        <Card title={<span className="flex items-center gap-2"><RotateCcw size={14} className="text-navy-500" /> Controls</span>}>
          <div className="space-y-2">
            <Button variant="ghost" onClick={() => void undo()} className="min-h-[44px] w-full justify-center text-xs">
              <RotateCcw size={14} className="mr-1" /> Undo last AI change
            </Button>
            <p className="text-[11px] text-slate-400">
              Undo reverts the most recent AI-applied proposal using the backend audit trail.
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
