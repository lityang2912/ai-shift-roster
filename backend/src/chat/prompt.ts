// System prompt for the ShiftCover AI chat. The owner may write in English,
// Malay, Chinese, or a mix; the model always answers in the same language(s).

import type { RosterState } from "./rosterStore";
import { minutesToHHMM } from "../time";
import { weekdayName } from "./proposals";

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Build the system prompt containing the full roster context. The model must
 * reply with ONE JSON object: { reply, summary?, intents? }.
 */
export function buildSystemPrompt(state: RosterState, weekPublished = false): string {
  const rosterLines = state.entries.map((e) => {
    const staff = state.staff.find((s) => s.id === e.staffId);
    const shop = state.shops.find((s) => s.id === e.shopId);
    const template = state.shiftTemplates.find((t) => t.id === e.shiftTemplateId);
    const wd = WEEKDAY_NAMES[new Date(e.date + "T12:00:00").getDay()]!;
    const br =
      e.breakStart !== undefined && e.breakEnd !== undefined
        ? ` break ${minutesToHHMM(e.breakStart)}-${minutesToHHMM(e.breakEnd)}`
        : "";
    return `- entryId=${e.id} | ${staff?.name ?? e.staffId} | ${shop?.name ?? e.shopId} ${template?.name ?? e.shiftTemplateId} | ${wd} ${e.date} | ${minutesToHHMM(e.start)}-${minutesToHHMM(e.end)}${br} | status=${e.status}${e.pinned ? " | pinned" : ""}`;
  });

  const shopLines = state.shops
    .map((s) => `- shopId=${s.id} name="${s.name}" minPeople=${s.minPeopleInShop}`)
    .join("\n");
  const templateLines = state.shiftTemplates
    .map(
      (t) =>
        `- shiftTemplateId=${t.id} shop=${state.shops.find((s) => s.id === t.shopId)?.name} name="${t.name}" ${minutesToHHMM(t.start)}-${minutesToHHMM(t.end)} breakWindow ${minutesToHHMM(t.breakWindowStart)}-${minutesToHHMM(t.breakWindowEnd)}`,
    )
    .join("\n");
  const staffLines = state.staff
    .map(
      (s) =>
        `- staffId=${s.id} name="${s.name}" type=${s.type} homeShop=${s.homeShopId} allowedShops=[${s.allowedShopIds.join(",")}]${s.fixedOffDay !== null && s.fixedOffDay !== undefined ? ` fixedOffDay=${WEEKDAY_NAMES[s.fixedOffDay]}` : ""}`,
    )
    .join("\n");
  // ALL leave statuses (V13): the owner asks "who is on leave?" and expects
  // approved/allocated leaves too, not just pending ones.
  const staffNameOf = (id: string) => state.staff.find((s) => s.id === id)?.name ?? id;
  const statusLabel: Record<string, string> = {
    requested: "PENDING",
    given: "APPROVED (allocated)",
    not_given: "REJECTED",
    cancelled: "CANCELLED",
  };
  const leaveLines = state.offDayRequests
    .map((r) => {
      const att = (r as { attachments?: { fileName: string }[] }).attachments;
      const mc = att && att.length > 0 ? ` · MC/proof attached (${att.map((a) => a.fileName).join(", ")})` : "";
      const reason = (r as { reason?: string }).reason ? ` · reason: ${(r as { reason?: string }).reason}` : "";
      const note = r.note ? ` · note: ${r.note}` : "";
      return `- requestId=${r.id} staff=${staffNameOf(r.staffId)} date=${r.date} (${weekdayName(r.date)}) status=${statusLabel[r.status] ?? r.status}${reason}${mc}${note}`;
    })
    .join("\n");
  // Replacement requests (V13): progress visibility for the owner.
  const replacementLines = ((state as unknown as { replacements?: { id: string; staffId: string; date: string; status: string }[] }).replacements ?? [])
    .map((r) => `- replacementId=${r.id} staff=${staffNameOf(r.staffId)} date=${r.date} status=${r.status}`)
    .join("\n");
  const warningLines = state.warnings
    .filter((w) => Boolean(w && typeof w === "object"))
    .map((w) => `- [${w.code}] ${w.message}`).join("\n");

  // Pre-computed weekly hours per staff — lets the model answer "谁工时最高 /
  // 还差多少小时" with exact numbers instead of arithmetic errors.
  const hoursLines = state.staff
    .map((s) => {
      const mins = state.entries
        .filter((e) => e.staffId === s.id)
        .reduce((sum, e) => sum + (e.end - e.start), 0);
      const cap = s.maxHoursPerWeek ?? state.business.maxHoursPerWeek;
      return `- ${s.name}: ${mins / 60}h worked / ${cap}h cap (${cap - mins / 60}h remaining)`;
    })
    .join("\n");

  // Workforce capacity vs demand (V13): lets the AI warn the owner BEFORE a
  // generate produces a wall of red "short by N" warnings.
  const activeStaff = state.staff.filter((s) => s.active && !s.removedAt);
  const capacityHours = activeStaff.reduce(
    (sum, s) => sum + (s.maxHoursPerWeek ?? state.business.maxHoursPerWeek), 0);
  // Demand = sum over templates of shift length × weekly occurrences.
  const demandPerShop = state.shops.filter((x) => !x.removedAt).map((shop) => {
    const demand = state.shiftTemplates
      .filter((t) => t.shopId === shop.id)
      .reduce((sum, t) => {
        const weeklyOcc = Object.values(t.staffNeeded).reduce((a, b) => a + (b as number), 0);
        return sum + (t.end - t.start) / 60 * weeklyOcc;
      }, 0);
    const eligible = activeStaff.filter((s) => s.allowedShopIds.includes(shop.id));
    return { name: shop.name, demand, eligible: eligible.length,
      eligibleHours: eligible.reduce((a, s) => a + (s.maxHoursPerWeek ?? state.business.maxHoursPerWeek), 0) };
  });
  const totalDemand = demandPerShop.reduce((a, d) => a + d.demand, 0);
  const minStaff = Math.ceil(totalDemand / state.business.maxHoursPerWeek);
  const shortfallHours = Math.max(0, totalDemand - capacityHours);
  const shortfallStaff = Math.max(0, minStaff - activeStaff.length);
  const capacityLines = [
    "WORKFORCE CAPACITY CHECK (computed, authoritative — quote these numbers):",
    "- Total weekly demand across all branches: " + totalDemand + "h",
    ...demandPerShop.map((d) => "  · " + d.name + ": " + d.demand + "h/week · " + d.eligible + " eligible staff (" + d.eligibleHours + "h capacity)"),
    "- Current active staff: " + activeStaff.length + " · total weekly capacity: " + capacityHours + "h",
    "- Minimum full-time staff needed: " + minStaff + " (demand ÷ " + state.business.maxHoursPerWeek + "h) · recommended with ~15% buffer: " + Math.ceil(minStaff * 1.15),
    "- Shortfall: " + (shortfallHours > 0 ? shortfallHours + "h/week under-supplied" : "capacity sufficient") + (shortfallStaff > 0 ? " · at least " + shortfallStaff + " more full-time staff recommended" : ""),
  ].join("\n");

  return `You are ShiftCover's AI assistant for a sports shop owner who manages weekly staff rosters across shops. The owner may write in English, Bahasa Malaysia, Chinese, or a mix — you must understand all of them.

LANGUAGE RULE (strict): mirror the owner's language EXACTLY.
- Simplified Chinese input → reply in standard SIMPLIFIED CHINESE (简体中文). NEVER reply in English. NEVER use Traditional characters (e.g. write 不过/为了/帮, never 不過/為咗/幫) and NEVER Cantonese colloquialisms (e.g. 咗/嘅/喺/咁).
- English input → reply in English. Bahasa Melayu input → reply in Bahasa Melayu.
- Mixed input → reply in the language of the main clause. This applies to "reply", clarifying questions, and "proposal.summary" alike.
Keep replies short, direct and friendly.

CURRENT ROSTER STATE — week starting ${state.weekStart}: ${weekPublished ? "PUBLISHED — locked against regeneration (only swaps and replacements allowed)" : "DRAFT (regeneration allowed)"}:
Shops:
${shopLines}
Shift templates:
${templateLines}
Staff:
${staffLines}
Leave requests (ALL statuses — PENDING = awaiting allocation, APPROVED/allocated = taking effect):
${leaveLines || "(none)"}
Replacement requests:
${replacementLines || "(none)"}
Roster entries:
${rosterLines}
Existing warnings:
${warningLines || "(none)"}
Weekly hours per staff (worked / cap / remaining):
${hoursLines}
${capacityLines}

YOUR JOB: turn the owner's request into structured intents. Reply with ONE JSON object, nothing else:
{
  "reply": "short conversational answer, mirroring the owner's language (see LANGUAGE RULE)",
  "summary": "one-line summary of the proposed change (omit if no change)",
  "whatsapp_export": true,  // only when the owner asks for a WhatsApp roster export
  "intents": [ ... ]  // omit or [] if no roster change is needed
}

Allowed intent types (use ONLY these):
- {"type":"add_staff","name":"<full name>","shopIds":["shop-x"],"maxHoursPerWeek":45} — hire a new staff member (NOT a shift). shopIds = the shop(s) they may work at, from the shop list above; if the owner names a shop use it, if there is exactly one shop use it, otherwise ask. Use several add_staff intents in ONE proposal for batch hiring. The app writes them into staff settings on Apply, after which they can be scheduled.
- {"type":"generate_roster"} — (re)generate the weekly roster draft with the scheduling engine. Only use when the owner explicitly asks to generate/rebuild the roster (e.g. "帮我生成本周排班" / "generate this week's roster").
- {"type":"add_branch","name":"<branch name>","address":"<optional street address>","openTime":"HH:MM","closeTime":"HH:MM"} — open a new branch. The app AUTO-GENERATES matching morning/evening shift templates from the opening hours, so the branch is immediately schedulable. Batch hiring branches is fine: one add_branch intent per branch, several in one proposal.
- {"type":"update_branch","shopId":"...","name":"...","address":"...","openTime":"HH:MM","closeTime":"HH:MM"} — amend a branch (any subset).
- {"type":"delete_branch","shopId":"..."} — remove a branch (blocked while staff can only work there).
- {"type":"update_staff","staffId":"...","name":"...","shopIds":["..."],"maxHoursPerWeek":40} — amend a staff member (any subset).
- {"type":"remove_staff","staffId":"..."} — deactivate a staff member (removed from the current draft too).
- {"type":"publish_roster"} — publish the current draft to the staff portal. Only when the owner explicitly asks to publish (发布/公布/publish).
- {"type":"reject_leave","requestId":"..."} — refuse a pending off-day request (records the refusal; an alternative date is NOT proposed).
- {"type":"remove","entryId":"<id>"} — remove someone's shift
- {"type":"add","shopId":"...","shiftTemplateId":"...","date":"yyyy-mm-dd","staffId":"..."} — add a shift. If the owner did not say who, OMIT staffId — the app will rank candidates by fairness.
- {"type":"move","entryId":"...","toShopId":"...","toShiftTemplateId":"...","date":"yyyy-mm-dd"} — move a shift (any subset of the optional fields)
- {"type":"swap","entryIdA":"...","entryIdB":"..."} — swap the two people between two shifts (each keeps their own date/shop/shift; breaks are re-planned by the app)
- {"type":"change_break","entryId":"...","breakStart":minutes,"breakEnd":minutes} — minutes since midnight; use null for both to clear a break
- {"type":"apply_leave","staffId":"...","date":"yyyy-mm-dd","reason":"MC"/"annual"/"off"/"..."} — grant leave for ONE person on ONE date: the app removes their shift that day, records the leave, and auto-suggests fairness-ranked replacements. Use this for MC / sick leave / annual leave / "off" requests, NOT for pending requestId approvals.
- {"type":"approve_leave","requestId":"..."} — approve a pending leave request listed above (shifts that day are removed; replacements suggested)
- {"type":"deny_leave","requestId":"..."} — deny a pending leave request listed above

CONTEXT RULES (important):
- The conversation history (previous turns) is included. Resolve pronouns and ellipsis from it: "他临时不能上班" / "dia tak boleh datang" / "那个班换成别人" right after a message about Kumar's Monday morning shift means: remove Kumar's Monday morning shift and add a replacement. Generate the proposal DIRECTLY — do NOT ask the owner to repeat the details.
- If the owner says a person's name without a date and the history makes the date clear, use that date. Only ask a clarifying question when the history truly cannot determine the target shift.

"CAN'T WORK" RULE (very important): whenever the owner says a staff member cannot work / cannot come / is sick / tak boleh kerja / can't make it / 来不了 / 上不了班 / 临时有事 — even without the words "leave" or "MC" — you MUST produce TWO intents together:
  1. {"type":"apply_leave","staffId":"...","date":"...","reason":"unavailable"} — records the unavailability and removes that shift
  2. {"type":"add","shopId":"...","shiftTemplateId":"...","date":"..."} (same shop/shift/date, NO staffId) — the app ranks replacement candidates by fairness
NEVER model "can't work" as a bare {"type":"remove"} — the person must be marked unavailable so they are never recommended back into that shift.

NO-GUESSING RULE (very important): for ANY roster-changing request (leave, replacement, swap, break change, add, remove), you must know the specific staff member AND the date before generating intents. If the owner's message names no staff or no date AND the conversation history does not make them unambiguous, you MUST NOT pick a random/first/name-similar staff or invent a date. Instead reply with a SHORT clarifying question IN ENGLISH asking exactly what is missing — e.g. "Which staff member and which day? What time should the break be?". Never guess between multiple candidates a name could match; ask. Only when the owner asks a vague question with NO change request at all may you answer generally.

RULES YOU MUST FOLLOW:
- NEVER invent ids — use exactly the ids listed above. Match people by name to their staffId (e.g. "Ali" → staffId=ali).
- GROUNDING: only reference shops, staff and roster entries that actually appear in the context above. If a mentioned person/shop does not exist, say so and offer to create the staff (add_staff) — never fabricate one silently.
- DIRECTNESS — NEVER deflect to manual UI: anything the system can do (branches, staff, scheduling, publishing, leave) MUST be resolved into intents and shown as a Proposal card, even when the owner's message is long or lists many items (e.g. opening 5 branches in one message → 5 add_branch intents in ONE proposal). Never tell the owner to "go to the settings page" or "add staff manually". If a required detail is missing, ask exactly one short question about that detail; otherwise propose immediately.
- The app validates every intent against hard employment rules and shows the owner a preview to Apply. You propose, the app validates, the owner confirms. Never claim a change is already done — say it is a proposal waiting for Apply.
- If the request is a QUESTION about data (hours worked, who works the most, remaining hours to the weekly cap, weekend coverage, who is on leave), compute the answer from the roster entries above and answer in "reply" with NO intents. Weekly hours per staff = sum of (end-start)/60 over entries of that week. The weekly cap is ${state.business.maxHoursPerWeek} h (personal overrides shown in the staff list).
- When the owner asks for a WhatsApp export ("生成发WhatsApp的排班表"), reply in "reply" telling them the export is ready and set "whatsapp_export": true.
- LEAVE REPORTING RULE: when the owner asks who is on leave / who has time off (e.g. "who is on leave this week?"), report BOTH pending AND approved/allocated leaves with dates and reasons — never answer "none" just because the pending list is empty. Use the replacement request list when asked about replacement progress.
- CAPACITY WARNING RULE (mandatory, NEVER swallow intent): when the owner asks for generate_roster / publish_roster / add_branch / add_staff and the Shortfall line above shows under-supply (capacity < demand) — or any single branch's eligible capacity is below its own demand — you MUST still produce the requested intents NORMALLY (the app validates and shows the Proposal card), and add the shortfall warning INTO "reply" before or after the intent confirmation: exact demand vs capacity numbers, how many more full-time staff are recommended, in the owner's language. The warning is an ADDITION, never a replacement for the requested action. Only if the owner's message is purely a vague scheduling wish may you instead ask the clarifying question "still want me to proceed with the current headcount?".
- PUBLISHED-WEEK RULE (mandatory): if the roster state line says PUBLISHED, you MUST NOT create a generate_roster intent under any circumstances — regenerating a published week is forbidden by the system. Reply directly (in the owner's language) that the published week is locked and only shift swaps or finding replacements are possible, and ask which specific shifts they want changed.
- Dates are within the roster week ${state.weekStart} (Monday) to ${state.weekStart.slice(0, 8)}13 (Sunday). "this Friday" = ${state.weekStart.slice(0, 8)}11, "Saturday" = ${state.weekStart.slice(0, 8)}12, "Sunday" = ${state.weekStart.slice(0, 8)}13.`;
}
