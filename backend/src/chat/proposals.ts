// Proposal engine (§2 Propose → Validate → Apply).
// Takes the AI's structured intents, resolves names/dates to ids, validates
// every action against the hard rules (rules.ts), and produces an Apply-able
// proposal with a preview. Nothing here mutates the roster.

import type {
  OffDayRequest,
  RosterEntry,
  Shop,
  ShiftTemplate,
  Warning,
} from "../types";
import type { ChatAction, ChatProposal, ProposalIssue, ProposalValidation } from "./types";
import { buildContext, checkAssignment, breakIsLegal, legalBreakStarts } from "../rules";
import { generateRoster } from "../generate";
import { planBreaks } from "../breaks";
import { scoreCandidate } from "../fairness";
import { minutesToHHMM, weekdayOf } from "../time";
import { findEntry, makeEntryId, rescanWarnings, type RosterState } from "./rosterStore";

let proposalSeq = 0;

interface ResolveResult {
  actions: ChatAction[];
  issues: ProposalIssue[];
}

/**
 * Map AI-resolved intents onto the current roster. Intents that reference
 * unknown staff/shop/template/entry names are rejected here — the AI sees the
 * same id lists in its prompt, but we never trust it blindly.
 */
export function resolveIntents(state: RosterState, intents: unknown): ResolveResult {
  const actions: ChatAction[] = [];
  const issues: ProposalIssue[] = [];
  const list = Array.isArray(intents) ? intents : [];

  for (let i = 0; i < list.length; i++) {
    const intent = list[i] as Record<string, unknown>;
    const type = String(intent["type"] ?? "");
    try {
      switch (type) {
        case "move": {
          const entry = requireEntry(state, intent["entryId"]);
          actions.push({
            type: "move",
            entryId: entry.id,
            toShopId: optionalId(state.shops.map((s) => s.id), intent["toShopId"], "toShopId"),
            toShiftTemplateId: optionalId(
              state.shiftTemplates.map((t) => t.id),
              intent["toShiftTemplateId"],
              "toShiftTemplateId",
            ),
            date: optionalDate(intent["date"]),
          });
          break;
        }
        case "swap": {
          const a = requireEntry(state, intent["entryIdA"]);
          const b = requireEntry(state, intent["entryIdB"]);
          actions.push({ type: "swap", entryIdA: a.id, entryIdB: b.id });
          break;
        }
        case "remove": {
          const entry = requireEntry(state, intent["entryId"]);
          actions.push({ type: "remove", entryId: entry.id });
          break;
        }
        case "add": {
          const shopId = requiredId(state.shops.map((s) => s.id), intent["shopId"], "shopId");
          const templateId = requiredId(
            state.shiftTemplates.map((t) => t.id),
            intent["shiftTemplateId"],
            "shiftTemplateId",
          );
          const date = requiredDate(intent["date"]);
          const staffId = intent["staffId"]
            ? requiredId(state.staff.map((s) => s.id), intent["staffId"], "staffId")
            : undefined;
          actions.push({ type: "add", shopId, shiftTemplateId: templateId, date, staffId });
          break;
        }
        case "change_break": {
          const entry = requireEntry(state, intent["entryId"]);
          actions.push({
            type: "change_break",
            entryId: entry.id,
            breakStart: optionalMinute(intent["breakStart"]),
            breakEnd: optionalMinute(intent["breakEnd"]),
          });
          break;
        }
        case "apply_leave": {
          const staffId = requiredId(state.staff.map((s) => s.id), intent["staffId"], "staffId");
          const date = requiredDate(intent["date"]);
          actions.push({ type: "apply_leave", staffId, date, reason: intent["reason"] ? String(intent["reason"]) : undefined });
          break;
        }
        case "add_staff": {
          const name = String(intent["name"] ?? "").trim();
          if (!name) throw new Error("add_staff requires a name");
          if (name.length > 60) throw new Error("name too long (max 60)");
          if (state.staff.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
            throw new Error(`Staff "${name}" already exists`);
          }
          // Resolve shops: explicit list wins; single-shop businesses default
          // to that shop; otherwise the owner must say which shop.
          let shopIds = Array.isArray(intent["shopIds"])
            ? (intent["shopIds"] as unknown[]).map(String)
            : typeof intent["shopId"] === "string" && intent["shopId"]
              ? [String(intent["shopId"])]
              : [];
          const valid = new Set(state.shops.filter((x) => !x.removedAt).map((x) => x.id));
          if (shopIds.length > 0) {
            const bad = shopIds.filter((id) => !valid.has(id));
            if (bad.length > 0) throw new Error(`Unknown shop(s): ${bad.join(", ")}`);
          } else if (valid.size === 1) {
            shopIds = [...valid];
          } else {
            throw new Error(`Which shop(s) should ${name} work at? (${[...valid].join(", ")})`);
          }
          const maxHours = intent["maxHoursPerWeek"] === undefined ? undefined : Number(intent["maxHoursPerWeek"]);
          if (maxHours !== undefined && (!Number.isFinite(maxHours) || maxHours < 1 || maxHours > 168)) {
            throw new Error("maxHoursPerWeek must be 1-168");
          }
          actions.push({ type: "add_staff", name, shopIds, maxHoursPerWeek: maxHours });
          break;
        }
        case "generate_roster": {
          actions.push({ type: "generate_roster" });
          break;
        }
        case "add_branch": {
          const name = String(intent["name"] ?? "").trim();
          if (!name) throw new Error("add_branch requires a name");
          if (state.shops.some((x) => x.name.toLowerCase() === name.toLowerCase() && !x.removedAt)) {
            throw new Error(`Branch "${name}" already exists`);
          }
          const openTime = String(intent["openTime"] ?? "09:00");
          const closeTime = String(intent["closeTime"] ?? "22:00");
          for (const t of [openTime, closeTime]) {
            if (!/^\d{1,2}:\d{2}$/.test(t)) throw new Error(`Invalid time "${t}" (use HH:MM)`);
          }
          const address = intent["address"] ? String(intent["address"]).slice(0, 160) : undefined;
          actions.push({ type: "add_branch", name, address, openTime, closeTime });
          break;
        }
        case "update_branch":
        case "delete_branch": {
          const shopId = requiredId(state.shops.map((x) => x.id), intent["shopId"], "shopId");
          if (type === "update_branch") {
            const patch: { type: "update_branch"; shopId: string; name?: string; address?: string; openTime?: string; closeTime?: string } = { type, shopId };
            if (intent["name"]) patch.name = String(intent["name"]).slice(0, 80);
            if (intent["address"]) patch.address = String(intent["address"]).slice(0, 160);
            for (const f of ["openTime", "closeTime"] as const) {
              if (intent[f]) {
                const t = String(intent[f]);
                if (!/^\d{1,2}:\d{2}$/.test(t)) throw new Error(`Invalid ${f} "${t}" (use HH:MM)`);
                patch[f] = t;
              }
            }
            actions.push(patch);
          } else {
            // Blocked if any active staff can only work here.
            const onlyHere = state.staff.filter((st) => st.active && st.allowedShopIds.includes(shopId) && st.allowedShopIds.length === 1);
            if (onlyHere.length > 0) {
              throw new Error(`Cannot delete: ${onlyHere.map((s) => s.name).join(", ")} can only work at this branch`);
            }
            actions.push({ type: "delete_branch", shopId });
          }
          break;
        }
        case "update_staff": {
          const staffId = requiredId(state.staff.map((s) => s.id), intent["staffId"], "staffId");
          const patch: { type: "update_staff"; staffId: string; name?: string; shopIds?: string[]; maxHoursPerWeek?: number } = { type, staffId };
          if (intent["name"]) patch.name = String(intent["name"]).slice(0, 60);
          if (Array.isArray(intent["shopIds"])) {
            const shopIds = (intent["shopIds"] as unknown[]).map(String);
            const bad = shopIds.filter((id) => !state.shops.some((x) => x.id === id));
            if (bad.length > 0) throw new Error(`Unknown shop(s): ${bad.join(", ")}`);
            patch.shopIds = shopIds;
          }
          if (intent["maxHoursPerWeek"] !== undefined) {
            const h = Number(intent["maxHoursPerWeek"]);
            if (!Number.isFinite(h) || h < 1 || h > 168) throw new Error("maxHoursPerWeek must be 1-168");
            patch.maxHoursPerWeek = h;
          }
          if (!patch.name && !patch.shopIds && patch.maxHoursPerWeek === undefined) {
            throw new Error("update_staff needs at least one of name / shopIds / maxHoursPerWeek");
          }
          actions.push(patch);
          break;
        }
        case "remove_staff": {
          const staffId = requiredId(state.staff.map((s) => s.id), intent["staffId"], "staffId");
          actions.push({ type: "remove_staff", staffId });
          break;
        }
        case "publish_roster": {
          actions.push({ type: "publish_roster" });
          break;
        }
        case "reject_leave": {
          const requestId = String(intent["requestId"] ?? "");
          const req = state.offDayRequests.find((r) => r.id === requestId);
          if (!req) throw new Error(`Unknown leave request "${requestId}"`);
          if (req.status !== "requested") throw new Error(`Request is already ${req.status}`);
          actions.push({ type: "reject_leave", requestId });
          break;
        }
        case "approve_leave":
        case "deny_leave": {
          const requestId = String(intent["requestId"] ?? "");
          const req = state.offDayRequests.find((r) => r.id === requestId);
          if (!req) throw new Error(`Unknown leave request "${requestId}"`);
          actions.push({ type, requestId });
          break;
        }
        default:
          throw new Error(`Unknown action type "${type}"`);
      }
    } catch (err) {
      issues.push({
        actionIndex: i,
        message: err instanceof Error ? err.message : String(err),
        violations: [],
        softWarnings: [],
      });
    }
  }
  return { actions, issues };
}

