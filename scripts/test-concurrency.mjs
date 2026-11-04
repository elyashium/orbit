// Live: two things at once. Double-clicks, two tabs, and two campaigns writing together must never
// duplicate work, lose an update, or leave a campaign stuck. Needs `npm run dev` and a compiled brand.
// Run: node scripts/test-concurrency.mjs [port=8787]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const API = `http://127.0.0.1:${process.argv[2] ?? 8787}/api`;
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const raw = (method, url, body) => fetch(API + url, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => ({})) }));
const j = async (method, url, body) => {
  const r = await raw(method, url, body);
  if (r.status >= 400) throw new Error(`${r.status}: ${r.data.error}`);
  return r.data;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(id, limit = 600_000) {
  for (const t = Date.now(); Date.now() - t < limit; await sleep(1000)) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return c;
  }
  throw new Error(`stuck: ${id}`);
}
const brand = (await j("GET", "/brands")).find((b) => b.status === "ready" && b.name === "Wickhold");
const created = [];
let failures = 0;
async function check(name, fn) {
  try {
    const note = await fn();
    console.log(`PASS ${name}${note ? `\n     ${note}` : ""}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n  ✗ ${e.message}`);
  }
}
async function planned(brief) {
  let c = await idle((await j("POST", "/campaigns", { brandId: brand.id, brief })).id);
  created.push(c.id);
  if (c.state === "clarifying") (await j("POST", `/campaigns/${c.id}/messages`, { text: "Go with your recommendations. Don't write yet." }), (c = await idle(c.id)));
  assert.ok(c.plans.length, "no plan");
  return c;
}
const writes = (id) => readFileSync(".data/traces.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((t) => t.campaignId === id && /^write\./.test(t.task) && t.ok).length;

await check("two messages sent at once: one runs, the other is turned away (no double reply)", async () => {
  const c = await idle((await j("POST", "/campaigns", { brandId: brand.id, brief: "hi" })).id);
  created.push(c.id);
  const [a, b] = await Promise.all([raw("POST", `/campaigns/${c.id}/messages`, { text: "What's our word limit for LinkedIn?" }), raw("POST", `/campaigns/${c.id}/messages`, { text: "What's our word limit for email?" })]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409], `statuses ${statuses}`);
  const done = await idle(c.id);
  const users = done.messages.filter((m) => m.role === "user").length;
  assert.equal(users, 2, `expected the greeting and one question, got ${users} user messages`);
  return `statuses ${statuses.join(" / ")}`;
});

let approved;
await check("approving twice at once (double-click, two tabs) writes each asset once", async () => {
  const c = await planned("One LinkedIn post and one email about Quenchline for platform engineers. Plain tone. Don't write yet.");
  const rev = c.plans.at(-1).revision;
  const results = await Promise.all([raw("POST", `/campaigns/${c.id}/approve`, { revision: rev }), raw("POST", `/campaigns/${c.id}/approve`, { revision: rev })]);
  approved = await idle(c.id);
  const n = writes(c.id);
  assert.equal(n, approved.assets.length, `${n} writer calls for ${approved.assets.length} assets (statuses ${results.map((r) => r.status)})`);
  assert.ok(approved.assets.every((a) => a.revisions.length >= 1 && a.revisions.filter((r) => r.cause === "draft").length === 1), "an asset has more than one first draft");
  return `statuses ${results.map((r) => r.status).join(" / ")}; ${n} writer calls for ${approved.assets.length} assets`;
});

await check("approving again after writing is refused (it would wipe the written assets)", async () => {
  const r = await raw("POST", `/campaigns/${approved.id}/approve`, { revision: approved.plans.at(-1).revision });
  const after = await j("GET", `/campaigns/${approved.id}`);
  assert.ok(after.assets.every((a) => a.revisions.length >= 1), "written assets were reset");
  assert.ok(r.status >= 400, `re-approve returned ${r.status}`);
});

