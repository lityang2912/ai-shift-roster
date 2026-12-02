// Minimal local web UI server so you can generate rosters in the browser.
// Run with:  npx tsx serve.ts   → then open http://localhost:3000

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { generateRoster } from "./src/index";
import {
  SAMPLE_WEEK_START,
  sampleBusinessRules,
  sampleOffDayRequests,
  sampleShiftTemplates,
  sampleShops,
  sampleStaff,
} from "./src/sampleData";

const html = readFileSync(new URL("./ui.html", import.meta.url), "utf8");

const server = createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  if (url.pathname === "/api/generate") {
    const seed = Number(url.searchParams.get("seed") ?? 42) || 42;
    const result = generateRoster({
      weekStart: SAMPLE_WEEK_START,
      business: sampleBusinessRules,
      shops: sampleShops,
      shiftTemplates: sampleShiftTemplates,
      staff: sampleStaff,
      offDayRequests: sampleOffDayRequests,
      seed,
    });
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        ...result,
        staff: sampleStaff.map((s) => ({ id: s.id, name: s.name })),
        shops: sampleShops.map((s) => ({ id: s.id, name: s.name, colour: s.colour })),
        templates: sampleShiftTemplates.map((t) => ({ id: t.id, shopId: t.shopId, name: t.name })),
        weekStart: SAMPLE_WEEK_START,
      }),
    );
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
});

server.listen(3000, () => {
  console.log("ShiftCover demo UI → http://localhost:3000");
});
