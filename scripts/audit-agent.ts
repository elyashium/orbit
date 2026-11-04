// Audits what the agent actually did, from its own records (no model calls):
// - every chat turn's path through the LangGraph graph (from the checkpoints), and that no turn is
//   left half-done;
// - the tools each turn chose against the steps shown in chat and the model calls that followed;
// - what memory reached each prompt (the director's context; channel scoping in writer prompts);
// - the health of every traced model call: failures, retries, unknown prices, cache use, latency.
// Usage: npx tsx scripts/audit-agent.ts [--since <trace line>]   (run while `npm run dev` is up or not)
import { readFileSync } from "node:fs";
import path from "node:path";
import { config } from "../server/config.js";
import { memories } from "../server/memory.js";
import { initStore, store } from "../server/store.js";
import { turnGraph } from "../server/turn.js";
import type { Trace } from "../shared/types.js";

initStore();
const since = Number(process.argv[process.argv.indexOf("--since") + 1] || 0);
const traces = readFileSync(path.join(config.dataDir, "traces.jsonl"), "utf8").trim().split("\n").slice(since).map((l) => JSON.parse(l) as Trace);
let problems = 0;
const problem = (msg: string) => (problems++, console.log(`  ✗ ${msg}`));

// What each tool should lead to in the model-call log.
const EXPECT: Record<string, RegExp> = {
  plan: /^plan$/, answer: /^plan$/, revise_plan: /^plan\.revise$/, ask_brand: /^brand\.answer$/, approve: /^write\./,
  edit_asset: /^(edit|patch)\./, fix_asset: /^(repair|patch)\./, web_search: /^web\.search$/, read_url: /^web\.read$/, restyle_all: /^(restyle|edit|write)\./,
};
const PATHS = new Set(["intercept", "intercept>recall>decide>remember>guard", "intercept>recall>decide>remember>guard>act"]);

