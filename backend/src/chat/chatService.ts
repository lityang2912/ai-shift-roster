// Chat orchestrator: ILMU call → intent resolution → rule validation → proposal.
// Exposed to the HTTP layer; no ILMU key needed for validation-only flows.

import { ilmuChat, parseJsonReply } from "./ilmu";
import { buildSystemPrompt } from "./prompt";
import { whatsappRoster } from "./whatsapp";
import {
  createProposal,
  rankReplacements,
  resolveIntents,
  validateActions,
} from "./proposals";
import type { RosterState } from "./rosterStore";
import type { ChatHistoryTurn, ChatResponse } from "./types";

interface IlmuReply {
  reply: string;
  summary?: string;
  whatsapp_export?: boolean;
  intents?: unknown[];
}

export async function handleChatMessage(
  state: RosterState,
  message: string,
  history: ChatHistoryTurn[] = [],
  weekPublished = false,
): Promise<ChatResponse> {
  // Keep the last 10 turns (user + assistant) so pronouns and follow-ups like
  // "他临时不能上班" resolve against the previous exchange.
  const recent = history.slice(-10);
  const ilmu = await ilmuChat(
    [
      { role: "system", content: buildSystemPrompt(state, weekPublished) },
      ...recent.map((turn) => ({ role: turn.role, content: turn.content })),
      { role: "user", content: message },
    ],
    { jsonMode: true, temperature: 0.2 },
  );

  let parsed: IlmuReply;
  try {
    parsed = parseJsonReply<IlmuReply>(ilmu.content);
  } catch (err) {
    return {
      reply:
        `Sorry — I could not structure that request (${err instanceof Error ? err.message : "unknown error"}). Please rephrase.`,
    };
  }

  const intents = Array.isArray(parsed.intents) ? parsed.intents : [];

  // WhatsApp export request → attach the current roster as WhatsApp text.
  if (parsed.whatsapp_export) {
    return {
      reply:
        (parsed.reply ?? "Here is the WhatsApp roster.") +
        "\n\n(Tip: the full export is also available at GET /api/chat/export/whatsapp or the \"Copy WhatsApp Roster\" button.)",
      whatsappText: whatsappRoster(state),
    };
  }

  if (intents.length === 0) {
    return { reply: parsed.reply ?? "OK." };
  }

  // Resolve names/ids, then validate with the hard-rule engine.
  const { actions, issues } = resolveIntents(state, intents);
  const usableActions = actions.filter(
    (a, i) => !issues.some((iss) => iss.actionIndex === i),
  );

  const proposal = createProposal(
    state,
    parsed.summary ?? parsed.reply ?? "Roster change",
    usableActions,
    issues.filter((iss) => iss.actionIndex >= usableActions.length || true),
  );

  // Keep only issues bound to kept actions (re-map indexes dropped above).
  proposal.validation.issues = proposal.validation.issues.filter((iss) => iss.actionIndex < usableActions.length);

  const suggestions = rankReplacements(state, usableActions);

  return { reply: parsed.reply ?? "Here is the proposed change.", proposal, suggestions };
}

/** Pure validation path (no LLM): used by tests and the /apply endpoint. */
export function validateOnly(state: RosterState, actions: unknown) {
  const { actions: resolved, issues } = resolveIntents(state, actions);
  const validation = validateActions(state, resolved);
  return { actions: resolved, issues, validation };
}
