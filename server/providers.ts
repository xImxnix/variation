// Coaching providers. Choose with COACH_PROVIDER; see .env.example.
import Anthropic from "@anthropic-ai/sdk";

export class CoachError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type Provider =
  | { available: true; id: string; model: string; explain(system: string, user: string): Promise<string> }
  | { available: false; id: string; reason: string };

type Env = Record<string, string | undefined>;

export function resolveProvider(env: Env): Provider {
  const choice = (env.COACH_PROVIDER ?? "").trim().toLowerCase();
  if (choice === "none") return { available: false, id: "none", reason: "Coaching is turned off (COACH_PROVIDER=none)." };
  if (choice === "openai-compatible") return openAiCompatible(env);
  if (choice === "anthropic" || choice === "") {
    if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return anthropic(env);
    return {
      available: false,
      id: "anthropic",
      reason: "No coaching credentials are configured on the server (set ANTHROPIC_API_KEY).",
    };
  }
  return { available: false, id: choice, reason: `Unknown COACH_PROVIDER "${choice}". Use anthropic, openai-compatible or none.` };
}

function anthropic(env: Env): Provider {
  const model = env.COACH_MODEL?.trim() || "claude-opus-5-5";
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN from the environment
  // Server-side refusal fallback is supported on current first-party models; turn off with COACH_FALLBACKS=off.
  const useFallbacks = (env.COACH_FALLBACKS ?? "on").toLowerCase() !== "off";
  return {
    available: true,
    id: "anthropic",
    model,
    async explain(system, user) {
      try {
        const params = {
          model,
          max_tokens: 8000,
          system,
          output_config: { effort: "low" as const },
          messages: [{ role: "user" as const, content: user }],
        };
        const pick = (m: { stop_reason: string | null; content: { type: string; text?: string }[] }) => {
          if (m.stop_reason === "refusal") throw new CoachError(502, "The coaching model declined to answer this request.");
          const text = m.content.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("").trim();
          if (!text) throw new CoachError(502, "The coaching model returned an empty answer.");
          return text;
        };
        if (useFallbacks)
          return pick(
            await client.beta.messages
              .stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
              .finalMessage(),
          );
        return pick(await client.messages.stream(params).finalMessage());
      } catch (e) {
        if (e instanceof CoachError) throw e;
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
          throw new CoachError(502, "The server's coaching credentials were rejected.");
        if (e instanceof Anthropic.RateLimitError) throw new CoachError(429, "The coaching model is rate-limited right now; try again shortly.");
        if (e instanceof Anthropic.APIConnectionError) throw new CoachError(502, "The server could not reach the coaching model.");
        if (e instanceof Anthropic.APIError) throw new CoachError(502, `The coaching model returned an error (${e.status ?? "unknown"}).`);
        throw e;
      }
    },
  };
}

/**
 * Any service that implements the OpenAI-style POST {base}/chat/completions contract
 * (hosted or local). Not exercised by this project's tests; see README.
 */
function openAiCompatible(env: Env): Provider {
  const base = env.COACH_BASE_URL?.replace(/\/+$/, "");
  const model = env.COACH_MODEL?.trim();
  if (!base || !model)
    return { available: false, id: "openai-compatible", reason: "COACH_BASE_URL and COACH_MODEL are required for the openai-compatible provider." };
  return {
    available: true,
    id: "openai-compatible",
    model,
    async explain(system, user) {
      let res: Response;
      try {
        res = await fetch(`${base}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(env.COACH_API_KEY ? { authorization: `Bearer ${env.COACH_API_KEY}` } : {}) },
          body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
          signal: AbortSignal.timeout(120_000),
        });
      } catch {
        throw new CoachError(502, "The server could not reach the coaching model.");
      }
      if (res.status === 401 || res.status === 403) throw new CoachError(502, "The server's coaching credentials were rejected.");
      if (res.status === 429) throw new CoachError(429, "The coaching model is rate-limited right now; try again shortly.");
      if (!res.ok) throw new CoachError(502, `The coaching model returned an error (${res.status}).`);
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) throw new CoachError(502, "The coaching model returned an empty answer.");
      return text;
    },
  };
}
