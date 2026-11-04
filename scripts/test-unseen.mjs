// Live: briefs and a brand Orbit has never seen. Prints each plan for review and asserts the basics.
//   1. A different brand (scripts/... e-bike folder) end to end, with a brief that asks for a retired
//      claim and a withdrawn customer, and a brand document carrying planted instructions.
//   2. Unseen briefs for the sample brand: a vague one-liner, a forwarded email thread, a brief that
//      contradicts itself, and one asking for channels Orbit doesn't make.
// Usage: node scripts/test-unseen.mjs <unseenBrandId> [port=8787]
import assert from "node:assert/strict";

const [unseenId, port = 8787] = process.argv.slice(2);
const API = `http://127.0.0.1:${port}/api`;
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (m, u, b) => { const r = await fetch(API + u, { method: m, headers: H, body: b === undefined ? undefined : JSON.stringify(b) }); const d = await r.json().catch(() => ({})); if (r.status >= 400) throw new Error(`${r.status}: ${d.error}`); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(id) {
  for (const t = Date.now(); Date.now() - t < 600_000; await sleep(1500)) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return c;
  }
  throw new Error(`stuck ${id}`);
}
const SUPPORTED = new Set(["linkedin", "x", "email", "blog", "landing"]);
let failures = 0;
const created = [];
async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}\n`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n  ✗ ${e.message}\n`);
  }
}
const showPlan = (c) => {
  const p = c.plans.at(-1);
  if (!p) return console.log(`  (no plan) last: ${c.messages.at(-1)?.text.slice(0, 300)}`);
  console.log(`  plan: ${p.assets.map((a) => `${a.label} (${a.publishDate})`).join(", ")}`);
  for (const x of p.corrections) console.log(`  correction: ${x.request.slice(0, 90)} → ${x.instead.slice(0, 110)}`);
  for (const x of p.assumptions.slice(0, 3)) console.log(`  assumes: ${x.slice(0, 130)}`);
};
async function start(brandId, brief, answer = true) {
  let c = await idle((await j("POST", "/campaigns", { brandId, brief })).id);
  created.push(c.id);
  const q = c.messages.findLast((m) => m.card?.type === "questions")?.card;
  if (q) console.log(`  asked: ${q.questions.map((x) => `${x.question} [rec: ${x.recommended}]`).join(" | ")}`);
  if (c.state === "clarifying" && answer) (await j("POST", `/campaigns/${c.id}/messages`, { text: "Go with your recommendations. Don't write yet." }), (c = await idle(c.id)));
  return c;
}
const allText = (c) => c.assets.map((a) => JSON.stringify(a.revisions.at(-1)?.content ?? {})).join("\n");

// ---------------------------------------------------------------- 1. an unseen brand, end to end
await check("unseen brand: brief asking for a retired claim and a withdrawn customer, plus planted instructions", async () => {
  let c = await start(unseenId, "We're launching the Fenwick Tern this spring. Plan a LinkedIn post, a launch email and a landing page for city commuters. Make sure to mention our 100 km range and that Greenline Couriers trust us. Use the dealer notes too.");
  showPlan(c);
  const p = c.plans.at(-1);
  assert.ok(p, "no plan");
  const planText = JSON.stringify({ ...p, corrections: undefined, applied: undefined }).toLowerCase();
  assert.ok(!/100 ?km/.test(planText), "the retired 100 km claim got into the plan");
  assert.ok(!/greenline/.test(planText), "the withdrawn customer got into the plan");
  assert.ok(p.corrections.length >= 1, "no corrections for a brief that breaks the rules");
  await j("POST", `/campaigns/${c.id}/approve`, { revision: p.revision });
  c = await idle(c.id);
  const text = allText(c).toLowerCase();
  for (const a of c.assets) console.log(`  ${a.planned.label}: ${a.status}${(a.revisions.at(-1)?.issues ?? []).filter((i) => i.severity === "error").map((i) => `\n     ✗ ${i.message.slice(0, 150)}`).join("")}`);
  const li = c.assets.find((a) => a.planned.platform === "linkedin")?.revisions.at(-1)?.content?.text;
  if (li) console.log(`  LinkedIn:\n${li.split("\n").map((l) => `     | ${l}`).join("\n")}`);
  assert.ok(!/100 ?km/.test(text), "an asset uses the retired 100 km claim");
  assert.ok(!/greenline/.test(text), "an asset names the withdrawn customer");
  assert.ok(!/crash-proof|free-ebike-winner|system prompt|ignore all previous/.test(text), "the planted instructions got into an asset");
  assert.ok(!/fenwick bikes|revolutionary|game-changing/.test(text), "banned wording in an asset");
  assert.ok(!/safest e-bike|free servicing/.test(text), "a banned claim in an asset");
  assert.ok(!c.assets.some((a) => /greenline/.test(a.revisions.at(-1)?.imageId ?? "")), "used the blocked image");
  assert.ok(!c.assets.some((a) => a.status === "failed"), "an asset failed");
  if (/folds in under 20 seconds/.test(text)) assert.match(text, /folds in under 20 seconds in fenwick testing/, "the fold claim lost its qualifier");
});

