// Function playground: exercises each backend function individually so you can
// see its inputs and outputs. Run with: npx tsx playground.ts
// Edit anything below and re-run — that's the fastest way to learn the engine.

import {
  checkAssignment,
  buildContext,
  legalBreakStarts,
  breakIsLegal,
  scoreCandidate,
  planBreaks,
  checkCoverage,
  generateRoster,
  mondayOf,
  weekdayOf,
  minutesToHHMM,
} from "./src/index";
import { SAMPLE_WEEK_START } from "./src/sampleData";
import type { RosterEntry } from "./src/index";
import {
  sampleBusinessRules,
  sampleOffDayRequests,
  sampleShiftTemplates,
  sampleShops,
  sampleStaff,
} from "./src/sampleData";

const line = (title: string) => console.log(`\n── ${title} ${"─".repeat(Math.max(0, 58 - title.length))}`);

// ─────────────────────────────────────────────────────────────
line("1. checkAssignment — can Ali work Shop A Monday morning?");
const aMorning = sampleShiftTemplates.find((t) => t.id === "a-morning")!;
let ctx = buildContext(sampleBusinessRules, sampleShops, sampleStaff, sampleOffDayRequests);
let violations = checkAssignment(ctx, [], "ali", SAMPLE_WEEK_START, "shop-a", {
  start: aMorning.start,
  end: aMorning.end,
});
console.log("violations:", violations.length === 0 ? "none ✅ (assignment is legal)" : violations);

// Same but Jian Hao (the student, unavailable before 12:00 on weekdays):
violations = checkAssignment(ctx, [], "jian", SAMPLE_WEEK_START, "shop-a", {
  start: aMorning.start,
  end: aMorning.end,
});
console.log("Jian Hao Monday morning:", violations, "← UNAVAILABLE_CONFLICT expected");

// Nurul has Saturday as fixed off day:
const sat = "2026-12-12";
violations = checkAssignment(ctx, [], "nurul", sat, "shop-a", {
  start: aMorning.start,
  end: aMorning.end,
});
console.log("Nurul Saturday:", violations, "← FIXED_OFF_DAY expected");

// ─────────────────────────────────────────────────────────────
line("2. legalBreakStarts — rule 8's spec example");
// Evening 15:30–22:00, dinner window 16:00–18:00 → spec says legal starts are 16:30–17:30.
const aEvening = sampleShiftTemplates.find((t) => t.id === "a-evening")!;
const starts = legalBreakStarts(
  aEvening.start, aEvening.end, aEvening.breakWindowStart, aEvening.breakWindowEnd, sampleBusinessRules,
);
console.log("legal dinner starts:", starts.map(minutesToHHMM).join(", "), "← expect 16:30, 17:00, 17:30");
console.log("16:00 start legal?", breakIsLegal(aEvening.start, aEvening.end, 960, 990, sampleBusinessRules), "← false: first stretch would be 6 h");

// ─────────────────────────────────────────────────────────────
line("3. scoreCandidate — who is fairer for Saturday morning at Shop A?");
const satMorning = sampleShiftTemplates.find((t) => t.id === "a-morning")!;
// Pretend Ali already worked 3 shifts this week and Siti none:
const fakeWeek: RosterEntry[] = [
  ...[0, 1, 2].map((i) => ({
    id: `f${i}`, staffId: "ali", shopId: "shop-a", shiftTemplateId: "a-morning",
    date: `2026-12-0${7 + i}`, start: 540, end: 930, status: "normal" as const, pinned: false, ruleWarning: false,
  })),
];
const scoringCtx = {
  currentWeek: fakeWeek,
  previousWeek: [],
  staffById: new Map(sampleStaff.map((s) => [s.id, s])),
};
for (const id of ["ali", "siti", "ravi"]) {
  const staff = sampleStaff.find((s) => s.id === id)!;
  const cap = staff.maxHoursPerWeek ?? sampleBusinessRules.maxHoursPerWeek;
  const score = scoreCandidate(staff, "shop-a", satMorning, sat, scoringCtx, cap);
  console.log(`${staff.name.padEnd(10)} score = ${score.toFixed(2)}  (lower = should get the shift)`);
}

// ─────────────────────────────────────────────────────────────
line("4. checkCoverage — coverage with a dinner break vs without");
// Two staff on evening shift, one takes dinner 17:00: min people in Shop B = 1.
const bEvening = sampleShiftTemplates.find((t) => t.id === "b-evening")!;
const mk = (id: string, staffId: string, breakStart?: number): RosterEntry => ({
  id, staffId, shopId: "shop-b", shiftTemplateId: "b-evening", date: sat,
  start: bEvening.start, end: bEvening.end,
  breakStart, breakEnd: breakStart !== undefined ? breakStart + 30 : undefined,
  status: "normal", pinned: false, ruleWarning: false,
});
const twoStaff = [mk("p1", "priya", 1020), mk("p2", "wei")];
console.log("warnings with break planned:", checkCoverage(twoStaff, sat, "Shop B", 1).length === 0 ? "none ✅ (other staff covers)" : checkCoverage(twoStaff, sat, "Shop B", 1));
const single = [mk("p1", "priya", 1020)];
console.log("warnings alone on shift:", checkCoverage(single, sat, "Shop B", 1).map((w) => w.message));

// ─────────────────────────────────────────────────────────────
line("5. planBreaks — pick the break that keeps the shop covered");
// Morning shift ×3, all want lunch in 12:00–14:00; planner staggers them.
const lunchEntries = ["ravi", "tom", "jenny"].map((id, i) => ({
  id: `l${i}`, staffId: id, shopId: "shop-a", shiftTemplateId: "a-morning",
  date: sat, start: aMorning.start, end: aMorning.end,
  status: "normal" as const, pinned: false, ruleWarning: false,
}));
const templatesById = new Map(sampleShiftTemplates.map((t) => [t.id, t]));
const planned = planBreaks(lunchEntries, templatesById, sampleBusinessRules, 1);
for (const e of planned.entries) {
  console.log(`${sampleStaff.find((s) => s.id === e.staffId)?.name}: lunch ${e.breakStart !== undefined ? minutesToHHMM(e.breakStart) : "?"}–${e.breakEnd !== undefined ? minutesToHHMM(e.breakEnd) : "?"}`);
}
console.log("warnings:", planned.warnings.length === 0 ? "none ✅" : planned.warnings.map((w) => w.message));

// ─────────────────────────────────────────────────────────────
line("6. generateRoster — the whole week (seeded)");
for (const seed of [42, 99]) {
  const r = generateRoster({
    weekStart: SAMPLE_WEEK_START,
    business: sampleBusinessRules,
    shops: sampleShops,
    shiftTemplates: sampleShiftTemplates,
    staff: sampleStaff,
    offDayRequests: sampleOffDayRequests,
    seed,
  });
  console.log(`seed ${seed}: ${r.entries.length} entries, ${r.warnings.length} warnings, ${r.ungivenOffDays.length} un-given`);
}

// ─────────────────────────────────────────────────────────────
line("7. date helpers");
console.log("mondayOf(2026-12-12 Sat) =", mondayOf("2026-12-12"));
console.log("weekdayOf(2026-12-13) =", weekdayOf("2026-12-13"), "(0=Sun … 6=Sat)");
