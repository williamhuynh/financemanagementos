const API_BASE = "https://openrouter.ai/api/v1";

/** Reads statements and screenshots. */
export const extractModel = () =>
  process.env.OPENROUTER_EXTRACT_MODEL || "deepseek/deepseek-v4.1-flash-1214";

/** Chooses between known options. The alias always follows the newest Jev release. */
export const decisionModel = () =>
  process.env.OPENROUTER_DECISION_MODEL || "~typesafe/jev-latest";

/** The one provider allowed to read statements. It must offer zero data retention. */
export const extractProvider = () => process.env.OPENROUTER_EXTRACT_PROVIDER || "fireworks";

/**
 * Sent with every request, because they all carry financial data. If no
 * endpoint meets these rules, OpenRouter refuses the request.
 */
const PRIVACY = { zdr: true, data_collection: "deny" } as const;

export const isAiConfigured = () => Boolean(process.env.OPENROUTER_API_KEY);

export async function postOpenRouter(
  path: "chat/completions" | "decisions",
  body: Record<string, unknown>,
  { provider = {}, timeoutMs = 45_000 }: { provider?: Record<string, unknown>; timeoutMs?: number } = {}
): Promise<unknown> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OpenRouter API key not configured.");

  const response = await fetch(`${API_BASE}/${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      "X-Title": "Finance Mgmt Tool",
    },
    body: JSON.stringify({ ...body, provider: { ...provider, ...PRIVACY } }),
  });

  if (!response.ok) {
    let detail = "";
    try {
      const payload = await response.json();
      detail = payload?.error?.message || JSON.stringify(payload);
    } catch {
      // No parseable body
    }
    console.error(`OpenRouter request failed: ${response.status}`, detail);
    throw new Error(`OpenRouter request failed: ${response.status}${detail ? ` — ${detail}` : ""}`);
  }
  return response.json();
}
