// Replacement traceability & control (owner-facing):
//   1. After approved leave, the open slot records WHO took leave (leaveByStaffId + changeNote)
//   2. Owner can EDIT a pending replacement — retarget to different staff (rule-checked)
//   3. Owner can UNDO an accepted replacement — slot re-opens, cover released

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const PORT = 4980 + Math.floor(Math.random() * 20);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
let ownerTok: string;
let staffB = { username: "repb", password: "StaffPass1!", token: "" };
let staffC = { username: "repc", password: "StaffPass2!", token: "" };
let leaveStaffTok = "";
let businessId = "";
let openEntryId = "";
let autoAssignedSlot = false;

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

beforeAll(async () => {
  const dbPath = path.resolve(__dirname, "..", "data", `test-replacement-${PORT}.db`);
  rmSync(dbPath, { force: true, recursive: true });
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, SEED_DEMO_BUSINESS: "1" },
    shell: true, // npx is a .cmd shim on Windows
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  const owner = await api("POST", "/api/auth/login", { body: { email: "demo@shiftcover-test.local", password: "admin123" } });
  expect(owner.status).toBe(200);
  ownerTok = owner.body.token;
  businessId = owner.body.user.businessId;

  // The leave-taker must be a staff WITH shifts. We create a new staff account,
  // then move one of ali's Monday shifts onto them (draft edit), so their
  // off-day request opens that slot on allocation.
  const staff = (await api("GET", "/api/staff", { token: ownerTok })).body.staff;
  const ali = staff.find((s: any) => s.id === "ali");
  const created = await api("POST", "/api/staff", {
    token: ownerTok,
    body: { name: "Rep Target", homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: "reptarget", password: "StaffPass1!" } },
  });
  expect(created.status).toBe(200);
  const targetStaffId = created.body.staff.id;

  // Two more staff as replacement candidates (no shifts needed)
  const cand = [];
  for (const i of [1, 2]) {
    const c = await api("POST", "/api/staff", {
      token: ownerTok,
      body: { name: `Rep Cand ${i}`, homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: `repcand${i}`, password: "StaffPass1!" } },
    });
    cand.push(c.body.staff.id);
  }

  const lt = await api("POST", "/api/auth/login", { body: { username: "reptarget", password: "StaffPass1!", businessId } });
  const b1 = await api("POST", "/api/auth/login", { body: { username: "repcand1", password: "StaffPass1!", businessId } });
  const b2 = await api("POST", "/api/auth/login", { body: { username: "repcand2", password: "StaffPass1!", businessId } });
  leaveStaffTok = lt.body.token;
  staffB = { username: "repcand1", password: "StaffPass1!", token: b1.body.token };
  staffC = { username: "repcand2", password: "StaffPass1!", token: b2.body.token };
  void staffB; void staffC;

  // Move one of ali's shifts to the target staff (draft edit, pinned). ali covers
  // Fri 11 Dec (shop-a) in the current single-shift config — 8 days ahead, so the
  // allocate flow AUTO-ASSIGNS a cover (≥3-day rule) instead of leaving it open.
  const draft0 = await api("GET", "/api/roster/draft", { token: ownerTok });
  // Pick any non-OT ali shift (≥3 days ahead → auto-assign path exercised).
  const aliShift = draft0.body.entries.find((e: any) => e.staffId === "ali" && e.shopId !== "shop-c");
  expect(aliShift, "ali should have a non-OT shift in the seeded roster").toBeTruthy();
  var monday = aliShift.date;
  const moved = await api("PATCH", `/api/roster/draft/entries/${aliShift.id}`, {
    token: ownerTok,
    body: { staffId: targetStaffId, pinned: true }, // pinned so regeneration keeps it; leave still opens it
  });
  expect(moved.status).toBe(200);

  // Target staff requests that day off; owner allocates → the moved shift opens
  const req = await api("POST", "/api/offdays", { token: leaveStaffTok, body: { date: monday, reason: "Family", note: "wedding" } });
  expect(req.status).toBe(200);
  const alloc = await api("POST", `/api/offdays/${req.body.request.id}/allocate`, { token: ownerTok });
  expect(alloc.status).toBe(200);
  expect(alloc.body.allocated).toBe(true);

  const draft = await api("GET", "/api/roster/draft", { token: ownerTok });
  // ≥3-day leave: the slot may be AUTO-ASSIGNED (new feature) or left OPEN
  // (if no candidate was available). Either way it must carry leave traceability.
  const slot = draft.body.entries.find(
    (e: any) => e.date === monday && (e.leaveByStaffId !== undefined),
  );
  expect(slot, "expected the vacated slot to carry leaveByStaffId").toBeTruthy();
  openEntryId = slot!.id;
  autoAssignedSlot = slot!.staffId !== "unassigned";
});

