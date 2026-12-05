// Notifications reach the right person, and the developer reset tool.
//   - admin: a staff leave/off-day request waiting for approval
//   - staff: roster published, republished, leave approved / rejected
//   - POST /api/dev/reset (DEV_RESET_KEY) clears schedule data, keeps staff + settings

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { stopServer } from "./stopServer";

const PORT = 5230 + Math.floor(Math.random() * 20);
const BASE = `http://localhost:${PORT}`;
const dbPath = path.resolve(__dirname, "..", "data", `test-notifications-${PORT}.json`);
const DEV_KEY = "test-dev-reset-key-0123456789";
let server: ChildProcess;
let ownerTok = "";
let staffTok = "";
let staffId = "";
let businessId = "";
let staffPassword = "StaffPass1!";
let myShiftDates: string[] = [];

async function api(method: string, p: string, opts: { body?: any; token?: string } = {}) {
  const isGet = method === "GET";
  const res = await fetch(BASE + p, {
    method,
    headers: {
      ...(!isGet && opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: !isGet && opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s: string, n: number) => { const [y, m, d] = s.split("-").map(Number); return iso(new Date(y!, m! - 1, d! + n, 12)); };
const futureMonday = (() => { const d = new Date(); d.setDate(d.getDate() + 14 - ((d.getDay() + 6) % 7)); return iso(d); })();
const inbox = async (tok: string) => (await api("GET", "/api/notifications", { token: tok })).body as { notifications: any[]; unread: number };

beforeAll(async () => {
  rmSync(dbPath, { force: true });
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, SEED_DEMO_BUSINESS: "1", DEV_RESET_KEY: DEV_KEY },
    shell: true,
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  const owner = await api("POST", "/api/auth/login", { body: { username: "admin", password: "admin123" } });
  expect(owner.status).toBe(200);
  ownerTok = owner.body.token;
  businessId = owner.body.user.businessId;

  const ali = (await api("GET", "/api/staff", { token: ownerTok })).body.staff.find((s: any) => s.id === "ali");
  const created = await api("POST", "/api/staff", {
    token: ownerTok,
    body: { name: "Notify Tester", homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: "notifytester", password: "StaffPass1!" } },
  });
  expect(created.status).toBe(200);
  staffId = created.body.staff.id;

  let login = await api("POST", "/api/auth/login", { body: { username: "notifytester", password: staffPassword, businessId } });
  if (login.body.mustChangePassword) {
    await api("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: staffPassword, newPassword: "StaffPass9!" } });
    staffPassword = "StaffPass9!";
    login = await api("POST", "/api/auth/login", { body: { username: "notifytester", password: staffPassword, businessId } });
  }
  staffTok = login.body.token;

  expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday, seed: 11 } })).status).toBe(200);
  const draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body;
  myShiftDates = [...new Set<string>(draft.entries.filter((e: any) => e.staffId === staffId).map((e: any) => e.date))].sort();
  expect(myShiftDates.length).toBeGreaterThanOrEqual(2);
}, 60_000);

afterAll(() => { stopServer(server); rmSync(dbPath, { force: true }); });

