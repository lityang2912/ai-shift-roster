// Staff portal: "Request off day" and "Apply leave" are two different request
// kinds, and BOTH need the owner's approval before they change the roster.
//   - off day: any date, no shift needed (weekly off-day limit still applies)
//   - leave:   one of the staff's own shifts, at least one day before it
//   - pending requests never take effect on regenerate; approval does

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { stopServer } from "./stopServer";

const PORT = 5010 + Math.floor(Math.random() * 20);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
let ownerTok = "";
let staffTok = "";
let staffId = "";
let myShiftDates: string[] = [];
let freeDates: string[] = [];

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
const today = iso(new Date());
// A roster week that is always in the future, whenever CI runs.
const futureMonday = (() => { const d = new Date(); d.setDate(d.getDate() + 14 - ((d.getDay() + 6) % 7)); return iso(d); })();
const SEED = 4242;
const weekDates = Array.from({ length: 7 }, (_, i) => addDays(futureMonday, i));

beforeAll(async () => {
  const dbPath = path.resolve(__dirname, "..", "data", `test-offdaykinds-${PORT}.db`);
  rmSync(dbPath, { force: true, recursive: true });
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
  const owner = await api("POST", "/api/auth/login", { body: { email: "demo@shiftcover-test.local", password: "admin123" } });
  expect(owner.status).toBe(200);
  ownerTok = owner.body.token;
  const businessId = owner.body.user.businessId;

  const staff = (await api("GET", "/api/staff", { token: ownerTok })).body.staff;
  const ali = staff.find((s: any) => s.id === "ali");
  const created = await api("POST", "/api/staff", {
    token: ownerTok,
    body: { name: "Kind Tester", homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: "kindtester", password: "StaffPass1!" } },
  });
  expect(created.status).toBe(200);
  staffId = created.body.staff.id;

  // Fixed seed: regenerating with the same seed gives the same arrangement,
  // so any difference later can only come from the off-day/leave requests.
  const gen = await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday, seed: SEED } });
  expect(gen.status).toBe(200);

  let login = await api("POST", "/api/auth/login", { body: { username: "kindtester", password: "StaffPass1!", businessId } });
  if (login.body.mustChangePassword) {
    await api("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "StaffPass1!", newPassword: "StaffPass9!" } });
    login = await api("POST", "/api/auth/login", { body: { username: "kindtester", password: "StaffPass9!", businessId } });
  }
  staffTok = login.body.token;

  const draft = await api("GET", "/api/roster/draft", { token: ownerTok });
  myShiftDates = [...new Set<string>(draft.body.entries.filter((e: any) => e.staffId === staffId).map((e: any) => e.date))].sort();
  freeDates = weekDates.filter((d) => !myShiftDates.includes(d));
  expect(myShiftDates.length, "test staff should get shifts in the generated week").toBeGreaterThan(0);
}, 60_000);

afterAll(() => { stopServer(server); });