console.log("== Graph turns and tool calls");
let turns = 0, withTools = 0, settled = 0, overridden = 0;
const toolCounts: Record<string, number> = {};
for (const c of store.campaigns()) {
  const snaps = [];
  for await (const s of turnGraph().getStateHistory({ configurable: { thread_id: c.id } })) snaps.push(s);
  if (!snaps.length) continue;
  snaps.reverse();
  // Split into turns at each "input" checkpoint.
  const runs: (typeof snaps)[] = [];
  for (const s of snaps) (s.metadata?.source === "input" ? runs.push([s]) : runs.at(-1)?.push(s));
  const agentCalls = traces.filter((t) => t.task === "agent" && t.campaignId === c.id && t.ok);
  const campaignTraces = traces.filter((t) => t.campaignId === c.id && t.ok);
  let decided = 0;
  runs.forEach((run, i) => {
    turns++;
    const last = run.at(-1)!;
    const path = run.slice(1).map((s) => s.next[0]).filter(Boolean).join(">");
    const v = last.values as { text: string; actions: { tool: string }[]; directive: { actions?: { tool: string }[] } | null; settled: boolean; stepIds: string[] };
    const label = `${c.id} turn ${i + 1} "${String(v.text ?? "").slice(0, 50)}"`;
    // The newest turn of a campaign that's busy right now is still running, not stuck.
    const live = i === runs.length - 1 && !!store.campaign(c.id)?.busy;
    if (live) return void console.log(`  · ${label}: still running`);
    if (last.next.length) problem(`${label}: left unfinished at ${last.next.join(",")}`);
    if (!PATHS.has(path)) problem(`${label}: unexpected path ${path}`);
    if (v.settled) settled++;
    if (path.includes("decide")) decided++;
    const tools = (v.actions ?? []).map((a) => a.tool);
    for (const t of tools) toolCounts[t] = (toolCounts[t] ?? 0) + 1;
    if (tools.length) withTools++;
    const chose = (v.directive?.actions ?? []).map((a) => a.tool).join(",");
    if (v.directive && chose !== tools.join(",")) overridden++;
    // Steps shown in chat match the tools, and none is still "running".
    const steps = c.messages.flatMap((m) => (m.card?.type === "steps" ? m.card.steps : [])).filter((s) => v.stepIds?.includes(s.id));
    if (steps.length !== tools.length) problem(`${label}: ${tools.length} tools but ${steps.length} steps in chat`);
    for (const s of steps) if (s.status === "running") problem(`${label}: step "${s.label}" still running`);
    // Each tool led to the model call it should have (between this turn's director call and the next).
    const at = agentCalls[decided - 1]?.at;
    const until = agentCalls[decided]?.at ?? "9999";
    if (at && path.endsWith("act")) {
      const after = campaignTraces.filter((t) => t.at > at && t.at < until).map((t) => t.task);
      for (const [k, s] of steps.entries()) {
        const want = EXPECT[tools[k]];
        if (want && s.status === "done" && !after.some((t) => want.test(t)) && !/unchanged|no change|already/i.test(s.detail ?? ""))
          problem(`${label}: ${tools[k]} ran but no ${want} call followed (calls: ${[...new Set(after)].join(", ") || "none"})`);
      }
    }
  });
  if (decided !== agentCalls.length) console.log(`  · ${c.id}: ${decided} turns reached the director, ${agentCalls.length} director calls traced (the trace log may start later)`);
}
console.log(`  ${turns} turns · ${withTools} ran tools · ${settled} settled without a model (yes/no) · ${overridden} where code safety nets changed the model's tools`);
console.log(`  tools: ${Object.entries(toolCounts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}×${n}`).join(", ")}`);

console.log("\n== Memory in prompts");
const text = (t: Trace) => JSON.stringify((t.request as { messages?: unknown })?.messages ?? "");
const director = traces.filter((t) => t.task === "agent" && t.ok);
const missing = director.filter((t) => !/Saved preferences/.test(text(t)));
console.log(`  director calls: ${director.length}; with the saved-preferences line: ${director.length - missing.length}`);
if (missing.length) problem(`${missing.length} director calls without the memory line`);
const withNotes = director.filter((t) => /Notes for this campaign:/.test(text(t))).length;
console.log(`  director calls that carried campaign notes: ${withNotes}`);
// Writers only see their channel's preferences; the planner sees all, labelled.
const scoped = [...memories.list(store.brands()[0]?.id ?? "")].filter((m) => m.kind === "preference" && m.scope !== "all");
const writers = traces.filter((t) => t.ok && /^(write|edit|patch|repair|alternatives)\.(linkedin|x|email|blog|landing)$/.test(t.task));
let leaks = 0;
for (const t of writers) {
  const platform = t.task.split(".")[1];
  const body = text(t);
  if (/ only\)\\n/.test(body) && /Marketer's saved preferences/.test(body)) (leaks++, problem(`${t.task} ${t.id}: planner-style channel labels in a writer prompt`));
  for (const m of scoped) if (m.scope !== platform && body.includes(m.text)) (leaks++, problem(`${t.task} ${t.id}: got the ${m.scope}-only preference "${m.text}"`));
}
console.log(`  writer calls checked: ${writers.length}; channel preferences in store: ${scoped.length}; leaks: ${leaks}`);

console.log("\n== Model calls");
const byTask = new Map<string, Trace[]>();
for (const t of traces) byTask.set(t.task.replace(/\.(linkedin|x|email|blog|landing)$/, ".*"), [...(byTask.get(t.task.replace(/\.(linkedin|x|email|blog|landing)$/, ".*")) ?? []), t]);
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? 0;
console.log("  task                 calls  failed  unknown$   cost$    cached%  p50ms  p95ms");
let total = 0;
for (const [task, ts] of [...byTask.entries()].sort((a, b) => b[1].length - a[1].length)) {
  const ok = ts.filter((t) => t.ok);
  const input = ok.reduce((a, t) => a + (t.usage?.input ?? 0), 0);
  const cached = ok.reduce((a, t) => a + (t.usage?.cached ?? 0), 0);
  const cost = ts.reduce((a, t) => a + (t.costUsd ?? 0), 0);
  total += cost;
  const ms = ok.map((t) => t.ms ?? 0);
  // Firecrawl bills in credits, not dollars (see COSTS.md), so web calls have no dollar price.
  const unknown = ok.filter((t) => t.costUsd == null && !/^(embed|web\.(search|read))/.test(t.task)).length;
  if (unknown) problem(`${task}: ${unknown} successful calls with no price`);
  console.log(`  ${task.padEnd(20)} ${String(ts.length).padStart(5)} ${String(ts.length - ok.length).padStart(7)} ${String(unknown).padStart(9)} ${cost.toFixed(4).padStart(8)} ${(input ? (100 * cached) / input : 0).toFixed(0).padStart(9)} ${String(pct(ms, 0.5)).padStart(6)} ${String(pct(ms, 0.95)).padStart(6)}`);
}
const failures = traces.filter((t) => !t.ok);
const reasons: Record<string, number> = {};
for (const t of failures) reasons[String(t.error).slice(0, 60)] = (reasons[String(t.error).slice(0, 60)] ?? 0) + 1;
console.log(`  total: ${traces.length} calls, $${total.toFixed(4)}; failed attempts: ${failures.length}`);
for (const [r, n] of Object.entries(reasons)) console.log(`    ${n}× ${r}`);
console.log(problems ? `\n${problems} problem(s)` : "\nno problems found");
process.exit(problems ? 1 : 0);
