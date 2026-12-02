// P1 integration tests: auth, permissions, staff/branch/template/settings CRUD,
// roster generate + pin preservation, draft/publish workflow, off-day → leave →
// replacement acceptance, attendance, notifications, business isolation, and
// AI-chat/shared-state wiring. Runs the real server on an ephemeral port.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

const PORT = 4700 + Math.floor(Math.random() * 200);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
let piaToken: string; // owner of the empty production business
let benStaffId: string; // linked staff record of the benstaff account
let benTempPassword: string;
let bizId: string; // Alice's business id (for staff username login)

async function api(method: string, path: string, opts: { token?: string; body?: any } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

beforeAll(async () => {
  const dbPath = path.resolve(__dirname, "..", "data", `test-api-${PORT}.db.json`);
  rmSync(dbPath, { force: true });
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.resolve(__dirname, "..", "data", `test-api-${PORT}.db.json`) },
    shell: true,
    stdio: "ignore",
  });
  // wait for readiness
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}, 40000);

afterAll(() => {
  server?.kill();
});

describe("health", () => {
  it("responds publicly without auth", async () => {
    const r = await api("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});

describe("auth and business registration", () => {
  it("registers an owner with a DEMO business (sample data for evaluation)", async () => {
    const r = await api("POST", "/api/auth/register", {
      body: { name: "Alice Owner", email: "alice@test.local", password: "password123", businessName: "Alice Cafe", demo: true },
    });
    expect(r.status).toBe(200);
    expect(r.body.token).toBeTruthy();
    expect(r.body.user.role).toBe("owner");
    expect(r.body.business.name).toBe("Alice Cafe");
    bizId = r.body.business.id;
  });

  it("production registration creates an EMPTY business (V11)", async () => {
    const r = await api("POST", "/api/auth/register", {
      body: { name: "Pia Prod", email: "pia@test.local", password: "password123", businessName: "Pia Biz" },
    });
    expect(r.status).toBe(200);
    piaToken = r.body.token;
    const branches = await api("GET", "/api/branches", { token: piaToken });
    expect(branches.body.branches).toHaveLength(0);
    const staff = await api("GET", "/api/staff", { token: piaToken });
    expect(staff.body.staff).toHaveLength(0);
  });

  it("rejects duplicate email, short passwords and bad emails", async () => {
    expect((await api("POST", "/api/auth/register", { body: { name: "X", email: "alice@test.local", password: "password123", businessName: "Y" } })).status).toBe(409);
    expect((await api("POST", "/api/auth/register", { body: { name: "X", email: "bob@test.local", password: "short", businessName: "Y" } })).status).toBe(422);
    expect((await api("POST", "/api/auth/register", { body: { name: "X", email: "not-an-email", password: "password123", businessName: "Y" } })).status).toBe(422);
  });

  it("logs in and returns identity via /me", async () => {
    const login = await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } });
    expect(login.status).toBe(200);
    expect((await api("GET", "/api/auth/me", { token: login.body.token })).body.user.email).toBe("alice@test.local");
    expect((await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "wrong" } })).status).toBe(401);
  });

  it("rejects protected endpoints without a token", async () => {
    expect((await api("GET", "/api/staff")).status).toBe(401);
    expect((await api("GET", "/api/roster/draft")).status).toBe(401);
  });
});

