// Memory and agent state, offline: runs on a throwaway data folder, so it never touches your
// campaigns. The reflection check makes one small model call (skipped without an API key).
// Run: npx tsx scripts/test-memory.ts
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "orbit-memory-"));
process.env.DATA_DIR = dir;
// A legacy memories.json, to check the one-time move into the store.
writeFileSync(path.join(dir, "memories.json"), JSON.stringify([{ id: "mem_legacy", brandId: "b1", text: "Sign emails as the founder", scope: "email", kind: "preference", origin: "old", campaignId: "", active: true, createdAt: "2026-01-01T00:00:00Z" }]));

const { memories, activeMemories, digests, migrateLegacyMemories, withReview, markUsed } = await import("../server/memory.js");
const { memoryLane, notesLane } = await import("../server/context.js");
const { NodeSqliteSaver } = await import("../server/graph/checkpointer.js");
const { closeSqlite } = await import("../server/graph/sqlite.js");
const { Annotation, StateGraph, START, END } = await import("@langchain/langgraph");
import type { Brand, Campaign, Memory } from "../shared/types.js";

let failed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`✗ ${name}: ${(e as Error).message}`);
  }
};

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const mem = (x: Partial<Memory> & Pick<Memory, "id" | "text">): Memory => ({ level: "brand", brandId: "b1", kind: "preference", scope: "all", origin: "test", status: "active", createdAt: at(1), ...x });
const brand = (id: string) => ({ id, kernel: {} }) as unknown as Brand;

migrateLegacyMemories();
memories.save(mem({ id: "m_li", text: "Keep LinkedIn posts under 80 words", scope: "linkedin", createdAt: at(2) }));
memories.save(mem({ id: "m_all", text: "Write in plain English", createdAt: at(3) }));
memories.save(mem({ id: "m_you", level: "you", brandId: undefined, text: "Use British spelling", createdAt: at(4) }));
memories.save(mem({ id: "m_other", brandId: "b2", text: "Other brand: use the founder's voice", createdAt: at(5) }));
memories.save(mem({ id: "m_note", level: "campaign", campaignId: "c1", kind: "note", text: "No pricing in this campaign", createdAt: at(6) }));
memories.save(mem({ id: "m_sugg", text: "Open emails with the reader's problem", status: "suggested", createdAt: at(7) }));
memories.save(mem({ id: "m_old", text: "Keep LinkedIn posts under 120 words", scope: "linkedin", status: "replaced", replacedBy: "m_li", createdAt: at(1) }));
memories.save(mem({ id: "m_arch", text: "Mention Tallowatch", status: "archived", createdAt: at(1) }));

await check("legacy memories.json moves into the store, keeping scope and status", () => {
  const m = memories.get("mem_legacy");
  assert.equal(m?.level, "brand");
  assert.equal(m?.scope, "email");
  assert.equal(m?.status, "active");
  assert.ok(memories.events("mem_legacy").some((e) => e.action === "created"));
});

await check("a LinkedIn preference reaches the LinkedIn writer, not the email writer", () => {
  assert.match(memoryLane(brand("b1"), "linkedin"), /under 80 words/);
  assert.doesNotMatch(memoryLane(brand("b1"), "email"), /under 80 words/);
  assert.match(memoryLane(brand("b1"), "email"), /plain English/);
});

await check("the planner sees every channel's preferences, labelled", () => assert.match(memoryLane(brand("b1")), /under 80 words \(linkedin only\)/));

