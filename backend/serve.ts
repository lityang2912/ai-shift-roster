// Owner console + staff portal server (dev bench, in-memory state).
// Roles: owner (settings, generate, edit, accounts, leave approval)
//        staff (own schedule, apply leave with files, own leave status)
// Run with:  npx tsx serve.ts   → open http://localhost:3000
//
// NOTE: real auth/DB (Supabase, password hashing, signed URLs) is Phase 1–2
// work that lives in the main app. This bench keeps state in memory so the
// flows can be tested end-to-end before that lands.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import {
  generateRoster,
  buildContext,
  checkAssignment,
  checkFullRoster,
  checkCoverage,
  legalBreakStarts,
  datesOfWeek,
} from "./src/index";
import type { GenerateInput, OffDayRequest, RosterEntry } from "./src/types";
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

// ---------- In-memory session + app state ----------
let sessionCounter = 0;
const sessions = new Map<string, { role: "owner" | "staff"; staffId?: string; name: string }>();
const staffAccounts: { staffId: string; username: string; password: string; active: boolean }[] =
  sampleStaff.map((s) => ({ staffId: s.id, username: s.id, password: "temp-" + s.id, active: true }));
const ownerAccount = { username: "owner", password: "owner123" };

interface LeaveApplication {
  id: string;
  staffId: string;
  date: string;
  reason: string;
  note: string;
  files: { name: string; size: number; content: string }[]; // base64, bench only
  status: "pending" | "approved" | "denied";
  denyReason?: string;
  decidedAt?: string;
}
let leaveApps: LeaveApplication[] = [];

function auth(req: import("node:http").IncomingMessage) {
  const token = (req.headers.cookie ?? "").match(/sc_session=([^;]+)/)?.[1];
  return token ? sessions.get(token) ?? null : null;
}