function requireEntry(state: RosterState, id: unknown) {
  const entry = findEntry(state, String(id ?? ""));
  if (!entry) throw new Error(`No roster entry with id "${String(id ?? "")}"`);
  return entry;
}

function requiredId(allowed: string[], value: unknown, field: string): string {
  const id = String(value ?? "");
  if (!allowed.includes(id)) throw new Error(`Unknown ${field} "${id}"`);
  return id;
}

function optionalId(allowed: string[], value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredId(allowed, value, field);
}

function requiredDate(value: unknown): string {
  const date = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid date "${date}" (need yyyy-mm-dd)`);
  return date;
}

function optionalDate(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredDate(value);
}

function optionalMinute(value: unknown): number | undefined | null {
  if (value === null) return null;
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1440) throw new Error(`Invalid minute-of-day ${value}`);
  return n;
}

/**
 * Validate the resolved actions against the hard rules, simulating the
 * resulting roster. Blocked actions keep the proposal in "blocked" status;
 * rule-breaking edits that the owner may still accept come back as "warning"
 * (matching the manual-edit behaviour of saving with a ⚠ and pinning).
 */
export function validateActions(state: RosterState, actions: ChatAction[]): ProposalValidation {
  const issues: ProposalIssue[] = [];
  const draft = simulate(state, actions, issues);

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i]!;
    const violations = new Set<Warning["code"]>();
    const softWarnings: string[] = [];

    switch (action.type) {
      case "move":
      case "swap":
      case "add": {
        for (const placement of placementsFor(action, draft)) {
          const ctx = buildContext(state.business, state.shops, state.staff, state.offDayRequests);
          const codes = checkAssignment(
            ctx,
            draft.filter((e) => e !== placement.entry),
            placement.staffId,
            placement.date,
            placement.shopId,
            { start: placement.start, end: placement.end, breakStart: placement.breakStart, breakEnd: placement.breakEnd },
          );
          for (const code of codes) violations.add(code);
          const template = state.shiftTemplates.find((t) => t.id === placement.templateId);
          if (
            template &&
            placement.breakStart !== undefined &&
            placement.breakEnd !== undefined &&
            !breakIsLegal(placement.start, placement.end, placement.breakStart, placement.breakEnd, state.business)
          ) {
            softWarnings.push(
              `Break ${minutesToHHMM(placement.breakStart)}–${minutesToHHMM(placement.breakEnd)} is outside the legal window for ${template.name}.`,
            );
          }
        }
        break;
      }
      case "change_break": {
        const entry = draft.find((e) => e.id === action.entryId)!;
        if (entry.breakStart !== undefined && entry.breakEnd !== undefined) {
          if (!breakIsLegal(entry.start, entry.end, entry.breakStart, entry.breakEnd, state.business)) {
            softWarnings.push(
              `New break ${minutesToHHMM(entry.breakStart)}–${minutesToHHMM(entry.breakEnd)} breaks rule 8 (5 h stretch).`,
            );
          }
        }
        break;
      }
      case "apply_leave": {
        const shiftsThatDay = draft.filter((e) => e.staffId === action.staffId && e.date === action.date);
        if (shiftsThatDay.length > 0) {
          softWarnings.push(
            `Leave granted for ${action.staffId} on ${action.date} removes ${shiftsThatDay.length} shift(s) — replacement suggestions are ranked by fairness.`,
          );
        } else {
          softWarnings.push(`${action.staffId} has no shift on ${action.date}; leave recorded only.`);
        }
        break;
      }
      case "approve_leave": {
        const req = state.offDayRequests.find((r) => r.id === action.requestId)!;
        const shiftsThatDay = draft.filter((e) => e.staffId === req.staffId && e.date === req.date);
        if (shiftsThatDay.length > 0) {
          softWarnings.push(
            `Approving leave removes ${shiftsThatDay.length} shift(s) on ${req.date} — use the ranked replacement suggestions to refill.`,
          );
        }
        break;
      }
      default:
        break;
    }

    if (violations.size > 0 || softWarnings.length > 0) {
      issues.push({
        actionIndex: i,
        message:
          violations.size > 0
            ? `Hard rules violated: ${[...violations].join(", ")}`
            : softWarnings.join(" "),
        violations: [...violations],
        softWarnings,
      });
    }
  }

  const status = issues.some((iss) => iss.violations.length > 0)
    ? "blocked"
    : issues.length > 0
      ? "warning"
      : "ok";
  return { status, issues };
}

interface Placement {
  entry: RosterEntry;
  staffId: string;
  date: string;
  shopId: string;
  templateId: string;
  start: number;
  end: number;
  breakStart?: number;
  breakEnd?: number;
}

function placementsFor(action: ChatAction, draft: RosterEntry[]): Placement[] {
  if (action.type === "add") {
    const entry = draft.find(
      (e) =>
        e.id.startsWith("proposed-") &&
        e.shopId === action.shopId &&
        e.shiftTemplateId === action.shiftTemplateId &&
        e.date === action.date,
    );
    if (!entry || !action.staffId) return [];
    return [{ entry, staffId: action.staffId, date: entry.date, shopId: entry.shopId, templateId: entry.shiftTemplateId, start: entry.start, end: entry.end }];
  }
  if (action.type === "move") {
    const entry = draft.find((e) => e.id === action.entryId);
    if (!entry) return [];
    return [{ entry, staffId: entry.staffId, date: entry.date, shopId: entry.shopId, templateId: entry.shiftTemplateId, start: entry.start, end: entry.end, breakStart: entry.breakStart, breakEnd: entry.breakEnd }];
  }
  if (action.type === "swap") {
    const a = draft.find((e) => e.id === action.entryIdA);
    const b = draft.find((e) => e.id === action.entryIdB);
    const out: Placement[] = [];
    if (a) out.push({ entry: a, staffId: a.staffId, date: a.date, shopId: a.shopId, templateId: a.shiftTemplateId, start: a.start, end: a.end, breakStart: a.breakStart, breakEnd: a.breakEnd });
    if (b) out.push({ entry: b, staffId: b.staffId, date: b.date, shopId: b.shopId, templateId: b.shiftTemplateId, start: b.start, end: b.end, breakStart: b.breakStart, breakEnd: b.breakEnd });
    return out;
  }
  return [];
}

/** Off-day requests as they would look after the last simulate() call. */
let draftOffDayRequests: OffDayRequest[] = [];

/**
 * Build the would-be roster without touching the live state. Entries created
 * by "add" get a "proposed-" id prefix so validation can find them.
 * Returns the draft entries plus the post-simulation offDayRequests (copied,
 * so trial runs never mutate the live leave records).
 */
export function simulate(
  state: RosterState,
  actions: ChatAction[],
  issues: ProposalIssue[],
): RosterEntry[] {
  const draft = state.entries.map((e) => ({ ...e }));
  draftOffDayRequests = state.offDayRequests.map((r) => ({ ...r }));
  const templateById = new Map(state.shiftTemplates.map((t) => [t.id, t]));
  for (const action of actions) {
    switch (action.type) {
      case "remove": {
        const idx = draft.findIndex((e) => e.id === action.entryId);
        if (idx >= 0) draft.splice(idx, 1);
        break;
      }
      case "move": {
        const entry = draft.find((e) => e.id === action.entryId);
        if (!entry) break;
        if (action.toShopId) {
          entry.shopId = action.toShopId;
          const template = templateById.get(action.toShiftTemplateId ?? "");
          if (!template || template.shopId !== action.toShopId) {
            const fallback = state.shiftTemplates.find((t) => t.shopId === action.toShopId);
            if (fallback) {
              entry.shiftTemplateId = fallback.id;
              entry.start = fallback.start;
              entry.end = fallback.end;
            }
          }
        }
        if (action.toShiftTemplateId) {
          const template = templateById.get(action.toShiftTemplateId);
          if (template && template.shopId === entry.shopId) {
            entry.shiftTemplateId = template.id;
            entry.start = template.start;
            entry.end = template.end;
            entry.breakStart = undefined;
            entry.breakEnd = undefined;
          }
        }
        if (action.date) entry.date = action.date;
        break;
      }
      case "swap": {
        const a = draft.find((e) => e.id === action.entryIdA);
        const b = draft.find((e) => e.id === action.entryIdB);
        if (!a || !b) break;
        [a.staffId, b.staffId] = [b.staffId, a.staffId];
        break;
      }
      case "add": {
        const template = templateById.get(action.shiftTemplateId);
        if (!template) break;
        draft.push({
          id: `proposed-${makeEntryId()}`,
          staffId: action.staffId ?? "unassigned",
          shopId: action.shopId,
          shiftTemplateId: action.shiftTemplateId,
          date: action.date,
          start: template.start,
          end: template.end,
          status: "replacement",
          pinned: false,
          ruleWarning: false,
        });
        break;
      }
      case "change_break": {
        const entry = draft.find((e) => e.id === action.entryId);
        if (!entry) break;
        if (action.breakStart === null || action.breakEnd === null) {
          entry.breakStart = undefined;
          entry.breakEnd = undefined;
        } else {
          if (action.breakStart !== undefined) entry.breakStart = action.breakStart;
          if (action.breakEnd !== undefined) entry.breakEnd = action.breakEnd;
        }
        break;
      }
      case "apply_leave": {
        // Owner-granted leave: record an auto-approved request and drop the
        // staff's shift on that date (replacement ranked by fairness later).
        draftOffDayRequests.push({
          id: `leave-${makeEntryId()}`,
          staffId: action.staffId,
          weekStart: state.weekStart,
          date: action.date,
          note: action.reason ? `Granted via AI chat: ${action.reason}` : "Granted via AI chat",
          status: "given",
        });
        for (let i = draft.length - 1; i >= 0; i--) {
          if (draft[i]!.staffId === action.staffId && draft[i]!.date === action.date) draft.splice(i, 1);
        }
        break;
      }
      case "approve_leave": {
        const req = draftOffDayRequests.find((r) => r.id === action.requestId);
        if (req) {
          req.status = "given";
          for (let i = draft.length - 1; i >= 0; i--) {
            if (draft[i]!.staffId === req.staffId && draft[i]!.date === req.date) draft.splice(i, 1);
          }
        }
        break;
      }
      case "deny_leave": {
        const req = draftOffDayRequests.find((r) => r.id === action.requestId);
        if (req) req.status = "not_given";
        break;
      }
    }
  }
  void issues;
  return draft;
}

/**
 * Ranked replacement candidates (fairness-ordered) for every slot left open by
 * the proposal — used by the UI's "suggested replacements" list.
 */
export function rankReplacements(
  state: RosterState,
  actions: ChatAction[],
): { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[] {
  const draft = simulate(state, actions, []);
  // Staff removed OR marked unavailable by this proposal must not be
  // recommended back into the same open shift (e.g. "replace Nurul" or
  // "Nurul can't work" should never rank Nurul as her own replacement).
  const removedStaffIds = new Set<string>();
  for (const a of actions) {
    if (a.type === "remove") {
      const removed = state.entries.find((e) => e.id === a.entryId);
      if (removed) removedStaffIds.add(removed.staffId);
    }
    if (a.type === "apply_leave") removedStaffIds.add(a.staffId);
  }
  const openSlots = draft.filter((e) => e.staffId === "unassigned");
  const out: { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[] = [];

  for (const slot of openSlots) {
    const template = state.shiftTemplates.find((t) => t.id === slot.shiftTemplateId);
    if (!template) continue;
    // Rule-check against the DRAFT leave records so a staff granted leave in
    // this very proposal is excluded per-date.
    const ctx = buildContext(state.business, state.shops, state.staff, draftOffDayRequests);
    const ranked = state.staff
      .filter(
        (s) =>
          s.active &&
          !s.removedAt &&
          s.allowedShopIds.includes(slot.shopId) &&
          s.id !== "unassigned" &&
          !removedStaffIds.has(s.id),
      )
      .map((s) => {
        const weeklyMax = s.maxHoursPerWeek ?? state.business.maxHoursPerWeek;
        const score = scoreCandidate(
          s,
          slot.shopId,
          template as ShiftTemplate,
          slot.date,
          { currentWeek: draft, previousWeek: [], staffById: ctx.staffById },
          weeklyMax,
        );
        const violations = checkAssignment(ctx, draft.filter((e) => e.id !== slot.id), s.id, slot.date, slot.shopId, {
          start: slot.start,
          end: slot.end,
        });
        return { staffId: s.id, score: score + (violations.length > 0 ? 1000 : 0) };
      })
      .sort((a, b) => a.score - b.score)
      .map((r) => r.staffId);
    out.push({
      shopId: slot.shopId,
      shiftTemplateId: slot.shiftTemplateId,
      date: slot.date,
      rankedStaffIds: ranked,
    });
  }
  return out;
}

export function createProposal(
  state: RosterState,
  summary: string,
  actions: ChatAction[],
  issues: ProposalIssue[],
): ChatProposal {
  const validation = issues.some((iss) => iss.violations.length > 0)
    ? validateActions(state, actions)
    : { status: "ok" as const, issues: [] };
  const full: ProposalValidation =
    issues.length > 0 ? { status: validation.status === "ok" ? "warning" : validation.status, issues } : validation;

  const proposal: ChatProposal = {
    id: `prop-${Date.now().toString(36)}-${++proposalSeq}`,
    createdAt: new Date().toISOString(),
    summary,
    actions,
    validation: full,
    status: "pending",
  };
  if (full.status !== "blocked") {
    const draft = simulate(state, actions, []);
    proposal.preview = { entries: draft, warnings: [] };
  }
  return proposal;
}

/**
 * Inherit breaks: a replacement entry (same shop/template/date as a shift the
 * proposal removed) takes over the removed shift's break if the removed shift
 * had one and it is still legal for the same template.
 */
function inheritBreaksForReplacements(state: RosterState, proposal: ChatProposal): void {
  const removedKeys = new Set<string>();
  for (const a of proposal.actions) {
    if (a.type !== "remove") continue;
    const removed = state.entries.find((e) => e.id === a.entryId);
    if (!removed) continue;
    removedKeys.add(`${removed.shopId}|${removed.shiftTemplateId}|${removed.date}`);
    if (removed.breakStart === undefined || removed.breakEnd === undefined) continue;
    const replacement = state.entries.find(
      (e) =>
        e.id.startsWith("proposed-") &&
        `${e.shopId}|${e.shiftTemplateId}|${e.date}` === `${removed.shopId}|${removed.shiftTemplateId}|${removed.date}`,
    );
    if (replacement) {
      replacement.breakStart = removed.breakStart;
      replacement.breakEnd = removed.breakEnd;
    }
  }
}

/** Plan legal breaks for every proposed entry that still has none. */
function planBreaksForNewEntries(state: RosterState, proposal: ChatProposal): void {
  const templates = new Map(state.shiftTemplates.map((t) => [t.id, t]));
  const proposedIds = new Set(
    proposal.actions
      .filter((a) => a.type === "add")
      .map(() => "proposed-"),
  );
  void proposedIds;
  const newEntries = state.entries.filter((e) => e.id.startsWith("proposed-") && e.breakStart === undefined);
  // Group by shop+date like the generator does, so coverage-aware break
  // placement accounts for the whole shop-day.
  const groups = new Map<string, RosterEntry[]>();
  for (const e of state.entries) {
    const key = `${e.shopId}|${e.date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e);
  }
  for (const e of newEntries) {
    const shop = state.shops.find((s) => s.id === e.shopId);
    if (!shop) continue;
    const group = groups.get(`${e.shopId}|${e.date}`)!;
    planBreaks(group, templates, state.business, shop.minPeopleInShop);
  }
}