describe("role permissions (server-side)", () => {
  let ownerToken: string;
  let staffToken: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    // Owner creates a staff account with a USERNAME login (V11).
    const staffRes = await api("POST", "/api/staff", {
      token: ownerToken,
      body: { name: "Ben Staff", homeShopId: "shop-a", account: { username: "benstaff" } },
    });
    expect(staffRes.status).toBe(200);
    expect(staffRes.body.account.username).toBe("benstaff");
    expect(staffRes.body.account.tempPassword).toBeTruthy();
    const benLogin = await api("POST", "/api/auth/login", {
      body: { businessId: staffRes.body.staff ? (await api("GET", "/api/auth/me", { token: ownerToken })).body.business.id : "", username: "benstaff", password: staffRes.body.account.tempPassword },
    });
    expect(benLogin.status).toBe(200);
    expect(benLogin.body.mustChangePassword).toBe(true);
    staffToken = benLogin.body.token;
    benStaffId = benLogin.body.user.staffId;
    benTempPassword = staffRes.body.account.tempPassword;
  });

  it("staff cannot access owner-only endpoints", async () => {
    for (const [method, path] of [
      ["GET", "/api/staff"], ["POST", "/api/staff"], ["GET", "/api/settings"], ["PUT", "/api/settings"],
      ["POST", "/api/roster/generate"], ["GET", "/api/roster/draft"], ["POST", "/api/roster/publish"],
      ["GET", "/api/roster/published"], ["GET", "/api/offdays"], ["GET", "/api/replacements"],
      ["GET", "/api/attendance"], ["POST", "/api/chat"], ["GET", "/api/chat/proposals"], ["GET", "/api/audit"],
    ] as const) {
      const r = await api(method, path, { token: staffToken, body: method === "GET" ? undefined : {} });
      expect(r.status, `${method} ${path} should be owner-only`).toBe(403);
    }
  });

  it("staff cannot read the draft roster (V11)", async () => {
    expect((await api("GET", "/api/roster/draft", { token: staffToken })).status).toBe(403);
  });

  it("owner cannot access staff-portal endpoints", async () => {
    expect((await api("GET", "/api/staff-portal/roster", { token: ownerToken })).status).toBe(403);
    expect((await api("GET", "/api/staff-portal/replacements", { token: ownerToken })).status).toBe(403);
  });
});

describe("staff, branch, template, settings CRUD", () => {
  let ownerToken: string;
  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
  });

  it("creates, updates and removes staff", async () => {
    const created = await api("POST", "/api/staff", { token: ownerToken, body: { name: "Cara", type: "part_time", homeShopId: "shop-b", maxHoursPerWeek: 20, account: { username: `cara-${Date.now()}` } } });
    expect(created.status).toBe(200);
    const id = created.body.staff.id;
    const patched = await api("PATCH", `/api/staff/${id}`, { token: ownerToken, body: { phone: "012-3456789", active: false } });
    expect(patched.body.staff.phone).toBe("012-3456789");
    expect(patched.body.staff.active).toBe(false);
    expect((await api("DELETE", `/api/staff/${id}`, { token: ownerToken })).status).toBe(200);
    expect((await api("PATCH", `/api/staff/${id}`, { token: ownerToken, body: { name: "Z" } })).status).toBe(404);
  });

  it("validates staff input against existing branches", async () => {
    expect((await api("POST", "/api/staff", { token: ownerToken, body: { name: "X", homeShopId: "nope" } })).status).toBe(422);
    expect((await api("POST", "/api/staff", { token: ownerToken, body: { name: "" } })).status).toBe(422);
  });

  it("creates and patches a branch and a shift template", async () => {
    const branch = await api("POST", "/api/branches", { token: ownerToken, body: { name: "Shop D", colour: "#7c3aed", minPeopleInShop: 2 } });
    expect(branch.status).toBe(200);
    const shopId = branch.body.branch.id;
    const patched = await api("PATCH", `/api/branches/${shopId}`, { token: ownerToken, body: { openingHours: { 6: { open: 600, close: 1200 } } } });
    expect(patched.body.branch.openingHours[6].open).toBe(600);
    const template = await api("POST", "/api/shift-templates", {
      token: ownerToken, body: { shopId, name: "Mid", start: 600, end: 1200, breakWindowStart: 720, breakWindowEnd: 840, staffNeeded: { 1: 2 } },
    });
    expect(template.status).toBe(200);
    expect((await api("DELETE", `/api/shift-templates/${template.body.template.id}`, { token: ownerToken })).status).toBe(200);
    expect((await api("DELETE", `/api/branches/${shopId}`, { token: ownerToken })).status).toBe(200);
  });

  it("updates settings and keeps the engine in sync", async () => {
    const put = await api("PUT", "/api/settings", { token: ownerToken, body: { maxHoursPerWeek: 44, offdayDeadline: { weekday: 3, time: 1200 } } });
    expect(put.status).toBe(200);
    expect(put.body.settings.maxHoursPerWeek).toBe(44);
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    // draft endpoint is owner-only but engine reads business via shared state:
    expect(draft.status).toBe(200);
  });
});

