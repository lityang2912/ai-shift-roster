// AI Chat HTTP server (Yi Cheng's module).
//
//   npx tsx chatServer.ts     → http://localhost:3100
//
// Endpoints:
//   POST /api/chat        { message, history? }            → proposal preview + validation
//   POST /api/chat/apply  { proposalId }                   → applies a pending proposal
//   GET  /api/chat/roster                                  → current roster snapshot
//   GET  /api/chat/proposals                               → pending proposals (owner's inbox)
//   GET  /api/chat/health                                  → liveness + key config check

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";

// Lightweight .env loader (no dependency). Values in .env WIN over inherited
// env vars — this machine's IDE exports its own ILMU_BASE_URL, which would
// otherwise silently hijack the project's API endpoint.
(function loadEnv() {
  const path = new URL("./.env", import.meta.url);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] !== "") process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
})();
import { handleChatMessage } from "./src/chat/chatService";
import { applyProposal, assignStaffToProposal, undoLastProposal, auditLog } from "./src/chat/proposals";
import { createRosterState, rescanWarnings, type RosterState } from "./src/chat/rosterStore";
import { whatsappRoster } from "./src/chat/whatsapp";
import type { ChatProposal, ChatResponse, RosterSnapshot } from "./src/chat/types";
import { loadIlmuConfig } from "./src/chat/ilmu";

const PORT = Number(process.env.PORT ?? 3100);

const state: RosterState = createRosterState(42);
const proposals = new Map<string, ChatProposal>();

function snapshot(s: RosterState): RosterSnapshot {
  return { weekStart: s.weekStart, entries: s.entries, warnings: s.warnings };
}

function sendJson(res: import("node:http").ServerResponse, status: number, body: unknown) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*"); // Adrian's frontend on another port
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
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

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  try {
    // ── POST /api/chat — propose ─────────────────────────────────────────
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

    // ── POST /api/chat/apply — owner confirmed ───────────────────────────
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
      // Optional: fill the open "add" slot with the owner's chosen staff.
      // The pick is re-validated against the hard rules before applying.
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

    // ── POST /api/chat/reject — owner dismissed the preview ──────────────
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

    // ── GET endpoints ────────────────────────────────────────────────────
    if (req.method === "GET" && url.pathname === "/api/chat/roster") {
      sendJson(res, 200, snapshot(state));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chat/proposals") {
      sendJson(res, 200, { proposals: [...proposals.values()] });
      return;
    }
    // ── POST /api/chat/undo — revert the last applied proposal ───────────
    if (req.method === "POST" && url.pathname === "/api/chat/undo") {
      const undone = undoLastProposal(state);
      if (!undone) {
        sendJson(res, 409, { error: "Nothing to undo" });
        return;
      }
      sendJson(res, 200, { reply: `Undid: ${undone.summary}`, undone: undone.id, roster: snapshot(state) });
      return;
    }

    // ── GET /api/chat/audit — change history ─────────────────────────────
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

    // ── POST /api/chat/reset — regenerate the demo week ──────────────────
    if (req.method === "POST" && url.pathname === "/api/chat/reset") {
      const fresh = createRosterState(42);
      Object.assign(state, fresh);
      proposals.clear();
      auditLog.length = 0;
      sendJson(res, 200, { reply: "Roster reset to the generated demo week.", roster: snapshot(state) });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/chat/export/whatsapp") {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.statusCode = 200;
      res.end(whatsappRoster(state));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chat/meta") {
      const staff = Object.fromEntries(state.staff.map((s) => [s.id, s.name]));
      const shops = Object.fromEntries(state.shops.map((s) => [s.id, s.name]));
      const colours = Object.fromEntries(state.shops.map((s) => [s.id, s.colour]));
      sendJson(res, 200, { staff, shops, colours, weekStart: state.weekStart });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chat/health") {
      const hasKey = Boolean(process.env.ILMU_API_KEY);
      sendJson(res, 200, {
        ok: true,
        ilmuConfigured: hasKey,
        model: process.env.ILMU_MODEL ?? "ilmu-1 (default)",
        pendingProposals: [...proposals.values()].filter((p) => p.status === "pending").length,
      });
      return;
    }

    // ── GET / — web test console ─────────────────────────────────────────
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(CONSOLE_HTML);
      return;
    }

    // ── local static assets (Tailwind, html2canvas — no CDN needed) ──────
    if (req.method === "GET" && url.pathname.startsWith("/public/")) {
      const safe = url.pathname.replace(/\\/g, "/").replace(/\.\./g, "");
      const file = new URL(`.${safe}`, import.meta.url);
      try {
        const data = readFileSync(file);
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
  let ilmuNote = "ILMU_API_KEY not set — /api/chat will return 503 until you fill .env";
  try {
    const cfg = loadIlmuConfig();
    ilmuNote = `ILMU API configured → ${cfg.baseUrl} (model: ${cfg.model})`;
  } catch {
    /* note already set */
  }
  console.log(`ShiftCover AI chat server → http://localhost:${PORT}`);
  console.log(ilmuNote);
  console.log(`Demo roster: ${snapshot(state).weekStart}, ${state.entries.length} entries`);
});

// Single-page test console: roster on the left, AI chat on the right.
const CONSOLE_HTML = readFileSync(new URL("./chat-console.html", import.meta.url), "utf8");