await check("a chat message during writing is turned away, not run in parallel", async () => {
  const c = await planned("Two LinkedIn posts about Evenburn for security leaders. Don't write yet.");
  await j("POST", `/campaigns/${c.id}/approve`, { revision: c.plans.at(-1).revision });
  const r = await raw("POST", `/campaigns/${c.id}/messages`, { text: "Make LinkedIn 1 shorter." });
  const done = await idle(c.id);
  assert.ok(r.status === 409, `message during writing returned ${r.status}`);
  assert.ok(done.assets.every((a) => a.status === "ready" || a.status === "needs_attention"), `assets: ${done.assets.map((a) => a.status)}`);
});

await check("undo and retry while the agent is busy are turned away", async () => {
  const c = approved;
  const a = c.assets[0];
  await j("POST", `/campaigns/${c.id}/messages`, { text: `Make the first line of ${a.planned.label} shorter. Change nothing else.` });
  const [u, rt] = await Promise.all([raw("POST", `/campaigns/${c.id}/assets/${a.id}/undo`), raw("POST", `/campaigns/${c.id}/assets/${a.id}/retry`)]);
  const done = await idle(c.id);
  assert.equal(u.status, 409, `undo during an edit returned ${u.status}`);
  assert.equal(rt.status, 409, `retry during an edit returned ${rt.status}`);
  const revs = done.assets.find((x) => x.id === a.id).revisions.map((r) => r.cause);
  return `revisions: ${revs.join(", ")}`;
});

await check("two campaigns writing at the same time both finish, nothing lost", async () => {
  const [a, b] = await Promise.all([
    planned("One LinkedIn post about Quenchline for SREs. Don't write yet."),
    planned("One email about Evenburn for CISOs. Don't write yet."),
  ]);
  await Promise.all([j("POST", `/campaigns/${a.id}/approve`, { revision: a.plans.at(-1).revision }), j("POST", `/campaigns/${b.id}/approve`, { revision: b.plans.at(-1).revision })]);
  const [da, db] = await Promise.all([idle(a.id), idle(b.id)]);
  for (const d of [da, db]) assert.ok(d.assets.length && d.assets.every((x) => x.revisions.length), `${d.id} lost assets`);
  // What's on disk matches what's in memory.
  const disk = JSON.parse(readFileSync(".data/campaigns.json", "utf8"));
  for (const d of [da, db]) {
    const saved = disk.find((x) => x.id === d.id);
    assert.equal(saved?.assets.length, d.assets.length, `${d.id}: disk has ${saved?.assets.length} assets`);
    assert.deepEqual(saved.assets.map((x) => x.revisions.length), d.assets.map((x) => x.revisions.length), `${d.id}: disk revisions differ`);
  }
});

await check("two preferences saved at the same moment from two campaigns are both kept", async () => {
  const before = new Set((await j("GET", `/brands/${brand.id}/memories`)).map((m) => m.id));
  const [a, b] = await Promise.all([
    j("POST", "/campaigns", { brandId: brand.id, brief: "From now on, never use exclamation marks in emails." }),
    j("POST", "/campaigns", { brandId: brand.id, brief: "From now on, keep X posts under 200 characters." }),
  ]);
  created.push(a.id, b.id);
  await Promise.all([idle(a.id), idle(b.id)]);
  const mine = (await j("GET", `/brands/${brand.id}/memories`)).filter((m) => !before.has(m.id));
  assert.ok(mine.some((m) => /exclamation/i.test(m.text) && m.status === "active"), "the email preference was lost");
  assert.ok(mine.some((m) => /200/.test(m.text) && m.status === "active"), "the X preference was lost");
  for (const m of mine) await j("DELETE", `/memories/${m.id}`);
});

await check("deleting a campaign while it's busy is refused", async () => {
  const c = await j("POST", "/campaigns", { brandId: brand.id, brief: "What claims can I make about SOC 2?" });
  created.push(c.id);
  const r = await raw("DELETE", `/campaigns/${c.id}`);
  await idle(c.id);
  assert.equal(r.status, 409, `delete while busy returned ${r.status}`);
});

for (const id of created) await raw("DELETE", `/campaigns/${id}`);
console.log(failures ? `${failures} failure(s)` : "All concurrency checks passed");
process.exit(failures ? 1 : 0);
