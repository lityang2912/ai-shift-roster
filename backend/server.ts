// Unified ShiftCover backend server (P0 integration).
//
//   npx tsx server.ts   → http://localhost:4000
//
// ONE process, ONE shared RosterState, ONE proposals map. Both modules are
// mounted side-by-side without rewriting either teammate's code:
//   - Lityang's scheduling engine endpoints (/api/roster/*, /api/generate)
//   - Yi Cheng's AI chat endpoints        (/api/chat/*)
//
// Manual roster edits and AI proposals mutate the same state object, so the
// two views can never diverge. Undo is intentionally NOT exposed (removed per
// integration decision); the audit log is retained.
//
// Known limitations (documented, not hidden):
//   - In-memory state only; everything resets on process restart.
//   - No authentication; owner/staff gating is not enforced here yet.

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

import { generateRoster } from "./src/index";
import { handleChatMessage } from "./src/chat/chatService";
import { applyProposal, assignStaffToProposal, auditLog } from "./src/chat/proposals";
import { createRosterState, rescanWarnings, findEntry, type RosterState } from "./src/chat/rosterStore";
import { whatsappRoster } from "./src/chat/whatsapp";
import { loadIlmuConfig } from "./src/chat/ilmu";
import type { ChatProposal, ChatResponse, RosterSnapshot } from "./src/chat/types";
import type { RosterEntry } from "./src/types";

const PORT = Number(process.env.PORT ?? 4000);

// ── The single shared state (AI chat + manual edits + generation) ────────────
const state: RosterState = createRosterState(42);
const proposals = new Map<string, ChatProposal>();

function snapshot(s: RosterState): RosterSnapshot {
  return { weekStart: s.weekStart, entries: s.entries, warnings: s.warnings };
}

function meta(s: RosterState) {
  return {
    staff: s.staff.map((st) => ({ id: st.id, name: st.name, type: st.type, homeShopId: st.homeShopId })),
    shops: s.shops.map((sh) => ({ id: sh.id, name: sh.name, colour: sh.colour })),
    templates: s.shiftTemplates.map((t) => ({ id: t.id, shopId: t.shopId, name: t.name })),
    weekStart: s.weekStart,
  };
}

function sendJson(res: import("node:http").ServerResponse, status: number, body: unknown) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,OPTIONS");
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

