// Live: memory through real chat turns. Needs `npm run dev` and the compiled sample brand.
// Covers: a channel preference, a preference for every brand, a campaign-only note that outlives
// the recent-message window and stays out of other campaigns. Removes everything it creates.
// Run: node scripts/test-memory-live.mjs
import assert from "node:assert/strict";

const API = "http://127.0.0.1:8787/api";
let failures = 0;

async function api(method, path, body) {
  const r = await fetch(API + path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${r.status}: ${data.error}`);
  return data;
}
async function idle(id) {
  for (const start = Date.now(); Date.now() - start < 240_000; ) {
    const c = await api("GET", `/campaigns/${id}`);
    if (!c.busy) return c;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timeout: ${id}`);
}

const brand = (await api("GET", "/brands")).find((b) => b.status === "ready");
assert.ok(brand, "A compiled brand is needed");
const before = new Set((await api("GET", `/brands/${brand.id}/memories`)).map((m) => m.id));
const campaigns = [];
const start = async (text) => {
  const c = await api("POST", "/campaigns", { brandId: brand.id, brief: text });
  campaigns.push(c.id);
  return idle(c.id);
};
const send = async (c, text) => (await api("POST", `/campaigns/${c.id}/messages`, { text }), idle(c.id));
const mine = async (campaignId) => (await api("GET", `/brands/${brand.id}/memories${campaignId ? `?campaignId=${campaignId}` : ""}`)).filter((m) => !before.has(m.id));
const replies = (c, from = 0) => c.messages.slice(from).filter((m) => m.role === "assistant").map((m) => m.text).join(" ");

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n  ✗ ${e.message}`);
  }
}

await check("a channel preference is saved for that channel", async () => {
  const c = await start("From now on, keep our LinkedIn posts under 90 words.");
  const m = (await mine()).find((x) => /90/.test(x.text));
  assert.ok(m, "no preference saved");
  assert.equal(m.kind, "preference");
  assert.equal(m.level, "brand");
  assert.equal(m.scope, "linkedin", `scope was ${m.scope}`);
  assert.ok(c.messages.some((x) => x.card?.type === "memory"), "the chat should say it was saved");
});

await check("a preference for every brand is saved at your level", async () => {
  await start("For everything I write, for every brand I work on, always use British spelling.");
  const m = (await mine()).find((x) => /british/i.test(x.text));
  assert.ok(m, "no preference saved");
  assert.equal(m.level, "you", `level was ${m.level}`);
});

let noteCampaign;
await check("a campaign-only instruction becomes a note for that campaign, not a preference", async () => {
  noteCampaign = await start("Plan two LinkedIn posts about Quenchline for platform engineers. For this campaign only, don't mention pricing anywhere. Don't write them yet.");
  const notes = (await mine(noteCampaign.id)).filter((x) => x.kind === "note");
  assert.ok(notes.some((x) => /pric/i.test(x.text)), `notes: ${notes.map((x) => x.text).join(" | ") || "none"}`);
  assert.ok(!(await mine()).some((x) => x.kind === "preference" && /pric/i.test(x.text)), "pricing became a lasting preference");
  const plan = noteCampaign.plans.at(-1);
  assert.ok(plan?.applied?.some((x) => /pric/i.test(x.text)), "the plan should show the note it was given");
  assert.ok(plan?.applied?.some((x) => /90/.test(x.text)), "the plan should show the LinkedIn preference");
});

await check("a pasted brief isn't copied into notes (it's already kept)", async () => {
  const c = await start(
    "Campaign brief: Quenchline spring push. Audience: platform engineers and SREs at mid-size SaaS companies running Kubernetes in production. " +
      "Goal: 40 demo requests by the end of April. Channels: two LinkedIn posts and one email. Tone: plain and practical. Launch on April 2. Please plan it and don't write anything yet.",
  );
  const notes = (await mine(c.id)).filter((x) => x.kind === "note");
  assert.equal(notes.length, 0, `notes copied from the brief: ${notes.map((x) => x.text).join(" | ")}`);
});

await check("the note outlives the recent-message window", async () => {
  let c = noteCampaign;
  for (const t of ["What audiences does this plan target?", "What's our word limit on LinkedIn?", "Thanks.", "How many posts are planned?"]) c = await send(c, t);
  const from = c.messages.length;
  c = await send(c, "Remind me: is there anything I told you to avoid in this campaign?");
  assert.match(replies(c, from), /pric/i, `reply: "${replies(c, from)}"`);
});

await check("another campaign doesn't get that note, but does get your preferences", async () => {
  let c = await start("Plan one email about Evenburn for CISOs. Don't write it yet.");
  // The planner may ask first; answering gets the plan.
  if (c.state === "clarifying") c = await send(c, "Go with your recommendations. Don't write it yet.");
  assert.ok(c.plans.length, `no plan: ${c.messages.at(-1)?.text}`);
  const applied = c.plans.at(-1)?.applied ?? [];
  assert.ok(!applied.some((x) => /pric/i.test(x.text)), "the other campaign's note leaked in");
  assert.ok(applied.some((x) => /british/i.test(x.text)), "your every-brand preference is missing");
  assert.equal((await mine(c.id)).filter((x) => x.kind === "note" && /pric/i.test(x.text)).length, 0);
});

await check("every saved memory has a history", async () => {
  const m = (await mine()).find((x) => /90/.test(x.text));
  const events = await api("GET", `/memories/${m.id}/history`);
  assert.ok(events.some((e) => e.action === "created"));
});

for (const m of await mine()) await api("DELETE", `/memories/${m.id}`);
for (const id of campaigns) await api("DELETE", `/campaigns/${id}`).catch(() => {});
console.log(failures ? `${failures} failure(s)` : "All live memory checks passed");
process.exit(failures ? 1 : 0);
