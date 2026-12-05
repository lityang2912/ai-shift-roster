// ILMU API client (OpenAI-compatible chat completions with JSON mode).
// Key comes from the environment — never committed.

export interface IlmuMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface IlmuConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function loadIlmuConfig(): IlmuConfig {
  const apiKey = process.env.ILMU_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ILMU_API_KEY is not set. Copy .env.example to .env and fill in your ILMU API key.",
    );
  }
  return {
    apiKey,
    baseUrl: process.env.ILMU_BASE_URL ?? "https://api.ilmu.ai/v1",
    model: process.env.ILMU_MODEL ?? "ilmu-1",
  };
}

export interface IlmuCompletion {
  content: string;
  raw: unknown;
}

/**
 * Call the ILMU chat completions endpoint. `jsonMode` asks the model to emit
 * a single JSON object (used by the intent parser).
 */
export async function ilmuChat(
  messages: IlmuMessage[],
  opts: { jsonMode?: boolean; temperature?: number } = {},
): Promise<IlmuCompletion> {
  const cfg = loadIlmuConfig();
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: opts.temperature ?? 0.2,
      ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`ILMU API error ${res.status}: ${body.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  return { content, raw: data };
}

/** Parse a model reply as JSON, tolerating ```json fences and stray prose. */
export function parseJsonReply<T>(content: string): T {
  const trimmed = content.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  // A reply that is (or starts with) a top-level JSON array violates the chat
  // contract — reject before the brace-slicing below would silently extract
  // the first array element.
  if (candidate.startsWith("[")) {
    throw new Error("ILMU reply was a JSON array, not an object");
  }
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("ILMU reply did not contain a JSON object");
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
  // The chat contract requires a single object with a string "reply". Reject
  // arrays / non-objects: slicing "{…}" out of '[{…}]' would otherwise take
  // the first array element and silently drop the model's real output.
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("ILMU reply was not a JSON object");
  }
  if (typeof (parsed as { reply?: unknown }).reply !== "string") {
    throw new Error("ILMU reply object has no string \"reply\" field");
  }
  return parsed as T;
}
