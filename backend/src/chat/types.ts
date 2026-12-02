// AI Chat module types: proposal → validation → apply.
// The AI never edits the roster directly. It returns structured intents that
// are validated against Lit Yang's hard rules (rules.ts) and only applied
// after the owner taps Apply.

import type { RosterEntry, StaffId, ShopId, ShiftTemplateId, Warning } from "../types";

/** One proposed roster change, expressed as a resolved intent (ids filled in by the resolver). */
export type ChatAction =
  | { type: "move"; entryId: string; toShopId?: ShopId; toShiftTemplateId?: ShiftTemplateId; date?: string }
  | { type: "swap"; entryIdA: string; entryIdB: string }
  | { type: "remove"; entryId: string }
  | { type: "add"; shopId: ShopId; shiftTemplateId: ShiftTemplateId; date: string; staffId?: StaffId }
  | { type: "change_break"; entryId: string; breakStart?: number | null; breakEnd?: number | null }
  /** Owner-granted leave ("Ali 明天拿 MC"): one staff, one date. */
  | { type: "apply_leave"; staffId: StaffId; date: string; reason?: string }
  /** Hire one or more staff (batch = several of these in one proposal). */
  | { type: "add_staff"; name: string; shopIds: ShopId[]; maxHoursPerWeek?: number }
  /** Re-run the scheduling engine for the current draft week. */
  | { type: "generate_roster" }
  /** Open a new branch; shift templates are auto-generated from opening hours. */
  | { type: "add_branch"; name: string; address?: string; openTime: string; closeTime: string }
  /** Update an existing branch's name/hours/address. */
  | { type: "update_branch"; shopId: ShopId; name?: string; address?: string; openTime?: string; closeTime?: string }
  /** Remove a branch (soft-delete; blocked if staff are still assigned). */
  | { type: "delete_branch"; shopId: ShopId }
  /** Amend a staff member's name / shops / weekly cap. */
  | { type: "update_staff"; staffId: StaffId; name?: string; shopIds?: ShopId[]; maxHoursPerWeek?: number }
  /** Deactivate a staff member (kept in records, excluded from scheduling). */
  | { type: "remove_staff"; staffId: StaffId }
  /** Publish the current draft roster to the staff portal. */
  | { type: "publish_roster" }
  /** Refuse a pending off-day request (engine records the reason). */
  | { type: "reject_leave"; requestId: string }
  | { type: "approve_leave"; requestId: string } // approved leave → suggests ranked replacements
  | { type: "deny_leave"; requestId: string };

export interface ChatProposal {
  id: string;
  createdAt: string;
  /** Human-readable summary of what this proposal would do (any language). */
  summary: string;
  actions: ChatAction[];
  /** Rule check result: OK only if every action passes every hard rule. */
  validation: ProposalValidation;
  /** Draft of the roster after applying (only present when validation.status === "ok" or "warning"). */
  preview?: { entries: RosterEntry[]; warnings: Warning[] };
  status: "pending" | "applied" | "rejected" | "expired";
  /** Snapshot of the entries before apply (set by applyProposal, for undo). */
  beforeEntries?: RosterEntry[];
  /** Snapshot of the staff list before apply (set when the proposal hires staff). */
  beforeStaff?: import("../types").Staff[];
  /** Snapshot of the shops before apply (set when the proposal touches branches). */
  beforeShops?: import("../types").Shop[];
}

export interface ProposalValidation {
  status: "ok" | "blocked" | "warning";
  /** Per-action findings; empty when everything is legal. */
  issues: ProposalIssue[];
}

export interface ProposalIssue {
  actionIndex: number;
  /** Message in English for logs + preview UI. */
  message: string;
  /** Hard-rule violations (from rules.ts) that block the action. */
  violations: Warning["code"][];
  /** Soft warnings that still allow Apply (shown with a ⚠ chip). */
  softWarnings: string[];
}

/** What the chat endpoint returns to the frontend. */
export interface ChatResponse {
  reply: string;
  proposal?: ChatProposal;
  /** Ranked replacement candidates for open shifts (fairness-ordered). */
  suggestions?: ReplacementSuggestion[];
  roster?: RosterSnapshot;
  /** WhatsApp-formatted weekly roster, when the owner asked for an export. */
  whatsappText?: string;
}

export interface ReplacementSuggestion {
  shopId: ShopId;
  shiftTemplateId: ShiftTemplateId;
  date: string;
  rankedStaffIds: StaffId[];
}

export interface RosterSnapshot {
  weekStart: string;
  entries: RosterEntry[];
  warnings: Warning[];
}

export interface ChatHistoryTurn {
  role: "user" | "assistant";
  content: string;
}