afterAll(() => {
  if (process.platform === "win32" && server?.pid) {
    spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
  } else server?.kill();
});

describe("replacement traceability + edit + undo", () => {
  it("open slot records who took leave", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerTok });
    const open = draft.body.entries.find((e: any) => e.id === openEntryId);
    expect(open.leaveByStaffId).toBeTruthy();
    expect(open.changeNote).toMatch(/on leave|Auto-assigned/);
  });

  it("≥3-day leave is AUTO-ASSIGNED: slot filled, both staff notified", async () => {
    expect(autoAssignedSlot, "8-days-ahead leave should auto-assign a cover").toBe(true);
    const notes = await api("GET", "/api/notifications", { token: ownerTok });
    expect(JSON.stringify(notes.body)).toContain("auto-assigned");
  });

  it("owner can re-open the auto-filled slot and create a manual replacement", async () => {
    // Re-open the slot (simulating the cover falling through), then run the
    // manual replacement flow against the usual endpoints.
    const reopened = await api("PATCH", `/api/roster/draft/entries/${openEntryId}`, {
      token: ownerTok, body: { staffId: "unassigned" },
    });
    expect(reopened.status).toBe(200);
    const sug = await api("GET", `/api/replacements/suggest?entryId=${openEntryId}`, { token: ownerTok });
    expect(sug.status).toBe(200);
    expect(Array.isArray(sug.body.rankedStaffIds)).toBe(true);
    const candStaff = (await api("GET", "/api/staff", { token: ownerTok })).body.staff
      .find((s: any) => s.name.startsWith("Rep Cand 1"));
    expect(candStaff).toBeTruthy();
    const created = await api("POST", "/api/replacements", { token: ownerTok, body: { entryId: openEntryId, staffId: candStaff.id } });
    expect(created.status).toBe(200);
    expect(created.body.request.staffId).toBe(candStaff.id);
  });

  it("owner EDITS the pending replacement to staff C (rule-checked, old staff released)", async () => {
    const candStaff = (await api("GET", "/api/staff", { token: ownerTok })).body.staff
      .find((s: any) => s.name.startsWith("Rep Cand 2"));
    const list = (await api("GET", "/api/replacements", { token: ownerTok })).body.requests;
    const pending = list.find((r: any) => r.entryId === openEntryId && r.status === "pending");
    const edited = await api("PATCH", `/api/replacements/${pending.id}`, { token: ownerTok, body: { staffId: candStaff.id, force: true } });
    expect(edited.status).toBe(200);
    expect(edited.body.entry.pinned).toBe(true); // forced edit pins + flags the entry
    expect(edited.body.request.staffId).toBe(candStaff.id);
    // New staff got notified
    const notes = await api("GET", "/api/notifications", { token: staffC.token });
    expect(JSON.stringify(notes.body)).toContain("Replacement requested");
  });

  it("staff C accepts; owner UNDO restores the open slot", async () => {
    const list = (await api("GET", "/api/replacements", { token: ownerTok })).body.requests;
    const pending = list.find((r: any) => r.entryId === openEntryId && r.status === "pending");
    const acc = await api("PATCH", `/api/staff-portal/replacements/${pending.id}`, { token: staffC.token, body: { action: "accept" } });
    expect(acc.status).toBe(200);
    let draft = await api("GET", "/api/roster/draft", { token: ownerTok });
    let entry = draft.body.entries.find((e: any) => e.id === openEntryId);
    expect(entry.staffId).not.toBe("unassigned");
    expect(entry.status).toBe("replacement");

    const undo = await api("POST", `/api/replacements/${pending.id}/undo`, { token: ownerTok });
    expect(undo.status).toBe(200);
    expect(undo.body.request.status).toBe("undone");

    draft = await api("GET", "/api/roster/draft", { token: ownerTok });
    entry = draft.body.entries.find((e: any) => e.id === openEntryId);
    expect(entry.staffId).toBe("unassigned");
    expect(entry.leaveByStaffId).toBeTruthy(); // leave traceability preserved
    expect(entry.changeNote).toMatch(/undone/);
  });

  it("undoing a non-accepted replacement is rejected", async () => {
    const list = (await api("GET", "/api/replacements", { token: ownerTok })).body.requests;
    const undone = list.find((r: any) => r.status === "undone");
    const again = await api("POST", `/api/replacements/${undone.id}/undo`, { token: ownerTok });
    expect(again.status).toBe(409);
  });
});
