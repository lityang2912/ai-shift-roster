// Approve leave + choose the cover in one step:
//   - GET /api/offdays/:id/cover-options suggests staff for each opened shift
//   - POST /allocate with { covers } approves AND assigns in one go (draft + published copy)
//   - "owner" means the owner covers it himself (shows on the dashboard)
//   - a bad pick is refused and nothing changes

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { stopServer } from "./stopServer";

const PORT = 5200 + Math.floor(Math.random() * 20);
const BASE = `http://localhost:${PORT}`;
const dbPath = path.resolve(__dirname, "..", "data", `test-coverpick-${PORT}.json`);
let server: ChildProcess;
let ownerTok = "";
let staffTok = "";
let staffId = "";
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
const futureMonday = (() => { const d = new Date(); d.setDate(d.getDate() + 14 - ((d.getDay() + 6) % 7)); return iso(d); })();

beforeAll(async () => {
  rmSync(dbPath, { force: true });
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, SEED_DEMO_BUSINESS: "1" },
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
  const businessId = owner.body.user.businessId;

  const ali = (await api("GET", "/api/staff", { token: ownerTok })).body.staff.find((s: any) => s.id === "ali");
  const created = await api("POST", "/api/staff", {
    token: ownerTok,
    body: { name: "Cover Tester", homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: "covertester", password: "StaffPass1!" } },
  });
  expect(created.status).toBe(200);
  staffId = created.body.staff.id;

  expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday, seed: 77 } })).status).toBe(200);
  expect((await api("POST", "/api/roster/publish", { token: ownerTok, body: {} })).status).toBe(200);

  let login = await api("POST", "/api/auth/login", { body: { username: "covertester", password: "StaffPass1!", businessId } });
  if (login.body.mustChangePassword) {
    await api("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "StaffPass1!", newPassword: "StaffPass9!" } });
    login = await api("POST", "/api/auth/login", { body: { username: "covertester", password: "StaffPass9!", businessId } });
  }
  staffTok = login.body.token;

  const draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body;
  myShiftDates = [...new Set<string>(draft.entries.filter((e: any) => e.staffId === staffId).map((e: any) => e.date))].sort();
  expect(myShiftDates.length, "test staff should get shifts").toBeGreaterThanOrEqual(2);
}, 60_000);

afterAll(() => { stopServer(server); rmSync(dbPath, { force: true }); });

const draftEntries = async () => (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
const publishedEntries = async () => (await api("GET", `/api/roster/published/${futureMonday}`, { token: ownerTok })).body.published.entries as any[];

describe("approve leave and pick the cover together", () => {
  it("suggests staff, refuses bad picks without changing anything, then approves + assigns in one step", async () => {
    const date = myShiftDates[0]!;
    const leave = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date, reason: "Sick/MC" } });
    expect(leave.status).toBe(200);
    const id = leave.body.request.id;

    const opts = await api("GET", `/api/offdays/${id}/cover-options`, { token: ownerTok });
    expect(opts.status).toBe(200);
    expect(opts.body.keepsRoster).toBe(true);
    expect(opts.body.slots.length).toBeGreaterThan(0);
    const slot = opts.body.slots[0];
    expect(slot.date).toBe(date);
    expect(slot.candidates.length).toBeGreaterThan(0);
    expect(slot.candidates.some((c: any) => c.staffId === staffId)).toBe(false);
    expect((await api("GET", `/api/offdays/${id}/cover-options`, { token: staffTok })).status).toBe(403);

    const before = await draftEntries();
    // Missing pick, and picking the leaver themself, are refused.
    expect((await api("POST", `/api/offdays/${id}/allocate`, { token: ownerTok, body: { covers: {} } })).status).toBe(422);
    const selfPick = Object.fromEntries(opts.body.slots.map((s: any) => [s.entryId, staffId]));
    expect((await api("POST", `/api/offdays/${id}/allocate`, { token: ownerTok, body: { covers: selfPick } })).status).toBe(422);
    // Someone already working an overlapping shift that day breaks a rule → 409.
    const busy = before.find((e) => e.date === date && e.staffId !== "unassigned" && e.staffId !== staffId && e.start < slot.end && slot.start < e.end);
    if (busy) {
      const clash = Object.fromEntries(opts.body.slots.map((s: any) => [s.entryId, busy.staffId]));
      const r = await api("POST", `/api/offdays/${id}/allocate`, { token: ownerTok, body: { covers: clash } });
      expect(r.status).toBe(409);
    }
    expect(await draftEntries()).toEqual(before);
    expect((await api("GET", "/api/offdays", { token: ownerTok })).body.requests.find((r: any) => r.id === id).status).toBe("requested");

    // Approve with the suggested staff for every opened shift.
    const covers = Object.fromEntries(opts.body.slots.map((s: any) => [s.entryId, s.candidates[0].staffId]));
    const ok = await api("POST", `/api/offdays/${id}/allocate`, { token: ownerTok, body: { covers } });
    expect(ok.status).toBe(200);
    expect(ok.body.allocated).toBe(true);
    expect(ok.body.covers.length).toBe(opts.body.slots.length);

    const after = await draftEntries();
    const pub = await publishedEntries();
    for (const s of opts.body.slots) {
      const d = after.find((e) => e.id === s.entryId);
      expect(d.staffId).toBe(covers[s.entryId]);
      expect(d.status).toBe("replacement");
      expect(d.changeNote).toContain("covers");
      expect(pub.find((e) => e.id === s.entryId).staffId).toBe(covers[s.entryId]);
    }
    expect(after.some((e) => e.staffId === staffId && e.date === date)).toBe(false);
  });

  it("\"owner\" means the owner covers it: slot stays open and shows on the dashboard", async () => {
    const date = myShiftDates[1]!;
    const leave = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date, reason: "Family" } });
    expect(leave.status).toBe(200);
    const id = leave.body.request.id;
    const opts = (await api("GET", `/api/offdays/${id}/cover-options`, { token: ownerTok })).body;
    const covers = Object.fromEntries(opts.slots.map((s: any) => [s.entryId, "owner"]));

    const ok = await api("POST", `/api/offdays/${id}/allocate`, { token: ownerTok, body: { covers } });
    expect(ok.status).toBe(200);
    expect(ok.body.request.cover).toBe("Owner");

    const after = await draftEntries();
    const dash = (await api("GET", "/api/dashboard", { token: ownerTok })).body;
    for (const s of opts.slots) {
      const d = after.find((e) => e.id === s.entryId);
      expect(d.staffId).toBe("unassigned");
      expect(d.changeNote).toContain("Admin covers");
      const row = dash.ownerCover.find((r: any) => r.entryId === s.entryId);
      expect(row).toBeTruthy();
      expect(row.ownerChosen).toBe(true);
    }
  });
});
