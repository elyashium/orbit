import { existsSync, readFileSync } from "node:fs";

/** Loads .env.local then .env into process.env (existing env vars win). */
function loadEnvFiles() {
  for (const file of [".env.local", ".env"]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  }
}
loadEnvFiles();

const list = (v: string | undefined, fallback: string) =>
  (v || fallback).split(",").map((s) => s.trim()).filter(Boolean);

export type ModelRole = "fast" | "smart" | "writer";

export const config = {
  port: Number(process.env.PORT || 8787),
  dataDir: process.env.DATA_DIR || ".data",
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    apiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "",
    tpm: Number(process.env.LLM_TPM || 0),
    maxRequestTokens: Number(process.env.LLM_MAX_REQUEST_TOKENS || 60000),
    /** Size of the brand prefix every prompt starts with (identical across calls, so it caches). */
    kernelTokens: Number(process.env.LLM_KERNEL_TOKENS || 3500),
    /** Send prompt_cache_key (OpenAI routes same-key requests to the same cache). auto = only for api.openai.com. */
    cacheKey: (process.env.LLM_CACHE_KEY || "auto") as "auto" | "on" | "off",
    models: {
      fast: list(process.env.MODEL_FAST, "gpt-6-luna"),
      smart: list(process.env.MODEL_SMART, "gpt-6.1-sol"),
      writer: list(process.env.MODEL_WRITER, "gpt-6.1-terra"),
    } as Record<ModelRole, string[]>,
  },
  /**
   * Meaning search (embeddings) for brand questions and planning from a brief. OpenAI-compatible
   * /embeddings. The key defaults to OPENAI_API_KEY, or LLM_API_KEY when the LLM is OpenAI itself.
   */
  embed: {
    enabled: process.env.EMBED !== "off",
    baseUrl: (process.env.EMBED_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    apiKey:
      process.env.EMBED_API_KEY ||
      process.env.OPENAI_API_KEY ||
      (/api\.openai\.com/.test(process.env.LLM_BASE_URL || "https://api.openai.com/v1") ? process.env.LLM_API_KEY || "" : ""),
    model: process.env.EMBED_MODEL || "text-embedding-3-small",
    /** Shorter vectors (text-embedding-3 supports this): 512 keeps nearly all the quality at a third of the size. 0 = model default. */
    dims: Number(process.env.EMBED_DIMS ?? 512),
    pricePerM: Number(process.env.EMBED_PRICE_PER_M ?? 0.02),
  },
  firecrawlKey: process.env.FIRECRAWL_API_KEY || "",
  /** Speech to text for the mic button (Sarvam). */
  sarvamKey: process.env.SARVAM_API_KEY || "",
  /** Accounts + database. Leave empty to run single-user on this machine. */
  supabase: {
    url: (process.env.SUPABASE_URL || "").replace(/\/$/, ""),
    anonKey: process.env.SUPABASE_ANON_KEY || "", // public: sent to the browser for sign-in
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "", // secret: server only
  },
  /** Interface to listen on: 127.0.0.1 locally, 0.0.0.0 in a container. */
  host: process.env.HOST || "127.0.0.1",
  /** Extra origins allowed to call the API (comma-separated), e.g. https://orbit.example.com */
  appOrigins: list(process.env.APP_ORIGINS, ""),
  /** Optional brand every signed-in user can use (read-only), e.g. a sample brand for demos. */
  demoBrandId: process.env.DEMO_BRAND_ID || "",
};

/** USD per 1M tokens: [input, cachedRead, output, cacheWrite?]. Unknown models report cost as unknown. */
export const PRICES: Record<string, [number, number, number, number?]> = {
  "gpt-6-luna": [0.1, 0.01, 0.5, 0.125],
  "gpt-6.1-terra": [1, 0.05, 5, 1.25],
  "gpt-6.1-sol": [2, 0.1, 10, 2.5],
  "gpt-5.4-mini": [0.75, 0.075, 4.5],
  "openai/gpt-oss-120b": [0.15, 0.075, 0.6],
  "openai/gpt-oss-20b": [0.075, 0.0375, 0.3],
  "qwen/qwen3.8-27b": [0.29, 0.29, 0.59],
};
