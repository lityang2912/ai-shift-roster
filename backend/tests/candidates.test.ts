// P4-frontend/backend combine: regression test for the /api/candidates port.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const PORT = 4960 + Math.floor(Math.random() * 40);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;

async function api(method: string, p: string, opts: { body?: any; token?: string } = {}) {
  const isGet = method === "GET";
  const res = await fetch(BASE + p, {
    method,
    headers: { ...(!isGet && opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: !isGet && opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const dbPath = path.resolve(__dirname, "..", "data", `test-candidates-${PORT}.db`);
  rmSync(dbPath, { force: true, recursive: true });
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, SEED_DEMO_BUSINESS: "1" },
    shell: true,
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}, 40000);

afterAll(() => {
  if (process.platform === "win32" && server?.pid) {
    spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
  } else server?.kill();
});

describe("candidates endpoint (ported from Lityang's serve.ts)", () => {
  let token: string;

  beforeAll(async () => {
    const reg = await api("POST", "/api/auth/login", {
      body: { email: "demo@shiftcover-test.local", password: "admin123" },
    });
    if (reg.status !== 200) throw new Error(`demo login failed: ${reg.status} ${JSON.stringify(reg.body)}`);
    token = reg.body.token;
    // Off days only shape the roster once the OWNER approves them, so approve
    // the seeded demo requests (siti/kumar 12-12, mei 12-13) before generating —
    // the same starting roster these tests were written against.
    const seeded = await api("GET", "/api/offdays", { token });
    for (const r of seeded.body.requests.filter((x: any) => x.status === "requested")) {
      await api("PATCH", `/api/offdays/${r.id}`, { token, body: { status: "given" } });
    }
    await api("POST", "/api/roster/generate", { token });
  });

  it("returns per-staff eligibility for a slot", async () => {
    const draft = await api("GET", "/api/roster/draft", { token });
    const week = draft.body.weekStart;
    const t = draft.body.templates[0];
    const r = await api("POST", "/api/roster/candidates", {
      token,
      body: { date: week, shopId: t.shopId, start: t.start, end: t.end },
    });
    expect(r.status).toBe(200);
    expect(r.body.weekStart).toBe(week);
    expect(r.body.candidates.length).toBeGreaterThan(0);
    // every staff has a violations array; at least one should be eligible on Mon morning
    const eligible = r.body.candidates.filter((c: any) => c.violations.length === 0);
    expect(eligible.length).toBeGreaterThan(0);
    // names included
    expect(r.body.candidates[0].name).toBeTruthy();
  });

  it("flags off-day conflicts as violations", async () => {
    // Everyone may work all shops now; instead verify an off-day conflict:
    // the seeded demo request (siti on 2026-12-12) must flag OFFDAY_CONFLICT.
    const r = await api("POST", "/api/roster/candidates", {
      token,
      body: { date: "2026-12-12", shopId: "shop-a", start: 600, end: 1140 },
    });
    const siti = r.body.candidates.find((c: any) => c.staffId === "siti");
    expect(siti).toBeTruthy();
    expect(siti.violations).toContain("OFFDAY_CONFLICT");
  });

  it("validates input", async () => {
    expect((await api("POST", "/api/roster/candidates", { token, body: { date: "not-a-date", shopId: "shop-a", start: 540, end: 930 } })).status).toBe(422);
    expect((await api("POST", "/api/roster/candidates", { token, body: { date: "2026-12-07", shopId: "shop-a", start: 930, end: 540 } })).status).toBe(422);
    // out-of-week date
    expect((await api("POST", "/api/roster/candidates", { token, body: { date: "2027-06-01", shopId: "shop-a", start: 540, end: 930 } })).status).toBe(422);
  });
});

