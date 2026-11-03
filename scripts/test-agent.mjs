// Live test of the agent: a vague brief (do the questions come from the brief?), then natural-language
// requests that should become tool calls, while counting streamed events.
// Usage: node scripts/test-agent.mjs
const API = "http://127.0.0.1:8787/api";
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (m, u, b) => {
  const r = await fetch(API + u, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error(`${m} ${u}: ${d.error}`);
  return d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(id) {
  for (;;) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return c;
    await sleep(1500);
  }
}
/** Count live events while a step runs. */
function listen(id) {
  const counts = { delta: 0, step: 0, changed: 0 };
  const ctrl = new AbortController();
  fetch(`${API}/campaigns/${id}/events`, { headers: H, signal: ctrl.signal }).then(async (r) => {
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) break;
      for (const line of dec.decode(value).split("\n")) if (line.startsWith("data:")) counts[JSON.parse(line.slice(5)).type]++;
    }
  }).catch(() => {});
  return { counts, stop: () => ctrl.abort() };
}

const [brand] = await j("GET", "/brands");
let c = await j("POST", "/campaigns", { brandId: brand.id, brief: "something for the new year, maybe social", settings: { goal: "awareness" } });
let l = listen(c.id);
c = await idle(c.id);
l.stop();
const q = c.messages.at(-1);
console.log(`\n1) VAGUE BRIEF → state ${c.state}; live events ${JSON.stringify(l.counts)}\n   AGENT: ${q.text}`);
for (const x of q.card?.questions ?? []) console.log(`   Q: ${x.question}\n      why: ${x.why}\n      options: ${x.options.join(" | ")}`);

const say = async (text) => {
  l = listen(c.id);
  await j("POST", `/campaigns/${c.id}/messages`, { text });
  c = await idle(c.id);
  l.stop();
  const reply = c.messages.filter((m) => m.role === "assistant").slice(-2);
  console.log(`\n» ${text}\n  live events ${JSON.stringify(l.counts)}`);
  for (const m of reply) {
    console.log(`  AGENT: ${m.text}`);
    if (m.card?.type === "steps") for (const s of m.card.steps) console.log(`    ${s.status === "done" ? "✓" : s.status === "failed" ? "✗" : "…"} ${s.label}${s.detail ? ` — ${s.detail}` : ""}`);
  }
};
await say("Awareness push for Wickhold Quenchline among platform teams, LinkedIn and email only, starting Jan 12 2027.");
await say("Rename this campaign to Quenchline January push and make the voice bold and plain-spoken.");
const cost = await j("GET", `/costs?campaignId=${c.id}`);
console.log(`\nTITLE: ${c.title} · STATE: ${c.state} · PLAN: ${c.plans.at(-1)?.assets.map((a) => a.label).join(", ")} · STYLE: ${JSON.stringify(c.plans.at(-1)?.style)}`);
console.log(`COST: $${cost.total.usd.toFixed(4)} over ${cost.total.calls} calls · campaign ${c.id}`);
