// F9 attachments + leave reason tests: staff uploads proof (MC/letter) to an
// off-day request; ONLY the owner can download it (short-lived token), staff
// cannot open their own or others' files, and validation limits are enforced.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { stopServer } from "./stopServer";

const PORT = 4900 + Math.floor(Math.random() * 100);
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
let ownerTok: string;
let staffTok: string;
let staff2Tok: string;
let requestId: string;
let attachmentId: string;
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function api(method: string, p: string, opts: { token?: string; body?: any } = {}) {
  const res = await fetch(BASE + p, {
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
  return { status: res.status, body, contentType: res.headers.get("content-type") };
}

beforeAll(async () => {
  // DB_PATH is a folder (holds store.json). Clear any leftover from an earlier
  // run on the same port, or the old data makes "f9staff" already exist.
  rmSync(path.resolve(__dirname, "..", "data", `test-attachments-${PORT}.db.json`), { force: true, recursive: true });
  server = spawn("npx", ["tsx", "server.ts"], {
    cwd: path.resolve(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DB_PATH: path.resolve(__dirname, "..", "data", `test-attachments-${PORT}.db.json`), SEED_DEMO_BUSINESS: "1" },
    shell: true, // required on Windows (npx is a .cmd shim)
    stdio: "ignore",
  });
  // wait for readiness
  for (let i = 0; i < 60; i++) {
    try {
      const h = await fetch(BASE + "/api/auth/me");
      if (h.status < 500) break;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }

  const owner = await api("POST", "/api/auth/login", {
    body: { email: "demo@shiftcover-test.local", password: "admin123" },
  });
  ownerTok = owner.body.token;
  const branches = (await api("GET", "/api/branches", { token: ownerTok })).body.branches as any[];
  const branchIds = branches.map((b: any) => b.id);
  const st = await api("POST", "/api/staff", {
    token: ownerTok,
    body: {
      name: "F9 Staff", homeShopId: branchIds[0],
      allowedShopIds: branchIds,
      account: { username: "f9staff", password: "StaffPass1!" },
    },
  });
  const st2 = await api("POST", "/api/staff", {
    token: ownerTok,
    body: {
      name: "F9 Staff Two", homeShopId: branchIds[0],
      allowedShopIds: branchIds,
      account: { username: "f9staff2", password: "StaffPass2!" },
    },
  });
  const bizId = owner.body.user.businessId;
  const l1 = await api("POST", "/api/auth/login", { body: { username: "f9staff", password: "StaffPass1!", businessId: bizId } });
  const l2 = await api("POST", "/api/auth/login", { body: { username: "f9staff2", password: "StaffPass2!", businessId: bizId } });
  staffTok = l1.body.token;
  staff2Tok = l2.body.token;
  void st; void st2;
});

afterAll(() => {
  stopServer(server);
  rmSync(path.resolve(__dirname, "..", "data", "test-attachments-"+PORT+".db.json"), { force: true, recursive: true });
});

describe("F9 leave reason + attachments", () => {
  it("rejects an invalid reason category", async () => {
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { date: nextMonday(), reason: "holiday in bali" } });
    expect(r.status).toBe(422);
  });

  it("accepts a valid reason and creates the request", async () => {
    const r = await api("POST", "/api/offdays", { token: staffTok, body: { date: nextMonday(), reason: "Sick/MC", note: "flu" } });
    expect(r.status).toBe(200);
    expect(r.body.request.reason).toBe("Sick/MC");
    requestId = r.body.request.id;
  });

  it("rejects wrong mime type and oversized files", async () => {
    const bad = await api("POST", `/api/offdays/${requestId}/attachments`, {
      token: staffTok, body: { fileName: "virus.exe", mimeType: "application/x-msdownload", base64: "AAAA" },
    });
    expect(bad.status).toBe(422);
    const big = await api("POST", `/api/offdays/${requestId}/attachments`, {
      token: staffTok, body: { fileName: "huge.png", mimeType: "image/png", base64: "A".repeat(7_000_000) },
    });
    expect(big.status).toBe(413);
  });

  it("staff uploads a valid PNG proof; owner is notified", async () => {
    const r = await api("POST", `/api/offdays/${requestId}/attachments`, {
      token: staffTok, body: { fileName: "mc.png", mimeType: "image/png", base64: PNG_BASE64 },
    });
    expect(r.status).toBe(200);
    attachmentId = r.body.attachment.id;
    expect(r.body.attachment.fileName).toBe("mc.png");
    const notes = await api("GET", "/api/notifications", { token: ownerTok });
    expect(JSON.stringify(notes.body)).toContain("proof_added");
  });

  it("owner gets a short-lived link and downloads the file", async () => {
    const t = await api("GET", `/api/attachments/${attachmentId}/token`, { token: ownerTok });
    expect(t.status).toBe(200);
    expect(t.body.expiresInSec).toBeLessThanOrEqual(60);
    const dl = await fetch(BASE + t.body.url);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("image/png");
  });

  it("another staff CANNOT fetch the file (privacy rule)", async () => {
    const r1 = await api("GET", `/api/attachments/${attachmentId}/token`, { token: staff2Tok });
    expect(r1.status).toBe(403);
    const r2 = await api("GET", `/api/attachments/${attachmentId}/token`, { token: staffTok });
    expect(r2.status).toBe(403); // even the uploader is owner-gated
    const r3 = await api("GET", `/api/attachments/${attachmentId}/token`);
    expect(r3.status).toBe(401);
  });

  it("enforces max 3 files per request", async () => {
    await api("POST", `/api/offdays/${requestId}/attachments`, { token: staffTok, body: { fileName: "b.png", mimeType: "image/png", base64: PNG_BASE64 } });
    await api("POST", `/api/offdays/${requestId}/attachments`, { token: staffTok, body: { fileName: "c.pdf", mimeType: "application/pdf", base64: PNG_BASE64 } });
    const fourth = await api("POST", `/api/offdays/${requestId}/attachments`, { token: staffTok, body: { fileName: "d.png", mimeType: "image/png", base64: PNG_BASE64 } });
    expect(fourth.status).toBe(409);
  });
});

function nextMonday(): string {
  // Use a date INSIDE the seeded roster week (2026-12-07..13) — the test server's
  // draft week. Requesting next-week dates would hit the Thursday deadline gate
  // (this test runs on a Friday).
  const d = new Date('2026-12-07T12:00:00');
  return d.toISOString().slice(0, 10);
}



// ── parseJsonReply hardening (P1-1): non-object model output must be rejected ──
import { parseJsonReply } from "../src/chat/ilmu";
describe("parseJsonReply rejects non-object model output", () => {
  it("rejects a top-level JSON array (must not take the first element as the reply)", () => {
    expect(() => parseJsonReply('[{"reply":"ok"}]')).toThrow();
    expect(() => parseJsonReply('[{"foo":1}]')).toThrow();
  });
  it("rejects non-object JSON values", () => {
    expect(() => parseJsonReply("null")).toThrow();
    expect(() => parseJsonReply('"just a string"')).toThrow();
    expect(() => parseJsonReply("42")).toThrow();
  });
  it("rejects an object without a string reply field", () => {
    expect(() => parseJsonReply('{"foo":1}')).toThrow();
    expect(() => parseJsonReply('{"reply":123}')).toThrow();
  });
  it("still accepts a valid object with a string reply", () => {
    expect(parseJsonReply<{ reply: string }>('{"reply":"ok"}').reply).toBe("ok");
    expect(parseJsonReply<{ reply: string }>('```json\n{"reply":"ok"}\n```').reply).toBe("ok");
    expect(parseJsonReply<{ reply: string }>('Sure!\n{"reply":"ok"} (end)').reply).toBe("ok");
  });
});