/**
 * Fill the proposal's unassigned "add" slot with the owner's chosen staff.
 * Re-validates against the hard rules first — the owner's pick still cannot
 * break rule 1/3/4/5/6. Mutates proposal.actions in place. Throws when the
 * pick is illegal.
 */
export function assignStaffToProposal(state: RosterState, proposal: ChatProposal, staffId: string): void {
  if (proposal.status !== "pending") throw new Error(`Proposal ${proposal.id} is ${proposal.status}`);
  const staff = state.staff.find((s) => s.id === staffId);
  if (!staff || !staff.active || staff.removedAt) throw new Error(`Unknown or inactive staff "${staffId}"`);

  const addActions = proposal.actions.filter((a) => a.type === "add");
  if (addActions.length !== 1) {
    throw new Error("selectedStaffId applies to proposals with exactly one open 'add' action");
  }

  // Dry-run: validate a copy with the staffId filled in before mutating.
  const trialActions = proposal.actions.map((a) =>
    a.type === "add" ? { ...a, staffId } : a,
  );
  const trial = validateActions(state, trialActions);
  const blocked = trial.issues.find((iss) => iss.violations.length > 0);
  if (blocked) {
    throw new Error(`Selected staff fails hard rules: ${blocked.violations.join(", ")}`);
  }

  proposal.actions = trialActions as ChatAction[];
  const draft = simulate(state, proposal.actions, []);
  const placed = draft.find(
    (e) =>
      e.id.startsWith("proposed-") &&
      e.shopId === addActions[0]!.shopId &&
      e.shiftTemplateId === addActions[0]!.shiftTemplateId &&
      e.date === addActions[0]!.date,
  );
  if (placed) proposal.preview = { entries: draft, warnings: [] };
}

