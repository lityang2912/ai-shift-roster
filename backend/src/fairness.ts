// Fair rotation (§4): rank candidates for each open shift by score, lowest first.
// score = share of max weekly hours used
//       + penalty if same shift type on same weekday last week
//       + penalty per weekend shift already this week
//       + penalty if this shift type is already their most common this week
//       − bonus for home shop
// Ties → random (seeded).

import type { RosterEntry, ShiftTemplate, Staff } from "./types";
import { hoursBetween, weekdayOf } from "./time";

export interface ScoreContext {
  /** Entries already placed in the current week (any shop). */
  currentWeek: RosterEntry[];
  /** Entries from the previous week, for the shift-type rotation penalty. */
  previousWeek: RosterEntry[];
  staffById: Map<string, Staff>;
  /** Fairness weights — tweakable later without touching the algorithm. */
  weights?: Partial<FairnessWeights>;
}

export interface FairnessWeights {
  hoursShare: number; // per unit of weekly max used
  sameShiftSameWeekdayLastWeek: number;
  weekendShift: number;
  favouriteShiftType: number;
  homeShopBonus: number;
}

const DEFAULT_WEIGHTS: FairnessWeights = {
  hoursShare: 10,
  sameShiftSameWeekdayLastWeek: 2,
  weekendShift: 1,
  favouriteShiftType: 1.5,
  homeShopBonus: 0.5,
};

export function scoreCandidate(
  staff: Staff,
  shopId: string,
  shift: ShiftTemplate,
  date: string,
  ctx: ScoreContext,
  weeklyMaxHours: number,
): number {
  const w = { ...DEFAULT_WEIGHTS, ...ctx.weights };

  // Share of max weekly hours already used (0..1) across all shops.
  const usedHours = ctx.currentWeek
    .filter((e) => e.staffId === staff.id)
    .reduce((s, e) => s + hoursBetween(e.start, e.end), 0);
  let score = (usedHours / Math.max(weeklyMaxHours, 1)) * w.hoursShare;

  // Penalty: same shift type on the same weekday last week.
  const wd = weekdayOf(date);
  const didThisLastWeek = ctx.previousWeek.some(
    (e) => e.staffId === staff.id && e.shiftTemplateId === shift.id && weekdayOf(e.date) === wd,
  );
  if (didThisLastWeek) score += w.sameShiftSameWeekdayLastWeek;

  // Penalty per weekend shift already this week.
  const weekendShifts = ctx.currentWeek.filter(
    (e) => e.staffId === staff.id && [0, 6].includes(weekdayOf(e.date)),
  ).length;
  score += weekendShifts * w.weekendShift;

  // Penalty if this shift type is already their most common this week.
  const typeCounts = new Map<string, number>();
  for (const e of ctx.currentWeek) {
    if (e.staffId !== staff.id) continue;
    typeCounts.set(e.shiftTemplateId, (typeCounts.get(e.shiftTemplateId) ?? 0) + 1);
  }
  const maxCount = Math.max(0, ...typeCounts.values());
  const thisTypeCount = typeCounts.get(shift.id) ?? 0;
  if (thisTypeCount > 0 && thisTypeCount >= maxCount) score += w.favouriteShiftType;

  // Bonus for home shop (reduces score).
  if (staff.homeShopId === shopId) score -= w.homeShopBonus;

  return score;
}