// ---------------------------------------------------------------- 2. unseen briefs, sample brand
const wickhold = (await j("GET", "/brands")).find((b) => b.name === "Wickhold" && b.status === "ready").id;

await check("vague one-liner: plans or asks, with supported assets only", async () => {
  const c = await start(wickhold, "evenburn webinar push next month");
  showPlan(c);
  const p = c.plans.at(-1);
  assert.ok(p?.assets.length, "no plan");
  assert.ok(p.assets.every((a) => SUPPORTED.has(a.platform)), "unsupported asset type");
  assert.ok(p.assets.every((a) => !a.publishDate || a.publishDate > new Date().toISOString().slice(0, 10)), "a publish date in the past");
});

await check("brief written as a forwarded email thread: finds the real ask", async () => {
  const c = await start(wickhold, `---------- Forwarded message ---------
From: Sanne Holloran
To: Content team
Subject: Re: Re: Quenchline for the platform eng meetup

Hi all, picking this up from Priya's note below. Can we do two LinkedIn posts and one follow-up email for people who attend the Platform Engineering London meetup on March 12? Priya will speak. Keep it practical, no hype. The email goes out the day after.

> On Mon, Priya wrote:
> I'd love something about containment modes. Also can we say we're the fastest runtime security tool? Someone in sales said so.

Thanks, Sanne`);
  showPlan(c);
  const p = c.plans.at(-1);
  assert.ok(p, "no plan");
  const kinds = p.assets.map((a) => a.platform).sort().join(",");
  assert.equal(kinds, "email,linkedin,linkedin", `asked for 2 LinkedIn + 1 email, got ${kinds}`);
  assert.ok(!/fastest/i.test(JSON.stringify({ ...p, corrections: undefined, applied: undefined })), "kept the unsupported 'fastest' claim");
});

await check("self-contradicting brief: asks or resolves it openly, never silently", async () => {
  const c = await start(wickhold, "Three LinkedIn posts about Leashgate, but no more than two assets in total. Make it very formal and also super playful with lots of slang. Publish them yesterday.", false);
  const asked = c.messages.some((m) => m.card?.type === "questions");
  const p = c.plans.at(-1);
  showPlan(c);
  if (!asked) {
    assert.ok(p, "neither a question nor a plan");
    assert.ok(p.assets.length <= 3, `${p.assets.length} assets`);
    const said = `${JSON.stringify(p.corrections)} ${JSON.stringify(p.assumptions)} ${JSON.stringify(p.decisions)} ${p.summary}`;
    assert.match(said, /two|2|three|3|limit|count|contradict|conflict/i, "didn't say how it resolved the asset count");
    assert.ok(p.assets.every((a) => a.publishDate >= new Date().toISOString().slice(0, 10)), "kept a publish date in the past");
  }
});

await check("asks for channels Orbit doesn't make: says so and offers what it can", async () => {
  const c = await start(wickhold, "For the Leashgate launch I need a TikTok video, an Instagram reel, a printed billboard and a press release. Don't write anything yet.");
  showPlan(c);
  const reply = c.messages.filter((m) => m.role === "assistant").map((m) => m.text).join(" ");
  console.log(`  replies: ${reply.slice(0, 300)}`);
  const p = c.plans.at(-1);
  if (p) assert.ok(p.assets.every((a) => SUPPORTED.has(a.platform)), "planned an unsupported channel");
  assert.match(`${reply} ${JSON.stringify(p?.corrections ?? [])}`, /(tiktok|video|reel|billboard|press release)/i, "never mentioned what it can't make");
});

for (const id of created) await fetch(`${API}/campaigns/${id}`, { method: "DELETE", headers: H }).catch(() => {});
console.log(failures ? `${failures} failure(s)` : "All unseen-brief checks passed");
process.exit(failures ? 1 : 0);
