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
export function buildSystemPrompt(state: RosterState): string {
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
  const leaveLines = state.offDayRequests
    .filter((r) => r.status === "requested")
    .map(
      (r: { id: string; staffId: string; date: string }) =>
        `- requestId=${r.id} staff=${state.staff.find((s) => s.id === r.staffId)?.name ?? r.staffId} date=${r.date} (${weekdayName(r.date)})`,
    )
    .join("\n");
  const warningLines = state.warnings.map((w) => `- [${w.code}] ${w.message}`).join("\n");

  return `You are ShiftCover's AI assistant for a sports shop owner who manages weekly staff rosters across shops. The owner may write in English, Bahasa Malaysia, Chinese, or a mix — reply in the SAME language(s) they used. Keep replies short and friendly.

CURRENT ROSTER — week starting ${state.weekStart}:
Shops:
${shopLines}
Shift templates:
${templateLines}
Staff:
${staffLines}
Pending leave requests:
${leaveLines || "(none)"}
Roster entries:
${rosterLines}
Existing warnings:
${warningLines || "(none)"}

YOUR JOB: turn the owner's request into structured intents. Reply with ONE JSON object, nothing else:
{
  "reply": "short conversational answer in the owner's language",
  "summary": "one-line summary of the proposed change (omit if no change)",
  "intents": [ ... ]  // omit or [] if no roster change is needed
}

Allowed intent types (use ONLY these):
- {"type":"remove","entryId":"<id>"} — remove someone's shift
- {"type":"add","shopId":"...","shiftTemplateId":"...","date":"yyyy-mm-dd","staffId":"..."} — add a shift. If the owner did not say who, OMIT staffId — the app will rank candidates by fairness.
- {"type":"move","entryId":"...","toShopId":"...","toShiftTemplateId":"...","date":"yyyy-mm-dd"} — move a shift (any subset of the optional fields)
- {"type":"swap","entryIdA":"...","entryIdB":"..."} — swap the two people between two shifts
- {"type":"change_break","entryId":"...","breakStart":minutes,"breakEnd":minutes} — minutes since midnight; use null for both to clear a break
- {"type":"approve_leave","requestId":"..."} — approve a pending leave (shifts that day are removed; replacements suggested)
- {"type":"deny_leave","requestId":"..."} — deny a pending leave

RULES YOU MUST FOLLOW:
- NEVER invent ids — use exactly the ids listed above. Match people by name to their staffId (e.g. "Ali" → staffId=ali).
- The app validates every intent against hard employment rules and shows the owner a preview to Apply. You propose, the app validates, the owner confirms. Never claim a change is already done — say it is a proposal waiting for Apply.
- If the request is a question (hours worked, who covers Saturday, how many leaves), just answer in "reply" with no intents.
- Dates are within the roster week ${state.weekStart} (Monday) to ${state.weekStart.slice(0, 8)}13 (Sunday). "this Friday" = ${state.weekStart.slice(0, 8)}11, "Saturday" = ${state.weekStart.slice(0, 8)}12, "Sunday" = ${state.weekStart.slice(0, 8)}13.`;
}