describe("roster: generate, pin preservation, manual edit, draft/publish", () => {
  let ownerToken: string;
  let staffToken: string;
  let pinnedEntryId: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    staffToken = (await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: benTempPassword } })).body.token;
  });

  it("generates a draft roster", async () => {
    const gen = await api("POST", "/api/roster/generate", { token: ownerToken, body: {} });
    expect(gen.status).toBe(200);
    expect(gen.body.entries.length).toBeGreaterThan(0);
    expect(Array.isArray(gen.body.warnings)).toBe(true);
  });

  it("preserves pinned entries across regeneration (V11)", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    pinnedEntryId = draft.body.entries[0].id;
    await api("PATCH", `/api/roster/draft/entries/${pinnedEntryId}`, { token: ownerToken, body: { pinned: true } });
    const regen = await api("POST", "/api/roster/generate", { token: ownerToken, body: { seed: 7 } });
    expect(regen.body.pinnedCount).toBe(1);
    expect(regen.body.entries.some((e: any) => e.id === pinnedEntryId && e.pinned)).toBe(true);
  });

  it("manual edits update warnings via the shared state", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    const open = draft.body.entries.find((e: any) => e.staffId !== "unassigned" && !e.pinned && e.id !== pinnedEntryId);
    const patch = await api("PATCH", `/api/roster/draft/entries/${open.id}`, { token: ownerToken, body: { staffId: "unassigned" } });
    expect(patch.status).toBe(200);
    expect(patch.body.entry.staffId).toBe("unassigned");
    expect(Array.isArray(patch.body.warnings)).toBe(true);
    // invalid staff rejected
    expect((await api("PATCH", `/api/roster/draft/entries/${open.id}`, { token: ownerToken, body: { staffId: "ghost" } })).status).toBe(422);
    // add-entry validation
    const add = await api("POST", "/api/roster/draft/entries", { token: ownerToken, body: { shiftTemplateId: "a-morning", date: draft.body.weekStart, staffId: "ali" } });
    expect([200, 409]).toContain(add.status); // 409 = hard-rule flagged, force available
    expect((await api("POST", "/api/roster/draft/entries", { token: ownerToken, body: { shiftTemplateId: "ghost", date: draft.body.weekStart } })).status).toBe(422);
  });

  it("publishes and reads history; staff portal sees only published", async () => {
    const pub = await api("POST", "/api/roster/publish", { token: ownerToken, body: {} });
    expect(pub.status).toBe(200);
    expect(pub.body.published.entries.length).toBeGreaterThan(0);
    const history = await api("GET", "/api/roster/published", { token: ownerToken });
    expect(history.body.published.length).toBe(1);
    const weekStart = pub.body.published.weekStart;
    expect((await api("GET", `/api/roster/published/${weekStart}`, { token: ownerToken })).status).toBe(200);
    // staff portal now sees the published week
    const portal = await api("GET", "/api/staff-portal/roster", { token: staffToken });
    expect(portal.status).toBe(200);
    expect(portal.body.weekStart).toBe(weekStart);
    // draft remains invisible to staff even after publish (V11)
    expect((await api("GET", "/api/roster/draft", { token: staffToken })).status).toBe(403);
    // publishing an empty draft is blocked
    expect((await api("POST", "/api/roster/publish", { token: ownerToken, body: { weekStart: "2027-01-04" } })).status).toBe(409);
  });
});

