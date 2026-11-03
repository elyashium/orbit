import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { newId, store } from "./store.js";
import type { Brand, Chunk, Trace } from "../shared/types.js";

/**
 * Meaning search (embeddings), for the two lookups where the marketer's words and the brand's
 * words differ: questions about the brand ("what can we say about speed?" vs "median containment
 * in 38 seconds") and planning from a brief ("slow-burn anomaly detection" vs "posture management").
 * Everything that has to be exact (claims, banned wording, figures, links, limits) never goes
 * through here.
 *
 * Deterministic: the model and dimensions are pinned, each passage's vector is cached by a hash of
 * its text (so a brand edit only re-embeds the passages that changed), and ties break by passage id.
 */

export const meaningSearchOn = () => !!config.embed.apiKey && config.embed.enabled;

const fingerprint = () => `${config.embed.model}:${config.embed.dims}`;
const hashOf = (c: Chunk) => createHash("sha1").update(`${fingerprint()}\n${c.heading}\n${c.text}`).digest("hex").slice(0, 20);

interface VectorFile { fingerprint: string; items: Record<string, string> } // hash → base64 Float32
const file = (brandId: string) => path.join(config.dataDir, `vectors-${brandId}.json`);
const encode = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
const decode = (s: string) => {
  const b = Buffer.from(s, "base64");
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
function normalise(v: number[]): Float32Array {
  const out = Float32Array.from(v);
  const n = Math.hypot(...out) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

/** One embeddings request, logged like every model call so the Inspector shows its tokens and cost. */
async function embed(inputs: string[], task: string, brandId?: string, campaignId?: string): Promise<Float32Array[]> {
  const body: Record<string, unknown> = { model: config.embed.model, input: inputs };
  if (config.embed.dims) body.dimensions = config.embed.dims;
  const started = Date.now();
  const trace: Trace = {
    id: newId("tr"), at: new Date().toISOString(), task, model: config.embed.model, brandId, campaignId,
    request: { model: config.embed.model, inputs: inputs.length, dimensions: config.embed.dims, sample: inputs[0]?.slice(0, 200) },
    response: null, ok: false, ms: 0, usage: { input: 0, cached: 0, output: 0, reasoning: 0 }, costUsd: null, attempt: 1,
  };
  try {
    const res = await fetch(`${config.embed.baseUrl}/embeddings`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.embed.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: { index: number; embedding: number[] }[]; usage?: { prompt_tokens?: number }; error?: { message?: string } };
    trace.ms = Date.now() - started;
    if (!res.ok || !json.data) throw new Error(`Embeddings ${res.status}: ${json.error?.message ?? "no data"}`.slice(0, 300));
    trace.ok = true;
    trace.usage.input = json.usage?.prompt_tokens ?? 0;
    trace.costUsd = (trace.usage.input / 1e6) * config.embed.pricePerM;
    trace.response = { vectors: json.data.length, dims: json.data[0]?.embedding.length };
    return [...json.data].sort((a, b) => a.index - b.index).map((d) => normalise(d.embedding));
  } catch (e) {
    trace.error = (e as Error).message;
    throw e;
  } finally {
    store.appendTrace(trace);
  }
}

const loaded = new Map<string, VectorFile>();
const inFlight = new Map<string, Promise<Map<string, Float32Array>>>();

/**
 * Vectors for every passage of a brand, embedding only passages whose text is new (content hash).
 * Run once when the brand is compiled; later calls are a cache read.
 */
export function passageVectors(brand: Brand): Promise<Map<string, Float32Array>> {
  const running = inFlight.get(brand.id);
  if (running) return running;
  const job = (async () => {
    const chunks = store.chunks(brand.id);
    let vf = loaded.get(brand.id);
    if (!vf) {
      vf = existsSync(file(brand.id)) ? (JSON.parse(readFileSync(file(brand.id), "utf8")) as VectorFile) : { fingerprint: fingerprint(), items: {} };
      if (vf.fingerprint !== fingerprint()) vf = { fingerprint: fingerprint(), items: {} }; // model changed: start over
      loaded.set(brand.id, vf);
    }
    const missing = chunks.filter((c) => !vf!.items[hashOf(c)]);
    for (let i = 0; i < missing.length; i += 96) {
      const batch = missing.slice(i, i + 96);
      const vecs = await embed(batch.map((c) => `${c.heading}\n${c.text}`.slice(0, 6000)), "embed.passages", brand.id);
      batch.forEach((c, j) => (vf!.items[hashOf(c)] = encode(vecs[j])));
    }
    if (missing.length) {
      // Keep only vectors for passages that still exist.
      const live = new Set(chunks.map(hashOf));
      for (const h of Object.keys(vf.items)) if (!live.has(h)) delete vf.items[h];
      mkdirSync(config.dataDir, { recursive: true });
      writeFileSync(file(brand.id), JSON.stringify(vf));
    }
    return new Map(chunks.map((c) => [c.id, decode(vf!.items[hashOf(c)])] as const));
  })().finally(() => inFlight.delete(brand.id));
  inFlight.set(brand.id, job);
  return job;
}

const queries = new Map<string, Float32Array>();
/** A question or brief as a vector (cached: the same brief is looked up more than once). */
async function queryVector(text: string, brandId: string, campaignId?: string): Promise<Float32Array> {
  const key = text.trim().slice(0, 8000);
  const hit = queries.get(key);
  if (hit) return hit;
  const [v] = await embed([key], "embed.query", brandId, campaignId);
  queries.set(key, v);
  if (queries.size > 300) queries.delete(queries.keys().next().value!);
  return v;
}

/** Passages closest in meaning to the query, best first (cosine; ties by id so order is stable). */
export async function nearest(brand: Brand, query: string, k: number, filter: (c: Chunk) => boolean, campaignId?: string): Promise<{ c: Chunk; s: number }[]> {
  const [vectors, q] = await Promise.all([passageVectors(brand), queryVector(query, brand.id, campaignId)]);
  return store
    .chunks(brand.id)
    .filter(filter)
    .map((c) => {
      const v = vectors.get(c.id)!;
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * v[i];
      return { c, s };
    })
    .sort((a, b) => b.s - a.s || a.c.id.localeCompare(b.c.id))
    .slice(0, k);
}