await check("your preferences apply to every brand; a brand's stay with that brand", () => {
  assert.match(memoryLane(brand("b2"), "email"), /British spelling/);
  assert.match(memoryLane(brand("b1"), "email"), /British spelling/);
  assert.doesNotMatch(memoryLane(brand("b1"), "email"), /founder's voice/);
});

await check("campaign notes stay in their campaign", () => {
  assert.match(notesLane("b1", "c1"), /No pricing/);
  assert.equal(notesLane("b1", "c2"), "");
  assert.doesNotMatch(memoryLane(brand("b1")), /No pricing/);
});

await check("suggested, replaced and archived memories never reach a prompt", () => {
  const lane = memoryLane(brand("b1"));
  assert.doesNotMatch(lane, /reader's problem/);
  assert.doesNotMatch(lane, /120 words/);
  assert.doesNotMatch(lane, /Tallowatch/);
});

await check("memories come out in a stable order (keeps the prompt prefix cacheable)", () => {
  const a = activeMemories("b1").map((m) => m.id).join();
  memories.save(memories.get("m_all")!); // re-saving must not reorder
  assert.equal(activeMemories("b1").map((m) => m.id).join(), a);
});

await check("usage is counted once per campaign", () => {
  const list = activeMemories("b1", { platform: "linkedin" });
  markUsed(list, "c1");
  markUsed(activeMemories("b1", { platform: "linkedin" }), "c1");
  markUsed(activeMemories("b1", { platform: "linkedin" }), "c2");
  const m = memories.get("m_li")!;
  assert.equal(m.usage?.count, 3);
  assert.deepEqual(m.usage?.campaigns, ["c1", "c2"]);
});

await check("a memory that names a now-banned term is flagged as a conflict", () => {
  const flagged = withReview([memories.get("m_all")!, mem({ id: "x", text: "Always mention Tallowatch by name" })], { blocked: [{ term: "Tallowatch", why: "Retired product name." }], recent: [] });
  assert.equal(flagged[0].review, undefined);
  assert.equal(flagged[1].review?.kind, "conflict");
});

await check("a channel preference unused in the last five campaigns is flagged stale", () => {
  const d = (i: number, channels: string[]) => ({ campaignId: `p${i}`, brandId: "b1", title: "", at: at(i), campaignUpdatedAt: at(i), objective: "", audiences: [], mix: "", answers: [], corrections: [], edits: [], dismissed: [], channels });
  const five = [1, 2, 3, 4, 5].map((i) => d(i, ["email"]));
  assert.equal(withReview([memories.get("m_li")!], { blocked: [], recent: five })[0].review?.kind, "stale");
  assert.equal(withReview([memories.get("m_li")!], { blocked: [], recent: [...five.slice(1), d(6, ["linkedin"])] })[0].review, undefined);
  assert.equal(withReview([memories.get("m_all")!], { blocked: [], recent: five })[0].review, undefined, "an all-channel preference is never stale");
});

await check("past campaigns are picked by relevance, not recency", () => {
  const d = (id: string, objective: string, i: number) => digests.put({ campaignId: id, brandId: "b1", title: id, at: at(i), campaignUpdatedAt: at(i), objective, audiences: [], mix: "", answers: [], corrections: [], edits: [], dismissed: [], channels: [] });
  d("fedramp", "FedRAMP progress update for public-sector security buyers", 1);
  d("launch", "Product launch for platform engineers", 2);
  d("hiring", "Hiring push for engineers", 3);
  assert.equal(digests.relevant("b1", "A FedRAMP update for public-sector buyers", 1)[0].campaignId, "fedramp");
});

await check("every change is logged in the memory's history", () => {
  const m = memories.get("m_all")!;
  m.text = "Write in plain, direct English";
  memories.save(m, "edited", m.text);
  memories.remove("m_arch");
  assert.ok(memories.events("m_all").some((e) => e.action === "edited"));
  assert.ok(memories.events("m_arch").some((e) => e.action === "deleted"), "forgetting keeps a record in the log");
  assert.equal(memories.get("m_arch"), undefined);
});

await check("deleting a campaign drops its notes", () => {
  memories.dropCampaign("c1");
  assert.equal(notesLane("b1", "c1"), "");
});

// LangGraph checkpointer on node:sqlite: a run cut off mid-way resumes at the node that failed.
await check("a graph run cut off mid-way resumes from its checkpoint without redoing finished steps", async () => {
  const S = Annotation.Root({ log: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }) });
  let crash = true;
  let firstRuns = 0;
  const build = () =>
    new StateGraph(S)
      .addNode("first", () => (firstRuns++, { log: ["first"] }))
      .addNode("second", () => {
        if (crash) throw new Error("server stopped");
        return { log: ["second"] };
      })
      .addEdge(START, "first")
      .addEdge("first", "second")
      .addEdge("second", END)
      .compile({ checkpointer: new NodeSqliteSaver() });
  const config = { configurable: { thread_id: "resume-test" }, durability: "sync" as const };
  await build().invoke({ log: [] }, config).catch(() => {});
  // A fresh graph object, as after a restart, reading the same SQLite file.
  const graph = build();
  const snap = await graph.getState(config);
  assert.deepEqual(snap.next, ["second"]);
  crash = false;
  const out = await graph.invoke(null, config);
  assert.deepEqual(out.log, ["first", "second"]);
  assert.equal(firstRuns, 1, "the finished step must not run again");
});

