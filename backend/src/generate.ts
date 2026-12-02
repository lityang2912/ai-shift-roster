// Roster generator (§F4).
//
// For each day (weekend first = hardest) → each shop → each shift:
//   candidates = active staff passing ALL hard rules
//   sort by fair-rotation score (ties random by seed)
//   pinned entries are placed first and never moved
//   assign N needed; if not enough → "Short by X" warning
// Plan breaks → check every 30 min → warnings (merged).
//
// Off-day requests (F3): requests are hard rule 3 while placing. If honouring
// all of them leaves a shift short, the generator "un-gives" one request on
// that day — the person who got their requested day most recently is picked
// first — and marks it "Not given: <reason>", then retries.

import type {
  BusinessRules,
  GenerateInput,
  GenerateResult,
  OffDayRequest,
  RosterEntry,
  ShiftTemplate,
  Staff,
  Warning,
} from "./types";
import { buildContext, checkAssignment, checkFullRoster, unavailableOverlapMinutes } from "./rules";
import { scoreCandidate } from "./fairness";
import { planBreaks, checkCoverage } from "./breaks";
import { datesOfWeek, makeRng, shuffle, weekdayOf } from "./time";

let entrySeq = 0;
function makeEntry(partial: Omit<RosterEntry, "id" | "status" | "pinned" | "ruleWarning">): RosterEntry {
  return { id: `gen-${++entrySeq}`, status: "normal", pinned: false, ruleWarning: false, ...partial };
}

function staffNeeded(t: ShiftTemplate, date: string, weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6): number {
  if (t.dateOverrides?.[date] !== undefined) return t.dateOverrides[date]!;
  return t.staffNeeded[weekday] ?? 0;
}

interface RankedCandidate {
  staff: Staff;
  score: number;
}

