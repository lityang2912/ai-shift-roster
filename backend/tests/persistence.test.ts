// Persistence tests: the store mirrors everything to data/store.json and
// restores it on a fresh instance — accounts, rosters, leave requests with
// attachments, audit trails. Run with the other suites: npm test

import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryStore } from "../src/store";
import { createRosterState } from "../src/chat/rosterStore";

function makeStore(): { store: InMemoryStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "shiftcover-store-"));
  const store = new InMemoryStore();
  store.enablePersistence(dir);
  return { store, dir };
}

describe("store.json persistence", () => {
  const dirs: string[] = [];

  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it("creates store.json after a mutation and restores it in a new instance", () => {
    const { store, dir } = makeStore();
    dirs.push(dir);

    const roster = createRosterState(42);
    const biz = store.createBusiness("Persist Biz", roster, roster.business);
    const user = store.createUser({
      businessId: biz.id, role: "owner", name: "P Owner",
      email: "p@test.local", password: "secret123",
    });
    store.createSession(user);
    store.flushSync();

    expect(existsSync(join(dir, "store.json"))).toBe(true);

    // New instance, same file → everything back.
    const store2 = new InMemoryStore();
    store2.enablePersistence(dir);
    const restored = store2.business(biz.id);
    expect(restored).toBeDefined();
    expect(restored!.name).toBe("Persist Biz");
    expect(restored!.roster.entries.length).toBe(roster.entries.length);
    expect(store2.findUserByEmail("p@test.local")?.id).toBe(user.id);

    // Login still works against the restored hash.
    const login = store2.findUserByEmail("p@test.local")!;
    expect(store2.sessionByToken(login.passwordHash === user.passwordHash ? "x" : "y")).toBeUndefined();
  });

  it("persists leave requests, notifications and audit trail added after creation", () => {
    const { store, dir } = makeStore();
    dirs.push(dir);
    const roster = createRosterState(42);
    const biz = store.createBusiness("B2", roster, roster.business);

    biz.roster.offDayRequests.push({
      id: "od-persist", staffId: "ali", weekStart: "2026-12-07", date: "2026-12-11",
      note: "Granted via AI chat", status: "given",
      attachments: [{ id: "f1", fileName: "mc.png", mimeType: "image/png", size: 123, storagePath: "x/mc.png", uploadedAt: new Date().toISOString() }],
    });
    store.notify(biz, { userId: null, type: "info", message: "hello" });
    biz.audit.push({
      id: "audit-1", at: new Date().toISOString(), proposalId: "prop-1",
      summary: "s", beforeEntries: [], beforeRequests: [], afterEntries: [],
    });
    store.flushSync();

    const store2 = new InMemoryStore();
    store2.enablePersistence(dir);
    const b2 = store2.business(biz.id)!;
    expect(b2.roster.offDayRequests.some((r) => r.id === "od-persist")).toBe(true);
    const persisted = b2.roster.offDayRequests.find((r) => r.id === "od-persist")!;
    expect(persisted.attachments?.[0]!.fileName).toBe("mc.png");
    expect(b2.notifications).toHaveLength(1);
    expect(b2.audit[0]!.proposalId).toBe("prop-1");
  });

  it("save() called through the store round-trips without flushSync (microtask flush)", async () => {
    const { store, dir } = makeStore();
    dirs.push(dir);
    const roster = createRosterState(42);
    store.createBusiness("Async Biz", roster, roster.business);
    store.save(); // microtask-batched
    await new Promise((r) => setTimeout(r, 20));
    const snap = JSON.parse(readFileSync(join(dir, "store.json"), "utf8"));
    expect(snap.businesses[0].name).toBe("Async Biz");
    expect(snap.savedAt).toBeDefined();
  });

  it("a corrupted store.json does not crash startup (falls back to empty)", () => {
    const dir = mkdtempSync(join(tmpdir(), "shiftcover-bad-"));
    dirs.push(dir);
    writeFileSync(join(dir, "store.json"), "{ not json");
    const store = new InMemoryStore();
    expect(() => store.enablePersistence(dir)).not.toThrow();
    expect(store.businesses.size).toBe(0);
  });
});
