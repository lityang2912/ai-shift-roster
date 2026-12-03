import { describe, it, expect } from "vitest";
import { generateRoster } from "../src/generate";
import { breakIsLegal, legalBreakStarts } from "../src/rules";
import {
  sampleBusinessRules,
  sampleOffDayRequests,
  sampleShiftTemplates,
  sampleShops,
  sampleStaff,
  SAMPLE_WEEK_START,
} from "../src/sampleData";
import { datesOfWeek, weekdayOf } from "../src/time";
import type { GenerateInput } from "../src/types";

function baseInput(): GenerateInput {
  return {
    weekStart: SAMPLE_WEEK_START,
    business: sampleBusinessRules,
    shops: sampleShops,
    shiftTemplates: sampleShiftTemplates,
    staff: sampleStaff,
    offDayRequests: sampleOffDayRequests,
    seed: 42,
  };
}

/** 8 h/day × two shifts means each staff works at most one shift per day. */
function hoursOf(entries: ReturnType<typeof generateRoster>["entries"], staffId: string) {
  // Non-OT hours only — Shop C is OT and excluded from the caps (team decision).
  const OT_SHOP = "shop-c";
  return entries
    .filter((e) => e.staffId === staffId && e.shopId !== OT_SHOP)
    .reduce((s, e) => s + (e.end - e.start), 0) / 60;
}

describe("generateRoster with sample data", () => {
  const result = generateRoster(baseInput());

  it("fills every shift requirement", () => {
    const dates = datesOfWeek(SAMPLE_WEEK_START);
    for (const t of sampleShiftTemplates) {
      for (const d of dates) {
        const needed = t.staffNeeded[weekdayOf(d) as 0];
        const actual = result.entries.filter(
          (e) => e.shiftTemplateId === t.id && e.date === d,
        ).length;
        expect(actual, `${t.id} on ${d}`).toBe(needed);
      }
    }
  });

  it("never assigns more than one REGULAR shift per staff per day (OT evening may follow)", () => {
    // Day shift + Shop C evening OT on the same date is the allowed combo.
    const perDay = new Map<string, { regular: number; ot: number }>();
    for (const e of result.entries) {
      const kind = e.shopId === "shop-c" ? "ot" : "regular";
      const key = `${e.staffId}|${e.date}`;
      const rec = perDay.get(key) ?? { regular: 0, ot: 0 };
      rec[kind]++;
      perDay.set(key, rec);
    }
    for (const [key, rec] of perDay) {
      expect(rec.regular, `${key} regular shifts`).toBeLessThanOrEqual(1);
      expect(rec.ot, `${key} OT shifts`).toBeLessThanOrEqual(1);
    }
  });

  it("respects weekly hour caps across shops", () => {
    for (const s of sampleStaff) {
      const cap = s.maxHoursPerWeek ?? sampleBusinessRules.maxHoursPerWeek;
      expect(hoursOf(result.entries, s.id)).toBeLessThanOrEqual(cap);
    }
  });

  it("gives every break inside its window with no stretch over 5 h", () => {
    for (const e of result.entries) {
      expect(e.breakStart).toBeDefined();
      const t = sampleShiftTemplates.find((x) => x.id === e.shiftTemplateId)!;
      expect(e.breakStart!).toBeGreaterThanOrEqual(t.breakWindowStart);
      expect(e.breakEnd!).toBeLessThanOrEqual(t.breakWindowEnd);
      expect(e.breakStart! - e.start).toBeLessThanOrEqual(300);
      expect(e.end - e.breakEnd!).toBeLessThanOrEqual(300);
    }
  });

  it("honours fixed off days and unavailability", () => {
    for (const e of result.entries) {
      const s = sampleStaff.find((x) => x.id === e.staffId)!;
      if (s.fixedOffDay !== null && s.fixedOffDay !== undefined) {
        expect(weekdayOf(e.date)).not.toBe(s.fixedOffDay);
      }
      for (const av of s.availability) {
        if (av.weekday !== undefined && av.weekday === weekdayOf(e.date)) {
          // No overlap between the shift and the unavailable window.
          const overlaps = e.start < av.to && av.from < e.end;
          expect(overlaps, `${s.name} ${e.date} overlaps unavailable ${av.from}-${av.to}`).toBe(false);
        }
      }
    }
  });

  it("rest days per week are met for every staff", () => {
    const dates = datesOfWeek(SAMPLE_WEEK_START);
    for (const s of sampleStaff) {
      const worked = new Set(
        result.entries.filter((e) => e.staffId === s.id).map((e) => e.date),
      );
      expect(7 - worked.size).toBeGreaterThanOrEqual(sampleBusinessRules.restDaysPerWeek);
      void dates;
    }
  });

  it("no half-hour slot in any shop ever drops below minimum people", () => {
    const coverageWarnings = result.warnings.filter((w) => w.code === "COVERAGE_BELOW_MIN");
    expect(coverageWarnings).toEqual([]);
  });

  it("un-gives an off-day request when the day is short, with a reason", () => {
    // Sat 12 Dec: siti and kumar both request off — engine should still fully staff.
    expect(result.warnings.filter((w) => w.code === "SHORT_STAFFED")).toEqual([]);
    // The engine either satisfies both or un-gives with a reason.
    for (const u of result.ungivenOffDays) {
      expect(u.reason).toMatch(/Not given/);
    }
  });

  it("generates a different valid roster with a new seed", () => {
    const other = generateRoster({ ...baseInput(), seed: 99 });
    const sig = (r: typeof result) =>
      r.entries.map((e) => `${e.staffId}|${e.date}|${e.shiftTemplateId}`).sort().join(",");
    expect(sig(other)).not.toBe(sig(result));
    // And it's still valid: fully staffed, no coverage holes.
    for (const t of sampleShiftTemplates) {
      for (const d of datesOfWeek(SAMPLE_WEEK_START)) {
        const needed = t.staffNeeded[weekdayOf(d) as 0];
        expect(other.entries.filter((e) => e.shiftTemplateId === t.id && e.date === d).length).toBe(needed);
      }
    }
    expect(other.warnings.filter((w) => w.code === "COVERAGE_BELOW_MIN")).toEqual([]);
  });

  it("keeps pinned entries and fills around them", () => {
    const pinned = result.entries.filter((e) => e.date === SAMPLE_WEEK_START).slice(0, 2)
      .map((e) => ({ ...e, pinned: true }));
    const withPinned = generateRoster({ ...baseInput(), pinnedEntries: pinned });
    for (const p of pinned) {
      const match = withPinned.entries.find(
        (e) => e.staffId === p.staffId && e.date === p.date && e.shiftTemplateId === p.shiftTemplateId,
      );
      expect(match).toBeDefined();
      expect(match!.pinned).toBe(true);
    }
  });
});

