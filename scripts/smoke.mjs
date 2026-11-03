// End-to-end smoke test against the running API (npm run dev must be up).
// Usage: node scripts/smoke.mjs [briefFileName] [--plan-only] [--remember] [--edit "instruction"] [--extras]
//   --plan-only  stop after the plan (cheap: tests questions, overrides, personalisation)
//   --remember   tick "remember" on every answered question (saved as preferences)
//   --extras     after writing: alternative hooks, apply one, and "fix problems" on an asset that needs it
// Drives: brief → (answer questions with recommendations) → plan → approve → assets → one edit → isolation proof.

const API = "http://127.0.0.1:8787/api";
const args = process.argv.slice(2);
const briefName = args[0] && !args[0].startsWith("--") ? args[0] : "brief-3";
const flag = (f) => args.includes(f);
const editArg = args.indexOf("--edit");
const editInstruction = editArg >= 0 ? args[editArg + 1] : "Make the first sentence shorter and punchier. Change nothing else.";

const j = async (method, path, body) => {
  const res = await fetch(API + path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${data.error}`);
  return data;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitIdle(id, label) {
  const start = Date.now();
  for (;;) {
    const c = await j("GET", `/campaigns/${id}`);
    const working = c.busy || c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status));
    if (!working) return c;
    if (process.stdout.isTTY) process.stdout.write(`\r${label}… ${Math.round((Date.now() - start) / 1000)}s ${c.busy ?? ""} ${c.assets.map((a) => a.status[0]).join("")}    `);
    await sleep(2000);
  }
}
const last = (c) => c.messages[c.messages.length - 1];
const failed = (c) => last(c).text.startsWith("Something went wrong");

const [brand] = await j("GET", "/brands");
if (brand?.status !== "ready") throw new Error("Brand not compiled yet");
const briefs = await j("GET", `/brands/${brand.id}/briefs`);
const brief = briefs.find((b) => b.path.includes(briefName));
if (!brief) throw new Error(`No brief matching ${briefName}`);

let c = await j("POST", "/campaigns", { brandId: brand.id, brief: brief.text });
c = await waitIdle(c.id, "planning");
console.log(`\nAGENT: ${last(c).text}`);
if (failed(c)) process.exit(1);
if (c.state === "clarifying") {
  const qs = last(c).card?.questions ?? [];
  for (const q of qs) {
    console.log(`  Q: ${q.question}\n     why: ${q.why}`);
    q.options.forEach((o, i) => console.log(`     - ${o}${o === q.recommended ? " (recommended)" : ""}${q.effects?.[i] ? ` → ${q.effects[i]}` : ""}`));
  }
  const remember = flag("--remember") ? qs.map((q) => `${q.question.replace(/\?$/, "")}: ${q.recommended}`) : [];
  await j("POST", `/campaigns/${c.id}/messages`, { text: qs.map((q) => `${q.question} → ${q.recommended}`).join("\n"), remember });
  c = await waitIdle(c.id, "planning after answers");
  console.log(`\nAGENT: ${last(c).text}`);
  if (failed(c)) process.exit(1);
}
const plan = c.plans.at(-1);
if (!plan) throw new Error("No plan produced");
console.log(`\nPLAN rev ${plan.revision}: ${plan.assets.length} assets · style ${JSON.stringify(plan.style)}`);
for (const o of plan.overrides ?? []) console.log(`  OVERRIDE: ${o.rule} → ${o.override} (${o.because})`);
for (const k of plan.corrections) console.log(`  CORRECTION: ${k.request} → ${k.instead}`);
for (const a of plan.assumptions) console.log(`  ASSUMES: ${a}`);
if (plan.researchQueries.length) console.log(`  RESEARCH: ${plan.researchQueries.join(" | ")}`);
for (const a of plan.assets) console.log(`  - ${a.label} | ${a.audience} | ${a.publishDate} | ${a.purpose}`);
const est = await j("GET", `/campaigns/${c.id}/estimate`);
console.log(`  ESTIMATE: ${est.usd === null ? "unknown" : `$${est.usd.toFixed(4)}`} · ~${est.minutes} min (${est.basis})`);
if (flag("--plan-only")) {
  const costs = await j("GET", `/costs?campaignId=${c.id}`);
  console.log(`\nCOST: $${costs.total.usd.toFixed(4)} over ${costs.total.calls} calls · campaign ${c.id}`);
  process.exit(0);
}

await j("POST", `/campaigns/${c.id}/approve`, { revision: plan.revision });
c = await waitIdle(c.id, "writing");
if (c.research?.length) for (const r of c.research) console.log(`\nRESEARCH: ${r.verified ? "verified" : "UNVERIFIED"} · ${r.fact} [${r.title}, ${r.url}]`);
console.log("\nASSETS:");
for (const a of c.assets) {
  const r = a.revisions.at(-1);
  console.log(`  ${a.planned.label}: ${a.status}${a.error ? ` (${a.error})` : ""}`);
  for (const i of r?.issues ?? []) console.log(`     ${i.severity === "error" ? "✗" : "·"} ${i.message}`);
}

if (flag("--extras")) {
  const social = c.assets.find((a) => a.planned.kind === "social" && a.revisions.length);
  if (social) {
    const alts = await j("POST", `/campaigns/${c.id}/assets/${social.id}/alternatives`);
    console.log(`\nALTERNATIVE ${alts.field}s for ${social.planned.label} (current: "${alts.current}")`);
    for (const o of alts.options) console.log(`  [${o.angle}] ${o.text}`);
    if (alts.options[0]) {
      await j("POST", `/campaigns/${c.id}/assets/${social.id}/apply`, { text: alts.options[0].text });
      c = await waitIdle(c.id, "applying");
      console.log(`  → ${last(c).text}`);
    }
  }
  const broken = c.assets.find((a) => a.status === "needs_attention");
  if (broken) {
    await j("POST", `/campaigns/${c.id}/assets/${broken.id}/fix`, { includeNotes: false });
    c = await waitIdle(c.id, "fixing");
    console.log(`\nFIX ${broken.planned.label}: ${last(c).text}`);
  }
}

const target = c.assets.find((a) => a.revisions.length);
if (target) {
  await j("POST", `/campaigns/${c.id}/messages`, { text: editInstruction, selectedAssetId: target.id });
  c = await waitIdle(c.id, "editing");
  const card = c.messages.findLast((m) => m.card?.type === "edit")?.card;
  console.log(`\nEDIT ${target.planned.label}: ${last(c).text}\n  proof: ${card?.proof}`);
}
const costs = await j("GET", `/costs?campaignId=${c.id}`);
console.log(`\nCOST: $${costs.total.usd.toFixed(4)} over ${costs.total.calls} calls, ${costs.total.input} in / ${costs.total.output} out tokens`);
console.log(`Campaign id: ${c.id}`);
