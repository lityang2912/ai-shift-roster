// Hard rules (§4 of the spec). Never broken automatically — used by
// generate, manual edit, and replacement suggestions alike.
//
// Rules implemented:
//  1. One shop+shift per staff per day (unique staff+date)
//  2. Only at shops in the staff's allowed list
//  3. Not on fixed off day / given off-day request / approved leave / unavailable times
//  4. Daily hours ≤ max; spread-over ≤ max
//  5. Weekly hours ≤ max (personal override wins), counted across all shops
//  6. Rest gap ≥ min, checked across shops
//  7. Rest days per week met
//  8. Break inside window, no work stretch over `breakRequiredAfterHours`
//  9. Leave = whole day (handled by the leave flow, not this module)

import type {
  BusinessRules,
  OffDayRequest,
  RosterEntry,
  Shop,
  Staff,
  StaffAvailability,
  Warning,
} from "./types";
import {
  addDays,
  datesOfWeek,
  hoursBetween,
  minutesToHHMM,
  mondayOf,
  overlap,
  weekdayOf,
} from "./time";

export interface RuleContext {
  business: BusinessRules;
  staffById: Map<string, Staff>;
  shopById: Map<string, Shop>;
  /** Given/requested off days honoured for this week: staffId -> set of ISO dates. */
  givenOffDays: Map<string, Set<string>>;
  /** Staff ids with approved leave, -> set of ISO dates. */
  onLeave: Map<string, Set<string>>;
}

export function buildContext(
  business: BusinessRules,
  shops: Shop[],
  staff: Staff[],
  offDayRequests: OffDayRequest[],
): RuleContext {
  const givenOffDays = new Map<string, Set<string>>();
  for (const req of offDayRequests) {
    if (req.status === "requested" || req.status === "given") {
      if (!givenOffDays.has(req.staffId)) givenOffDays.set(req.staffId, new Set());
      givenOffDays.get(req.staffId)!.add(req.date);
    }
  }
  return {
    business,
    staffById: new Map(staff.map((s) => [s.id, s])),
    shopById: new Map(shops.map((s) => [s.id, s])),
    givenOffDays,
    onLeave: new Map(),
  };
}


/** OT-shop hours don't count toward daily/weekly caps (Shop C = overtime by policy). */
function isOtEntry(ctx: RuleContext, e: { shopId: string }): boolean {
  return ctx.shopById.get(e.shopId)?.ot === true;
}

function availabilityBlocks(av: StaffAvailability, date: string): boolean {
  if (av.validFrom && date < av.validFrom) return false;
  if (av.validTo && date > av.validTo) return false;
  if (av.date) return av.date === date;
  if (av.weekday !== undefined) return av.weekday === weekdayOf(date);
  return false;
}

/** Minutes of [shiftStart, shiftEnd) that fall inside an unavailable window. */
export function unavailableOverlapMinutes(
  staff: Staff,
  date: string,
  shiftStart: number,
  shiftEnd: number,
): number {
  let total = 0;
  for (const av of staff.availability ?? []) {
    if (!availabilityBlocks(av, date)) continue;
    total += overlap(shiftStart, shiftEnd, av.from, av.to);
  }
  return total;
}

/**
 * Check whether ONE candidate assignment (staff, date, shop, shift) is legal
 * given the entries already scheduled. Returns violation codes; empty = allowed.
 */
