// Live test: changes that need the marketer's OK, and refusals. Cleans up the rule it adds.
// Usage: node scripts/test-confirm.mjs
const API = "http://127.0.0.1:8787/api";
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (m, u, b) => {
  const r = await fetch(API + u, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error(`${m} ${u}: ${d.error}`);
  return d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idle = async (id) => {
  await sleep(800);
  for (let t = Date.now(); Date.now() - t < 180000; await sleep(1200)) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy) return c;
  }
  throw new Error("still busy");
};
const show = (c, from) => {
  for (const m of c.messages.slice(from)) {
    if (m.role === "user") { console.log(`\n» ${m.text}`); continue; }
    console.log(`  ORBIT: ${m.text.replace(/\n+/g, " ⏎ ").slice(0, 300)}`);
    if (m.card?.type === "steps") for (const s of m.card.steps) console.log(`    ${s.status === "done" ? "✓" : "✗"} ${s.label}${s.detail ? ` — ${s.detail}` : ""}`);
    if (m.card?.type === "confirm") console.log(`    [confirm: ${m.card.actions.map((a) => a.label).join("; ")} · ${m.card.status}${m.card.result ? ` · ${m.card.result}` : ""}]`);
  }
};

const [brand] = await j("GET", "/brands");
const before = (await j("GET", `/brands/${brand.id}/kit`)).overrides?.addedRules?.length ?? 0;
const lines = [
  "add a brand rule: never use emojis in LinkedIn posts",
  "yes",
  "add an approved claim: we're FedRAMP authorized",
  "restore version 999",
  "add a rule that X posts end with a question",
  "actually, what's our word limit on LinkedIn?",
];
let c = await j("POST", "/campaigns", { brandId: brand.id, brief: lines[0] });
c = await idle(c.id);
for (const text of lines.slice(1)) {
  await j("POST", `/campaigns/${c.id}/messages`, { text });
  c = await idle(c.id);
}
show(c, 0);

const kit = await j("GET", `/brands/${brand.id}/kit`);
const added = kit.overrides?.addedRules ?? [];
console.log(`\nRules added: ${added.length - before} (${added.slice(before).map((r) => r.text).join("; ")})`);
for (const r of added.slice(before)) await j("POST", `/brands/${brand.id}/edit`, { op: "removeAddedRule", id: r.id });
await j("DELETE", `/campaigns/${c.id}`);
console.log("cleaned up");