describe("off-day request → approval → replacement acceptance", () => {
  let ownerToken: string;
  let staffToken: string;
  let staffStaffId: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    staffToken = (await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: benTempPassword } })).body.token;
    const me = await api("GET", "/api/auth/me", { token: staffToken });
    staffStaffId = me.body.user.staffId;
  });

  it("staff requests an off day; owner approves; leave applies immediately (V11)", async () => {
    // Ensure ben is scheduled (regenerate until present, else assign manually).
    let draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    let benEntry = draft.body.entries.find((e: any) => e.staffId === staffStaffId);
    if (!benEntry) {
      const add = await api("POST", "/api/roster/draft/entries", {
        token: ownerToken, body: { shiftTemplateId: "a-morning", date: draft.body.weekStart, staffId: staffStaffId },
      });
      if (add.status === 409) {
        const forced = await api("POST", "/api/roster/draft/entries", {
          token: ownerToken, body: { shiftTemplateId: "a-morning", date: draft.body.weekStart, staffId: staffStaffId, force: true },
        });
        benEntry = forced.body.entry;
      } else {
        benEntry = add.body.entry;
      }
    }
    expect(benEntry).toBeTruthy();
    const date = benEntry.date;

    const req = await api("POST", "/api/offdays", { token: staffToken, body: { date, note: "family matter" } });
    expect(req.status).toBe(200);
    // limit enforcement: second request in the same week is rejected
    const otherDate = date === draft.body.weekStart ? "" : draft.body.weekStart;
    if (otherDate) {
      expect((await api("POST", "/api/offdays", { token: staffToken, body: { date: otherDate } })).status).toBe(409);
    }

    const approve = await api("PATCH", `/api/offdays/${req.body.request.id}`, { token: ownerToken, body: { status: "given" } });
    expect(approve.status).toBe(200);
    // immediate effect: ben's shift that date is now unassigned
    const after = await api("GET", "/api/roster/draft", { token: ownerToken });
    const entry = after.body.entries.find((e: any) => e.id === benEntry.id);
    expect(entry.staffId).toBe("unassigned");
    // staff draft still hidden; staff sees own portal roster only when published
    expect((await api("GET", "/api/offdays", { token: staffToken })).status).toBe(403);
  });

  it("replacement request requires staff acceptance before assignment (V11)", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    const open = draft.body.entries.find((e: any) => e.staffId === "unassigned");
    expect(open).toBeTruthy();

    // fairness-ranked suggestions (Yicheng's rankReplacements reused)
    const sug = await api("GET", `/api/replacements/suggest?entryId=${open.id}`, { token: ownerToken });
    expect(sug.status).toBe(200);
    expect(Array.isArray(sug.body.rankedStaffIds)).toBe(true);

    // pick ben (who has a login) if ranked, else ben directly
    const rep = await api("POST", "/api/replacements", { token: ownerToken, body: { entryId: open.id, staffId: staffStaffId } });
    expect(rep.status).toBe(200);
    const repId = rep.body.request.id;

    // entry is NOT assigned before acceptance
    const before = await api("GET", "/api/roster/draft", { token: ownerToken });
    expect(before.body.entries.find((e: any) => e.id === open.id).staffId).toBe("unassigned");

    // staff sees the request in the portal and accepts
    const mine = await api("GET", "/api/staff-portal/replacements", { token: staffToken });
    expect(mine.body.requests.some((r: any) => r.id === repId)).toBe(true);
    const accept = await api("PATCH", `/api/staff-portal/replacements/${repId}`, { token: staffToken, body: { action: "accept" } });
    expect(accept.status).toBe(200);
    expect(accept.body.entry.staffId).toBe(staffStaffId);
    expect(accept.body.entry.status).toBe("replacement");

    // double-respond is rejected
    expect((await api("PATCH", `/api/staff-portal/replacements/${repId}`, { token: staffToken, body: { action: "decline" } })).status).toBe(409);
    // owner cannot respond on behalf of staff
    expect((await api("PATCH", `/api/staff-portal/replacements/${repId}`, { token: ownerToken, body: { action: "decline" } })).status).toBe(403);
  });

  it("decline flow works for another pending request", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    const open = draft.body.entries.find((e: any) => e.staffId === "unassigned");
    if (!open) return; // no open slots left — fine
    const rep = await api("POST", "/api/replacements", { token: ownerToken, body: { entryId: open.id, staffId: staffStaffId } });
    if (rep.status !== 200) return;
    const dec = await api("PATCH", `/api/staff-portal/replacements/${rep.body.request.id}`, { token: staffToken, body: { action: "decline" } });
    expect(dec.status).toBe(200);
    expect(dec.body.request.status).toBe("declined");
  });
});

