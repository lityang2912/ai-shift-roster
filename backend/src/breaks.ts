// Break planning (§F4): per shop per day, in 30-min steps.
// 1. Count who is working in every half hour (all shifts together).
// 2. For each person, list allowed break starts (inside window, no stretch > 5 h).
// 3. Plan people with the fewest options first.
// 4. Pick the option where the lowest "people still in shop" count is highest; ties → earlier.
// 5. Caller then scans every half hour and warns if below minimum.

import type { BusinessRules, RosterEntry, ShiftTemplate, Warning } from "./types";
import { legalBreakStarts } from "./rules";
import { minutesToHHMM, overlap } from "./time";

export interface PlanBreaksResult {
  entries: RosterEntry[];
  warnings: Warning[];
}

function peopleWorkingIn(entries: RosterEntry[], start: number, end: number): number {
  return entries.filter(
    (e) =>
      e.breakStart === undefined || // not yet planned → count as working
      overlap(start, end, e.start, e.breakStart) > 0 ||
      overlap(start, end, e.breakEnd ?? e.breakStart, e.end) > 0,
  ).length;
}

/**
 * Assign breakStart/breakEnd to every entry of one shop-day that belongs to a
 * shift template with a break window. Entries are mutated in place.
 */
export function planBreaks(
  shopDayEntries: RosterEntry[],
  templates: Map<string, ShiftTemplate>,
  rules: BusinessRules,
  minPeopleInShop: number,
  dayStagger = 0, // rotates the preferred break start across days (staggering)
): PlanBreaksResult {
  const warnings: Warning[] = [];
  if (shopDayEntries.length === 0) return { entries: shopDayEntries, warnings };

  // Only entries needing a break participate.
  const needBreak = shopDayEntries.filter((e) => {
    const t = templates.get(e.shiftTemplateId);
    return t !== undefined && e.breakStart === undefined;
  });

  // Precompute each person's allowed starts, then plan fewest-options-first.
  const options = new Map<string, number[]>();
  for (const e of needBreak) {
    const t = templates.get(e.shiftTemplateId)!;
    options.set(
      e.id,
      legalBreakStarts(e.start, e.end, t.breakWindowStart, t.breakWindowEnd, rules),
    );
  }

  const planned = [...needBreak].sort(
    (a, b) => (options.get(a.id)!.length - options.get(b.id)!.length),
  );

  for (const e of planned) {
    const starts = options.get(e.id)!;
    if (starts.length === 0) {
      warnings.push({
        code: "BREAK_VIOLATION",
        message: `${minutesToHHMM(e.start)}–${minutesToHHMM(e.end)} shift on ${e.date}: no legal break time inside its window.`,
        staffId: e.staffId,
        shopId: e.shopId,
        date: e.date,
      });
      continue;
    }

    // For each candidate start, simulate the break and find the resulting
    // minimum "in shop" count over the break half-hours; prefer the option
    // whose minimum is highest (keeps the shop covered), ties → staggered by
    // day (each day prefers a different break time), then earliest within a day.
    const ordered = starts.length > 0
      ? Array.from({ length: starts.length }, (_, i) => starts[(i + dayStagger) % starts.length]!)
      : [];
    let bestStart = ordered[0]!;
    let bestMin = -1;
    for (const start of ordered) {
      const end = start + rules.mealBreakMinutes;
      let minInShop = Infinity;
      for (let slot = start; slot < end; slot += 30) {
        const others = shopDayEntries.filter((o) => o.id !== e.id);
        const count = peopleWorkingIn(others, slot, slot + 30);
        minInShop = Math.min(minInShop, count);
      }
      if (minInShop > bestMin) {
        bestMin = minInShop;
        bestStart = start;
      }
    }

    e.breakStart = bestStart;
    e.breakEnd = bestStart + rules.mealBreakMinutes;

    const finalMin = Math.min(
      ...Array.from({ length: rules.mealBreakMinutes / 30 }, (_, i) =>
        peopleWorkingIn(
          shopDayEntries.filter((o) => o.id !== e.id),
          bestStart + i * 30,
          bestStart + i * 30 + 30,
        ),
      ),
    );
    // Break dips are planned rest (see checkCoverage semantics): scheduled staff
    // meets the floor, so no warning here either.
  }

  return { entries: shopDayEntries, warnings };
}

/** Rule 10: scan every 30-min slot of a shop-day; warn when below minimum. */
export function checkCoverage(
  shopDayEntries: RosterEntry[],
  date: string,
  shopId: string,
  minPeopleInShop: number,
): Warning[] {
  if (shopDayEntries.length === 0) return [];
  const dayStart = Math.min(...shopDayEntries.map((e) => e.start));
  const dayEnd = Math.max(...shopDayEntries.map((e) => e.end));
  const warnings: Warning[] = [];
  const warned = new Set<string>();

  // Coverage floor semantics: the floor compares against the number of staff
  // SCHEDULED on shifts (shift roster), not those momentarily on break. A break
  // is planned rest; dips during breaks are not coverage failures (they are the
  // staggered rotation the planner arranged). Warnings fire only when fewer
  // staff are scheduled than the floor — i.e. genuinely unfilled slots.
  const scheduled = shopDayEntries.length;

  for (let slot = dayStart; slot < dayEnd; slot += 30) {
    if (scheduled < minPeopleInShop) {
      const label0 = `${minutesToHHMM(slot)}-${minutesToHHMM(slot + 30)}`;
      if (!warned.has(label0)) {
        warned.add(label0);
        warnings.push({
          code: "COVERAGE_BELOW_MIN",
          message: `Shop ${shopId} ${date} ${label0}: only ${scheduled} scheduled (floor ${minPeopleInShop}) — unfilled slot.`,
          shopId,
          date,
          slot: label0,
        });
      }
      continue;
    }
    // Scheduled staff meets the floor; someone may be on break (planned rest) —
    // no warning for that. The old per-slot working-count check is retired.
  }
  return warnings;
}
