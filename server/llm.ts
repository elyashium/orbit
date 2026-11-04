import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config, PRICES, type ModelRole } from "./config.js";
import { newId, store } from "./store.js";
import type { Trace } from "../shared/types.js";

/**
 * Model gateway. Every call goes through here so that we can:
 *  - talk to any OpenAI-compatible endpoint (OpenAI, Groq, local) via plain fetch,
 *  - respect per-model tokens-per-minute budgets and spread work across models,
 *  - store the exact request body, response, usage and cost of every attempt.
 */

export const estimateTokens = (s: string) => Math.ceil(s.length / 3.8);

/** Trim text to roughly `tokens` tokens, keeping the start. */
export function clip(s: string, tokens: number) {
  const max = Math.max(0, tokens) * 3.8;
  return s.length <= max ? s : s.slice(0, max) + "\n…[trimmed]";
}

/** Shorten text a person will read (chat, step labels, memory panel): cut at a word, add "…". */
export function short(s: string, chars: number) {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= chars) return t;
  const cut = t.slice(0, chars);
  return `${cut.slice(0, cut.lastIndexOf(" ") > chars * 0.6 ? cut.lastIndexOf(" ") : chars).replace(/[\s,;:.]+$/, "")}…`;
}

// ---- per-model token budget (sliding 60s window) ----
const windows = new Map<string, { t: number; n: number }[]>();
const used = (model: string) => {
  const now = Date.now();
  const w = (windows.get(model) ?? []).filter((e) => now - e.t < 60_000);
  windows.set(model, w);
  return w.reduce((a, e) => a + e.n, 0);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reserve an upper bound before calling; `settle` replaces it with real usage afterwards. */
async function acquire(model: string, tokens: number) {
  const entry = { t: Date.now(), n: Math.min(tokens, config.llm.tpm || tokens) };
  if (!config.llm.tpm) return { settle: (_n: number) => {} };
  while (used(model) + entry.n > config.llm.tpm) await sleep(400);
  entry.t = Date.now();
  windows.get(model)!.push(entry);
  return { settle: (actual: number) => (entry.n = actual) };
}

/**
 * "bulk" work (one-off compile passes) is mechanical: it runs on the fast models. Only under a
 * tokens-per-minute limit (LLM_TPM, e.g. a free tier) does it spread across every configured model
 * to get more throughput, since then each model has its own budget.
 */
const poolFor = (role: ModelRole | "bulk") =>
  role === "bulk" ? (config.llm.tpm ? [...new Set(Object.values(config.llm.models).flat())] : config.llm.models.fast) : config.llm.models[role];

/** Models that reported a long wait (e.g. a daily quota) are skipped until then. */
const exhaustedUntil = new Map<string, number>();
const available = (m: string) => (exhaustedUntil.get(m) ?? 0) < Date.now();

/**
 * Pick the model in the role's pool with the most free budget right now. If the whole pool is
 * exhausted, fall back to any other configured model rather than failing the user's request.
 */
function pickModel(role: ModelRole | "bulk"): string {
  let pool = poolFor(role).filter(available);
  if (!pool.length) pool = poolFor("bulk").filter(available);
  if (!pool.length) {
    // Every model is out of quota: fail now with a clear message instead of burning retries.
    const until = Math.min(...exhaustedUntil.values());
    throw Object.assign(new Error(`All configured models are out of quota until about ${new Date(until).toLocaleTimeString()}. Add another key or model in .env.local, or retry then.`), { fatal: true });
  }
  if (!config.llm.tpm || pool.length === 1) return pool[Math.floor(Math.random() * pool.length)];
  return [...pool].sort((a, b) => used(a) - used(b))[0];
}

export interface CallContext {
  campaignId?: string;
  brandId?: string;
  assetId?: string;
}

export interface JsonCall {
  task: string;
  role: ModelRole | "bulk";
  /**
   * Stable context sent first, most stable first (brand kernel, then campaign). Providers cache
   * identical prefixes, so nothing call-specific belongs here.
   */
  prefix?: string[];
  system: string;
  user: string;
  maxTokens: number;
  ctx?: CallContext;
  model?: string;
  /**
   * Sampling temperature. Defaults by role: extraction, routing and checks use 0 (same input, same
   * answer), planning 0.3, writing whatever the campaign's creativity setting says.
   */
  temperature?: number;
  /**
   * Stream tokens as they arrive: called with the text so far (raw JSON in progress). Used to show
   * replies and assets being written live. Usage and cost are still recorded from the final chunk.
   */
  onDelta?: (soFar: string) => void;
}

/** Providers that rejected stream_options (they still stream; usage may arrive another way). */
const noStreamOptions = new Set<string>();

/**
 * Why a model call finally failed, in a form the chat can explain: the provider is down or timing
 * out, the key is wrong, a configured model isn't available on it, or the rate limit won't clear.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: "unavailable" | "auth" | "model" | "limit",
    readonly model?: string,
    readonly role?: string,
  ) {
    super(message);
  }
}

const ROLE_SETTING: Record<string, string> = { fast: "MODEL_FAST", smart: "MODEL_SMART", writer: "MODEL_WRITER", bulk: "MODEL_FAST" };

/**
 * A failure the marketer can understand and act on, instead of a raw provider error.
 * "chat" is a reply to a message (send it again); "asset" is shown on one asset (use Retry).
 */
export function explainFailure(e: unknown, where: "chat" | "asset" = "chat"): string {
  const next = where === "chat" ? "Nothing was changed; send your message again in a minute." : "Use Retry when it's back.";
  if (e instanceof ProviderError) {
    if (e.kind === "model")
      return `The model "${e.model}" isn't available on this API key. Set ${ROLE_SETTING[e.role ?? ""] ?? "the model settings"} in .env.local to a model your key can use, then restart Orbit.${where === "chat" ? " Nothing was changed." : ""}`;
    if (e.kind === "auth") return `The API key was rejected. Check OPENAI_API_KEY in .env.local, then restart Orbit.${where === "chat" ? " Nothing was changed." : ""}`;
    if (e.kind === "limit") return `The AI provider's rate limit didn't clear after several tries. ${next}`;
    return `The AI provider isn't responding right now (I tried a few times). ${next}`;
  }
  return `Something went wrong: ${(e as Error).message}`;
}

/** Cuts a request off when the provider sends nothing for `ms`; each received chunk resets the clock. */
function idleTimeout(ms: number) {
  const ac = new AbortController();
  let timer = setTimeout(() => ac.abort(new Error(`timed out: no response for ${Math.round(ms / 1000)}s`)), ms);
  return {
    signal: ac.signal,
    touch: () => (clearTimeout(timer), (timer = setTimeout(() => ac.abort(new Error(`timed out: no data for ${Math.round(ms / 1000)}s`)), ms))),
    done: () => clearTimeout(timer),
  };
}

/** Wait before retrying after a server error or dropped connection: 1s, 2s, 4s… (max 8s). */
const backoff = (attempt: number) => sleep(Math.min(8000, 1000 * 2 ** (attempt - 1)));

/** Read an OpenAI-style SSE stream into the same shape as a normal response. */
async function readStream(res: Response, onDelta: (soFar: string) => void, touch: () => void = () => {}) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "", content = "", finish: string | null = null, usage: any = null, id = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    touch();
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const chunk = JSON.parse(data);
        id ||= chunk.id ?? "";
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) {
          content += delta;
          onDelta(content);
        }
        finish = chunk.choices?.[0]?.finish_reason ?? finish;
        usage = chunk.usage ?? chunk.x_groq?.usage ?? usage;
      } catch {
        /* partial line; ignore */
      }
    }
  }
  return { id, streamed: true, choices: [{ message: { content }, finish_reason: finish }], usage: usage ?? {} };
}