describe("V11 additions", () => {
  let ownerToken: string;
  let staffToken: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    staffToken = (await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: benTempPassword } })).body.token;
  });

  it("temp-password change flow: requires current password, enforces rules", async () => {
    expect((await api("POST", "/api/auth/change-password", { token: staffToken, body: { currentPassword: "wrong", newPassword: "newpass123" } })).status).toBe(401);
    const ok = await api("POST", "/api/auth/change-password", { token: staffToken, body: { currentPassword: benTempPassword, newPassword: "bennewpass123" } });
    expect(ok.status).toBe(200);
    // old temp password no longer works; new one does
    expect((await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: benTempPassword } })).status).toBe(401);
    const relogin = await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: "bennewpass123" } });
    expect(relogin.status).toBe(200);
    expect(relogin.body.mustChangePassword).toBe(false);
    staffToken = relogin.body.token;
    benTempPassword = "bennewpass123"; // later suites log in with the new password
  });

  it("off-day allocation is engine-decided with reason + alternative when refused", async () => {
    // Ensure ben has a shift, then request that day off. The weekly limit may
    // already be used by an earlier suite — cancel it to make room if needed.
    const offdays = await api("GET", "/api/offdays", { token: ownerToken });
    for (const r of offdays.body.requests.filter((x: any) => x.staffId === benStaffId && (x.status === "requested" || x.status === "given"))) {
      await api("PATCH", `/api/offdays/${r.id}`, { token: ownerToken, body: { status: "cancelled" } });
    }
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    let benEntry = draft.body.entries.find((e: any) => e.staffId === benStaffId);
    if (!benEntry) {
      const add = await api("POST", "/api/roster/draft/entries", { token: ownerToken, body: { shiftTemplateId: "a-morning", date: draft.body.weekStart, staffId: benStaffId, force: true } });
      benEntry = add.body.entry;
    }
    const reqRes = await api("POST", "/api/offdays", { token: staffToken, body: { date: benEntry.date } });
    expect(reqRes.status).toBe(200);
    const alloc = await api("POST", `/api/offdays/${reqRes.body.request.id}/allocate`, { token: ownerToken, body: {} });
    expect(alloc.status).toBe(200);
    expect(typeof alloc.body.allocated).toBe("boolean");
    if (!alloc.body.allocated) {
      expect(alloc.body.request.notGivenReason).toBeTruthy();
      expect("alternativeDate" in alloc.body.request).toBe(true);
    } else {
      // Allocation re-generates the roster; Ben's slot for that date must now
      // be open (his old entry id may have been replaced by regeneration).
      const after = await api("GET", "/api/roster/draft", { token: ownerToken });
      const mine = after.body.entries.filter((e: any) => e.staffId === benStaffId && e.date === benEntry.date);
      expect(mine).toHaveLength(0);
    }
  });

  it("staff-facing WhatsApp export renders the PUBLISHED roster (V11)", async () => {
    // A publish may already exist from an earlier suite; publishing again just
    // snapshots the current draft. Either way, staff export must succeed after
    // a publish and use the published weekStart.
    await api("POST", "/api/roster/publish", { token: ownerToken, body: {} });
    const after = await api("GET", "/api/staff-portal/export/whatsapp", { token: staffToken });
    expect(after.status).toBe(200);
    expect(typeof after.body.text).toBe("string");
    expect(after.body.weekStart).toBeTruthy();
  });

  it("dashboard returns live aggregates only", async () => {
    const dash = await api("GET", "/api/dashboard", { token: ownerToken });
    expect(dash.status).toBe(200);
    expect(dash.body.totals.branches).toBeGreaterThan(0);
    expect(dash.body.totals.staff).toBeGreaterThan(0);
    expect(["draft", "published"]).toContain(dash.body.rosterStatus);
    expect(Array.isArray(dash.body.upcoming)).toBe(true);
  });
});

