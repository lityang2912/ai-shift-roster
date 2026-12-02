// In-memory roster store for the chat demo: one generated week, replaceable
// later by Supabase-backed state without changing the chat module's API.

import type {
  BusinessRules,
  OffDayRequest,
  RosterEntry,
  ShiftTemplate,
  Shop,
  Staff,
  Warning,
} from "../types";
import { generateRoster } from "../generate";
import { buildContext, checkFullRoster } from "../rules";
import { SAMPLE_WEEK_START, sampleBusinessRules, sampleOffDayRequests, sampleShiftTemplates, sampleShops, sampleStaff } from "../sampleData";

export interface RosterState {
  weekStart: string;
  business: BusinessRules;
  shops: Shop[];
  shiftTemplates: ShiftTemplate[];
  staff: Staff[];
  offDayRequests: OffDayRequest[];
  entries: RosterEntry[];
  warnings: Warning[];
  seed: number;
}

export function createRosterState(seed = 42): RosterState {
  const result = generateRoster({
    weekStart: SAMPLE_WEEK_START,
    business: sampleBusinessRules,
    shops: sampleShops,
    shiftTemplates: sampleShiftTemplates,
    staff: sampleStaff,
    offDayRequests: sampleOffDayRequests,
    seed,
  });
  return {
    weekStart: SAMPLE_WEEK_START,
    business: sampleBusinessRules,
    shops: sampleShops,
    shiftTemplates: sampleShiftTemplates,
    staff: sampleStaff,
    offDayRequests: sampleOffDayRequests,
    entries: result.entries,
    warnings: result.warnings,
    seed,
  };
}

/** Re-run the soft checks over the current entries (hours, rest days, gaps, breaks). */
export function rescanWarnings(state: RosterState): Warning[] {
  const ctx = buildContext(state.business, state.shops, state.staff, state.offDayRequests);
  return checkFullRoster(ctx, state.entries, state.weekStart);
}

export function findEntry(state: RosterState, entryId: string): RosterEntry | undefined {
  return state.entries.find((e) => e.id === entryId);
}

export function makeEntryId(): string {
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
