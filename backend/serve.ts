// Owner console server: stateless API over the rule engine.
// The browser holds all state (settings, entries) and calls:
//   POST /api/generate  → full GenerateInput → roster
//   POST /api/check     → is one assignment legal? (manual edit validation)
//   POST /api/candidates→ who can fill a slot, with violation reasons
// Run with:  npx tsx serve.ts   → open http://localhost:3000

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import {
  generateRoster,
  buildContext,
  checkAssignment,
  mondayOf,
  datesOfWeek,
  weekdayOf,
} from "./src/index";
import type { GenerateInput, OffDayRequest } from "./src/types";
import {
  SAMPLE_WEEK_START,
  sampleBusinessRules,
  sampleOffDayRequests,
  sampleShiftTemplates,
  sampleShops,
  sampleStaff,
} from "./src/sampleData";

const html = readFileSync(new URL("./ui.html", import.meta.url), "utf8");

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c: Buffer) => (data += c));
    req.on("end", () => resolve(data));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://localhost");

  if (url.pathname === "/api/defaults") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      weekStart: SAMPLE_WEEK_START,
      business: sampleBusinessRules,
      shops: sampleShops,
      shiftTemplates: sampleShiftTemplates,
      staff: sampleStaff,
      offDayRequests: sampleOffDayRequests,
    }));
    return;
  }

  if (url.pathname === "/api/generate" && req.method === "POST") {
    const input = JSON.parse(await readBody(req)) as GenerateInput;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(generateRoster(input)));
    return;
  }

  if (url.pathname === "/api/check" && req.method === "POST") {
    const body = JSON.parse(await readBody(req));
    const ctx = buildContext(body.business, body.shops, body.staff, body.offDayRequests ?? []);
    const violations = checkAssignment(
      ctx, body.existing, body.staffId, body.date, body.shopId,
      { start: body.start, end: body.end },
    );
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ violations }));
    return;
  }

  if (url.pathname === "/api/candidates" && req.method === "POST") {
    const body = JSON.parse(await readBody(req));
    const ctx = buildContext(body.business, body.shops, body.staff, body.offDayRequests ?? []);
    const out = body.staff
      .filter((s: any) => s.active !== false)
      .map((s: any) => ({
        staffId: s.id,
        name: s.name,
        violations: checkAssignment(
          ctx, body.existing, s.id, body.date, body.shopId,
          { start: body.start, end: body.end },
        ),
      }));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(out));
    return;
  }

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
});

void mondayOf; void datesOfWeek; void weekdayOf; void sampleOffDayRequests;

server.listen(3000, () => {
  console.log("ShiftCover owner console → http://localhost:3000");
});
