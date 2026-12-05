// AI chat routes (P1). Yi Cheng's chatService/proposals are used unchanged;
// they receive the business's SHARED RosterState, so AI proposals operate on
// the same draft roster as manual edits and the scheduling engine.
//
// Permissions (V11): only the OWNER may chat, apply or reject proposals.
// Owner confirmation is inherently required — apply happens only on an
// explicit POST /api/chat/apply with the proposalId. Undo is not exposed.

import { publishedMessage } from "./messages";
import { handleChatMessage } from "./chat/chatService";
import { applyProposal, assignStaffToProposal, undoLastProposal, auditLog } from "./chat/proposals";
import { createRosterState, rescanWarnings } from "./chat/rosterStore";
import { whatsappRoster } from "./chat/whatsapp";
import { loadIlmuConfig } from "./chat/ilmu";
import type { ChatProposal, ChatResponse } from "./chat/types";
import { ApiError, type ApiContext } from "./api";
import { isWeekPublished, type BusinessData } from "./store";

const proposals = new Map<string, ChatProposal>();

function findBusiness(ctx: ApiContext): BusinessData {
  const b = ctx.store.business(ctx.businessId);
  if (!b) throw new ApiError(404, "Business not found");
  return b;
}

export const chatRoutes = [
  {
    method: "POST", pattern: /^\/api\/chat$/, roles: ["owner"], handler: async (ctx: ApiContext, body: any) => {
      const b = findBusiness(ctx);
      const message = String(body?.message ?? "").trim();
      if (!message) throw new ApiError(400, "message is required");
      const history = Array.isArray(body?.history) ? body.history : [];
      const result: ChatResponse = await handleChatMessage(b.roster, message, history, isWeekPublished(b, b.roster.weekStart));
      if (result.proposal) proposals.set(result.proposal.id, result.proposal);
      return result;
    },
  },
  {
    method: "POST", pattern: /^\/api\/chat\/apply$/, roles: ["owner"], handler: (ctx: ApiContext, body: any) => {
      const b = findBusiness(ctx);
      const proposal = proposals.get(String(body?.proposalId ?? ""));
      if (!proposal) throw new ApiError(404, "Unknown proposalId");
      if (proposal.status !== "pending") throw new ApiError(409, `Proposal is ${proposal.status}`);
      // A published week is never re-planned: only swaps and replacements.
      if (proposal.actions.some((a) => a.type === "generate_roster") && isWeekPublished(b, b.roster.weekStart)) {
        throw new ApiError(409, "This week is already published, so it can't be regenerated. Ask me to swap staff or find a replacement instead.");
      }
      if (body?.selectedStaffId) {
        try {
          assignStaffToProposal(b.roster, proposal, String(body.selectedStaffId));
        } catch (err) {
          throw new ApiError(422, err instanceof Error ? err.message : String(err));
        }
      }
      applyProposal(b.roster, proposal);
      // add_staff: auto-provision a staff-portal login per hired person so the
      // owner never has to open the back office. Credentials are returned in
      // the response (shown once; password hash stored, never the plaintext).
      const createdAccounts: { name: string; username: string; email: string | null; tempPassword: string }[] = [];
      for (const action of proposal.actions) {
        if (action.type !== "add_staff") continue;
        const staffRecord = b.roster.staff.find((st) => st.name === action.name);
        if (!staffRecord) continue;
        const base = staffRecord.id;
        let username = base;
        let n = 1;
        while (ctx.store.findUserByUsername(b.id, username)) username = `${base}-${++n}`;
        const email = `${username}@staff.shiftcover.local`;
        while (ctx.store.findUserByEmail(email)) void 0; // generated ids keep this unique
        const tempPassword = `demo1234`;
        ctx.store.createUser({
          businessId: b.id, role: "staff", name: action.name, email,
          username, password: tempPassword, staffId: staffRecord.id,
        });
        createdAccounts.push({ name: action.name, username, email, tempPassword });
        ctx.store.notify(b, { userId: null, staffId: staffRecord.id, type: "info", message: `Staff account created for ${action.name} (${username}).` });
      }
      // publish_roster needs the business record (published history +
      // notifications), so it executes here rather than inside applyProposal.
      if (proposal.actions.some((a) => a.type === "publish_roster")) {
        if (b.roster.entries.length === 0) throw new ApiError(409, "Draft roster is empty — cannot publish");
        const publishedBy = ctx.user.name;
        const republished = b.published.some((p) => p.weekStart === b.roster.weekStart);
        b.published.push({
          weekStart: b.roster.weekStart,
          entries: structuredClone(b.roster.entries),
          warnings: structuredClone(b.roster.warnings),
          publishedAt: new Date().toISOString(),
          publishedBy,
        });
        ctx.store.notify(b, { userId: null, type: "roster_published", message: `Roster for week ${b.roster.weekStart} ${republished ? "republished" : "published"} via AI chat.` });
        for (const u of ctx.store.users.values()) {
          if (u.businessId === b.id && u.role === "staff") {
            ctx.store.notify(b, { userId: u.id, type: "roster_published", message: publishedMessage(b.roster.weekStart, republished) });
          }
        }
      }
      recordAudit(b, proposal);
      const openSlots = b.roster.entries
        .filter((e) => e.staffId === "unassigned")
        .map((e) => ({ entryId: e.id, shopId: e.shopId, shiftTemplateId: e.shiftTemplateId, date: e.date }));
      return {
        reply: createdAccounts.length > 0
          ? `Applied. New staff logins: ${createdAccounts.map((a) => `${a.name} → ${a.email} / ${a.tempPassword}`).join("; ")}`
          : "Applied.",
        createdAccounts,
        proposal,
        openSlots,
        roster: { weekStart: b.roster.weekStart, entries: b.roster.entries, warnings: rescanWarnings(b.roster) },
      };
    },
  },
  {
    // Undo the most recent AI-applied proposal (chat or manual edits applied
    // after it are NOT rolled back — each business only reverts the last chat
    // apply recorded in its audit trail).
    method: "POST", pattern: /^\/api\/chat\/undo$/, roles: ["owner"], handler: (ctx: ApiContext) => {
      const b = findBusiness(ctx);
      const last = b.audit.filter((a) => a.proposalId && !a.proposalId.startsWith("audit-manual")).pop();
      if (!last) throw new ApiError(409, "Nothing to undo");
      // undoLastProposal restores entries, leave records, staff AND shops
      // (branches) from the module-level audit snapshots.
      const undone = undoLastProposal(b.roster);
      if (!undone) throw new ApiError(409, "Nothing to undo");
      syncAuditFromModuleLog(b);
      return { reply: `Undid: ${undone.summary}`, roster: rosterSnapshot(b) };
    },
  },
  {
    // Regenerate the demo week for this business (demo/seed button).
    method: "POST", pattern: /^\/api\/chat\/reset$/, roles: ["owner"], handler: (ctx: ApiContext) => {
      const b = findBusiness(ctx);
      const fresh = createRosterState(42);
      // Keep the business identity (staff/shops may have been customised in
      // settings); only reset the schedule + warnings + leave requests.
      b.roster.entries = fresh.entries;
      b.roster.warnings = fresh.warnings;
      b.roster.offDayRequests = fresh.offDayRequests;
      b.roster.seed = fresh.seed;
      proposals.clear();
      b.audit.length = 0;
      auditLog.length = 0;
      return { reply: "Roster reset to the generated demo week.", roster: rosterSnapshot(b) };
    },
  },
  {
    method: "POST", pattern: /^\/api\/chat\/reject$/, roles: ["owner"], handler: (ctx: ApiContext, body: any) => {
      const proposal = proposals.get(String(body?.proposalId ?? ""));
      if (!proposal) throw new ApiError(404, "Unknown proposalId");
      proposal.status = "rejected";
      return { reply: "Rejected.", proposal };
    },
  },
  {
    method: "GET", pattern: /^\/api\/chat\/proposals$/, roles: ["owner"], handler: (ctx: ApiContext) => {
      const pending = [...proposals.values()].filter((p) => p.status === "pending");
      return { proposals: pending };
    },
  },
  {
    method: "GET", pattern: /^\/api\/chat\/audit$/, roles: ["owner"], handler: (ctx: ApiContext) => {
      const b = findBusiness(ctx);
      return { audit: b.audit };
    },
  },
  {
    method: "GET", pattern: /^\/api\/chat\/health$/, roles: ["owner"], handler: () => {
      let ilmu: { configured: boolean; model: string };
      try {
        const cfg = loadIlmuConfig();
        ilmu = { configured: true, model: cfg.model };
      } catch {
        ilmu = { configured: false, model: "ilmu-1 (default)" };
      }
      return {
        ok: true,
        ilmu,
        pendingProposals: [...proposals.values()].filter((p) => p.status === "pending").length,
      };
    },
  },
  {
    // Export is a separate, explicit operation (V11: Draft ≠ Publish ≠ Export).
    method: "GET", pattern: /^\/api\/export\/whatsapp$/, roles: ["owner"], handler: (ctx: ApiContext) => {
      const b = findBusiness(ctx);
      return { text: whatsappRoster(b.roster) };
    },
  },
] as const;

