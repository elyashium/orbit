// Live conversation test: is the agent reasoning, or following a script? Sends varied messages and
// prints each reply, the tools it chose, and the campaign state after each turn.
// Usage: node scripts/test-conversation.mjs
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
  await sleep(800);
  for (let t = Date.now(); Date.now() - t < 240000; ) {
    const c = await j("GET", `/campaigns/${id}`);
    if (!c.busy && !c.assets.some((a) => ["queued", "writing", "checking"].includes(a.status))) return c;
    await sleep(1500);
  }
  console.log("  !! still busy after 4 minutes");
  return j("GET", `/campaigns/${id}`);
}
function show(c, from) {
  for (const m of c.messages.slice(from)) {
    if (m.role === "user") continue;
    console.log(`  ORBIT: ${m.text.replace(/\n+/g, " ⏎ ").slice(0, 400)}`);
    if (m.card?.type === "steps") for (const s of m.card.steps) console.log(`    ${s.status === "done" ? "✓" : s.status === "failed" ? "✗" : "…"} ${s.label}${s.detail ? ` — ${s.detail.slice(0, 120)}` : ""}`);
    if (m.card?.type === "questions") for (const q of m.card.questions) console.log(`    ? ${q.question} [${q.options.join(" | ")}]`);
  }
  console.log(`  → state: ${c.state}${c.plans.length ? ` · plan rev ${c.plans.at(-1).revision} (${c.plans.at(-1).assets.map((a) => a.label).join(", ")})` : ""}${c.assets.length ? ` · assets: ${c.assets.map((a) => `${a.planned.label}=${a.status}`).join(", ")}` : ""} · title "${c.title}"`);
}

const [brand] = await j("GET", "/brands");
// node scripts/test-conversation.mjs 3  → run only conversation 3
const only = process.argv[2] ? Number(process.argv[2]) : 0;
const want = (n) => !only || only === n;
process.on("unhandledRejection", (e) => (console.error("!!", e), process.exit(1)));
async function conversation(lines) {
  let c = await j("POST", "/campaigns", { brandId: brand.id, brief: lines[0] });
  console.log(`\n» ${lines[0]}`);
  c = await idle(c.id);
  show(c, 0);
  for (const text of lines.slice(1)) {
    const from = c.messages.length;
    console.log(`\n» ${text}`);
    try {
      await j("POST", `/campaigns/${c.id}/messages`, { text });
    } catch (e) {
      console.log(`  !! ${e.message}`);
      continue;
    }
    c = await idle(c.id);
    show(c, from);
  }
  return c;
}

const created = [];
if (want(1)) {
  console.log("=== Conversation 1: greeting → brand question → brief → approve → edit ===");
  const c1 = await conversation([
    "yo",
    "what's the exact wording we're allowed to use about FedRAMP?",
    "Let's do a LinkedIn post and an email for platform teams about Quenchline containing a known-bad process in 38 seconds. Publish Jan 19 2027.",
    "go with what you recommend",
    "looks good, write it",
    "make the LinkedIn post shorter and end it with a question to the reader",
    "what did you just change?",
  ]);
  created.push(c1.id);
  const r = c1.assets.find((a) => a.planned.platform === "linkedin")?.revisions.at(-1);
  if (r) console.log(`
LINKEDIN NOW:
${r.content.text}
`);
  const costs = await j("GET", `/costs?campaignId=${c1.id}`);
  console.log(`Cost of conversation 1: $${costs.total.usd.toFixed(4)} over ${costs.total.calls} calls`);
}

if (want(2)) {
  console.log("\n=== Conversation 2: off-topic and gibberish ===");
  created.push((await conversation(["write me a poem about cats", "asdf qwer"])).id);
}

if (want(3)) {
  console.log("\n=== Conversation 3: brief that contradicts the brand, plain-word revisions, two requests at once ===");
  const c3 = await conversation([
    "We need an X post plus a short blog for SREs on Evenburn: slow-burn anomaly detection that catches resource leaks before they page anyone. Mid-February.",
    "drop the blog, make it two X posts instead",
    "ship it",
    "make the second one punchier and rename this campaign to Leak watch",
    "can we say Evenburn is the fastest on the market?",
  ]);
  created.push(c3.id);
  for (const a of c3.assets) console.log(`
${a.planned.label} NOW:
${a.revisions.at(-1).content.text}`);
}

console.log("\ncampaign ids:", created.join(" "));