/**
 * What each model turned out not to accept (a temperature, a reasoning level), learned from the
 * provider's 400 errors and saved, so a restart doesn't pay for the same failed call again.
 */
const CAPS_FILE = path.join(config.dataDir, "model-caps.json");
const caps: { noTemperature: string[]; noEffort: Record<string, string[]> } = existsSync(CAPS_FILE)
  ? JSON.parse(readFileSync(CAPS_FILE, "utf8"))
  : { noTemperature: [], noEffort: {} };
const saveCaps = () => {
  mkdirSync(config.dataDir, { recursive: true });
  writeFileSync(CAPS_FILE, JSON.stringify(caps, null, 2));
};
const noTemperature = { has: (m: string) => caps.noTemperature.includes(m), add: (m: string) => (caps.noTemperature.includes(m) || caps.noTemperature.push(m), saveCaps()) };
export const temperatureIgnoredBy = () => [...caps.noTemperature];

/**
 * Hidden reasoning per role. Mechanical work (extraction, condensing, checks) needs none, and on
 * GPT-6 even "low" reasoning sometimes spent the whole output budget before writing any JSON.
 * Planning and writing keep a little. A level the model refuses falls back to the next one.
 */
const EFFORT: Record<string, string[]> = { fast: ["none", "low"], bulk: ["none", "low"], smart: ["low"], writer: ["low", "none"] };
function effortFor(model: string, role: string): string | undefined {
  if (!supportsReasoningEffort(model)) return undefined;
  return (EFFORT[role] ?? ["low"]).find((e) => !(caps.noEffort[model] ?? []).includes(e));
}
const defaultTemperature = (role: JsonCall["role"]) => (role === "writer" ? undefined : role === "smart" ? 0.3 : 0);