describe("request off day vs apply leave", () => {
  it("off day can be any date — even one with no shift and outside the roster week", async () => {
    const far = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "offday", date: addDays(futureMonday, 70) } });
    expect(far.status).toBe(200);
    expect(far.body.request.kind).toBe("offday");
    expect(far.body.request.status).toBe("requested");
  });

  it("requests without a kind default to off day (older clients keep working)", async () => {
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { date: addDays(futureMonday, 84) } });
    expect(r.status).toBe(200);
    expect(r.body.request.kind).toBe("offday");
  });

  it("rejects an unknown kind and a second request for the same date", async () => {
    expect((await api("POST", "/api/offdays", { token: staffTok, body: { kind: "holiday", date: addDays(futureMonday, 91) } })).status).toBe(422);
    const date = addDays(futureMonday, 98);
    expect((await api("POST", "/api/offdays", { token: staffTok, body: { kind: "offday", date } })).status).toBe(200);
    expect((await api("POST", "/api/offdays", { token: staffTok, body: { kind: "offday", date } })).status).toBe(409);
  });

  it("leave cannot be applied for today", async () => {
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date: today } });
    expect(r.status).toBe(422);
  });

  it("leave is only for the staff's own shift", async () => {
    if (freeDates.length === 0) return; // staff works every day of the week
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date: freeDates[0] } });
    expect(r.status).toBe(422);
  });

  it("pending leave does NOT take effect on regenerate; owner approval does", async () => {
    const date = myShiftDates[0]!;
    const leave = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date, reason: "Sick/MC" } });
    expect(leave.status).toBe(200);
    expect(leave.body.request.kind).toBe("leave");

    await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday, seed: SEED } });
    let draft = await api("GET", "/api/roster/draft", { token: ownerTok });
    expect(draft.body.entries.some((e: any) => e.staffId === staffId && e.date === date)).toBe(true);

    const approve = await api("POST", `/api/offdays/${leave.body.request.id}/allocate`, { token: ownerTok, body: {} });
    expect(approve.status).toBe(200);
    if (approve.body.allocated) {
      draft = await api("GET", "/api/roster/draft", { token: ownerTok });
      expect(draft.body.entries.some((e: any) => e.staffId === staffId && e.date === date)).toBe(false);
    } else {
      expect(approve.body.request.notGivenReason).toBeTruthy();
    }
  });

  it("leave does not use up the weekly off-day allowance", async () => {
    if (myShiftDates.length < 2) return;
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date: myShiftDates[1] } });
    expect(r.status).toBe(200);
  });

  it("approving leave does NOT reshuffle the week: only the leaver's slot (+ one swap partner) changes, and the roster shows who covers", async () => {
    if (myShiftDates.length < 2) return;
    const date = myShiftDates[1]!;
    const pending = (await api("GET", "/api/offdays", { token: ownerTok })).body.requests
      .find((r: any) => r.staffId === staffId && r.date === date && r.kind === "leave" && r.status === "requested");
    expect(pending, "leave for myShiftDates[1] should be pending").toBeTruthy();

    const before = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    const vacatedIds = new Set(before.filter((e) => e.staffId === staffId && e.date === date).map((e) => e.id));

    const approve = await api("POST", `/api/offdays/${pending.id}/allocate`, { token: ownerTok, body: {} });
    expect(approve.status).toBe(200);
    expect(approve.body.allocated).toBe(true);

    const after = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    // Same entries (no regeneration): ids are stable.
    expect(after.map((e) => e.id).sort()).toEqual(before.map((e) => e.id).sort());
    // Leaver is off that date.
    expect(after.some((e) => e.staffId === staffId && e.date === date)).toBe(false);
    // Only the vacated slot(s) and at most one day-swap partner entry moved.
    const byId = new Map(before.map((e) => [e.id, e]));
    const moved = after.filter((e) => byId.get(e.id)!.staffId !== e.staffId);
    const movedOther = moved.filter((e) => !vacatedIds.has(e.id));
    expect(movedOther.length).toBeLessThanOrEqual(1);
    if (movedOther.length === 1) expect(movedOther[0].staffId).toBe(staffId); // leaver took the partner's day
    // ≥3 days ahead → cover arranged, and the chip says who is on leave and who covers.
    for (const slot of after.filter((e) => vacatedIds.has(e.id))) {
      expect(slot.leaveByStaffId).toBe(staffId);
      expect(slot.staffId).not.toBe("unassigned");
      expect(slot.status).toBe("replacement");
      expect(slot.changeNote).toMatch(/on leave .*→ .+ covers/);
    }
    // The covered roster still passes every hard rule.
    const hard = new Set(["DOUBLE_BOOKED", "NOT_ALLOWED_SHOP", "FIXED_OFF_DAY", "OFFDAY_CONFLICT", "UNAVAILABLE_CONFLICT", "REST_GAP_VIOLATION"]);
    const touched = new Set(moved.map((e) => e.staffId));
    const draftWarnings = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.warnings ?? [];
    expect(draftWarnings.filter((w: any) => hard.has(w.code) && touched.has(w.staffId))).toEqual([]);
  });

  it("approving leave while ANOTHER week is loaded still marks and covers the slot in the leave's own week", async () => {
    if (myShiftDates.length < 3) return;
    const date = myShiftDates[2]!;
    const leave = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "leave", date, reason: "Family" } });
    expect(leave.status).toBe(200);

    // Owner moves to the following week, then approves.
    const nextWeek = addDays(futureMonday, 7);
    expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: nextWeek } })).status).toBe(200);
    const approve = await api("POST", `/api/offdays/${leave.body.request.id}/allocate`, { token: ownerTok, body: {} });
    expect(approve.status).toBe(200);
    expect(approve.body.allocated).toBe(true);
    // Loaded week is untouched.
    expect((await api("GET", "/api/roster/draft", { token: ownerTok })).body.weekStart).toBe(nextWeek);

    // Back to the leave's week: the saved draft carries the leave + cover.
    const back = await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday } });
    expect(back.body.restored).toBe(true);
    const draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    expect(draft.some((e) => e.staffId === staffId && e.date === date)).toBe(false);
    const slots = draft.filter((e) => e.leaveByStaffId === staffId && e.date === date);
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) expect(s.changeNote).toMatch(/on leave .*→ .+ covers/);
  });

  it("owner gets day-swap suggestions for a leave slot and can apply one", async () => {
    if (myShiftDates.length < 2) return;
    const date = myShiftDates[1]!;
    let draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    const slot = draft.find((e) => e.leaveByStaffId === staffId && e.date === date && e.shopId !== "shop-c");
    expect(slot, "approved leave slot from the earlier test").toBeTruthy();
    // Undo the automatic cover (as if it fell through): if approval swapped
    // days, hand the leaver's taken-over day back to the partner, then re-open
    // the leave slot.
    const taken = draft.find((e) => e.staffId === staffId && (e.changeNote ?? "").includes(`instead of ${date}`));
    if (taken && slot.staffId !== "unassigned") {
      expect((await api("PATCH", `/api/roster/draft/entries/${taken.id}`, { token: ownerTok, body: { staffId: slot.staffId } })).status).toBe(200);
    }
    expect((await api("PATCH", `/api/roster/draft/entries/${slot.id}`, { token: ownerTok, body: { staffId: "unassigned" } })).status).toBe(200);

    const opts = await api("GET", `/api/roster/draft/entries/${slot.id}/swap-options`, { token: ownerTok });
    expect(opts.status).toBe(200);
    expect(opts.body.leaverId).toBe(staffId);
    expect(opts.body.options.length).toBeGreaterThan(0);
    const pick = opts.body.options[0];
    expect(pick.date).not.toBe(date);

    const swap = await api("POST", `/api/roster/draft/entries/${slot.id}/day-swap`, { token: ownerTok, body: { partnerEntryId: pick.partnerEntryId } });
    expect(swap.status).toBe(200);
    draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    const after = draft.find((e) => e.id === slot.id);
    expect(after.staffId).toBe(pick.staffId);
    expect(after.changeNote).toMatch(/on leave .*→ .+ covers \(day swap\)/);
    expect(draft.find((e) => e.id === pick.partnerEntryId).staffId).toBe(staffId);

    // Not a leave slot → 422; stale pick → 409.
    const normal = draft.find((e) => !e.leaveByStaffId && e.staffId !== "unassigned");
    expect((await api("GET", `/api/roster/draft/entries/${normal.id}/swap-options`, { token: ownerTok })).status).toBe(422);
    expect((await api("POST", `/api/roster/draft/entries/${slot.id}/day-swap`, { token: ownerTok, body: { partnerEntryId: pick.partnerEntryId } })).status).toBe(409);
  });
});