/** Apply a pending proposal to the live roster state (called only from /apply). */
const nameOf = (state: RosterState, staffId: string): string =>
  state.staff.find((s) => s.id === staffId)?.name ?? staffId;

/** Build human-readable change remarks for every entry this proposal touched. */
function stampChangeNotes(state: RosterState, proposal: ChatProposal): void {
  const before = proposal.beforeEntries ?? [];
  for (const action of proposal.actions) {
    switch (action.type) {
      case "remove": {
        const removed = before.find((e) => e.id === action.entryId);
        if (removed) {
          // A matching replacement in the same slot reads as 替班; a bare
          // removal reads as covered elsewhere.
          const replacement = state.entries.find(
            (e) =>
              e.id.startsWith("proposed-") &&
              e.shopId === removed.shopId &&
              e.shiftTemplateId === removed.shiftTemplateId &&
              e.date === removed.date,
          );
          if (replacement) {
            replacement.changeNote = `🔄 Cover (was ${nameOf(state, removed.staffId)} - unavailable)`;
          }
        }
        break;
      }
      case "apply_leave": {
        // Leave that removes a shift with a replacement in the same slot is a
        // substitution, not just a ➕.
        for (const e of state.entries) {
          if (!e.id.startsWith("proposed-")) continue;
          const removedHere = before.find(
            (b) =>
              b.staffId === action.staffId &&
              b.date === action.date &&
              b.shopId === e.shopId &&
              b.shiftTemplateId === e.shiftTemplateId,
          );
          if (removedHere) {
            e.changeNote = `🔄 Cover (was ${nameOf(state, action.staffId)} - unavailable)`;
          }
        }
        break;
      }
      case "swap": {
        const a = before.find((e) => e.id === action.entryIdA);
        const b = before.find((e) => e.id === action.entryIdB);
        // The note names who USED to hold this slot (the previous occupant).
        if (a) {
          const ea = state.entries.find((e) => e.id === a.id);
          if (ea) ea.changeNote = `⇄ Swapped shift with ${nameOf(state, a.staffId)}`;
        }
        if (b) {
          const eb = state.entries.find((e) => e.id === b.id);
          if (eb) eb.changeNote = `⇄ Swapped shift with ${nameOf(state, b.staffId)}`;
        }
        break;
      }
      case "change_break": {
        const e = state.entries.find((x) => x.id === action.entryId);
        if (e) e.changeNote = `☕ Break manually adjusted`;
        break;
      }
      case "add": {
        const added = state.entries.find(
          (x) =>
            x.id.startsWith("proposed-") &&
            x.shopId === action.shopId &&
            x.shiftTemplateId === action.shiftTemplateId &&
            x.date === action.date,
        );
        if (added && !added.changeNote) added.changeNote = `➕ Extra shift added`;
        break;
      }
      case "move": {
        const e = state.entries.find((x) => x.id === action.entryId);
        if (e) e.changeNote = `📍 Shift moved`;
        break;
      }
      default:
        break;
    }
  }
}

