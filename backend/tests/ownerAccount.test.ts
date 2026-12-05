// Owner account settings: change login username and/or password.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { stopServer } from "./stopServer";

const PORT = 5170 + Math.floor(Math.random() * 20);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
const dbPath = path.resolve(__dirname, "..", "data", `test-owneraccount-${PORT}.json`);

async function api(method: string, p: string, opts: { body?: any; token?: string } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: {
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const login = (username: string, password: string) => api("POST", "/api/auth/login", { body: { username, password } });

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
}, 60_000);

afterAll(() => { stopServer(server); rmSync(dbPath, { force: true }); });

describe("dashboard: shifts the owner needs to cover", () => {
  it("lists an upcoming open slot and drops it once staff is assigned", async () => {
    const tok = (await login("admin", "admin123")).body.token;
    const d = new Date(); d.setDate(d.getDate() + 14 - ((d.getDay() + 6) % 7));
    const week = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect((await api("POST", "/api/roster/generate", { token: tok, body: { weekStart: week, seed: 3 } })).status).toBe(200);
    const entry = (await api("GET", "/api/roster/draft", { token: tok })).body.entries.find((e: any) => e.staffId !== "unassigned");
    const who = entry.staffId;

    let dash = (await api("GET", "/api/dashboard", { token: tok })).body;
    expect(dash.ownerCover.some((s: any) => s.entryId === entry.id)).toBe(false);

    expect((await api("PATCH", `/api/roster/draft/entries/${entry.id}`, { token: tok, body: { staffId: "unassigned" } })).status).toBe(200);
    dash = (await api("GET", "/api/dashboard", { token: tok })).body;
    const row = dash.ownerCover.find((s: any) => s.entryId === entry.id);
    expect(row).toBeTruthy();
    expect(row.date).toBe(entry.date);
    expect(row.reason).toBe("No staff assigned");

    expect((await api("PATCH", `/api/roster/draft/entries/${entry.id}`, { token: tok, body: { staffId: who } })).status).toBe(200);
    dash = (await api("GET", "/api/dashboard", { token: tok })).body;
    expect(dash.ownerCover.some((s: any) => s.entryId === entry.id)).toBe(false);
  });
});

describe("owner changes login username and password", () => {
  it("validates, updates, signs out other sessions, and old credentials stop working", async () => {
    const a = await login("admin", "admin123");
    expect(a.status).toBe(200);
    const b = await login("admin", "admin123"); // a second device
    const tok = a.body.token;

    expect((await api("PATCH", "/api/auth/account", { token: tok, body: { currentPassword: "wrong-pass", newPassword: "NewOwner#2026" } })).status).toBe(401);
    expect((await api("PATCH", "/api/auth/account", { token: tok, body: { currentPassword: "admin123" } })).status).toBe(422);
    expect((await api("PATCH", "/api/auth/account", { token: tok, body: { currentPassword: "admin123", newPassword: "short" } })).status).toBe(422);
    expect((await api("PATCH", "/api/auth/account", { token: tok, body: { currentPassword: "admin123", username: "bad name!" } })).status).toBe(422);

    // A staff username can't be taken by the owner.
    const ali = (await api("GET", "/api/staff", { token: tok })).body.staff.find((s: any) => s.id === "ali");
    await api("POST", "/api/staff", { token: tok, body: { name: "Taken Name", homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: "takenname", password: "StaffPass1!" } } });
    expect((await api("PATCH", "/api/auth/account", { token: tok, body: { currentPassword: "admin123", username: "takenname" } })).status).toBe(409);

    const ok = await api("PATCH", "/api/auth/account", { token: tok, body: { currentPassword: "admin123", username: "boss.owner", newPassword: "NewOwner#2026" } });
    expect(ok.status).toBe(200);
    expect(ok.body.user.username).toBe("boss.owner");
    expect(ok.body.signedOutSessions).toBeGreaterThanOrEqual(1);

    // This session still works; the other device was signed out.
    expect((await api("GET", "/api/auth/me", { token: tok })).status).toBe(200);
    expect((await api("GET", "/api/auth/me", { token: b.body.token })).status).toBe(401);

    // Old credentials fail; new ones work (by username and by email).
    expect((await login("admin", "admin123")).status).toBe(401);
    expect((await login("boss.owner", "admin123")).status).toBe(401);
    expect((await login("boss.owner", "NewOwner#2026")).status).toBe(200);
    expect((await api("POST", "/api/auth/login", { body: { email: "demo@shiftcover-test.local", password: "NewOwner#2026" } })).status).toBe(200);

    // Staff can't use the owner endpoint.
    let staff = await api("POST", "/api/auth/login", { body: { username: "takenname", password: "StaffPass1!", businessId: a.body.user.businessId } });
    expect((await api("PATCH", "/api/auth/account", { token: staff.body.token, body: { currentPassword: "StaffPass1!", newPassword: "Whatever#123" } })).status).toBe(403);
  });

  it("the new credentials survive a restart and the old password isn't kept in readable form", async () => {
    stopServer(server);
    for (let i = 0; i < 40; i++) { try { await fetch(`${BASE}/api/health`); } catch { break; } await new Promise((r) => setTimeout(r, 250)); }
    const { readFileSync } = await import("node:fs");
    const snap = JSON.parse(readFileSync(dbPath, "utf8"));
    const owner = snap.users.find((u: any) => u.role === "owner");
    expect(owner.username).toBe("boss.owner");
    expect(owner.passwordPlain).toBeUndefined();
    expect(JSON.stringify(snap)).not.toContain("NewOwner#2026");

    server = spawn("npx", ["tsx", "server.ts"], {
      cwd: path.resolve(__dirname, ".."),
      env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, SEED_DEMO_BUSINESS: "1" },
      shell: true, stdio: "ignore",
    });
    for (let i = 0; i < 60; i++) { try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch { /* not up */ } await new Promise((r) => setTimeout(r, 500)); }
    expect((await login("boss.owner", "NewOwner#2026")).status).toBe(200);
    expect((await login("admin", "admin123")).status).toBe(401); // no re-seed of the demo owner
  }, 60_000);
});