describe("a published week is never re-planned (only swaps / replacements)", () => {
  const week = addDays(futureMonday, 21);

  it("Regenerate is refused once the week is published; the draft says published", async () => {
    expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: week, seed: SEED } })).status).toBe(200);
    let draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body;
    expect(draft.weekStart).toBe(week);
    expect(draft.published).toBe(false);
    expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: {} })).status).toBe(200); // still allowed

    expect((await api("POST", "/api/roster/publish", { token: ownerTok, body: {} })).status).toBe(200);
    draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body;
    expect(draft.published).toBe(true);
    const before = draft.entries.map((e: any) => `${e.id}:${e.staffId}`).sort();

    const regen = await api("POST", "/api/roster/generate", { token: ownerTok, body: {} });
    expect(regen.status).toBe(409);
    expect(regen.body.error).toMatch(/published/i);
    const after = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries.map((e: any) => `${e.id}:${e.staffId}`).sort();
    expect(after).toEqual(before);
  });

  it("an off day approved in a published week opens only that shift — no re-plan", async () => {
    const draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    const mine = draft.find((e) => e.staffId === staffId && e.date > today);
    if (!mine) return; // test staff got no shift this week
    const req = await api("POST", "/api/offdays", { token: staffTok, body: { kind: "offday", date: mine.date } });
    expect(req.status).toBe(200);
    const alloc = await api("POST", `/api/offdays/${req.body.request.id}/allocate`, { token: ownerTok, body: {} });
    expect(alloc.status).toBe(200);
    expect(alloc.body.allocated).toBe(true);

    const after = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
    expect(after.map((e) => e.id).sort()).toEqual(draft.map((e) => e.id).sort()); // same entries, not regenerated
    expect(after.some((e) => e.staffId === staffId && e.date === mine.date)).toBe(false);
    const byId = new Map(draft.map((e) => [e.id, e]));
    const moved = after.filter((e) => byId.get(e.id).staffId !== e.staffId);
    expect(moved.length).toBeLessThanOrEqual(3); // the opened slot(s) + at most one swap partner
    const slot = after.find((e) => e.id === mine.id);
    expect(slot.leaveByStaffId).toBe(staffId);
  });
});