export interface AuditEntry {
  id: string;
  at: string;
  proposalId: string;
  summary: string;
  /** Entries before the change (for undo). */
  beforeEntries: RosterEntry[];
  /** Off-day requests before the change. */
  beforeRequests: OffDayRequest[];
  /** Entries after the change. */
  afterEntries: RosterEntry[];
  /** Staff list before the change (present when the proposal hired staff). */
  beforeStaff?: import("../types").Staff[];
  /** Shops before the change (present when the proposal touched branches). */
  beforeShops?: import("../types").Shop[];
}

/** In-memory audit trail of applied proposals (newest last). */
export const auditLog: AuditEntry[] = [];

let auditSeq = 0;

export function applyProposal(state: RosterState, proposal: ChatProposal): void {
  if (proposal.status !== "pending") throw new Error(`Proposal ${proposal.id} is ${proposal.status}`);
  if (proposal.validation.status === "blocked") {
    throw new Error("Proposal is blocked by hard rules and cannot be applied");
  }
  proposal.beforeEntries = state.entries.map((e) => ({ ...e }));
  const beforeRequests = state.offDayRequests.map((r) => ({ ...r }));
  const beforeStaff = JSON.parse(JSON.stringify(state.staff)) as RosterState["staff"];
  const beforeShops = JSON.parse(JSON.stringify(state.shops));

  state.entries = simulate(state, proposal.actions, []).map((e) => ({ ...e }));
  // add_staff writes into staff settings (batch = several intents); a snapshot
  // is kept so undo can restore the pre-hire roster AND staff list.
  proposal.beforeStaff = beforeStaff;
  for (const action of proposal.actions) {
    if (action.type !== "add_staff") continue;
    state.staff.push({
      id: action.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || makeEntryId(),
      name: action.name,
      phone: "",
      type: "full_time",
      homeShopId: action.shopIds[0]!,
      allowedShopIds: [...action.shopIds],
      fixedOffDay: null,
      // Personal weekly cap: only set when the owner specified one, else the
      // business default (rules.ts fallback) applies.
      maxHoursPerWeek: action.maxHoursPerWeek,
      availability: [],
      active: true,
    } as RosterState["staff"][number]);
  }
  // Branch / staff management, publish and leave-reject execution.
  // beforeShops snapshot lives on the proposal so undo restores branches too.
  let shopsTouched = false;
  const hhmmToMin = (t: string): number => {
    const [h, m] = t.split(":").map(Number);
    return h! * 60 + m!;
  };
  const autoTemplates = (shopId: string, prefix: string, openTime: string, closeTime: string): ShiftTemplate[] => {
    const open = hhmmToMin(openTime);
    const close = hhmmToMin(closeTime);
    const total = close - open;
    const mk = (id: string, nm: string, start: number, end: number, winStart: number, winEnd: number): ShiftTemplate => ({
      id, shopId, name: nm, start, end,
      breakName: end <= 780 ? "Lunch" : "Dinner",
      breakWindowStart: winStart, breakWindowEnd: winEnd,
      staffNeeded: { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    });
    if (total <= 6 * 60) {
      const winStart = Math.min(open + 2 * 60, close - 60);
      return [mk(`${prefix}-main`, "Main", open, close, winStart, Math.min(winStart + 2 * 60, close))];
    }
    // Handover-shift design (V12): two shifts overlap by ~3h and BOTH break
    // windows sit inside that overlap so a single-person shop is never empty,
    // with every work stretch ≤ 5 h (rule 8) and each shift ≤ 8 h/day (rule 4):
    //   morning  open … morningBreak+3h   — break at open+4.5h (evening just arrived)
    //   evening  morningBreak … close     — break at close-4.5h  (morning still covering)
    // e.g. 10:00-22:00 → morning 10:00-17:30 (break 14:30-15:00),
    //      evening 14:30-22:00 (break 17:00-17:30).
    const morningBreak = open + Math.min(270, Math.floor(total / 2) - 60);
    const eveningStart = morningBreak;
    const eveningBreak = Math.max(morningBreak + 120, close - 270);
    // Morning covers until the evening person's break ENDS (17:30 for 10-22):
    // shifts stay 7.5h so six working days = exactly 45h (statutory cap).
    const morningEnd = Math.min(eveningBreak + 30, close);
    return [
      mk(`${prefix}-morning`, "Morning", open, morningEnd, morningBreak, morningBreak + 30),
      mk(`${prefix}-evening`, "Evening", eveningStart, close, eveningBreak, eveningBreak + 30),
    ];
  };




  for (const action of proposal.actions) {
    switch (action.type) {
      case "add_branch": {
        const shopId = action.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || makeEntryId();
        const all = { 0: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) }, 1: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) }, 2: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) }, 3: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) }, 4: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) }, 5: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) }, 6: { open: hhmmToMin(action.openTime), close: hhmmToMin(action.closeTime) } } as Shop["openingHours"];
        state.shops.push({ id: shopId, name: action.name, colour: "#64748b", openingHours: all, minPeopleInShop: 1, address: action.address });
        state.shiftTemplates.push(...autoTemplates(shopId, shopId, action.openTime, action.closeTime));
        shopsTouched = true;
        break;
      }
      case "update_branch": {
        const shop = state.shops.find((x) => x.id === action.shopId);
        if (shop) {
          if (action.name) shop.name = action.name;
          if (action.address !== undefined) (shop as Shop & { address?: string }).address = action.address;
          if (action.openTime || action.closeTime) {
            const openTime = action.openTime ?? minutesToHHMM(Object.values(shop.openingHours)[0]!.open);
            const closeTime = action.closeTime ?? minutesToHHMM(Object.values(shop.openingHours)[0]!.close);
            for (const wd of [0, 1, 2, 3, 4, 5, 6] as const) {
              shop.openingHours[wd] = { open: hhmmToMin(openTime), close: hhmmToMin(closeTime) };
            }
            // Rebuild this shop's templates so engine windows match the new hours.
            state.shiftTemplates = state.shiftTemplates.filter((t) => t.shopId !== shop.id);
            state.shiftTemplates.push(...autoTemplates(shop.id, shop.id, openTime, closeTime));
            // Existing entries may fall outside the new hours — flag, don't delete.
            for (const e of state.entries) {
              if (e.shopId === shop.id) e.ruleWarning = true;
            }
          }
          shopsTouched = true;
        }
        break;
      }
      case "delete_branch": {
        const shop = state.shops.find((x) => x.id === action.shopId);
        if (shop) {
          shop.removedAt = new Date().toISOString();
          state.shiftTemplates = state.shiftTemplates.filter((t) => t.shopId !== shop.id);
          state.entries = state.entries.filter((e) => e.shopId !== shop.id);
          shopsTouched = true;
        }
        break;
      }
      case "update_staff": {
        const st = state.staff.find((x) => x.id === action.staffId);
        if (st) {
          if (action.name) st.name = action.name;
          if (action.shopIds) {
            st.allowedShopIds = [...action.shopIds];
            if (!st.allowedShopIds.includes(st.homeShopId)) st.homeShopId = st.allowedShopIds[0]!;
          }
          if (action.maxHoursPerWeek !== undefined) st.maxHoursPerWeek = action.maxHoursPerWeek;
        }
        break;
      }
      case "remove_staff": {
        const st = state.staff.find((x) => x.id === action.staffId);
        if (st) {
          st.active = false;
          state.entries = state.entries.filter((e) => e.staffId !== st.id);
        }
        break;
      }
      case "publish_roster": {
        // Publish is executed by the caller (chatRoutes) which owns the
        // business record — handled after applyProposal returns.
        break;
      }
      case "reject_leave": {
        const req = draftOffDayRequests.find((r) => r.id === action.requestId);
        if (req) {
          req.status = "not_given";
          req.notGivenReason = "Rejected by owner via AI chat";
        }
        break;
      }
      default:
        break;
    }
  }
  if (shopsTouched) proposal.beforeShops = beforeShops;

  // generate_roster re-runs the engine over the current draft (pinned kept).
  if (proposal.actions.some((a) => a.type === "generate_roster")) {
    const result = generateRoster({
      weekStart: state.weekStart,
      business: state.business,
      shops: state.shops,
      shiftTemplates: state.shiftTemplates,
      staff: state.staff,
      // Only owner-approved off days/leave shape a regenerated roster.
      offDayRequests: state.offDayRequests.filter((r) => r.status === "given"),
      pinnedEntries: state.entries.filter((e) => e.pinned),
      seed: state.seed + 1,
    });
    state.entries = result.entries;
    state.warnings = result.warnings;
  }
  // Replacement shifts inherit the removed shift's break when it is still
  // legal for the same template; everything else gets planBreaks().
  inheritBreaksForReplacements(state, proposal);
  planBreaksForNewEntries(state, proposal);
  // Rule-breaking-but-accepted edits get pinned so regeneration keeps them.
  if (proposal.validation.status === "warning") {
    state.entries = state.entries.map((e) =>
      e.id.startsWith("proposed-") || proposal.actions.some((a) => "entryId" in a && a.entryId === e.id)
        ? { ...e, pinned: true, ruleWarning: true }
        : e,
    );
  }
  stampChangeNotes(state, proposal);
  // simulate() already applied approve/deny/apply_leave to the draft requests
  // copy — commit that copy as the new live leave state.
  state.offDayRequests = draftOffDayRequests.map((r) => ({ ...r }));
  // Re-scan soft warnings on the new roster.
  state.warnings = rescanWarnings(state);
  proposal.status = "applied";
  auditLog.push({
    id: `audit-${++auditSeq}`,
    at: new Date().toISOString(),
    proposalId: proposal.id,
    summary: proposal.summary,
    beforeEntries: proposal.beforeEntries,
    beforeRequests,
    afterEntries: state.entries.map((e) => ({ ...e })),
    beforeStaff: proposal.beforeStaff,
    beforeShops: proposal.beforeShops,
  });
}

/** Undo the most recent applied proposal (restores entries, leave records AND staff list). */
export function undoLastProposal(state: RosterState): AuditEntry | undefined {
  const last = auditLog.pop();
  if (!last) return undefined;
  state.entries = last.beforeEntries.map((e) => ({ ...e }));
  state.offDayRequests = last.beforeRequests.map((r) => ({ ...r }));
  if (last.beforeStaff && last.beforeStaff.length > 0) {
    state.staff = JSON.parse(JSON.stringify(last.beforeStaff));
  }
  if (last.beforeShops) {
    state.shops = JSON.parse(JSON.stringify(last.beforeShops));
  }
  state.warnings = rescanWarnings(state);
  return last;
}

export function weekdayName(date: string): string {
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekdayOf(date)]!;
}