describe("attendance, notifications, audit", () => {
  let ownerToken: string;
  let staffToken: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    staffToken = (await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: benTempPassword } })).body.token;
  });

  it("owner records attendance; staff reads own records only", async () => {
    const me = await api("GET", "/api/auth/me", { token: staffToken });
    const rec = await api("POST", "/api/attendance", { token: ownerToken, body: { staffId: me.body.user.staffId, date: "2026-12-08", status: "present", checkIn: "09:05" } });
    expect(rec.status).toBe(200);
    const mine = await api("GET", "/api/staff-portal/attendance", { token: staffToken });
    expect(mine.body.records.length).toBe(1);
    expect((await api("POST", "/api/attendance", { token: ownerToken, body: { staffId: "ghost", date: "2026-12-08", status: "present" } })).status).toBe(404);
    expect((await api("POST", "/api/attendance", { token: ownerToken, body: { staffId: me.body.user.staffId, date: "2026-12-08", status: "bogus" } })).status).toBe(422);
  });

  it("notifications accumulate and can be marked read", async () => {
    const ownerNotifs = await api("GET", "/api/notifications", { token: ownerToken });
    expect(ownerNotifs.status).toBe(200);
    expect(ownerNotifs.body.notifications.length).toBeGreaterThan(0);
    const first = ownerNotifs.body.notifications[0];
    await api("PATCH", `/api/notifications/${first.id}/read`, { token: ownerToken });
    const after = await api("GET", "/api/notifications", { token: ownerToken });
    expect(after.body.notifications.find((n: any) => n.id === first.id).read).toBe(true);
  });

  it("audit log is retained and undo endpoint responds (V11 + undo added)", async () => {
    const audit = await api("GET", "/api/audit", { token: ownerToken });
    expect(audit.status).toBe(200);
    // Undo either reverts the last AI apply (200) or reports nothing to undo
    // (409). It must never 404 — the endpoint is part of the contract now.
    const undo = await api("POST", "/api/chat/undo", { token: ownerToken, body: {} });
    expect([200, 409]).toContain(undo.status);
  });
});

describe("AI chat on shared state (owner-only)", () => {
  let ownerToken: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
  });

  it("chat requires owner role and shared state is intact", async () => {
    // Without an ILMU key the chat returns 503; the key IS configured in tests
    // only if backend/.env exists — accept both outcomes.
    const chat = await api("POST", "/api/chat", { token: ownerToken, body: { message: "Remove Ali's Monday shift" } });
    expect([200, 503]).toContain(chat.status);
    const health = await api("GET", "/api/chat/health", { token: ownerToken });
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
  });

  it("chat health never exposes the API key", async () => {
    const health = await api("GET", "/api/chat/health", { token: ownerToken });
    expect(JSON.stringify(health.body).toLowerCase()).not.toContain("apikey");
    expect(JSON.stringify(health.body)).not.toContain("ILMU_API_KEY=");
  });

  it("whatsapp export returns text on demand (separate from publish)", async () => {
    const wa = await api("GET", "/api/export/whatsapp", { token: ownerToken });
    expect(wa.status).toBe(200);
    expect(typeof wa.body.text).toBe("string");
    expect(wa.body.text.length).toBeGreaterThan(10);
  });
});

