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
    // OT slots (e.g. evening shop): spread them fairly — prefer staff with the
    // fewest total shifts this week so nobody loses their rest day to OT stacking.
    const isOtSlot = input.shops.find((x) => x.id === shopId)?.ot === true;
    if (isOtSlot) {
      // Rule 1b pairing: an OT shift requires a same-day regular (A/B) shift for
      // that staff — so only staff ALREADY working a non-OT shift today qualify.
      const sameDayAb = new Set(
        entries.filter((e) => e.date === date && input.shops.find((x) => x.id === e.shopId)?.ot !== true).map((e) => e.staffId),
      );
      const shiftCounts = new Map<string, number>();
      for (const e of entries) shiftCounts.set(e.staffId, (shiftCounts.get(e.staffId) ?? 0) + 1);
      return candidates
        .filter((s) => sameDayAb.has(s.id))
        .map((s) => ({
          staff: s,
          score: (shiftCounts.get(s.id) ?? 0) + rng() * 0.001,
        }))
        .sort((a, b) => a.score - b.score);
    }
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
      // Scarce-resource protection (V12, soft): floaters (multi-shop staff)
      // rank slightly behind this shop's exclusive staff so exclusive capacity
      // is consumed first — but a small penalty keeps fairness scoring in
      // charge and does not starve flexible shops later in the week.
      if (s.allowedShopIds.length > 1) penalty += 0.5;
      return { staff: s, score: score + penalty + rng() * 0.001 }; // tiny rng → seeded tie-break
    });
    return scored.sort((a, b) => a.score - b.score);
  };

  // Most-constrained-first (V12): shops with the fewest eligible staff-hours
  // (e.g. only exclusive part-timers) are scheduled before flexible shops so
  // floaters don't get consumed by easier shops first.
  const shopConstraint = (shopId: string): number => {
    const eligible = activeStaff.filter((s) => s.allowedShopIds.includes(shopId));
    return eligible.reduce((sum, s) => sum + (s.maxHoursPerWeek ?? input.business.maxHoursPerWeek), 0) / Math.max(eligible.length, 1);
  };
  const orderedShops = [...input.shops].filter((x) => !x.removedAt).sort(
    (a, b) =>
      // OT shops last: OT slots pair with a same-day regular shift, so regular
      // shifts must be filled before OT slots pick their workers.
      Number(a.ot === true) - Number(b.ot === true) ||
      shopConstraint(a.id) - shopConstraint(b.id),
  );

  for (const date of orderedDates) {
    const weekday = weekdayOf(date) as 0 | 1 | 2 | 3 | 4 | 5 | 6;

    for (const shop of orderedShops) {

      // Rarest-shift-first (V12): within a shop-day, fill the shift with the
      // fewest still-available candidates first — with one shift per day per
      // person, a wrong order locks the only eligible person into the wrong slot.
      const dayTemplates = input.shiftTemplates
        .filter((t) => t.shopId === shop.id)
        .map((t) => {
          const elig = activeStaff.filter(
            (s) => s.allowedShopIds.includes(shop.id) &&
              s.fixedOffDay !== weekday &&
              !entries.some((e) => e.staffId === s.id && e.date === date) &&
              // remaining weekly capacity must fit this shift
              ((s.maxHoursPerWeek ?? input.business.maxHoursPerWeek) -
                entries.filter((e) => e.staffId === s.id).reduce((sum, e) => sum + (e.end - e.start), 0) / 60) >=
                (t.end - t.start) / 60 - 1e-9,
          ).length;
          return { t, elig };
        })
        .sort((a, b) => a.elig - b.elig);

      for (const { t: template } of dayTemplates) {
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
            message: `${shop.name} ${date} ${template.name}: short by ${open - assigned.length} — staff rest is protected; admin to cover.`,
            shopId: shop.id,
            date,
          });
        }
        entries.push(...assigned);
      }
    }
  }

  // ── Auto-rebalance (V12): fill SHORT_STAFFED slots by restructuring the day.
  // Pass 1: direct placement of any eligible staff. Pass 2: SWAP — take the
  // staff who IS working that day at another shop (or the same shop's other
  // shift), move them into the gap, and backfill their old slot from anyone
  // else; if the backfill fails, revert. Up to 3 rounds.
  for (let round = 0; round < 3; round++) {
    const stillShort = warnings.filter((w): w is Warning & { shopId: string; date: string } =>
      w.code === "SHORT_STAFFED" && w.shopId !== undefined && w.date !== undefined);
    if (stillShort.length === 0) break;
    if (process.env.JDX) console.error(`[rb] round ${round}: ${stillShort.length} gaps: ${stillShort.map(g=>g.message).join(" | ")}`);
    let fixed = 0;
    for (const gap of stillShort) {
      const gapShop = input.shops.find((x) => x.id === gap.shopId);
      if (!gapShop) continue;
      const gapDate = gap.date;
      const template = input.shiftTemplates.find((t) => t.shopId === gap.shopId && gap.message.includes(t.name))
        ?? input.shiftTemplates.find((t) => t.shopId === gap.shopId);
      if (!template) continue;
      const weekdayGap = weekdayOf(gapDate) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
      const needed = staffNeeded(template, gapDate, weekdayGap);
      const placed = entries.filter((e) => e.shopId === gap.shopId && e.date === gapDate && e.shiftTemplateId === template.id).length;
      if (needed - placed <= 0) {
        warnings.splice(warnings.indexOf(gap), 1);
        continue;
      }
      const ctx = buildContext(input.business, input.shops, activeStaff, effectiveRequests());
      const candidates = activeStaff.filter((st) => st.allowedShopIds.includes(gap.shopId))
        .sort((a, b) => a.allowedShopIds.length - b.allowedShopIds.length);

      const fits = (staffId: string, without: string[]) =>
        checkAssignment(ctx, entries.filter((e) => !without.includes(e.id)), staffId, gapDate, gap.shopId, {
          start: template.start, end: template.end,
        }).length === 0;

      // Pass 1: direct.
      let hired = candidates.find((c) => fits(c.id, []));

      // Pass 2: swap — the candidate is busy that day; move them to the gap and
      // backfill their vacated shift with anyone legal.
      if (!hired) {
        for (const c of candidates) {
          const busy = entries.filter((e) => e.staffId === c.id && e.date === gapDate);
          if (busy.length === 0) continue;
          // Try moving this candidate into the gap, evicting ALL their same-day
          // shifts, then backfilling each eviction.
          const evictIds = busy.map((e) => e.id);
          if (!fits(c.id, evictIds)) continue;
          const backfills: { slot: RosterEntry; staffId: string }[] = [];
          let ok = true;
          for (const slot of busy) {
            const slotCtx = ctx; // same week context
            const pool = activeStaff
              .filter((st) => st.id !== c.id && st.allowedShopIds.includes(slot.shopId))
              .sort((a, b) => a.allowedShopIds.length - b.allowedShopIds.length);
            // Simulate placements progressively: each backfill must fit given
            // the entries MINUS evictions PLUS prior backfills.
            const placed: RosterEntry[] = [];
            let filled: string | undefined;
            for (const st of pool) {
              const simulated = entries
                .filter((e) => !evictIds.includes(e.id))
                .concat(placed)
                .concat([{ ...slot, staffId: st.id, id: `tmp-${st.id}` } as RosterEntry]);
              const v = checkAssignment(slotCtx, simulated.filter((e) => !(e.id === `tmp-${st.id}`)), st.id, slot.date, slot.shopId, {
                start: slot.start, end: slot.end,
              });
              if (v.length === 0) { filled = st.id; break; }
            }
            if (!filled) { ok = false; break; }
            backfills.push({ slot, staffId: filled });
            placed.push({ ...slot, staffId: filled, id: `tmp2-${filled}-${slot.id}` } as RosterEntry);
          }
          if (!ok) continue;
          // Commit: evict, gap placement, backfills.
          for (const id of evictIds) {
            const i = entries.findIndex((e) => e.id === id);
            if (i >= 0) entries.splice(i, 1);
          }
          entries.push(makeEntry({
            staffId: c.id, shopId: gap.shopId, shiftTemplateId: template.id,
            date: gapDate, start: template.start, end: template.end,
          }));
          for (const b of backfills) {
            entries.push(makeEntry({
              staffId: b.staffId, shopId: b.slot.shopId, shiftTemplateId: b.slot.shiftTemplateId,
              date: b.slot.date, start: b.slot.start, end: b.slot.end,
            }));
          }
          hired = c;
          break;
        }
      }

      if (!hired) { if (process.env.JDX) console.error(`[rb] could not fix ${gap.message}`); continue; }
      warnings.splice(warnings.indexOf(gap), 1);
      if (process.env.JDX) console.error(`[rb] fixed ${gap.message} with ${hired.id}`);
      fixed++;
    }
    if (fixed === 0) break;
  }

  // Break planning per shop per day, fewest-options-first, coverage-aware.
  const breakWarnings: Warning[] = [];
  for (const shop of input.shops) {
    for (const date of dates) {
      const dayEntries = entries.filter((e) => e.shopId === shop.id && e.date === date);
      // Stagger breaks across days: pass the date index so solo shops rotate
      // their break time (13:00 → 14:00 → 15:00 → …) instead of always earliest.
      const dayIndex = dates.indexOf(date);
      const { warnings: w } = planBreaks(dayEntries, templatesById, input.business, shop.minPeopleInShop, dayIndex);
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
