import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { Campaign, CampaignDigest, Memory } from "../shared/types.js";
import { memoryStore } from "./graph/store.js";
import { callJson, clip, short } from "./llm.js";
import { digests, memories } from "./memory.js";
import { newId, store } from "./store.js";

/**
 * Reflection: what a campaign taught, worked out after the fact (like Letta's "sleep-time" memory
 * work, so it never slows a chat reply). A small LangGraph graph:
 *
 *   summarize → learn
 *
 * - summarize: a short summary of the campaign (audiences, asset mix, conflicts corrected, what the
 *   marketer edited or dismissed), saved to the store so later plans can reuse the right choices.
 * - learn: one cheap model call reads those signals and (a) suggests up to three preferences, each
 *   with the evidence behind it, and (b) flags saved memories the marketer kept working against.
 *   Suggestions wait for the marketer's OK; nothing is learned silently.
 */

const LABEL: Record<string, string> = { linkedin: "LinkedIn", x: "X", email: "Email", blog: "Blog", landing: "Landing page" };
const now = () => new Date().toISOString();

/** When the campaign last changed: its last message or revision. */
function lastChange(c: Campaign): string {
  const times = [c.createdAt, ...c.messages.map((m) => m.at), ...c.assets.flatMap((a) => a.revisions.map((r) => r.at))];
  return times.sort().at(-1)!;
}

export function digestOf(c: Campaign): CampaignDigest | undefined {
  const p = c.plans.at(-1);
  if (!p) return undefined;
  const counts: Record<string, number> = {};
  for (const a of p.assets) counts[LABEL[a.platform]] = (counts[LABEL[a.platform]] ?? 0) + 1;
  return {
    campaignId: c.id,
    brandId: c.brandId,
    title: c.title,
    at: now(),
    campaignUpdatedAt: lastChange(c),
    objective: p.objective,
    audiences: p.audiences,
    mix: Object.entries(counts).map(([k, n]) => `${k}×${n}`).join(", "),
    tone: p.style?.tone,
    answers: c.answers,
    corrections: p.corrections.map((x) => `${clip(x.request, 20)} → ${clip(x.instead, 20)}`),
    edits: c.assets.flatMap((a) => a.revisions.filter((r) => r.cause === "edit" && r.instruction).map((r) => `${a.planned.label}: ${clip(r.instruction!, 30)}`)),
    dismissed: c.assets.flatMap((a) =>
      (a.revisions.at(-1)?.issues ?? []).filter((i) => i.dismissed).map((i) => `${a.planned.label}: ${i.rule}${i.dismissed?.note ? ` (${clip(i.dismissed.note, 15)})` : ""}`),
    ),
    channels: [...new Set(p.assets.map((a) => a.platform))],
  };
}

const Reflection = Annotation.Root({
  campaignId: Annotation<string>,
  digest: Annotation<CampaignDigest | null>,
  suggested: Annotation<string[]>,
});
type State = typeof Reflection.State;

