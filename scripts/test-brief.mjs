// Live test: questions and small talk stay out of the brief; editing the brief re-plans.
// Usage: node scripts/test-brief.mjs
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
  for (let t = Date.now(); Date.now() - t < 240000; await sleep(1500)) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return c;
  }
  throw new Error("still busy");
};
const show = (c, from) => {
  for (const m of c.messages.slice(from)) {
    if (m.role === "user") { console.log(`\n» ${m.text}${m.aside ? "   [kept out of the brief]" : "   [in the brief]"}`); continue; }
    console.log(`  ORBIT: ${m.text.replace(/\n+/g, " ⏎ ").slice(0, 360)}`);
    if (m.card?.type === "steps") for (const s of m.card.steps) console.log(`    ${s.status === "done" ? "✓" : "✗"} ${s.label}${s.detail ? ` — ${s.detail}` : ""}`);
    if (m.card?.type === "questions") for (const q of m.card.questions) console.log(`    ? ${q.question}`);
  }
};

const [brand] = await j("GET", "/brands");
const lines = ["yo", "what can you do?", "what is quenchline?", "and what is wickhold? and how do i use you?", "quenchline", "do everything"];
let c = await j("POST", "/campaigns", { brandId: brand.id, brief: lines[0] });
c = await idle(c.id);
for (const text of lines.slice(1)) {
  await j("POST", `/campaigns/${c.id}/messages`, { text });
  c = await idle(c.id);
}
show(c, 0);
console.log(`\nBRIEF NOW:\n${c.brief}\n→ state ${c.state}, title "${c.title}"`);

console.log("\n=== Edit the brief on the card and re-plan ===");
const from = c.messages.length;
await j("PUT", `/campaigns/${c.id}/brief`, { brief: "Two LinkedIn posts for platform engineering leads about Quenchline's containment speed. Publish the week of Feb 8 2027. No email.", replan: true });
c = await idle(c.id);
show(c, from);
console.log(`→ state ${c.state} · plan rev ${c.plans.at(-1)?.revision} (${c.plans.at(-1)?.assets.map((a) => `${a.label} ${a.publishDate ?? ""}`).join(", ")}) · title "${c.title}" · editedAt ${c.briefEditedAt}`);
console.log("campaign id:", c.id);