export function generateRoster(input: GenerateInput): GenerateResult {
  const rng = makeRng(input.seed);
  const dates = datesOfWeek(input.weekStart);
  const templatesById = new Map(input.shiftTemplates.map((t) => [t.id, t]));
  const warnings: Warning[] = [];
  const entries: RosterEntry[] = [];

  // Pinned entries are placed first and never moved.
  const pinned = (input.pinnedEntries ?? []).map((e) => ({ ...e, pinned: true }));
  entries.push(...pinned);

  // Requests we may still "un-give" when a day ends up short.
  const ungivenIds = new Set<string>();
  const ungiven: GenerateResult["ungivenOffDays"] = [];
  const effectiveRequests = (): OffDayRequest[] =>
    input.offDayRequests.filter((r) => !ungivenIds.has(r.id));

  const activeStaff = input.staff.filter((s) => s.active && !s.removedAt);

  // Weekend first (hardest to fill), then the rest in date order.
  const isWeekend = (d: string) => [0, 6].includes(weekdayOf(d));
  const orderedDates = [...dates].sort(
    (a, b) => Number(isWeekend(b)) - Number(isWeekend(a)) || a.localeCompare(b),
  );

  const rankCandidates = (
    ctx: ReturnType<typeof buildContext>,
    date: string,
    shopId: string,
    template: ShiftTemplate,
  ): RankedCandidate[] => {
    const candidates = activeStaff.filter((s) => s.allowedShopIds.includes(shopId));
    const scored = candidates.map((s) => {
      const weeklyMax = s.maxHoursPerWeek ?? input.business.maxHoursPerWeek;
      const score = scoreCandidate(
        s,
        shopId,
        template,
        date,
        { currentWeek: entries, previousWeek: [], staffById: ctx.staffById },
        weeklyMax,
      );
      // Cheap pre-filter: push obviously illegal staff to the end so the
      // full rule check rejects them first and cheaply.
      let penalty = 0;
      if (s.fixedOffDay === weekdayOf(date)) penalty += 1000;
      if (ctx.givenOffDays.get(s.id)?.has(date)) penalty += 1000;
      if (ctx.onLeave.get(s.id)?.has(date)) penalty += 1000;
      if (unavailableOverlapMinutes(s, date, template.start, template.end) > 0) penalty += 1000;
      return { staff: s, score: score + penalty + rng() * 0.001 }; // tiny rng → seeded tie-break
    });
    return scored.sort((a, b) => a.score - b.score);
  };

  for (const date of orderedDates) {
    const weekday = weekdayOf(date) as 0 | 1 | 2 | 3 | 4 | 5 | 6;

    for (const shop of input.shops) {
      if (shop.removedAt) continue;

      for (const template of input.shiftTemplates.filter((t) => t.shopId === shop.id)) {
        const needed = staffNeeded(template, date, weekday);
        const alreadyPlaced = entries.filter(
          (e) => e.shopId === shop.id && e.date === date && e.shiftTemplateId === template.id,
        );
        let open = needed - alreadyPlaced.length;
        if (open <= 0) continue;

        const pickAssignments = (): RosterEntry[] => {
          const chosen: RosterEntry[] = [];
          let ctx = buildContext(input.business, input.shops, activeStaff, effectiveRequests());
          let candidates = rankCandidates(ctx, date, shop.id, template);

          while (chosen.length < open) {
            const next = candidates.shift();
            if (!next) break;
            const violations = checkAssignment(ctx, [...entries, ...chosen], next.staff.id, date, shop.id, {
              start: template.start,
              end: template.end,
            });
            if (violations.length === 0) {
              chosen.push(
                makeEntry({
                  staffId: next.staff.id,
                  shopId: shop.id,
                  shiftTemplateId: template.id,
                  date,
                  start: template.start,
                  end: template.end,
                }),
              );
            }
          }
          return chosen;
        };

        let assigned = pickAssignments();

        // F3: if short while off-day requests exist on this date, un-give the
        // fairest one (most recent recipient first) and retry.
        let ungiveTries = 0;
        while (assigned.length < open && ungiveTries < 3) {
          const dayRequests = effectiveRequests().filter(
            (r) => r.date === date && activeStaff.some((s) => s.id === r.staffId && s.allowedShopIds.includes(shop.id)),
          );
          if (dayRequests.length === 0) break;
          const victim = dayRequests[dayRequests.length - 1]!; // last submitted = most recent
          ungivenIds.add(victim.id);
          ungiven.push({
            requestId: victim.id,
            staffId: victim.staffId,
            date: victim.date,
            reason: `Not given: ${shop.name} ${date} short of staff`,
          });
          assigned = pickAssignments();
          ungiveTries++;
        }

        if (assigned.length < open) {
          warnings.push({
            code: "SHORT_STAFFED",
            message: `${shop.name} ${date} ${template.name}: short by ${open - assigned.length}.`,
            shopId: shop.id,
            date,
          });
        }
        entries.push(...assigned);
      }
    }
  }

  // Break planning per shop per day, fewest-options-first, coverage-aware.
  const breakWarnings: Warning[] = [];
  for (const shop of input.shops) {
    for (const date of dates) {
      const dayEntries = entries.filter((e) => e.shopId === shop.id && e.date === date);
      const { warnings: w } = planBreaks(dayEntries, templatesById, input.business, shop.minPeopleInShop);
      breakWarnings.push(...w);
      breakWarnings.push(...checkCoverage(dayEntries, date, shop.name, shop.minPeopleInShop));
    }
  }
  warnings.push(...breakWarnings);

  // Full-roster soft checks (hours, rest days, rest gaps) on the final set.
  const finalCtx = buildContext(input.business, input.shops, activeStaff, effectiveRequests());
  warnings.push(...checkFullRoster(finalCtx, entries, input.weekStart));

  // Flag entries involved in violations (rule warning ⚠ chip).
  for (const e of entries) {
    if (e.pinned) continue;
    if (warnings.some((w) => w.staffId === e.staffId && w.date === e.date)) e.ruleWarning = true;
  }

  // Merge repeated warning lines (same code + message).
  const merged = new Map<string, Warning>();
  for (const w of warnings) {
    const key = `${w.code}|${w.message}`;
    if (!merged.has(key)) merged.set(key, w);
  }

  return {
    entries,
    warnings: [...merged.values()],
    ungivenOffDays: ungiven,
    seed: input.seed,
    weekStart: input.weekStart,
  };
}

export type { BusinessRules };