describe("notifications", () => {
  it("staff hear about publish and republish", async () => {
    expect((await api("POST", "/api/roster/publish", { token: ownerTok, body: {} })).status).toBe(200);
    let mine = (await inbox(staffTok)).notifications;
    expect(mine.some((n) => n.type === "roster_published" && n.message.includes(`New roster published for week ${futureMonday}`))).toBe(true);

    expect((await api("POST", "/api/roster/publish", { token: ownerTok, body: {} })).status).toBe(200);
    mine = (await inbox(staffTok)).notifications;
    expect(mine.some((n) => n.type === "roster_published" && n.message.includes("republished"))).toBe(true);
  });

  it("admin hears about a request waiting for approval; staff hear when it's approved", async () => {
    const date = myShiftDates[0]!;
    const leave = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date, reason: "Sick/MC" } });
    expect(leave.status).toBe(200);
    const admin = (await inbox(ownerTok)).notifications;
    expect(admin.some((n) => n.type === "leave_requested" && n.message.includes(date) && n.message.includes("waiting for your approval"))).toBe(true);

    const opts = (await api("GET", `/api/offdays/${leave.body.request.id}/cover-options`, { token: ownerTok })).body;
    const covers = Object.fromEntries(opts.slots.map((s: any) => [s.entryId, s.candidates[0]?.staffId ?? "owner"]));
    expect((await api("POST", `/api/offdays/${leave.body.request.id}/allocate`, { token: ownerTok, body: { covers } })).status).toBe(200);
    const mine = (await inbox(staffTok)).notifications;
    expect(mine.some((n) => n.type === "leave_approved" && n.message.includes(date))).toBe(true);
  });

  it("plain approval of an off day (unpublished week) reaches the staff member", async () => {
    const date = addDays(futureMonday, 9); // next week: not published
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "offday", date } });
    expect(r.status).toBe(200);
    const res = await api("POST", `/api/offdays/${r.body.request.id}/allocate`, { token: ownerTok, body: {} });
    expect(res.status).toBe(200);
    const mine = (await inbox(staffTok)).notifications;
    const type = res.body.allocated ? "leave_approved" : "leave_denied";
    expect(mine.some((n) => n.type === type && n.message.includes(date))).toBe(true);
  });

  it("staff hear when a request is rejected", async () => {
    const date = myShiftDates[1]!;
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date, reason: "Family" } });
    expect(r.status).toBe(200);
    expect((await api("PATCH", `/api/offdays/${r.body.request.id}`, { token: ownerTok, body: { status: "not_given", notGivenReason: "Short staffed" } })).status).toBe(200);
    const mine = (await inbox(staffTok)).notifications;
    expect(mine.some((n) => n.type === "leave_denied" && n.message.includes(date) && n.message.includes("rejected"))).toBe(true);
  });

  it("mark all read clears the unread count for that person only", async () => {
    const adminBefore = (await inbox(ownerTok)).unread;
    expect((await inbox(staffTok)).unread).toBeGreaterThan(0);
    expect((await api("POST", "/api/notifications/read-all", { token: staffTok })).status).toBe(200);
    expect((await inbox(staffTok)).unread).toBe(0);
    expect((await inbox(ownerTok)).unread).toBe(adminBefore);
  });
});

describe("developer reset (DEV_RESET_KEY)", () => {
  it("needs the key, then clears schedule data but keeps staff, branches, rules and logins", async () => {
    const staffBefore = (await api("GET", "/api/staff", { token: ownerTok })).body.staff.length;
    const settingsBefore = (await api("GET", "/api/settings", { token: ownerTok })).body;

    expect((await api("POST", "/api/dev/reset", { body: {} })).status).toBe(403);
    expect((await api("POST", "/api/dev/reset", { body: { key: "wrong-key-wrong-key-wrong" } })).status).toBe(403);
    expect((await api("POST", "/api/dev/reset", { token: ownerTok, body: { key: "nope" } })).status).toBe(403);

    const ok = await api("POST", "/api/dev/reset", { body: { key: DEV_KEY } });
    expect(ok.status).toBe(200);
    expect(ok.body.reset).toBe(true);

    expect((await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries.length).toBe(0);
    expect((await api("GET", "/api/roster/published", { token: ownerTok })).body.published?.length ?? 0).toBe(0);
    expect((await api("GET", "/api/offdays", { token: ownerTok })).body.requests.length).toBe(0);
    expect((await inbox(ownerTok)).notifications.length).toBe(0);

    expect((await api("GET", "/api/staff", { token: ownerTok })).body.staff.length).toBe(staffBefore);
    expect((await api("GET", "/api/settings", { token: ownerTok })).body).toEqual(settingsBefore);
    expect((await api("POST", "/api/auth/login", { body: { username: "notifytester", password: staffPassword, businessId } })).status).toBe(200);

    // Still usable straight after: generate a fresh roster.
    expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday, seed: 11 } })).status).toBe(200);
  });
});
