// AI chat routes (P1). Yi Cheng's chatService/proposals are used unchanged;
// they receive the business's SHARED RosterState, so AI proposals operate on
// the same draft roster as manual edits and the scheduling engine.
//
// Permissions (V11): only the OWNER may chat, apply or reject proposals.
// Owner confirmation is inherently required — apply happens only on an
// explicit POST /api/chat/apply with the proposalId. Undo is not exposed.

import { handleChatMessage } from "./chat/chatService";
import { applyProposal, assignStaffToProposal } from "./chat/proposals";
import { rescanWarnings } from "./chat/rosterStore";
import { whatsappRoster } from "./chat/whatsapp";
import { loadIlmuConfig } from "./chat/ilmu";
import type { ChatProposal, ChatResponse } from "./chat/types";
import { ApiError, type ApiContext } from "./api";
import type { BusinessData } from "./store";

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
      const result: ChatResponse = await handleChatMessage(b.roster, message, history);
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
      if (body?.selectedStaffId) {
        try {
          assignStaffToProposal(b.roster, proposal, String(body.selectedStaffId));
        } catch (err) {
          throw new ApiError(422, err instanceof Error ? err.message : String(err));
        }
      }
      applyProposal(b.roster, proposal);
      recordAudit(b, proposal);
      const openSlots = b.roster.entries
        .filter((e) => e.staffId === "unassigned")
        .map((e) => ({ entryId: e.id, shopId: e.shopId, shiftTemplateId: e.shiftTemplateId, date: e.date }));
      return {
        reply: "Applied.",
        proposal,
        openSlots,
        roster: { weekStart: b.roster.weekStart, entries: b.roster.entries, warnings: rescanWarnings(b.roster) },
      };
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
  });
}