describe("break rule 8 example from the spec", () => {
  // Evening 15:30–22:00, dinner window 16:00–18:00 → legal starts 16:30–17:30.
  const rules = sampleBusinessRules;

  it("accepts a break starting 16:30", () => {
    expect(breakIsLegal(930, 1320, 990, 1020, rules)).toBe(true);
  });

  it("rejects a break starting 16:00 (first stretch would be 6 h)", () => {
    expect(breakIsLegal(930, 1320, 960, 990, rules)).toBe(false);
  });

  it("rejects a break starting 18:00 (last stretch would be 4.5h→ actually start too late is fine but window edge)", () => {
    // 18:00 start leaves 22:00-18:30 = 3.5h after, but first stretch 15:30-18:00 = 2.5h... wait:
    // 15:30→18:00 is 2.5 h (ok) and 18:30→22:00 is 3.5 h (ok), so it IS legal — but 18:00+30=18:30 ≤ window end 18:00? No, 18:30 > 18:00 → outside window.
    // With the 60-minute meal break: window 960–1080 only fits starts ≤ 1020,
    // and the after-break stretch (1320 − (start+60)) must be ≤ 300 → start ≥ 960.
    expect(legalBreakStarts(930, 1320, 960, 1080, rules)).toEqual([960, 990, 1020]); // 16:00, 16:30, 17:00
  });
});
