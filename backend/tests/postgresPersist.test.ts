// DATABASE_URL mode (live deploy on Neon): data and uploaded proofs live in
// Postgres, so a restart/redeploy with a wiped disk keeps everything.
// Uses PGlite (real Postgres in-process) behind its wire-protocol socket.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { stopServer } from "./stopServer";

const PORT = 5140 + Math.floor(Math.random() * 20);
const PG_PORT = 5440 + Math.floor(Math.random() * 40);
const BASE = `http://localhost:${PORT}`;
let db: PGlite;
let pgServer: PGLiteSocketServer;
let server: ChildProcess | null = null;
// A DB_PATH that must stay unused: proves nothing is written to the local file.
const unusedJson = path.resolve(__dirname, "..", "data", `test-pg-unused-${PORT}.json`);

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
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json().catch(() => null) : Buffer.from(await res.arrayBuffer()) };
}

async function startServer() {
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env, PORT: String(PORT), SEED_DEMO_BUSINESS: "1", DB_PATH: unusedJson,
      DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
    },
    shell: true,
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}

async function restartServer() {
  stopServer(server!);
  server = null;
  for (let i = 0; i < 40; i++) {
    try { await fetch(`${BASE}/api/health`); } catch { break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  await startServer();
}

const login = async () => (await api("POST", "/api/auth/login", { body: { email: "demo@shiftcover-test.local", password: "admin123" } })).body;

beforeAll(async () => {
  rmSync(unusedJson, { force: true });
  db = await PGlite.create();
  pgServer = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1" });
  await pgServer.start();
  await startServer();
}, 60_000);

afterAll(async () => {
  if (server) stopServer(server);
  await pgServer?.stop();
  await db?.close();
  rmSync(unusedJson, { force: true });
});

describe("Postgres persistence (DATABASE_URL)", () => {
  it("keeps staff, roster, requests and uploaded proofs across a restart with a wiped disk", async () => {
    let owner = await login();
    expect(owner.token).toBeTruthy();
    const businessId = owner.user.businessId;

    // Make changes: a new staff member with a portal login + a published roster.
    const ali = (await api("GET", "/api/staff", { token: owner.token })).body.staff.find((s: any) => s.id === "ali");
    const created = await api("POST", "/api/staff", {
      token: owner.token,
      body: { name: "Persist Tester", homeShopId: ali.homeShopId, allowedShopIds: ali.allowedShopIds, account: { username: "persist", password: "StaffPass1!" } },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const d = new Date(); d.setDate(d.getDate() + 14 - ((d.getDay() + 6) % 7));
    const week = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect((await api("POST", "/api/roster/generate", { token: owner.token, body: { weekStart: week, seed: 9 } })).status).toBe(200);
    expect((await api("POST", "/api/roster/publish", { token: owner.token, body: {} })).status).toBe(200);
    const entriesBefore = (await api("GET", "/api/roster/draft", { token: owner.token })).body.entries.length;

    // Staff applies leave on one of their shifts and attaches a proof file.
    let staffPw = "StaffPass1!";
    let staffLogin = (await api("POST", "/api/auth/login", { body: { username: "persist", password: "StaffPass1!", businessId } })).body;
    if (staffLogin.mustChangePassword) {
      await api("POST", "/api/auth/change-password", { token: staffLogin.token, body: { currentPassword: "StaffPass1!", newPassword: "StaffPass9!" } });
      staffPw = "StaffPass9!";
      staffLogin = (await api("POST", "/api/auth/login", { body: { username: "persist", password: staffPw, businessId } })).body;
    }
    const myShift = (await api("GET", "/api/staff-portal/roster", { token: staffLogin.token })).body.entries[0];
    expect(myShift, "test staff should have a shift").toBeTruthy();
    const leave = await api("POST", "/api/offdays", { token: staffLogin.token, body: { kind: "leave", date: myShift.date, reason: "Sick/MC" } });
    expect(leave.status).toBe(200);
    const proof = Buffer.from("%PDF-1.4 persisted proof");
    const up = await api("POST", `/api/offdays/${leave.body.request.id}/attachments`, {
      token: staffLogin.token, body: { fileName: "mc.pdf", mimeType: "application/pdf", base64: proof.toString("base64") },
    });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const att = up.body.attachment;

    // Saves are async: wait until the row reflects the uploaded proof (the test kills the server hard).
    for (let i = 0; i < 40; i++) {
      const r = await db.query<{ data: string }>("SELECT data FROM shiftcover_store WHERE id = 'main'");
      if (r.rows[0]?.data.includes(att.id)) break;
      await new Promise((res) => setTimeout(res, 100));
    }

    // Simulate a redeploy: wipe the local copy of the proof, restart the server.
    const local = path.resolve(__dirname, "..", "src", "data", "attachments", att.storagePath);
    rmSync(local, { force: true });
    await restartServer();

    owner = await login();
    expect(owner.token).toBeTruthy();
    expect(owner.user.businessId).toBe(businessId); // same business, not re-seeded
    const staff = (await api("GET", "/api/staff", { token: owner.token })).body.staff;
    expect(staff.some((s: any) => s.name === "Persist Tester")).toBe(true);
    const draft = (await api("GET", "/api/roster/draft", { token: owner.token })).body;
    expect(draft.weekStart).toBe(week);
    expect(draft.published).toBe(true);
    expect(draft.entries.length).toBe(entriesBefore);
    const reqs = (await api("GET", "/api/offdays", { token: owner.token })).body.requests;
    expect(reqs.some((r: any) => r.id === leave.body.request.id && r.attachments?.length === 1)).toBe(true);
    // Staff login survives too.
    expect((await api("POST", "/api/auth/login", { body: { username: "persist", password: staffPw, businessId } })).status).toBe(200);

    // The proof comes back from Postgres even though the local file is gone.
    expect(existsSync(local)).toBe(false);
    const tok = await api("GET", `/api/attachments/${att.id}/token`, { token: owner.token });
    expect(tok.status).toBe(200);
    const file = await api("GET", tok.body.url);
    expect(file.status).toBe(200);
    expect(Buffer.compare(file.body as Buffer, proof)).toBe(0);

    // Nothing went to the local JSON file in database mode.
    expect(existsSync(unusedJson)).toBe(false);
  }, 90_000);
});
