// Demo: generate a roster from the sample data and print a readable summary.
// Run with: npx tsx demo.ts

import { generateRoster } from "./src/index";
import {
  SAMPLE_WEEK_START,
  sampleBusinessRules,
  sampleOffDayRequests,
  sampleShiftTemplates,
  sampleShops,
  sampleStaff,
} from "./src/sampleData";
import { minutesToHHMM } from "./src/time";

const result = generateRoster({
  weekStart: SAMPLE_WEEK_START,
  business: sampleBusinessRules,
  shops: sampleShops,
  shiftTemplates: sampleShiftTemplates,
  staff: sampleStaff,
  offDayRequests: sampleOffDayRequests,
  seed: 42,
});

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

console.log(`\n=== ShiftCover roster ${SAMPLE_WEEK_START} (seed ${result.seed}) ===`);
console.log(`${result.entries.length} entries · ${result.warnings.length} warnings · ${result.ungivenOffDays.length} un-given off-day request(s)\n`);

for (const shop of sampleShops) {
  console.log(`--- ${shop.name} ---`);
  for (const t of sampleShiftTemplates.filter((t) => t.shopId === shop.id)) {
    for (let i = 0; i < 7; i++) {
      const entries = result.entries.filter(
        (e) => e.shiftTemplateId === t.id && e.date === addIso(i),
      );
      const names = entries
        .map(
          (e) =>
            `${sampleStaff.find((s) => s.id === e.staffId)?.name ?? e.staffId}` +
            (e.breakStart !== undefined ? ` (break ${minutesToHHMM(e.breakStart)})` : ""),
        )
        .join(", ");
      console.log(`${days[i]} ${t.name.padEnd(7)}: ${names || "— short —"}`);
    }
    console.log();
  }
}

function addIso(i: number): string {
  const d = new Date(SAMPLE_WEEK_START);
  d.setDate(d.getDate() + i);
  return d.toISOString().slice(0, 10);
}

console.log("Warnings:");
for (const w of result.warnings) console.log(`  [${w.code}] ${w.message}`);
if (result.warnings.length === 0) console.log("  none 🎉");

console.log("\nOff-day requests not given:");
for (const u of result.ungivenOffDays) {
  console.log(`  ${sampleStaff.find((s) => s.id === u.staffId)?.name}: ${u.reason}`);
}
if (result.ungivenOffDays.length === 0) console.log("  all requests honoured");

console.log("\nWeekly hours per staff:");
for (const s of sampleStaff) {
  const h = result.entries
    .filter((e) => e.staffId === s.id)
    .reduce((sum, e) => sum + (e.end - e.start), 0) / 60;
  const cap = s.maxHoursPerWeek ?? sampleBusinessRules.maxHoursPerWeek;
  console.log(`  ${s.name.padEnd(12)} ${h.toFixed(1)} / ${cap} h`);
}