// Reflection never learns from a single edit (the message asking for it isn't a second signal).
{
  const { store } = await import("../server/store.js");
  const { reflect, suggestionsCard } = await import("../server/reflect.js");
  await check("one edit (plus the message that asked for it) is not a pattern: no model call, no suggestion", async () => {
    const c = {
      id: "c_once", brandId: "b1", title: "One edit", brief: "", state: "review", answers: [], research: [], createdAt: at(20),
      plans: [{ revision: 1, objective: "x", audiences: [], corrections: [], decisions: [], assumptions: [], researchQueries: [], imageConstraints: "", overrides: [], style: {}, assets: [{ platform: "blog" }] }],
      assets: [{ id: "a", planned: { label: "Blog 1", platform: "blog" }, status: "ready", revisions: [{ rev: 1, cause: "draft", issues: [], at: at(21) }, { rev: 2, cause: "edit", instruction: "Shorter first sentence", issues: [], at: at(22) }] }],
      messages: [{ id: "u0", role: "user", text: "brief", at: at(20) }, { id: "u1", role: "user", text: "Make the first sentence shorter", at: at(22) }],
    } as unknown as Campaign;
    store.saveCampaign(c);
    assert.deepEqual(await reflect(c), []);
  });
  await check("a suggestion is offered in chat once, then waits in the memory panel", () => {
    memories.save(mem({ id: "m_offer", text: "Lead with the reader's problem", status: "suggested", createdAt: at(30) }));
    assert.ok(suggestionsCard("b1")?.items.some((x) => x.id === "m_offer"), "first new campaign should offer it");
    assert.ok(!suggestionsCard("b1")?.items.some((x) => x.id === "m_offer"), "the next one shouldn't offer it again");
    assert.equal(memories.get("m_offer")!.status, "suggested", "still waiting for an answer");
  });
}

// Reflection: suggestions from repeated edits, with evidence, waiting for an OK. One model call.
if (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY) {
  const { store } = await import("../server/store.js");
  const { reflect, settleSuggestion } = await import("../server/reflect.js");
  await check("reflection suggests a preference from repeated edits, and it waits for your OK", async () => {
    const plan = { revision: 1, summary: "", objective: "Launch Quenchline", audiences: ["Platform engineers"], corrections: [], decisions: [], assumptions: [], researchQueries: [], imageConstraints: "", overrides: [], style: {}, assets: [{ platform: "linkedin" }, { platform: "linkedin" }, { platform: "linkedin" }] };
    const asset = (label: string, edits: string[]) => ({
      id: label, planned: { label, platform: "linkedin" }, status: "ready",
      revisions: [{ rev: 1, cause: "draft", issues: [], at: at(10) }, ...edits.map((instruction, i) => ({ rev: i + 2, cause: "edit", instruction, issues: [], at: at(11 + i) }))],
    });
    const c = {
      id: "c_reflect", brandId: "b1", title: "Quenchline launch", brief: "", state: "review", plans: [plan], answers: [], research: [], createdAt: at(9),
      assets: [asset("LinkedIn 1", ["Cut the first line to under 10 words"]), asset("LinkedIn 2", ["Shorter opening line, under 10 words"]), asset("LinkedIn 3", ["Make the hook shorter"])],
      messages: [{ id: "u1", role: "user", text: "brief", at: at(9) }],
    } as unknown as Campaign;
    store.saveCampaign(c);
    const ids = await reflect(c);
    assert.ok(ids.length >= 1, "expected at least one suggestion");
    const s = memories.get(ids[0])!;
    assert.equal(s.status, "suggested");
    assert.ok(s.evidence, "a suggestion carries its evidence");
    assert.doesNotMatch(memoryLane(brand("b1")), new RegExp(s.text.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "not used before you keep it");
    settleSuggestion(s.id, true);
    assert.equal(memories.get(s.id)!.status, "active");
    assert.ok(digests.get("b1", "c_reflect")?.edits.length === 3, "the campaign's digest records the edits");
    assert.deepEqual(await reflect(c), [], "an unchanged campaign isn't reflected on twice");
    console.log(`    suggested: "${s.text}" (${s.scope}) because ${s.evidence}`);
  });
} else console.log("- reflection check skipped (no API key)");

closeSqlite();
if (process.env.KEEP_DIR) console.log("kept", dir); else rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