export function checkAssignment(
  ctx: RuleContext,
  existing: RosterEntry[],
  staffId: string,
  date: string,
  shopId: string,
  shift: { start: number; end: number; breakStart?: number; breakEnd?: number },
): Warning["code"][] {
  const violations: Warning["code"][] = [];
  const staff = ctx.staffById.get(staffId);
  if (!staff || !staff.active || staff.removedAt) return ["DOUBLE_BOOKED"];

  // Rule 2: allowed shops only.
  if (!staff.allowedShopIds.includes(shopId)) violations.push("NOT_ALLOWED_SHOP");

  // Rule 3: fixed off day.
  if (staff.fixedOffDay !== undefined && staff.fixedOffDay !== null && staff.fixedOffDay === weekdayOf(date)) {
    violations.push("FIXED_OFF_DAY");
  }
  // Rule 3: honoured off-day request.
  if (ctx.givenOffDays.get(staffId)?.has(date)) violations.push("OFFDAY_CONFLICT");
  // Rule 3: approved leave.
  if (ctx.onLeave.get(staffId)?.has(date)) violations.push("OFFDAY_CONFLICT");
  // Rule 3: unavailable times — any overlap blocks.
  if (unavailableOverlapMinutes(staff, date, shift.start, shift.end) > 0) {
    violations.push("UNAVAILABLE_CONFLICT");
  }

  const sameDay = existing.filter((e) => e.staffId === staffId && e.date === date);
  const candidateIsOt = ctx.shopById.get(shopId)?.ot === true;

  // Rule 1: one shift per staff per day — EXCEPT an OT-shop shift may be a
  // second shift on the same day (day shift + evening OT, no overlap, uncapped
  // hours). Any non-OT same-day entry still blocks, and two OT shifts clash too.
  if (sameDay.length > 0) {
    if (!candidateIsOt || sameDay.some((e) => ctx.shopById.get(e.shopId)?.ot === true)) {
      violations.push("DOUBLE_BOOKED");
    }
  }

  // Rule 4: daily hours (including this shift).
  const dailyMinutes = sameDay
    .filter((e) => !isOtEntry(ctx, e))
    .reduce((sum, e) => sum + (e.end - e.start), 0) + (candidateIsOt ? 0 : shift.end - shift.start);
  if (hoursBetween(0, dailyMinutes) > ctx.business.maxHoursPerDay) violations.push("HOURS_OVER_DAILY");

  // Rule 4: spread-over — span from earliest start to latest end across NON-OT
  // shifts only (OT evenings are uncapped by policy; their later hours shouldn't
  // make the day shift itself illegal).
  const nonOtSameDay = sameDay.filter((e) => !isOtEntry(ctx, e));
  if (!candidateIsOt || nonOtSameDay.length > 0) {
    const starts = nonOtSameDay.map((e) => e.start);
    const ends = nonOtSameDay.map((e) => e.end);
    if (!candidateIsOt) { starts.push(shift.start); ends.push(shift.end); }
    const spread = Math.max(...ends) - Math.min(...starts);
    if (hoursBetween(0, spread) > ctx.business.maxSpreadOverHours) violations.push("SPREAD_OVER_LIMIT");
  }

  // Rule 5: weekly hours across all shops (personal override wins).
  const weekStart = mondayOf(date);
  const weekDates = new Set(datesOfWeek(weekStart));
  const weeklyMinutes =
    existing
      .filter((e) => e.staffId === staffId && weekDates.has(e.date) && !isOtEntry(ctx, e))
      .reduce((sum, e) => sum + (e.end - e.start), 0) + (candidateIsOt ? 0 : shift.end - shift.start);
  const weeklyMax = staff.maxHoursPerWeek ?? ctx.business.maxHoursPerWeek;
  if (hoursBetween(0, weeklyMinutes) > weeklyMax + 1e-9) violations.push("HOURS_OVER_WEEKLY");

  // Rule 6: rest gap across shops — compare against the previous day's last end
  // and the next day's first start.
  const prevDate = addDays(date, -1);
  const nextDate = addDays(date, 1);
  const prevEnd = Math.max(
    0,
    ...existing
      .filter((e) => e.staffId === staffId && e.date === prevDate)
      .map((e) => e.end % 1440),
  );
  const nextStart = Math.min(
    Infinity,
    ...existing
      .filter((e) => e.staffId === staffId && e.date === nextDate)
      .map((e) => e.start),
  );
  const gapMin = ctx.business.minRestGapHours * 60;
  if (prevEnd > 0 && shift.start + 1440 - prevEnd < gapMin) violations.push("REST_GAP_VIOLATION");
  // Gap from this shift's end to tomorrow's start spans the rest of today plus
  // tomorrow's start offset (e.g. Fri morning end 930 → Sat evening start 930
  // is 1440-930+930 = 1440 min = 24 h, not 0).
  if (nextStart !== Infinity && 1440 - (shift.end % 1440) + nextStart < gapMin) {
    violations.push("REST_GAP_VIOLATION");
  }

  // Rule 8: break placement (only when a break is provided on this shift).
  if (shift.breakStart !== undefined && shift.breakEnd !== undefined) {
    if (!breakIsLegal(shift.start, shift.end, shift.breakStart, shift.breakEnd, ctx.business)) {
      violations.push("BREAK_VIOLATION");
    }
  }

  return violations;
}

/**
 * Rule 8: the break must sit inside the shift's break window, and the longest
 * work stretch around it must not exceed `breakRequiredAfterHours`.
 */
export function breakIsLegal(
  shiftStart: number,
  shiftEnd: number,
  breakStart: number,
  breakEnd: number,
  rules: BusinessRules,
): boolean {
  if (breakStart < shiftStart || breakEnd > shiftEnd || breakEnd <= breakStart) return false;
  const maxStretch = rules.breakRequiredAfterHours * 60;
  return shiftEnd - shiftStart <= maxStretch || (breakStart - shiftStart <= maxStretch && shiftEnd - breakEnd <= maxStretch);
}

/**
 * All legal break START times (in 30-min steps) for a shift, per rule 8's
 * example: Evening 15:30–22:00, window 16:00–18:00 → legal starts 16:30–17:30.
 */