describe("P3: swap, replacement cancel, attendance confirm, staff offday history", () => {
  let ownerToken: string;
  let staffToken: string;

  beforeAll(async () => {
    ownerToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    staffToken = (await api("POST", "/api/auth/login", { body: { businessId: bizId, username: "benstaff", password: benTempPassword } })).body.token;
  });

  it("manual swap validates both assignments together and is atomic", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    const assigned = draft.body.entries.filter((e: any) => e.staffId !== "unassigned" && !e.pinned);
    if (assigned.length < 2) return; // need two swappable entries
    const [a, b] = assigned;
    const ok = await api("POST", "/api/roster/draft/swap", { token: ownerToken, body: { entryIdA: a.id, entryIdB: b.id } });
    if (ok.status === 409) {
      // hard rules blocked the swap — details must be present, roster unchanged
      expect(ok.body.details?.violations.length).toBeGreaterThan(0);
      const after = await api("GET", "/api/roster/draft", { token: ownerToken });
      expect(after.body.entries.find((e: any) => e.id === a.id).staffId).toBe(a.staffId);
      expect(after.body.entries.find((e: any) => e.id === b.id).staffId).toBe(b.staffId);
    } else {
      expect(ok.status).toBe(200);
      const after = await api("GET", "/api/roster/draft", { token: ownerToken });
      expect(after.body.entries.find((e: any) => e.id === a.id).staffId).toBe(b.staffId);
      expect(after.body.entries.find((e: any) => e.id === b.id).staffId).toBe(a.staffId);
    }
    // invalid: swap with itself
    expect((await api("POST", "/api/roster/draft/swap", { token: ownerToken, body: { entryIdA: a.id, entryIdB: a.id } })).status).toBe(422);
    // staff cannot swap
    expect((await api("POST", "/api/roster/draft/swap", { token: staffToken, body: { entryIdA: a.id, entryIdB: b.id } })).status).toBe(403);
  });

  it("swap refuses pinned entries", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    const pinned = draft.body.entries.find((e: any) => e.pinned);
    const other = draft.body.entries.find((e: any) => !e.pinned && e.id !== pinned?.id);
    if (!pinned || !other) return;
    const r = await api("POST", "/api/roster/draft/swap", { token: ownerToken, body: { entryIdA: pinned.id, entryIdB: other.id } });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/pinned/i);
  });

  it("replacement cancel works only on pending requests", async () => {
    const draft = await api("GET", "/api/roster/draft", { token: ownerToken });
    const open = draft.body.entries.find((e: any) => e.staffId === "unassigned");
    if (!open) return;
    const rep = await api("POST", "/api/replacements", { token: ownerToken, body: { entryId: open.id, staffId: benStaffId } });
    if (rep.status !== 200) return;
    const cancel = await api("PATCH", `/api/replacements/${rep.body.request.id}/cancel`, { token: ownerToken });
    expect(cancel.status).toBe(200);
    expect(cancel.body.request.status).toBe("cancelled");
    // cancelling again conflicts
    expect((await api("PATCH", `/api/replacements/${rep.body.request.id}/cancel`, { token: ownerToken })).status).toBe(409);
    // staff cannot cancel
    expect((await api("PATCH", `/api/replacements/${rep.body.request.id}/cancel`, { token: staffToken })).status).toBe(403);
  });

  it("attendance records default to assumed; owner confirm marks verified", async () => {
    const rec = await api("POST", "/api/attendance", { token: ownerToken, body: { staffId: benStaffId, date: "2026-12-09", status: "present" } });
    expect(rec.status).toBe(200);
    expect(rec.body.record.assumed).toBe(true);
    const patch = await api("PATCH", `/api/attendance/${rec.body.record.id}`, { token: ownerToken, body: { status: "late", checkIn: "09:20" } });
    expect(patch.status).toBe(200);
    expect(patch.body.record.assumed).toBe(false);
    expect(patch.body.record.verifiedBy).toBeTruthy();
  });

  it("staff portal exposes own off-day request history with outcomes", async () => {
    const r = await api("GET", "/api/staff-portal/offdays", { token: staffToken });
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.requests)).toBe(true);
    for (const req of r.body.requests) {
      expect(req.staffId).toBe(benStaffId);
    }
  });
});

describe("business data isolation", () => {
  it("a second business cannot see or mutate the first business's data", async () => {
    const reg = await api("POST", "/api/auth/register", {
      body: { name: "Oscar Other", email: "oscar@test.local", password: "password123", businessName: "Other Biz", demo: true },
    });
    const otherToken = reg.body.token;
    const staff = await api("GET", "/api/staff", { token: otherToken });
    // Second business is seeded from the same sample clone, so compare object
    // identity via a mutation: rename a staff member here, verify Alice's is untouched.
    const target = staff.body.staff.find((s: any) => s.name === "Ali");
    await api("PATCH", `/api/staff/${target.id}`, { token: otherToken, body: { name: "Ali Renamed" } });
    const aliceToken = (await api("POST", "/api/auth/login", { body: { email: "alice@test.local", password: "password123" } })).body.token;
    const aliceStaff = await api("GET", "/api/staff", { token: aliceToken });
    expect(aliceStaff.body.staff.find((s: any) => s.name === "Ali")).toBeTruthy();
    expect(aliceStaff.body.staff.some((s: any) => s.name === "Ali Renamed")).toBe(false);
    // cross-business reads are impossible: ids are scoped
    const r = await api("GET", "/api/roster/draft", { token: otherToken });
    expect(r.status).toBe(200);
    expect(r.body.staff.some((s: any) => s.name === "Ali Renamed")).toBe(true);
  });
});