async function readBody(req: import("node:http").IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

// ── Manual edit handler (Lityang-side operation, shared state) ───────────────
// Applies a manual roster edit to the shared state, then re-runs Lityang's
// soft checks so warnings stay consistent with AI-applied proposals.
function applyManualEdit(body: any): { entry: RosterEntry } | { error: string; status: number } {
  const entry = findEntry(state, String(body?.entryId ?? ""));
  if (!entry) return { error: "Unknown entryId", status: 404 };
  if (entry.pinned && body?.force !== true && (body?.staffId || body?.date || body?.shiftTemplateId)) {
    return { error: "Entry is pinned; send force:true to edit a pinned entry", status: 409 };
  }
  if (body?.staffId !== undefined) {
    if (body.staffId !== "unassigned" && !state.staff.some((s) => s.id === body.staffId)) {
      return { error: "Unknown staffId", status: 422 };
    }
    entry.staffId = body.staffId;
  }
  if (body?.date !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) return { error: "date must be ISO yyyy-mm-dd", status: 422 };
    entry.date = String(body.date);
  }
  if (body?.shiftTemplateId !== undefined) {
    if (!state.shiftTemplates.some((t) => t.id === body.shiftTemplateId)) {
      return { error: "Unknown shiftTemplateId", status: 422 };
    }
    const t = state.shiftTemplates.find((t) => t.id === body.shiftTemplateId)!;
    entry.shiftTemplateId = t.id;
    entry.shopId = t.shopId;
    entry.start = t.start;
    entry.end = t.end;
  }
  if (body?.pinned !== undefined) entry.pinned = Boolean(body.pinned);
  entry.changeNote = `Manual edit (unified server)`;
  state.warnings = rescanWarnings(state);
  return { entry };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  try {
    // ══ Shared read endpoints ══════════════════════════════════════════════
    if (req.method === "GET" && url.pathname === "/api/roster") {
      sendJson(res, 200, { ...snapshot(state), ...meta(state) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/meta") {
      sendJson(res, 200, meta(state));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      let ilmu: { configured: boolean; model: string } = { configured: false, model: "ilmu-1 (default)" };
      try {
        const cfg = loadIlmuConfig();
        ilmu = { configured: true, model: cfg.model };
      } catch { /* not configured */ }
      sendJson(res, 200, {
        ok: true,
        server: "shiftcover-unified",
        engine: "lityang-scheduling",
        chat: "yicheng-ai",
        ilmu,
        pendingProposals: [...proposals.values()].filter((p) => p.status === "pending").length,
        weekStart: state.weekStart,
        entries: state.entries.length,
      });
      return;
    }

    // ══ Lityang scheduling engine endpoints ════════════════════════════════
    if (req.method === "POST" && url.pathname === "/api/roster/generate") {
      const body = await readBody(req);
      const seed = Number(body?.seed ?? state.seed) || state.seed;
      const result = generateRoster({
        weekStart: state.weekStart,
        business: state.business,
        shops: state.shops,
        shiftTemplates: state.shiftTemplates,
        staff: state.staff,
        offDayRequests: state.offDayRequests,
        seed,
      });
      state.entries = result.entries;
      state.warnings = result.warnings;
      state.seed = seed;
      proposals.clear();
      sendJson(res, 200, { ...snapshot(state), seed, ...meta(state) });
      return;
    }

    if (req.method === "PATCH" && url.pathname === "/api/roster/entry") {
      const body = await readBody(req);
      const out = applyManualEdit(body);
      if ("error" in out) {
        sendJson(res, out.status, { error: out.error });
        return;
      }
      sendJson(res, 200, { entry: out.entry, roster: { ...snapshot(state), ...meta(state) } });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/export/whatsapp") {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.statusCode = 200;
      res.end(whatsappRoster(state));
      return;
    }

    // ══ Yi Cheng AI chat endpoints (unchanged behaviour) ═══════════════════
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readBody(req);
      const message = String(body?.message ?? "").trim();
      if (!message) {
        sendJson(res, 400, { error: "message is required" });
        return;
      }
      const history = Array.isArray(body?.history) ? body.history : [];
      const result: ChatResponse = await handleChatMessage(state, message, history);
      if (result.proposal) proposals.set(result.proposal.id, result.proposal);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/chat/apply") {
      const body = await readBody(req);
      const proposal = proposals.get(String(body?.proposalId ?? ""));
      if (!proposal) {
        sendJson(res, 404, { error: "Unknown proposalId" });
        return;
      }
      if (proposal.status !== "pending") {
        sendJson(res, 409, { error: `Proposal is ${proposal.status}` });
        return;
      }
      const selectedStaffId = body?.selectedStaffId ? String(body.selectedStaffId) : undefined;
      if (selectedStaffId) {
        try {
          assignStaffToProposal(state, proposal, selectedStaffId);
        } catch (err) {
          sendJson(res, 422, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
      }
      applyProposal(state, proposal);
      const openSlots = state.entries
        .filter((e) => e.staffId === "unassigned")
        .map((e) => ({ entryId: e.id, shopId: e.shopId, shiftTemplateId: e.shiftTemplateId, date: e.date }));
      sendJson(res, 200, {
        reply: "Applied.",
        proposal,
        openSlots,
        roster: { ...snapshot(state), warnings: rescanWarnings(state) },
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/chat/reject") {
      const body = await readBody(req);
      const proposal = proposals.get(String(body?.proposalId ?? ""));
      if (!proposal) {
        sendJson(res, 404, { error: "Unknown proposalId" });
        return;
      }
      proposal.status = "rejected";
      sendJson(res, 200, { reply: "Rejected.", proposal });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/chat/proposals") {
      sendJson(res, 200, { proposals: [...proposals.values()] });
      return;
    }

    // NOTE: /api/chat/undo intentionally removed per integration decision.
    // Audit log retained for the change-history UI.
    if (req.method === "GET" && url.pathname === "/api/chat/audit") {
      sendJson(res, 200, {
        audit: auditLog.map((a) => ({
          id: a.id,
          at: a.at,
          proposalId: a.proposalId,
          summary: a.summary,
          changed: a.afterEntries.filter((e) => e.changeNote).map((e) => ({
            entryId: e.id, staffId: e.staffId, date: e.date, note: e.changeNote,
          })),
        })),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/chat/reset") {
      const fresh = createRosterState(state.seed);
      Object.assign(state, fresh);
      proposals.clear();
      auditLog.length = 0;
      sendJson(res, 200, { reply: "Roster reset to the generated demo week.", roster: snapshot(state) });
      return;
    }

    // ══ Dev bench pages (untouched teammates' HTML consoles) ═══════════════
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(readFileSync(new URL("./chat-console.html", import.meta.url), "utf8"));
      return;
    }
    if (req.method === "GET" && url.pathname === "/bench.html") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(readFileSync(new URL("./ui.html", import.meta.url), "utf8"));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/public/")) {
      const safe = url.pathname.replace(/\\/g, "/").replace(/\.\./g, "");
      try {
        const data = readFileSync(new URL(`.${safe}`, import.meta.url));
        res.setHeader("Content-Type", url.pathname.endsWith(".js") ? "application/javascript; charset=utf-8" : "text/plain");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.statusCode = 200;
        res.end(data);
      } catch {
        sendJson(res, 404, { error: "Not found" });
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const missingKey = message.includes("ILMU_API_KEY");
    sendJson(res, missingKey ? 503 : 500, { error: message });
  }
});

server.listen(PORT, () => {
  console.log(`ShiftCover unified backend → http://localhost:${PORT}`);
  console.log(`  scheduling engine (Lityang) : POST /api/roster/generate, PATCH /api/roster/entry, GET /api/roster`);
  console.log(`  AI chat (Yi Cheng)          : POST /api/chat, /api/chat/apply, /api/chat/reject, GET /api/chat/audit`);
  console.log(`  NOTE: undo removed; in-memory state; no auth yet. Dev benches: / (chat) and /bench.html (engine)`);
});
