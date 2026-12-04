// Domain types for the ShiftCover rule engine.
// Pure data — no DB or framework dependencies — so it can be reused by
// API routes, the AI chat validator, and tests.

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday ... 6 = Saturday (JS Date convention)

/** Minutes from midnight, e.g. 9:00 = 540. */
export type MinuteOfDay = number;

export type StaffType = "full_time" | "part_time";

export type ShopId = string;
export type StaffId = string;
export type ShiftTemplateId = string;

export interface BusinessRules {
  maxHoursPerDay: number; // 8
  maxHoursPerWeek: number; // 45
  maxSpreadOverHours: number; // 10 (start to end incl. breaks)
  breakRequiredAfterHours: number; // 5
  mealBreakMinutes: number; // 30
  minRestGapHours: number; // 10
  restDaysPerWeek: number; // 1
  offdayRequestsPerWeek: number; // 1
  /** Off-day request deadline: weekday (0=Sun..6=Sat) + time, for the NEXT week. */
  offdayDeadline: { weekday: Weekday; time: MinuteOfDay }; // Thursday 23:59
}

export interface Shop {
  id: ShopId;
  name: string;
  colour: string;
  /** Street address (optional; shown in branch management). */
  address?: string;
  /** Opening hours per weekday; a shift must fit inside its shop's opening window. */
  openingHours: Record<Weekday, { open: MinuteOfDay; close: MinuteOfDay }>;
  /** Every 30-min slot must have at least this many people working (not on break). */
  minPeopleInShop: number;
  /** Overtime shop: hours worked here are excluded from daily/weekly hour caps. */
  ot?: boolean;
  /** Rule overrides inherited from business level. */
  rules?: Partial<BusinessRules>;
  removedAt?: string | null;
}

export interface ShiftTemplate {
  id: ShiftTemplateId;
  shopId: ShopId;
  name: string; // "Morning", "Evening"
  start: MinuteOfDay;
  end: MinuteOfDay;
  breakName: string; // "Lunch", "Dinner"
  breakWindowStart: MinuteOfDay;
  breakWindowEnd: MinuteOfDay;
  /** staff needed per weekday (0=Sun..6=Sat). */
  staffNeeded: Record<Weekday, number>;
  /** Per-date overrides (scope = once). Checked before staffNeeded[weekday]. */
  dateOverrides?: Record<string /* ISO date */, number>;
}

export interface Staff {
  id: StaffId;
  name: string;
  phone: string;
  type: StaffType;
  homeShopId: ShopId;
  /** Shops this staff may work at. */
  allowedShopIds: ShopId[];
  /** 0 = none (JS weekday convention). */
  fixedOffDay?: Weekday | null;
  /** Personal weekly max override (part-timer), else falls back to business rule. */
  maxHoursPerWeek?: number;
  /** Unavailable time windows. `weekday` set = recurring; `date` set = one-off. */
  availability: StaffAvailability[];
  active: boolean;
  removedAt?: string | null;
}

export interface StaffAvailability {
  weekday?: Weekday; // recurring weekly unavailability
  date?: string; // ISO yyyy-mm-dd, one-off
  from: MinuteOfDay;
  to: MinuteOfDay;
  validFrom?: string; // ISO date, inclusive
  validTo?: string; // ISO date, inclusive
}

export type OffDayRequestStatus = "requested" | "given" | "not_given" | "cancelled";

/** F9 leave reason categories. */
export const LEAVE_REASONS = ["Sick/MC", "Emergency", "Annual leave", "Family", "Transport", "Other"] as const;
export type LeaveReason = (typeof LEAVE_REASONS)[number];

export interface LeaveAttachment {
  id: string;
  fileName: string;
  mimeType: string; // jpg/png/pdf only
  size: number; // bytes, max 5 MB
  /** Relative path under data/attachments (private; served to the owner only via signed short-lived token). */
  storagePath: string;
  uploadedAt: string;
}

/**
 * "offday": staff asks for a day off on ANY date (no shift needed).
 * "leave":  staff asks to be excused from one of THEIR SHIFTS, at least one
 *           day before it. Both wait for the owner's approval.
 * Older records without `kind` are treated as "offday".
 */
export type OffDayRequestKind = "offday" | "leave";

export interface OffDayRequest {
  id: string;
  kind?: OffDayRequestKind;
  staffId: StaffId;
  weekStart: string; // ISO Monday
  date: string; // ISO date requested off
  note?: string;
  /** F9 reason category (Sick/MC, Emergency, …). */
  reason?: LeaveReason;
  status: OffDayRequestStatus;
  notGivenReason?: string;
  /** V11: when not given, the engine-proposed alternative off day (or null). */
  alternativeDate?: string | null;
  /** F9: MC/letter files. Private: only the owner can fetch them. */
  attachments?: LeaveAttachment[];
  /** Owner's approved cover choice: who takes over that day (staff name or "Owner"). */
  cover?: string;
}

export type EntryStatus = "normal" | "on_leave" | "replacement";

export interface RosterEntry {
  id: string;
  staffId: StaffId;
  shopId: ShopId;
  shiftTemplateId: ShiftTemplateId;
  date: string; // ISO yyyy-mm-dd
  start: MinuteOfDay;
  end: MinuteOfDay;
  breakStart?: MinuteOfDay;
  breakEnd?: MinuteOfDay;
  status: EntryStatus;
  pinned: boolean;
  ruleWarning: boolean;
  /** How this entry came to differ from the generated roster (AI/manual edits). */
  changeNote?: string;
  /** Set when this slot is open because THIS staff's leave was approved (owner-facing traceability). */
  leaveByStaffId?: StaffId | null;
}

export interface Warning {
  code:
    | "SHORT_STAFFED"
    | "COVERAGE_BELOW_MIN"
    | "HOURS_OVER_WEEKLY"
    | "HOURS_OVER_DAILY"
    | "SPREAD_OVER_LIMIT"
    | "REST_GAP_VIOLATION"
    | "REST_DAYS_VIOLATION"
    | "BREAK_VIOLATION"
    | "OFFDAY_CONFLICT"
    | "OT_REQUIRES_DAY_SHIFT"
    | "UNAVAILABLE_CONFLICT"
    | "FIXED_OFF_DAY"
    | "NOT_ALLOWED_SHOP"
    | "DOUBLE_BOOKED";
  message: string;
  staffId?: StaffId;
  shopId?: ShopId;
  date?: string;
  slot?: string; // "12:00-12:30"
}

export interface GenerateResult {
  entries: RosterEntry[];
  warnings: Warning[];
  /** Off-day requests that could not be honoured, with the reason. */
  ungivenOffDays: { requestId: string; staffId: StaffId; date: string; reason: string }[];
  seed: number;
  weekStart: string;
}

export interface GenerateInput {
  weekStart: string; // ISO Monday of the roster week
  business: BusinessRules;
  shops: Shop[];
  shiftTemplates: ShiftTemplate[];
  staff: Staff[];
  offDayRequests: OffDayRequest[]; // status "requested" or "given" for this week
  /** Pre-placed entries that must be kept (pinned). */
  pinnedEntries?: RosterEntry[];
  seed: number;
}
