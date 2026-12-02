// AI chat proposal engine tests — no ILMU key needed (validation is pure).
// Run: npm test

import { describe, it, expect } from "vitest";
import { createRosterState } from "../src/chat/rosterStore";
import { resolveIntents, validateActions, simulate, rankReplacements, applyProposal, assignStaffToProposal } from "../src/chat/proposals";
import type { ChatAction } from "../src/chat/types";

describe("resolveIntents", () => {
  it("resolves a known entryId and rejects unknown ones", () => {
    const state = createRosterState();
    const someEntry = state.entries[0]!;
    const { actions, issues } = resolveIntents(state, [
      { type: "remove", entryId: someEntry.id },
      { type: "remove", entryId: "nope" },
    ]);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toEqual({ type: "remove", entryId: someEntry.id });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain("nope");
  });

  it("rejects unknown shop/template ids on add", () => {
    const state = createRosterState();
    const { issues } = resolveIntents(state, [
      { type: "add", shopId: "shop-z", shiftTemplateId: "a-morning", date: "2026-12-11" },
    ]);
    expect(issues).toHaveLength(1);
  });
});

describe("validateActions", () => {
  it("a simple remove passes", () => {
    const state = createRosterState();
    const entry = state.entries[0]!;
    const { actions } = resolveIntents(state, [{ type: "remove", entryId: entry.id }]);
    const v = validateActions(state, actions);
    expect(v.status).toBe("ok");
  });

  it("double-booking the same person on the same day is blocked", () => {
    const state = createRosterState();
    const entry = state.entries[0]!;
    const actions: ChatAction[] = [
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date, staffId: entry.staffId },
    ];
    const v = validateActions(state, actions);
    expect(v.status).toBe("blocked");
    expect(v.issues[0]!.violations).toContain("DOUBLE_BOOKED");
  });

  it("add without staffId is OK (unassigned → suggestions ranked)", () => {
    const state = createRosterState();
    const actions: ChatAction[] = [
      { type: "add", shopId: "shop-a", shiftTemplateId: "a-morning", date: "2026-12-11" },
    ];
    const v = validateActions(state, actions);
    expect(v.status).toBe("ok");
    const ranked = rankReplacements(state, actions);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.rankedStaffIds.length).toBeGreaterThan(0);
  });
});

describe("simulate + applyProposal", () => {
  it("swap exchanges two staff", () => {
    const state = createRosterState();
    const [a, b] = state.entries;
    const actions: ChatAction[] = [{ type: "swap", entryIdA: a!.id, entryIdB: b!.id }];
    const draft = simulate(state, actions, []);
    const da = draft.find((e) => e.id === a!.id)!;
    const db = draft.find((e) => e.id === b!.id)!;
    expect(da.staffId).toBe(b!.staffId);
    expect(db.staffId).toBe(a!.staffId);
    // live state untouched
    expect(state.entries.find((e) => e.id === a!.id)!.staffId).toBe(a!.staffId);
  });

  it("applyProposal mutates the live roster and marks proposal applied", () => {
    const state = createRosterState();
    const before = state.entries.length;
    const actions: ChatAction[] = [{ type: "remove", entryId: state.entries[0]!.id }];
    const proposal = {
      id: "p-test",
      createdAt: new Date().toISOString(),
      summary: "remove one",
      actions,
      validation: validateActions(state, actions),
      status: "pending" as const,
    };
    applyProposal(state, proposal);
    expect(proposal.status).toBe("applied");
    expect(state.entries.length).toBe(before - 1);
  });

  it("applyProposal refuses blocked proposals", () => {
    const state = createRosterState();
    const entry = state.entries[0]!;
    const actions: ChatAction[] = [
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date, staffId: entry.staffId },
    ];
    const proposal = {
      id: "p-blocked",
      createdAt: new Date().toISOString(),
      summary: "double book",
      actions,
      validation: validateActions(state, actions),
      status: "pending" as const,
    };
    expect(proposal.validation.status).toBe("blocked");
    expect(() => applyProposal(state, proposal)).toThrow();
  });
});