async function digestNode(s: State, config: LangGraphRunnableConfig): Promise<Partial<State>> {
  const c = store.campaign(s.campaignId);
  const d = c && digestOf(c);
  if (!d) return { digest: null };
  await config.store!.put(["digests", d.brandId], d.campaignId, d as unknown as Record<string, unknown>);
  return { digest: d };
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

async function learnNode(s: State): Promise<Partial<State>> {
  const c = store.campaign(s.campaignId);
  const d = s.digest;
  if (!c || !d) return { suggested: [] };
  // What the marketer did and said. Without at least two signals there's no pattern to learn.
  // Signals are things the marketer did: each edit, each dismissed check. What they typed is context
  // only (the message asking for an edit is the same signal as the edit, and durable statements are
  // already saved directly). Fewer than two signals: nothing to learn from.
  const signals = [...d.edits.map((e) => `Edited ${e}`), ...d.dismissed.map((x) => `Dismissed a check on ${x}`)];
  if (signals.length < 2) return { suggested: [] };
  const said = c.messages.filter((m) => m.role === "user" && !m.aside).slice(1).map((m) => clip(m.text, 40));

  const all = memories.list(c.brandId);
  const active = all.filter((m) => m.status === "active" && m.kind === "preference");
  // Never suggest something already saved, already suggested, or turned down before.
  const known = new Set(all.filter((m) => m.kind === "preference").map((m) => norm(m.text)));

  const out = await callJson<{ suggestions?: { text: string; scope?: string; evidence: string }[]; contested?: { memory: number; evidence: string }[] }>({
    task: "memory.reflect",
    role: "fast",
    ctx: { campaignId: c.id, brandId: c.brandId },
    maxTokens: 500,
    system:
      "You review what a marketer did in one finished campaign, to learn how they like things written. " +
      "suggestions: up to 3 durable writing preferences. Suggest one whenever two or more SIGNALS point the same way (for example, two edits that each remove exclamation marks from an email → \"No exclamation marks in emails\", scope email). A direction seen in only one signal is not a pattern. MESSAGES are context, not signals. " +
      "Each is a short instruction a writer could follow, with scope (linkedin, x, email, blog, landing, or all) and evidence naming the signals. " +
      "Never suggest one-off facts (dates, names, topics of this campaign), brand facts or claims, or anything SAVED already says. If no two signals agree, return none. " +
      "contested: SAVED preferences (by number) that the marketer's edits went against, with the evidence. " +
      'Return JSON {"suggestions":[{"text","scope","evidence"}],"contested":[{"memory":1,"evidence"}]}.',
    user: [
      `SAVED:\n${active.map((m, i) => `${i + 1}. ${m.text}${m.scope !== "all" ? ` (${m.scope})` : ""}`).join("\n") || "none"}`,
      `CAMPAIGN: ${d.title}. Assets: ${d.mix}.`,
      `SIGNALS:\n${signals.slice(-25).map((x) => `- ${x}`).join("\n")}`,
      said.length ? `MESSAGES (context only):\n${said.slice(-10).map((x) => `- ${x}`).join("\n")}` : "",
    ].filter(Boolean).join("\n\n"),
  }).catch(() => ({ suggestions: [], contested: [] }));

  const suggested: string[] = [];
  for (const x of (out.suggestions ?? []).slice(0, 3)) {
    const text = String(x?.text ?? "").trim();
    if (!text || known.has(norm(text))) continue;
    const m: Memory = {
      id: newId("mem"),
      level: "brand",
      brandId: c.brandId,
      campaignId: c.id,
      kind: "preference",
      text,
      scope: ["linkedin", "x", "email", "blog", "landing"].includes(String(x.scope)) ? String(x.scope) : "all",
      origin: `Noticed in “${c.title}”`,
      status: "suggested",
      evidence: short(String(x.evidence ?? ""), 230),
      createdAt: now(),
    };
    memories.save(m, "suggested", m.evidence);
    known.add(norm(text));
    suggested.push(m.id);
  }
  for (const x of out.contested ?? []) {
    const m = active[Number(x?.memory) - 1];
    if (!m) continue;
    m.review = { kind: "contested", reason: `Your edits in “${c.title}” went against this: ${short(String(x.evidence ?? ""), 150)}` };
    memories.save(m, "flagged", m.review.reason);
  }
  return { suggested };
}

const reflection = new StateGraph(Reflection)
  .addNode("summarize", digestNode)
  .addNode("learn", learnNode)
  .addEdge(START, "summarize")
  .addEdge("summarize", "learn")
  .addEdge("learn", END)
  .compile({ store: memoryStore });

/** Reflect on one campaign. Safe to call repeatedly: it only re-runs when the campaign changed. */
export async function reflect(c: Campaign): Promise<string[]> {
  const prev = digests.get(c.brandId, c.id);
  if (prev && prev.campaignUpdatedAt >= lastChange(c)) return [];
  const out = await reflection.invoke({ campaignId: c.id, digest: null, suggested: [] });
  return out.suggested;
}

/**
 * Before a new campaign starts, catch up on earlier ones that changed since they were last
 * reflected on (most recent first, a few at most), so their lessons are ready for this one.
 */
export async function catchUp(brandId: string, exceptId: string) {
  const stale = store
    .campaigns(brandId)
    .filter((x) => x.id !== exceptId && x.plans.length)
    .filter((x) => {
      const d = digests.get(brandId, x.id);
      return !d || d.campaignUpdatedAt < lastChange(x);
    })
    .slice(-3);
  for (const x of stale) await reflect(x).catch((e) => console.warn("Reflection failed:", (e as Error).message));
}

/**
 * New suggestions waiting for the marketer's OK, as a chat card. Each is offered in chat once (in the
 * next campaign); after that it waits in the memory panel, so a new chat isn't nagged every time.
 */
export function suggestionsCard(brandId: string): Extract<NonNullable<Campaign["messages"][number]["card"]>, { type: "suggestions" }> | undefined {
  const items = memories.list(brandId).filter((m) => m.status === "suggested" && !m.offeredAt);
  for (const m of items) memories.save({ ...m, offeredAt: now() });
  return items.length ? { type: "suggestions", items: items.map((m) => ({ id: m.id, text: m.text, evidence: m.evidence, scope: m.scope })) } : undefined;
}

/** Accept or turn down a suggestion (turned-down ones are archived, so they're never suggested again). */
export function settleSuggestion(id: string, accept: boolean): Memory {
  const m = memories.get(id);
  if (!m || m.status !== "suggested") throw Object.assign(new Error("Suggestion not found"), { status: 404 });
  m.status = accept ? "active" : "archived";
  memories.save(m, accept ? "accepted" : "dismissed");
  return m;
}

