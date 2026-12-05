// Staff shift swaps: a staff member asks a colleague to trade shifts from the
// published week; the colleague accepts or declines; the owner approves (the
// shifts trade people on the draft AND the published copy) or rejects.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { stopServer } from "./stopServer";

const PORT = 5110 + Math.floor(Math.random() * 20);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
let ownerTok = "";
const tok: Record<string, string> = {};
const sid: Record<string, string> = {};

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
  const dbPath = path.resolve(__dirname, "..", "data", `test-swaps-${PORT}.db`);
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
  const ali = (await api("GET", "/api/staff", { token: ownerTok })).body.staff.find((s: any) => s.id === "ali");

  for (const name of ["swapa", "swapb", "swapc"]) {
    const created = await api("POST", "/api/staff", {
      token: ownerTok,
      body: { name: `Swap ${name.slice(-1).toUpperCase()}`, homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: name, password: "StaffPass1!" } },
    });
    expect(created.status).toBe(200);
    sid[name] = created.body.staff.id;
    let login = await api("POST", "/api/auth/login", { body: { username: name, password: "StaffPass1!", businessId } });
    if (login.body.mustChangePassword) {
      await api("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "StaffPass1!", newPassword: "StaffPass9!" } });
      login = await api("POST", "/api/auth/login", { body: { username: name, password: "StaffPass9!", businessId } });
    }
    tok[name] = login.body.token;
  }
  expect((await api("POST", "/api/roster/generate", { token: ownerTok, body: { weekStart: futureMonday, seed: 777 } })).status).toBe(200);
  expect((await api("POST", "/api/roster/publish", { token: ownerTok, body: {} })).status).toBe(200);
}, 60_000);

afterAll(() => { stopServer(server); });

/** Ask swaps from A's shifts to any colleague shift until one passes the rules. */
async function requestSomeSwap(from: string, onlyWith?: string) {
  const mine = (await api("GET", "/api/staff-portal/roster", { token: tok[from] })).body.entries as any[];
  const targets = (await api("GET", "/api/staff-portal/swap-targets", { token: tok[from] })).body.targets as any[];
  for (const m of mine) {
    for (const t of targets.filter((x) => !onlyWith || x.staffId === onlyWith)) {
      if (t.date === m.date) continue;
      const r = await api("POST", "/api/staff-portal/swaps", { token: tok[from], body: { myEntryId: m.id, theirEntryId: t.id, note: "test" } });
      if (r.status === 200) return { swap: r.body.swap, mine: m, theirs: t };
      expect([409]).toContain(r.status);
    }
  }
  return null;
}

const loginNameOf = (staffId: string) => Object.keys(sid).find((k) => sid[k] === staffId);