function json(res: import("node:http").ServerResponse, body: unknown, status = 200) {
  res.setHeader("Content-Type", "application/json");
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://localhost");
  const p = url.pathname;
  const user = auth(req);
  const method = req.method ?? "GET";

  // ---------- public: page + login ----------
  if (method === "GET" && (p === "/" || p === "/index.html")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html);
    return;
  }
  if (method === "POST" && p === "/api/login") {
    const { username, password } = JSON.parse(await readBody(req));
    if (username === ownerAccount.username && password === ownerAccount.password) {
      const token = "s" + ++sessionCounter;
      sessions.set(token, { role: "owner", name: "Owner" });
      res.setHeader("Set-Cookie", `sc_session=${token}; Path=/`);
      json(res, { role: "owner" });
      return;
    }
    const acc = staffAccounts.find((a) => a.username === username && a.active);
    if (acc && acc.password === password) {
      const staff = sampleStaff.find((s) => s.id === acc.staffId)!;
      const token = "s" + ++sessionCounter;
      sessions.set(token, { role: "staff", staffId: acc.staffId, name: staff.name });
      res.setHeader("Set-Cookie", `sc_session=${token}; Path=/`);
      json(res, { role: "staff", staffId: acc.staffId, name: staff.name, tempPassword: acc.password.startsWith("temp-") });
      return;
    }
    json(res, { error: "Wrong username or password" }, 401);
    return;
  }
  if (method === "POST" && p === "/api/logout") {
    const token = (req.headers.cookie ?? "").match(/sc_session=([^;]+)/)?.[1];
    if (token) sessions.delete(token);
    res.setHeader("Set-Cookie", "sc_session=; Path=/; Max-Age=0");
    json(res, { ok: true });
    return;
  }

  // ---------- owner: accounts ----------
  if (p.startsWith("/api/accounts")) {
    if (user?.role !== "owner") { json(res, { error: "Owner only" }, 403); return; }

    if (method === "GET" && p === "/api/accounts") {
      json(res, staffAccounts.map((a) => ({
        ...a,
        name: sampleStaff.find((s) => s.id === a.staffId)?.name ?? a.staffId,
      })));
      return;
    }
    if (method === "POST" && p === "/api/accounts/add") {
      const { name, phone } = JSON.parse(await readBody(req));
      const id = name.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "") + "-" + (sampleStaff.length + 1);
      const shops = sampleShops.map((s) => s.id);
      sampleStaff.push({
        id, name, phone: phone ?? "01x-0000000", type: "full_time",
        homeShopId: shops[0]!, allowedShopIds: shops, fixedOffDay: null,
        availability: [], active: true,
      });
      const tempPassword = "temp-" + id;
      staffAccounts.push({ staffId: id, username: id, password: tempPassword, active: true });
      json(res, { staffId: id, username: id, tempPassword });
      return;
    }
    if (method === "POST" && p === "/api/accounts/remove") {
      const { staffId } = JSON.parse(await readBody(req));
      const acc = staffAccounts.find((a) => a.staffId === staffId);
      if (acc) acc.active = false; // soft delete: history keeps the name
      const staff = sampleStaff.find((s) => s.id === staffId);
      if (staff) staff.active = false;
      json(res, { ok: true });
      return;
    }
    if (method === "POST" && p === "/api/accounts/reset") {
      const { staffId } = JSON.parse(await readBody(req));
      const acc = staffAccounts.find((a) => a.staffId === staffId);
      if (acc) acc.password = "temp-" + staffId + "-" + (++sessionCounter);
      json(res, { tempPassword: acc?.password });
      return;
    }
  }

  // ---------- owner: defaults, generate, check, candidates ----------
  if (method === "GET" && p === "/api/defaults" && user?.role === "owner") {
    json(res, {
      weekStart: SAMPLE_WEEK_START,
      business: sampleBusinessRules,
      shops: sampleShops,
      shiftTemplates: sampleShiftTemplates,
      staff: sampleStaff,
      offDayRequests: sampleOffDayRequests,
      accounts: staffAccounts,
    });
    return;
  }
  if (method === "POST" && p === "/api/generate" && user?.role === "owner") {
    const input = JSON.parse(await readBody(req)) as GenerateInput;
    // Approved leave today = staff cannot be scheduled; engine treats via onLeave.
    const requests: OffDayRequest[] = [
      ...input.offDayRequests,
      ...leaveApps.filter((l) => l.status === "approved")
        .map((l) => ({ id: "lv" + l.id, staffId: l.staffId, weekStart: input.weekStart, date: l.date, status: "requested" as const })),
    ];
    json(res, generateRoster({ ...input, offDayRequests: requests }));
    return;
  }
  if (method === "POST" && (p === "/api/check" || p === "/api/candidates") && user?.role === "owner") {
    const body = JSON.parse(await readBody(req));
    const ctx = buildContext(body.business, body.shops, body.staff, body.offDayRequests ?? []);
    if (p === "/api/check") {
      json(res, { violations: checkAssignment(ctx, body.existing, body.staffId, body.date, body.shopId, { start: body.start, end: body.end }) });
    } else {
      json(res, body.staff.filter((s: any) => s.active !== false).map((s: any) => ({
        staffId: s.id, name: s.name,
        violations: checkAssignment(ctx, body.existing, s.id, body.date, body.shopId, { start: body.start, end: body.end }),
      })));
    }
    return;
  }

  // ---------- staff: own schedule + leave ----------
  if (method === "GET" && p === "/api/my-schedule" && user?.role === "staff") {
    json(res, {
      name: user.name,
      entries: (benchEntries ?? []).filter((e) => e.staffId === user.staffId),
      allEntries: benchEntries ?? [], // full roster view
      templates: sampleShiftTemplates,
      shops: sampleShops,
      weekStart: SAMPLE_WEEK_START,
      leaves: leaveApps.filter((l) => l.staffId === user.staffId),
    });
    return;
  }
  if (method === "POST" && p === "/api/leave" && user?.role === "staff") {
    const body = JSON.parse(await readBody(req));
    const app: LeaveApplication = {
      id: "L" + (++sessionCounter),
      staffId: user.staffId!,
      date: body.date,
      reason: body.reason,
      note: body.note ?? "",
      files: body.files ?? [], // already-validated size/count in UI
      status: "pending",
    };
    leaveApps.push(app);
    json(res, { ok: true, id: app.id });
    return;
  }
  if (method === "POST" && p === "/api/leave/cancel" && user?.role === "staff") {
    const { id } = JSON.parse(await readBody(req));
    const app = leaveApps.find((l) => l.id === id && l.staffId === user.staffId);
    if (app && app.status === "pending") leaveApps = leaveApps.filter((l) => l.id !== id);
    json(res, { ok: !!app });
    return;
  }

  // ---------- owner: leave management ----------
  if (p.startsWith("/api/leave-admin")) {
    if (user?.role !== "owner") { json(res, { error: "Owner only" }, 403); return; }
    if (method === "GET" && p === "/api/leave-admin/list") {
      json(res, leaveApps.map((l) => ({
        ...l,
        staffName: sampleStaff.find((s) => s.id === l.staffId)?.name ?? l.staffId,
      })));
      return;
    }
    if (method === "POST" && (p === "/api/leave-admin/approve" || p === "/api/leave-admin/deny")) {
      const { id, reason } = JSON.parse(await readBody(req));
      const app = leaveApps.find((l) => l.id === id);
      if (!app) { json(res, { error: "not found" }, 404); return; }
      app.status = p.endsWith("approve") ? "approved" : "denied";
      app.denyReason = reason;
      app.decidedAt = new Date().toISOString();
      json(res, { ok: true, app });
      return;
    }
  }

  // Manual-edit validation: check the whole edited roster and return warnings.
  // Never blocks — the owner decides; the UI just displays these.
  if (method === "POST" && p === "/api/validate" && user?.role === "owner") {
    const body = JSON.parse(await readBody(req));
    const ctx = buildContext(body.business, body.shops, body.staff, body.offDayRequests ?? []);
    const warnings = checkFullRoster(ctx, body.entries, body.weekStart);
    for (const shop of body.shops) {
      for (let i = 0; i < 7; i++) {
        const date = datesOfWeek(body.weekStart)[i]!;
        const dayEntries = body.entries.filter((e: RosterEntry) => e.shopId === shop.id && e.date === date);
        warnings.push(...checkCoverage(dayEntries, date, shop.name, shop.minPeopleInShop));
      }
    }
    json(res, { warnings });
    return;
  }

  // ---------- owner: publish generated roster for staff view ----------
  if (method === "POST" && p === "/api/publish" && user?.role === "owner") {
    const body = JSON.parse(await readBody(req));
    benchEntries = body.entries ?? [];
    json(res, { ok: true, count: benchEntries.length });
    return;
  }

  json(res, { error: "Not found or not logged in" }, 404);
});

// Latest published roster so staff pages can read it (bench-only shared state).
let benchEntries: RosterEntry[] | null = null;

void legalBreakStarts;

server.listen(3000, () => {
  console.log("ShiftCover console → http://localhost:3000");
});
