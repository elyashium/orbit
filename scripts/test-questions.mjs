// Do follow-up questions come from the brief? Starts a campaign from a vague brief and prints them.
// Usage: node scripts/test-questions.mjs ["brief text"]
const API = "http://127.0.0.1:8787/api";
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (m, u, b) => { const r = await fetch(API + u, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); const d = await r.json(); if (!r.ok) throw new Error(d.error); return d; };
const brief = process.argv[2] ?? "something for the new year, maybe social";
const [brand] = await j("GET", "/brands");
let c = await j("POST", "/campaigns", { brandId: brand.id, brief });
while ((c = await j("GET", `/campaigns/${c.id}`)).busy) await new Promise((r) => setTimeout(r, 1500));
const m = c.messages.at(-1);
console.log(`BRIEF: ${brief}\nAGENT: ${m.text}`);
for (const q of m.card?.questions ?? []) {
  console.log(`\nQ: ${q.question}\n   why: ${q.why}`);
  q.options.forEach((o, i) => console.log(`   - ${o}${o === q.recommended ? "  (recommended)" : ""}${q.effects?.[i] ? `  → ${q.effects[i]}` : ""}`));
}
await j("DELETE", `/campaigns/${c.id}`);