describe("staff swap requests", () => {
  it("colleague accepts, owner approves → shifts trade on draft and published", async () => {
    const got = await requestSomeSwap("swapa");
    expect(got, "some legal swap should exist").not.toBeNull();
    const { swap, mine, theirs } = got!;
    expect(swap.status).toBe("pending_peer");
    expect(swap.fromName).toBe("Swap A");

    // Owner can't approve before the colleague accepts.
    expect((await api("POST", `/api/swaps/${swap.id}/decide`, { token: ownerTok, body: { action: "approve" } })).status).toBe(409);
    // Requester can't accept their own request.
    expect((await api("PATCH", `/api/staff-portal/swaps/${swap.id}`, { token: tok.swapa, body: { action: "accept" } })).status).toBe(403);
    // Same shift can't be in two pending requests.
    expect((await api("POST", "/api/staff-portal/swaps", { token: tok.swapa, body: { myEntryId: mine.id, theirEntryId: theirs.id } })).status).toBe(409);

    // The colleague accepts (a seeded colleague has no login — use the owner path only if it's ours).
    const peer = loginNameOf(theirs.staffId);
    if (!peer) {
      // Swapped with a seeded staff member who has no portal login in this test: cancel and stop here.
      expect((await api("PATCH", `/api/staff-portal/swaps/${swap.id}`, { token: tok.swapa, body: { action: "cancel" } })).body.swap.status).toBe("cancelled");
      const got2 = await requestSomeSwap("swapa", sid.swapb) ?? await requestSomeSwap("swapa", sid.swapc);
      expect(got2, "a legal swap with a test colleague should exist").not.toBeNull();
      return finishApproval(got2!);
    }
    return finishApproval(got!);
  });

  it("decline and cancel end the request; owner reject leaves the roster unchanged", async () => {
    const before = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries.map((e: any) => `${e.id}:${e.staffId}`).sort();
    const got = await requestSomeSwap("swapb", sid.swapc) ?? await requestSomeSwap("swapb", sid.swapa);
    if (!got) return; // no legal pair left in this seed
    const peer = loginNameOf(got.theirs.staffId)!;
    // Unrelated staff can't see/answer it.
    const outsider = ["swapa", "swapb", "swapc"].find((n) => n !== "swapb" && n !== peer)!;
    expect((await api("PATCH", `/api/staff-portal/swaps/${got.swap.id}`, { token: tok[outsider], body: { action: "accept" } })).status).toBe(404);

    expect((await api("PATCH", `/api/staff-portal/swaps/${got.swap.id}`, { token: tok[peer], body: { action: "decline" } })).body.swap.status).toBe("declined");
    expect((await api("PATCH", `/api/staff-portal/swaps/${got.swap.id}`, { token: tok[peer], body: { action: "accept" } })).status).toBe(409);

    const again = await api("POST", "/api/staff-portal/swaps", { token: tok.swapb, body: { myEntryId: got.mine.id, theirEntryId: got.theirs.id } });
    expect(again.status).toBe(200);
    await api("PATCH", `/api/staff-portal/swaps/${again.body.swap.id}`, { token: tok[peer], body: { action: "accept" } });
    const rej = await api("POST", `/api/swaps/${again.body.swap.id}/decide`, { token: ownerTok, body: { action: "reject", note: "short staffed" } });
    expect(rej.body.swap.status).toBe("rejected");
    const after = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries.map((e: any) => `${e.id}:${e.staffId}`).sort();
    expect(after).toEqual(before);
    const notes = (await api("GET", "/api/notifications", { token: tok.swapb })).body.notifications as any[];
    expect(notes.some((n) => /rejected/.test(n.message))).toBe(true);
  });
});

async function finishApproval({ swap, mine, theirs }: { swap: any; mine: any; theirs: any }) {
  const peer = loginNameOf(theirs.staffId)!;
  const incoming = (await api("GET", "/api/staff-portal/swaps", { token: tok[peer] })).body.swaps as any[];
  expect(incoming.some((r) => r.id === swap.id)).toBe(true);
  const acc = await api("PATCH", `/api/staff-portal/swaps/${swap.id}`, { token: tok[peer], body: { action: "accept" } });
  expect(acc.body.swap.status).toBe("pending_owner");
  expect((await api("GET", "/api/swaps", { token: ownerTok })).body.swaps.some((r: any) => r.id === swap.id && r.status === "pending_owner")).toBe(true);

  const ok = await api("POST", `/api/swaps/${swap.id}/decide`, { token: ownerTok, body: { action: "approve" } });
  expect(ok.status).toBe(200);
  expect(ok.body.swap.status).toBe("approved");

  const draft = (await api("GET", "/api/roster/draft", { token: ownerTok })).body.entries as any[];
  expect(draft.find((e) => e.id === mine.id).staffId).toBe(theirs.staffId);
  expect(draft.find((e) => e.id === theirs.id).staffId).toBe(swap.fromStaffId);
  // Requester's portal (published copy) shows the colleague's shift now.
  const portal = (await api("GET", "/api/staff-portal/roster", { token: tok.swapa })).body.entries as any[];
  expect(portal.some((e) => e.id === theirs.id)).toBe(true);
  expect(portal.some((e) => e.id === mine.id)).toBe(false);
  // Week stays published — no regenerate happened.
  expect((await api("GET", "/api/roster/draft", { token: ownerTok })).body.published).toBe(true);
}
