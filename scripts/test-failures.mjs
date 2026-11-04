// Live: how Orbit behaves when the model provider misbehaves. Needs an Orbit instance whose
// LLM_BASE_URL (and EMBED_BASE_URL) point at scripts/fault-proxy.mjs. For each fault, a fresh
// campaign asks a brand question; the agent must answer after transient faults, and after a lasting
// outage it must stop with a clear message instead of staying busy.
// Setup (three terminals, with the sample brand already compiled in a copy of .data):
//   node scripts/fault-proxy.mjs 8797
//   PORT=8790 DATA_DIR=<copy of .data> LLM_TIMEOUT_MS=15000 LLM_BASE_URL=http://127.0.0.1:8797/v1 \
//     EMBED_BASE_URL=http://127.0.0.1:8797/v1 npx tsx server/index.ts
// Usage: node scripts/test-failures.mjs [orbitPort=8790] [proxyPort=8797]
import assert from "node:assert/strict";

const API = `http://127.0.0.1:${process.argv[2] ?? 8790}/api`;
const PROXY = `http://127.0.0.1:${process.argv[3] ?? 8797}`;
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (method, url, body) => {
  const r = await fetch(API + url, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${r.status}: ${data.error}`);
  return data;
};
const fault = (f) => fetch(`${PROXY}/__fault`, { method: "POST", body: JSON.stringify(f) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(id, limitMs = 180_000) {
  const start = Date.now();
  for (;;) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return { c, ms: Date.now() - start };
    if (Date.now() - start > limitMs) return { c, ms: Date.now() - start, stuck: true };
    await sleep(1000);
  }
}

const brand = (await j("GET", "/brands")).find((b) => b.status === "ready");
const created = [];
let failures = 0;
const QUESTION = "What exact wording may we use about SOC 2?";

async function scenario(name, f, expect, limitMs) {
  await fault({ mode: "pass", times: 0 });
  // Open the campaign with a greeting (no faults), then fault the question.
  const c0 = await j("POST", "/campaigns", { brandId: brand.id, brief: "hi" });
  created.push(c0.id);
  await idle(c0.id);
  await fault(f);
  await j("POST", `/campaigns/${c0.id}/messages`, { text: QUESTION });
  const { c, ms, stuck } = await idle(c0.id, limitMs);
  await fault({ mode: "pass", times: 0 });
  const replies = c.messages.slice(-4).filter((m) => m.role === "assistant").map((m) => m.text).join(" ⏎ ");
  try {
    if (stuck) throw new Error(`still busy after ${Math.round(ms / 1000)}s ("${c.busy}")`);
    expect(replies, c);
    console.log(`PASS ${name} (${Math.round(ms / 1000)}s)\n     ${replies.slice(0, 220)}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name} (${Math.round(ms / 1000)}s)\n  ✗ ${e.message}\n     ${replies.slice(0, 300)}`);
  }
}

const answered = (r) => assert.match(r, /SOC 2/i, "the question wasn't answered");
const clearFailure = (r) => {
  assert.doesNotMatch(r, /SOC 2 Type II/i, "answered despite the outage?");
  assert.match(r, /(couldn't|could not|isn't responding|isn't available|went wrong|try again|again in a minute)/i, "no clear failure message");
  assert.match(r, /Nothing was changed/i, "should say nothing was changed");
  assert.doesNotMatch(r, /at \w+ \(|TypeError|undefined|\[object|\(injected\)|\b[45]\d\d\b/i, "a raw error leaked into the chat");
};

await scenario("rate limited twice (429), then fine", { mode: "429", times: 2 }, answered);
await scenario("server error twice (500), then fine", { mode: "500", times: 2 }, answered);
await scenario("connection dropped once, then fine", { mode: "drop", times: 1 }, answered);
await scenario("broken JSON twice, then fine", { mode: "badjson", times: 2 }, answered);
await scenario("embeddings down: meaning search fails, keyword search still answers", { mode: "500", times: 50, model: "text-embedding-3-small" }, answered);
await scenario("lasting outage (500 on every call): stops with a clear message", { mode: "500", times: 200 }, clearFailure, 240_000);
await scenario("the planning/chat model doesn't exist on this key: clear message", { mode: "nomodel", times: 200, model: "gpt-6.1-sol" }, (r) => {
  clearFailure(r);
  assert.match(r, /gpt-6\.1-sol/, "the message should name the model");
  assert.match(r, /MODEL_SMART/, "the message should name the setting to change");
}, 120_000);
await scenario("provider hangs once (no answer): times out and retries", { mode: "hang", times: 1 }, answered, 240_000);

for (const id of created) await j("DELETE", `/campaigns/${id}`).catch(() => {});
console.log(failures ? `${failures} failure(s)` : "All failure checks passed");
process.exit(failures ? 1 : 0);
