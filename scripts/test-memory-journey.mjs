// Live, end to end: memory across campaigns, the way a marketer would use it.
//   1. Campaign A is planned, written, and edited three times in the same direction.
//   2. Starting campaign B reflects on A and offers a suggestion, with evidence, in B's chat.
//   3. Keeping it makes it active; B's plan and B's writers use it, but only on its channel.
// The writer prompts are checked in the trace log, not just the UI. Needs `npm run dev` and the
// compiled sample brand. Writes two small campaigns (a few cents). Removes what it creates.
// Run: node scripts/test-memory-journey.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const API = "http://127.0.0.1:8787/api";
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (method, url, body) => {
  const r = await fetch(API + url, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${r.status}: ${data.error}`);
  return data;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(id) {
  for (const start = Date.now(); Date.now() - start < 600_000; await sleep(1500)) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return c;
  }
  throw new Error(`Timeout: ${id}`);
}
const send = async (c, text) => (await j("POST", `/campaigns/${c.id}/messages`, { text }), idle(c.id));
/** Plan from a brief, answer any questions with the recommendations, approve and write. */
async function writeCampaign(brief) {
  let c = await idle((await j("POST", "/campaigns", { brandId: brand.id, brief })).id);
  created.push(c.id);
  if (c.state === "clarifying") c = await send(c, "Go with your recommendations.");
  assert.ok(c.plans.length, `no plan: ${c.messages.at(-1)?.text}`);
  await j("POST", `/campaigns/${c.id}/approve`, { revision: c.plans.at(-1).revision });
  return idle(c.id);
}

const brand = (await j("GET", "/brands")).find((b) => b.status === "ready" && b.name === "Wickhold");
assert.ok(brand, "The compiled sample brand is needed");
const before = new Set((await j("GET", `/brands/${brand.id}/memories`)).map((m) => m.id));
const traceStart = readFileSync(".data/traces.jsonl", "utf8").trim().split("\n").length;
const created = [];
let failures = 0;
const step = async (name, fn) => {
  try {
    const out = await fn();
    console.log(`PASS ${name}${out ? `\n     ${out}` : ""}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n  ✗ ${e.message}`);
  }
};

let a, b, kept;
await step("campaign A is planned and written", async () => {
  a = await writeCampaign("Three LinkedIn posts and one email about Quenchline for platform engineers. Practical tone.");
  const li = a.assets.filter((x) => x.planned.platform === "linkedin");
  assert.ok(li.length >= 2, `expected LinkedIn posts, got ${a.assets.map((x) => x.planned.label).join(", ")}`);
  return `${a.assets.length} assets: ${a.assets.map((x) => `${x.planned.label} (${x.status})`).join(", ")}`;
});

await step("three edits in the same direction each make one new revision", async () => {
  const li = a.assets.filter((x) => x.planned.platform === "linkedin").slice(0, 3);
  for (const x of li) a = await send(a, `Make the first line of ${x.planned.label} much shorter, under 8 words. Change nothing else.`);
  for (const x of li) {
    const now = a.assets.find((y) => y.id === x.id);
    assert.ok(now.revisions.some((r) => r.cause === "edit"), `${x.planned.label} has no edit revision`);
  }
  return `edited ${li.map((x) => x.planned.label).join(", ")}`;
});

await step("starting campaign B offers a suggestion learned from A, with evidence", async () => {
  b = await idle((await j("POST", "/campaigns", { brandId: brand.id, brief: "Plan two LinkedIn posts and one email about Evenburn for security leaders. Don't write yet." })).id);
  created.push(b.id);
  const card = b.messages.find((m) => m.card?.type === "suggestions")?.card;
  assert.ok(card?.items.length, "no suggestions card in the new campaign");
  kept = card.items.find((x) => /line|hook|open|short|word/i.test(x.text)) ?? card.items[0];
  assert.ok(kept.evidence, "a suggestion must carry its evidence");
  const mem = (await j("GET", `/brands/${brand.id}/memories`)).find((m) => m.id === kept.id);
  assert.equal(mem.status, "suggested", "not used before it's kept");
  return `"${kept.text}" (${kept.scope}) because ${kept.evidence}`;
});

await step("a suggestion isn't used until it's kept", async () => {
  assert.ok(!(b.plans.at(-1)?.applied ?? []).some((m) => m.id === kept.id), "B's first plan used the suggestion before it was kept");
});

await step("keeping it makes it active, with a history", async () => {
  await j("POST", `/memories/${kept.id}/accept`);
  const events = await j("GET", `/memories/${kept.id}/history`);
  assert.deepEqual(events.map((e) => e.action), ["suggested", "accepted"]);
});

await step("B's revised plan and writers use it, only on its channel", async () => {
  b = await send(b, "Looks good, but make the email a bit warmer. Don't write yet.");
  assert.ok(b.plans.at(-1).applied?.some((m) => m.id === kept.id), "the revised plan didn't get the kept memory");
  await j("POST", `/campaigns/${b.id}/approve`, { revision: b.plans.at(-1).revision });
  b = await idle(b.id);
  const traces = readFileSync(".data/traces.jsonl", "utf8").trim().split("\n").slice(traceStart).map((l) => JSON.parse(l));
  const writes = traces.filter((t) => t.campaignId === b.id && t.ok && /^write\./.test(t.task));
  assert.ok(writes.length, "no writer calls for B");
  const got = (t) => JSON.stringify(t.request.messages).includes(kept.text);
  const summary = writes.map((t) => `${t.task}:${got(t) ? "has it" : "no"}`).join(", ");
  for (const t of writes) {
    const platform = t.task.split(".")[1];
    const should = kept.scope === "all" || kept.scope === platform;
    assert.equal(got(t), should, `${t.task} ${should ? "is missing" : "wrongly got"} the memory (${summary})`);
  }
  for (const x of b.assets) {
    const has = x.revisions.at(-1).applied?.some((m) => m.id === kept.id) ?? false;
    assert.equal(has, kept.scope === "all" || kept.scope === x.planned.platform, `${x.planned.label}'s chips are wrong`);
  }
  return summary;
});

await step("B's planner was shown A's edits (through A's campaign summary)", async () => {
  const traces = readFileSync(".data/traces.jsonl", "utf8").trim().split("\n").slice(traceStart).map((l) => JSON.parse(l));
  const plan = traces.find((t) => t.campaignId === b.id && t.task === "plan" && t.ok);
  const body = JSON.stringify(plan.request.messages);
  assert.match(body, /PAST CAMPAIGNS FOR THIS BRAND/, "the planner didn't get past campaigns");
  assert.match(body, /Marketer's edits/, "the planner didn't see A's edits");
});

for (const m of (await j("GET", `/brands/${brand.id}/memories`)).filter((m) => !before.has(m.id))) await j("DELETE", `/memories/${m.id}`);
for (const id of created) await j("DELETE", `/campaigns/${id}`).catch(() => {});
console.log(failures ? `${failures} failure(s)` : "Memory journey passed");
process.exit(failures ? 1 : 0);