export function legalBreakStarts(
  shiftStart: number,
  shiftEnd: number,
  windowStart: number,
  windowEnd: number,
  rules: BusinessRules,
): number[] {
  const result: number[] = [];
  const meal = rules.mealBreakMinutes;
  const maxStretch = rules.breakRequiredAfterHours * 60;
  const latestStartBefore = shiftStart + maxStretch; // break must begin before 5 h worked
  const earliestEndAfter = shiftEnd - maxStretch; // break must end after the last 5 h stretch starts
  for (let t = windowStart; t + meal <= windowEnd; t += 30) {
    if (t >= shiftStart && t + meal <= shiftEnd && t <= latestStartBefore && t + meal >= earliestEndAfter) {
      result.push(t);
    }
  }
  return result;
}

/** Aggregate warnings for a full set of entries (rest days, breaks, double bookings). */
export function checkFullRoster(
  ctx: RuleContext,
  entries: RosterEntry[],
  weekStart: string,
): Warning[] {
  const warnings: Warning[] = [];
  const byStaff = new Map<string, RosterEntry[]>();
  for (const e of entries) {
    if (!byStaff.has(e.staffId)) byStaff.set(e.staffId, []);
    byStaff.get(e.staffId)!.push(e);
  }

  for (const [staffId, list] of byStaff) {
    const staff = ctx.staffById.get(staffId);
    if (!staff) continue;

    // Rule 1: duplicates — but an OT shift + a regular shift on the same day is
    // the allowed day+evening-OT combo. Only flag same-kind duplicates.
    const perDayKind = new Map<string, { regular: number; ot: number }>();
    for (const e of list) {
      const kind = isOtEntry(ctx, e) ? "ot" : "regular";
      const key = `${e.staffId}|${e.date}`;
      const rec = perDayKind.get(key) ?? { regular: 0, ot: 0 };
      rec[kind === "ot" ? "ot" : "regular"]++;
      perDayKind.set(key, rec);
    }
    for (const e of list) {
      const rec = perDayKind.get(`${e.staffId}|${e.date}`)!;
      const kind = isOtEntry(ctx, e) ? "ot" : "regular";
      if (rec[kind] > 1) {
        warnings.push({
          code: "DOUBLE_BOOKED",
          message: `${staff.name} has more than one ${kind === "ot" ? "OT" : "regular"} shift on ${e.date}.`,
          staffId,
          date: e.date,
        });
      }
    }

    // Rule 5: weekly hours.
    const weeklyMinutes = list
      .filter((e) => !isOtEntry(ctx, e))
      .reduce((s, e) => s + (e.end - e.start), 0);
    const weeklyMax = staff.maxHoursPerWeek ?? ctx.business.maxHoursPerWeek;
    if (hoursBetween(0, weeklyMinutes) > weeklyMax + 1e-9) {
      warnings.push({
        code: "HOURS_OVER_WEEKLY",
        message: `${staff.name}: ${(weeklyMinutes / 60).toFixed(1)} h this week, over the ${weeklyMax} h max.`,
        staffId,
      });
    }

    // Rule 7: rest days.
    const workedWeekdays = new Set(list.map((e) => weekdayOf(e.date)));
    const restDays = 7 - workedWeekdays.size;
    if (restDays < ctx.business.restDaysPerWeek) {
      warnings.push({
        code: "REST_DAYS_VIOLATION",
        message: `${staff.name} has ${restDays} rest day(s), needs ${ctx.business.restDaysPerWeek}.`,
        staffId,
      });
    }

    // Rule 8: break legality per entry.
    for (const e of list) {
      if (e.breakStart === undefined || e.breakEnd === undefined) {
        if (hoursBetween(e.start, e.end) > ctx.business.breakRequiredAfterHours) {
          warnings.push({
            code: "BREAK_VIOLATION",
            message: `${staff.name} on ${e.date} has no break on a ${minutesToHHMM(e.start)}–${minutesToHHMM(e.end)} shift.`,
            staffId,
            date: e.date,
          });
        }
        continue;
      }
      if (!breakIsLegal(e.start, e.end, e.breakStart, e.breakEnd, ctx.business)) {
        warnings.push({
          code: "BREAK_VIOLATION",
          message: `${staff.name} on ${e.date}: break ${minutesToHHMM(e.breakStart)}–${minutesToHHMM(e.breakEnd)} breaks rule 8.`,
          staffId,
          date: e.date,
        });
      }
    }

    // Rule 6: rest gaps between consecutive days.
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      if (prev.date !== addDays(cur.date, -1)) continue;
      const gap = cur.start + 1440 - (prev.end % 1440);
      if (gap < ctx.business.minRestGapHours * 60) {
        warnings.push({
          code: "REST_GAP_VIOLATION",
          message: `${staff.name}: only ${(gap / 60).toFixed(1)} h rest between ${prev.date} and ${cur.date}.`,
          staffId,
        });
      }
    }
  }

  return warnings;
}
