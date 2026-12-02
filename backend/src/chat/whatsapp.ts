// WhatsApp-friendly weekly roster export: one block per shop, readable in a
// phone chat (no tables, monospace-friendly alignment, emojis as separators).

import type { RosterState } from "./rosterStore";
import { datesOfWeek } from "../time";

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function hhmm(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function whatsappRoster(state: RosterState): string {
  const dates = datesOfWeek(state.weekStart);
  const lines: string[] = [];
  lines.push(`🗓 *ShiftCover Roster*`);
  lines.push(`📅 Week ${state.weekStart} (Mon) – ${dates[6]} (Sun)`);
  lines.push("");

  for (const shop of state.shops) {
    if (shop.removedAt) continue;
    lines.push(`🏬 *${shop.name}*`);
    for (const date of dates) {
      const dayEntries = state.entries
        .filter((e) => e.shopId === shop.id && e.date === date)
        .sort((a, b) => a.start - b.start || a.shiftTemplateId.localeCompare(b.shiftTemplateId));
      if (dayEntries.length === 0) continue;
      const wd = DAY_LABELS[new Date(date + "T12:00:00").getDay()]!;
      lines.push(`_• ${wd} ${date}_`);
      for (const e of dayEntries) {
        const staffName = e.staffId === "unassigned"
          ? "⚠️ OPEN — needs replacement"
          : state.staff.find((s) => s.id === e.staffId)?.name ?? e.staffId;
        const template = state.shiftTemplates.find((t) => t.id === e.shiftTemplateId);
        const shiftName = template?.name ?? e.shiftTemplateId;
        const breakStr =
          e.breakStart !== undefined && e.breakEnd !== undefined
            ? ` (break ${hhmm(e.breakStart)}–${hhmm(e.breakEnd)})`
            : "";
        // Change remarks appear in the WhatsApp text so the group sees which
        // slots were manually adjusted (e.g. "(Cover: was Kumar)").
        const noteStr = e.changeNote ? ` ${e.changeNote}` : "";
        lines.push(`  ${shiftName} ${hhmm(e.start)}–${hhmm(e.end)}: *${staffName}*${breakStr}${noteStr}`);
      }
    }
    lines.push("");
  }

  const pending = state.offDayRequests.filter((r) => r.status === "requested");
  if (pending.length > 0) {
    lines.push("📬 *Pending off-day requests*");
    for (const r of pending) {
      const name = state.staff.find((s) => s.id === r.staffId)?.name ?? r.staffId;
      lines.push(`  ${name}: ${r.date}`);
    }
    lines.push("");
  }

  const warns = state.warnings;
  if (warns.length > 0) {
    lines.push(`⚠️ *Warnings* (${warns.length})`);
    for (const w of warns.slice(0, 10)) lines.push(`  • [${w.code}] ${w.message}`);
    if (warns.length > 10) lines.push(`  • …and ${warns.length - 10} more`);
  } else {
    lines.push("✅ No rule warnings this week");
  }

  return lines.join("\n");
}