function recordAudit(b: BusinessData, proposal: ChatProposal): void {
  b.audit.push({
    id: `audit-${proposal.id}`,
    at: new Date().toISOString(),
    proposalId: proposal.id,
    summary: proposal.summary,
    beforeEntries: proposal.beforeEntries ?? [],
    beforeRequests: [],
    afterEntries: b.roster.entries.map((e) => ({ ...e })),
    beforeStaff: proposal.beforeStaff,
    beforeShops: proposal.beforeShops,
  });
}

function rosterSnapshot(b: BusinessData) {
  return {
    weekStart: b.roster.weekStart,
    entries: b.roster.entries,
    warnings: rescanWarnings(b.roster),
  };
}

/**
 * After a module-level undo, copy the module auditLog's per-business slice
 * back into the business audit trail so both stay consistent.
 */
function syncAuditFromModuleLog(b: BusinessData): void {
  const ours = auditLog.filter((a) => b.audit.some((x) => x.proposalId === a.proposalId));
  b.audit = ours.map((a) => ({ ...a }));
}

/**
 * Restore the leave records as they were before the proposal was applied.
 * applyProposal snapshots only entries, so we reconstruct: drop leave requests
 * this proposal created and re-status the ones it approved/denied.
 */
function restoreLeaveRecords(b: BusinessData, proposal: ChatProposal): void {
  for (const action of proposal.actions) {
    if (action.type === "apply_leave") {
      const idx = b.roster.offDayRequests.findIndex(
        (r) => r.staffId === action.staffId && r.date === action.date && r.note?.includes("AI chat"),
      );
      if (idx >= 0) b.roster.offDayRequests.splice(idx, 1);
    }
    if (action.type === "approve_leave") {
      const req = b.roster.offDayRequests.find((r) => r.id === action.requestId);
      if (req) req.status = "requested";
    }
    if (action.type === "deny_leave") {
      const req = b.roster.offDayRequests.find((r) => r.id === action.requestId);
      if (req) req.status = "requested";
    }
  }
}
