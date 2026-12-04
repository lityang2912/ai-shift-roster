// Unified ShiftCover backend server (P1).
//
//   npx tsx server.ts   → http://localhost:4000
//
// ONE process, ONE store, per-business SHARED RosterState. Both teammates'
// modules run unchanged on top of it:
//   - Lityang's scheduling engine (generate/rules/fairness/breaks) via
//     /api/roster/* routes
//   - Yi Cheng's AI chat via /api/chat/* routes (owner-only, same roster state)
//
// Auth: bearer session tokens; role checks are enforced server-side.
// State: in-memory (documented limitation — swap the store for a DB later).
// ILMU_API_KEY stays in backend/.env and is never returned by any endpoint.

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";

// Same lightweight .env loader as chatServer.ts (.env wins over inherited env).
(function loadEnv() {
  const path = new URL("./.env", import.meta.url);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] !== "") process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
})();

import { InMemoryStore } from "./src/store";
import { ApiError, sendJson, readBody, requireAuth } from "./src/api";
import { allRoutes, reconcileLeaveMarkers, type RouteDef } from "./src/routes";
import { chatRoutes } from "./src/chatRoutes";
import type { ApiContext } from "./src/api";

const PORT = Number(process.env.PORT ?? 4000);
const store = new InMemoryStore();
// Mirror the whole store to data/store.json (accounts, rosters, leave requests
// incl. attachments metadata, AI proposals/audit) so a restart restores
// everything. data/ is gitignored. Tests override the location via DB_PATH so
// they never see (or clobber) the developer's live data.
store.enablePersistence(process.env.DB_PATH ?? "data");

// One-off repair of leave approved under the old flow: bring the published
// "on leave" markers into the owner's drafts (idempotent; no-op once fixed).
{
  let repaired = 0;
  for (const b of store.businesses.values()) repaired += reconcileLeaveMarkers(b);
  if (repaired > 0) {
    store.save();
    console.log(`  leave markers: repaired ${repaired} draft slot(s) from published rosters`);
  }
}

// SEED_DEMO_BUSINESS=1 bootstraps a demo owner + demo business with sample
// data at startup (for tests/evaluation). Replaces the removed self-service
// registration endpoint: accounts are provisioned, never self-created.
// Idempotent: skipped when a Demo Business already exists in the loaded
// store.json, so restarts never duplicate it.
if (process.env.SEED_DEMO_BUSINESS === "1") {
  const alreadySeeded = [...store.businesses.values()].some((b) => b.name === "ShiftCover Sports");
  if (alreadySeeded) {
    console.log("  SEED_DEMO_BUSINESS: Demo Business already exists — skipping seed");
  } else {
    const { createRosterState } = await import("./src/chat/rosterStore");
    const { cloneRosterState } = await import("./src/store");
    const demoRoster = cloneRosterState(createRosterState(42));
    const business = store.createBusiness("ShiftCover Sports", demoRoster, structuredClone(demoRoster.business));
    const owner = store.createUser({
      businessId: business.id, role: "owner", name: "Admin",
      email: "demo@shiftcover-test.local", password: "admin123",
      username: "admin",
    });
    store.createSession(owner);
    console.log(`  seeded demo business: ${business.id} (owner: admin / admin123)`);
  }
}

type AnyRoute = { method: string; pattern: RegExp; roles?: RouteDef["roles"]; handler: (ctx: ApiContext, body: any, params: URLSearchParams, ids: string[]) => unknown };

const routeTable: AnyRoute[] = [...allRoutes, ...chatRoutes] as AnyRoute[];

function extractIds(pattern: RegExp, pathname: string): string[] {
  const match = pattern.exec(pathname);
  return match ? match.slice(1) : [];
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  try {
    for (const route of routeTable) {
      if (route.method !== req.method) continue;
      if (!route.pattern.test(url.pathname)) continue;
      const ids = extractIds(route.pattern, url.pathname);
      const roles = route.roles === undefined ? undefined : typeof route.roles === "string" ? [route.roles] : route.roles;
      // Public routes (register/login/health) get a store-only context — no user.
      const ctx = roles ? requireAuth(store, req, roles) : ({ store } as ApiContext);
      const body = req.method === "GET" ? undefined : await readBody(req);
      const result = await route.handler(ctx, body, url.searchParams, ids);
      // Raw binary responses (attachment downloads) bypass JSON.
      if (result && typeof result === "object" && "__raw" in (result as any)) {
        const { __raw, __headers } = result as any;
        res.writeHead(200, __headers);
        res.end(__raw);
        return;
      }
      // Persist after every successful non-GET call (all mutations are
      // non-GET). Batched by the store's microtask flush.
      if (req.method !== "GET") store.save();
      sendJson(res, 200, result);
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    if (err instanceof ApiError) {
      sendJson(res, err.status, { error: err.message, ...(err.details ? { details: err.details } : {}) });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    const missingKey = message.includes("ILMU_API_KEY");
    sendJson(res, missingKey ? 503 : 500, { error: message });
  }
});

server.listen(PORT, () => {
  console.log(`ShiftCover unified backend (P1) → http://localhost:${PORT}`);
  console.log(`  auth        : POST /api/auth/register, /api/auth/login (Bearer tokens)`);
  console.log(`  scheduling  : /api/roster/*, /api/staff, /api/branches, /api/shift-templates, /api/settings`);
  console.log(`  workflow    : /api/offdays, /api/replacements, /api/staff-portal/*, /api/attendance, /api/notifications`);
  console.log(`  AI chat     : /api/chat/* (owner-only, shared roster state)`);
  console.log(`  NOTE: state mirrored to data/store.json (atomic write, reloaded on start); ILMU key stays server-side.`);
});
