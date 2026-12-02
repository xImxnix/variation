// Variation API server.
// - Keeps coaching credentials on the server; the browser never sees a key.
// - Serves the built client (dist/) when it exists, so `npm start` runs the whole product.
import "dotenv/config";
import express from "express";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoachError, resolveProvider } from "./providers.js";
import { buildUserMessage, COACH_SYSTEM_PROMPT, type CoachRequest } from "./prompt.js";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));

const provider = resolveProvider(process.env);

app.get("/api/coach/status", (_req, res) => {
  res.json(
    provider.available
      ? { available: true, provider: provider.id, model: provider.model }
      : { available: false, provider: provider.id, reason: provider.reason },
  );
});

// Small in-memory limiter so an exposed deployment cannot drain the key.
const hits = new Map<string, number[]>();
const LIMIT = Number(process.env.COACH_RATE_LIMIT ?? 30);
function limited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > LIMIT;
}

app.post("/api/coach", async (req, res) => {
  if (!provider.available) {
    res.status(503).json({ error: "coach-unavailable", message: provider.reason });
    return;
  }
  if (limited(req.ip ?? "local")) {
    res.status(429).json({ error: "rate-limited", message: "Too many coaching requests; wait a minute and try again." });
    return;
  }
  const body = req.body as Partial<CoachRequest>;
  if (!body || typeof body.question !== "string" || !body.facts || typeof body.facts !== "object") {
    res.status(400).json({ error: "bad-request", message: "Expected { question, facts }." });
    return;
  }
  try {
    const text = await provider.explain(COACH_SYSTEM_PROMPT, buildUserMessage(body as CoachRequest));
    res.json({ text, provider: provider.id, model: provider.model });
  } catch (e) {
    const err = e instanceof CoachError ? e : new CoachError(502, "The coaching model could not be reached.");
    console.error("[coach]", err.status, err.message, e instanceof CoachError ? "" : e);
    res.status(err.status).json({ error: "coach-failed", message: err.message });
  }
});

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
if (existsSync(join(dist, "index.html"))) {
  app.use(express.static(dist, { setHeaders: (res, path) => { if (path.endsWith(".wasm")) res.type("application/wasm"); } }));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(dist, "index.html")));
}

const port = Number(process.env.PORT ?? 8787);
app.listen(port, () => {
  console.log(`[variation] http://localhost:${port}`);
  console.log(
    provider.available
      ? `[variation] coach: ${provider.id} (${provider.model})`
      : `[variation] coach: unavailable — ${provider.reason} Engine analysis and built-in notes still work.`,
  );
});