function costOf(model: string, input: number, cached: number, written: number, output: number): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return ((input - cached - written) * p[0] + cached * p[1] + written * (p[3] ?? p[0]) + output * p[2]) / 1e6;
}

const useCacheKey = () => config.llm.cacheKey === "on" || (config.llm.cacheKey === "auto" && /api\.openai\.com/.test(config.llm.baseUrl));

function parseJson(text: string): unknown {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error("Model did not return JSON");
  }
}

const supportsReasoningEffort = (model: string) => /gpt-oss|gpt-5|gpt-6|^o\d/.test(model);

/** Calls a chat model and returns parsed JSON. Retries on rate limits, server errors and bad JSON. */
export async function callJson<T>(call: JsonCall): Promise<T> {
  if (!config.llm.apiKey) throw new Error("No LLM API key configured (set LLM_API_KEY in .env.local)");
  // Keep prompt + output within the provider's per-request budget by trimming the end of the user message
  // (callers put the least important material — retrieved evidence — last).
  const prefix = (call.prefix ?? []).filter(Boolean);
  const fixed = estimateTokens(prefix.join("") + call.system);
  let maxTokens = call.maxTokens;
  const fit = () => {
    const budget = config.llm.maxRequestTokens - maxTokens;
    return fixed + estimateTokens(call.user) > budget ? clip(call.user, budget - fixed) : call.user;
  };
  let user = fit();

  let lastError = "";
  for (let attempt = 1; attempt <= 5; attempt++) {
    const model = call.model ?? pickModel(call.role);
    const body: Record<string, unknown> = {
      model,
      messages: [
        ...prefix.map((content) => ({ role: "system", content })),
        { role: "system", content: call.system },
        { role: "user", content: attempt > 1 && lastError.includes("JSON") ? user + "\n\nReturn ONLY valid JSON." : user },
      ],
      response_format: { type: "json_object" },
      max_completion_tokens: maxTokens,
    };
    const effort = effortFor(model, call.role);
    if (effort) body.reasoning_effort = effort;
    const temperature = call.temperature ?? defaultTemperature(call.role);
    if (temperature !== undefined && !noTemperature.has(model)) body.temperature = temperature;
    if (useCacheKey() && call.ctx?.brandId) body.prompt_cache_key = `brand:${call.ctx.brandId}`;
    if (call.onDelta) {
      // Some providers buffer JSON-mode output until the end, which defeats streaming. When streaming,
      // ask for JSON in the prompt instead; parseJson already tolerates fences and stray text.
      delete body.response_format;
      body.stream = true;
      if (!noStreamOptions.has(config.llm.baseUrl)) body.stream_options = { include_usage: true };
    }

    const slot = await acquire(model, fixed + estimateTokens(user) + maxTokens);
    const started = Date.now();
    const trace: Trace = {
      id: newId("tr"),
      at: new Date().toISOString(),
      task: call.task,
      model,
      ...call.ctx,
      request: body,
      response: null,
      ok: false,
      ms: 0,
      usage: { input: 0, cached: 0, written: 0, output: 0, reasoning: 0 },
      costUsd: null,
      attempt,
    };

    const clock = idleTimeout(config.llm.timeoutMs);
    try {
      const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.llm.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: clock.signal,
      });
      const json = (res.ok && call.onDelta ? await readStream(res, call.onDelta, clock.touch) : await res.json().catch(() => ({}))) as any;
      clock.done();
      trace.ms = Date.now() - started;
      trace.response = json;
      if (!res.ok) {
        lastError = `${res.status} ${json?.error?.message ?? ""}`.slice(0, 300);
        trace.error = lastError;
        store.appendTrace(trace);
        if (res.status === 429) {
          const wait = Number(res.headers.get("retry-after") ?? 5);
          if (wait > 30 && !call.model) {
            exhaustedUntil.set(model, Date.now() + wait * 1000); // e.g. daily quota: switch models now
            continue;
          }
          await sleep(Math.min(wait, 60) * 1000 + 250);
          continue;
        }
        if (res.status === 400 && body.stream_options && /stream_options/i.test(lastError)) {
          noStreamOptions.add(config.llm.baseUrl);
          continue;
        }
        if (res.status === 400 && body.reasoning_effort && /reasoning_effort/i.test(lastError)) {
          (caps.noEffort[model] ??= []).push(String(body.reasoning_effort)); // remember, retry with the next level
          saveCaps();
          continue;
        }
        if (res.status === 400 && body.temperature !== undefined && /temperature/i.test(lastError)) {
          noTemperature.add(model); // remember, and retry right away without it
          continue;
        }
        if (res.status >= 500 || /json_validate_failed|failed_generation/.test(lastError)) {
          await backoff(attempt);
          continue;
        }
        // Not worth retrying: say what's wrong in terms the marketer can act on.
        if (res.status === 401 || res.status === 403) throw Object.assign(new ProviderError(lastError, "auth", model, call.role), { fatal: true });
        if (/model_not_found|does not exist|not have access to (the )?model|unknown model|invalid model/i.test(`${json?.error?.code ?? ""} ${lastError}`))
          throw Object.assign(new ProviderError(lastError, "model", model, call.role), { fatal: true });
        throw Object.assign(new Error(lastError), { fatal: true });
      }
      const u = json.usage ?? {};
      trace.usage = {
        input: u.prompt_tokens ?? 0,
        cached: u.prompt_tokens_details?.cached_tokens ?? 0,
        written: u.prompt_tokens_details?.cache_write_tokens ?? 0,
        output: u.completion_tokens ?? 0,
        reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
      };
      slot.settle(trace.usage.input + trace.usage.output);
      trace.costUsd = costOf(model, trace.usage.input, trace.usage.cached, trace.usage.written ?? 0, trace.usage.output);
      const content: string = json.choices?.[0]?.message?.content ?? "";
      if (json.choices?.[0]?.finish_reason === "length") {
        // Output (often hidden reasoning) ran out of room: retry with a bigger cap, not the same one.
        maxTokens = Math.min(Math.round(maxTokens * 1.6), Math.max(call.maxTokens, config.llm.maxRequestTokens - fixed - 500));
        user = fit();
      }
      try {
        const parsed = parseJson(content) as T;
        trace.ok = true;
        store.appendTrace(trace);
        return parsed;
      } catch (e) {
        lastError = "Invalid JSON";
        trace.error = lastError;
        store.appendTrace(trace);
      }
    } catch (e) {
      clock.done();
      // An abort carries the timeout reason; a dropped connection is "fetch failed".
      const message = clock.signal.aborted ? String((clock.signal.reason as Error)?.message ?? "timed out") : (e as Error).message;
      if (!trace.error) {
        trace.error = message;
        trace.ms = Date.now() - started;
        store.appendTrace(trace);
      }
      lastError = message;
      if ((e as { fatal?: boolean }).fatal) throw e;
      if (attempt >= 3) throw new ProviderError(`Model call failed after ${attempt} tries: ${lastError}`, "unavailable", model, call.role);
      await backoff(attempt);
    }
  }
  throw new ProviderError(`Model call failed after retries: ${lastError}`, /^429/.test(lastError) ? "limit" : "unavailable", undefined, call.role);
}

/** Run async work over items with bounded concurrency. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