describe("replacement ranking & selectedStaffId", () => {
  it("excludes the removed staff from ranked suggestions", () => {
    const state = createRosterState();
    const entry = state.entries.find((e) => e.date === "2026-12-11" && e.shopId === "shop-a")!;
    const removedStaffId = entry.staffId;
    const actions: ChatAction[] = [
      { type: "remove", entryId: entry.id },
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date },
    ];
    const ranked = rankReplacements(state, actions);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]!.rankedStaffIds).not.toContain(removedStaffId);
  });

  it("selectedStaffId fills the open add slot and passes rule validation", () => {
    const state = createRosterState();
    const entry = state.entries.find((e) => e.date === "2026-12-11" && e.shopId === "shop-a")!;
    const actions: ChatAction[] = [
      { type: "remove", entryId: entry.id },
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date },
    ];
    const ranked = rankReplacements(state, actions);
    const pick = ranked[0]!.rankedStaffIds[0]!;
    const proposal = {
      id: "p-pick",
      createdAt: new Date().toISOString(),
      summary: "replace staff",
      actions,
      validation: validateActions(state, actions),
      status: "pending" as const,
    };
    assignStaffToProposal(state, proposal, pick);
    expect(proposal.actions.some((a) => a.type === "add" && a.staffId === pick)).toBe(true);
    applyProposal(state, proposal);
    const added = state.entries.find(
      (e) => e.shopId === entry.shopId && e.shiftTemplateId === entry.shiftTemplateId && e.date === entry.date && e.id.startsWith("proposed-"),
    )!;
    expect(added.staffId).toBe(pick);
  });

  it("selectedStaffId is rejected when the pick breaks hard rules (double booking)", () => {
    const state = createRosterState();
    const entry = state.entries.find((e) => e.date === "2026-12-11" && e.shopId === "shop-a")!;
    const otherShiftSameDay = state.entries.find(
      (e) => e.date === "2026-12-11" && e.id !== entry.id && e.staffId !== entry.staffId,
    )!;
    const actions: ChatAction[] = [
      { type: "remove", entryId: entry.id },
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date },
    ];
    const proposal = {
      id: "p-badpick",
      createdAt: new Date().toISOString(),
      summary: "bad pick",
      actions,
      validation: validateActions(state, actions),
      status: "pending" as const,
    };
    // That staff already works that day → DOUBLE_BOOKED → must throw.
    expect(() => assignStaffToProposal(state, proposal, otherShiftSameDay.staffId)).toThrow(/DOUBLE_BOOKED|hard rules/i);
  });
});

describe("apply_leave intent & break planning", () => {
  it("apply_leave records the leave, removes the shift, and suggests ranked replacements", () => {
    const state = createRosterState();
    const entry = state.entries.find((e) => e.date === "2026-12-11" && e.shopId === "shop-a")!;
    const actions: ChatAction[] = [{ type: "apply_leave", staffId: entry.staffId, date: entry.date, reason: "MC" }];
    const validation = validateActions(state, actions);
    expect(validation.status).toBe("warning"); // soft warning only
    expect(state.offDayRequests.find((r) => r.staffId === entry.staffId && r.date === entry.date)).toBeUndefined();

    const proposal = {
      id: "p-leave", createdAt: new Date().toISOString(), summary: "grant MC",
      actions, validation, status: "pending" as const,
    };
    applyProposal(state, proposal);
    expect(state.entries.some((e) => e.staffId === entry.staffId && e.date === entry.date)).toBe(false);
    const req = state.offDayRequests.find((r) => r.staffId === entry.staffId && r.date === entry.date);
    expect(req?.status).toBe("given");
  });

  it("replacement entries get a planned legal break (never empty on a >5h shift)", () => {
    const state = createRosterState();
    // Evening shifts are 6.5h → must have a break after apply.
    const entry = state.entries.find((e) => e.date === "2026-12-11" && e.shopId === "shop-a" && e.shiftTemplateId === "a-evening")!;
    const actions: ChatAction[] = [
      { type: "remove", entryId: entry.id },
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date },
    ];
    const proposal = {
      id: "p-break", createdAt: new Date().toISOString(), summary: "replace with break",
      actions, validation: validateActions(state, actions), status: "pending" as const,
    };
    applyProposal(state, proposal);
    const replacement = state.entries.find(
      (e) => e.id.startsWith("proposed-") && e.shiftTemplateId === "a-evening" && e.date === "2026-12-11",
    )!;
    expect(replacement.breakStart).toBeDefined();
    expect(replacement.breakEnd).toBeDefined();
    // break must sit inside the template window 16:00-18:00 and be 30 min
    expect(replacement.breakStart).toBeGreaterThanOrEqual(960);
    expect(replacement.breakEnd).toBeLessThanOrEqual(1080);
    expect(replacement.breakEnd! - replacement.breakStart!).toBe(30);
  });

  it("replacement inherits the removed shift's break time", () => {
    const state = createRosterState();
    const entry = state.entries.find(
      (e) => e.date === "2026-12-11" && e.shiftTemplateId === "a-evening" && e.breakStart !== undefined,
    )!;
    const originalBreak = entry.breakStart!;
    const actions: ChatAction[] = [
      { type: "remove", entryId: entry.id },
      { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date },
    ];
    const proposal = {
      id: "p-inherit", createdAt: new Date().toISOString(), summary: "inherit break",
      actions, validation: validateActions(state, actions), status: "pending" as const,
    };
    applyProposal(state, proposal);
    const replacement = state.entries.find(
      (e) => e.id.startsWith("proposed-") && e.shiftTemplateId === "a-evening" && e.date === "2026-12-11",
    )!;
    expect(replacement.breakStart).toBe(originalBreak);
  });
});
