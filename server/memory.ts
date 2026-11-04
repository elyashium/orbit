import type { Memory } from "../shared/types.js";
import { callJson } from "./llm.js";
import { newId, store } from "./store.js";

export interface Remembered {
  added: string[];
  replaced: { from: string; to: string }[];
}

const isPreference = (m: Memory) => m.active && (!m.kind || m.kind === "preference");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Save durable preferences for a brand, reconciled against what is already remembered.
 *
 * Exact-text dedup isn't enough: "keep LinkedIn posts under 150 words" followed weeks later by
 * "under 100 words" would leave two active, contradicting preferences. A cheap model call decides,
 * for each new preference, whether it is new (add), changes an existing one (replace) or says the
 * same thing again (skip). A replaced preference is switched off and linked to its replacement,
 * never deleted, so the change shows in the memory panel and can be undone there.
 */
export async function rememberPreferences(
  brandId: string,
  texts: string[],
  from: { origin: string; campaignId: string; scope?: string },
): Promise<Remembered> {
  const out: Remembered = { added: [], replaced: [] };
  const existing = store.memories(brandId).filter(isPreference);
  const fresh = [...new Set(texts.map((t) => t.trim()).filter(Boolean))].filter((t) => !existing.some((m) => same(m.text, t)));
  if (!fresh.length) return out;

  let decisions: { new: number; action: "add" | "replace" | "skip"; replaces?: number }[] = fresh.map((_, i) => ({ new: i, action: "add" }));
  if (existing.length) {
    try {
      const r = await callJson<{ decisions?: typeof decisions }>({
        task: "memory.reconcile",
        role: "fast",
        ctx: { campaignId: from.campaignId || undefined, brandId },
        maxTokens: 300,
        system:
          "You maintain a marketer's saved writing preferences. For each NEW preference decide: " +
          '"skip" if an EXISTING one already says the same thing; "replace" if it changes or contradicts an EXISTING one about the same aspect (give its number in "replaces"); otherwise "add". ' +
          "Preferences about different channels or different aspects are not the same aspect. " +
          'Return JSON {"decisions":[{"new":0,"action":"add|replace|skip","replaces":1}]}.',
        user: `EXISTING:\n${existing.map((m, i) => `${i + 1}. ${m.text}${m.scope && m.scope !== "all" ? ` (${m.scope})` : ""}`).join("\n")}\n\nNEW:\n${fresh.map((t, i) => `${i}. ${t}`).join("\n")}`,
      });
      if (Array.isArray(r.decisions)) decisions = r.decisions;
    } catch (e) {
      // Reconciling is a refinement: if it fails, keep the preference rather than lose it.
      console.warn("memory reconcile failed; adding as new:", (e as Error).message);
    }
  }

  const now = new Date().toISOString();
  fresh.forEach((text, i) => {
    const d = decisions.find((x) => x?.new === i) ?? { new: i, action: "add" as const };
    if (d.action === "skip") return;
    const m: Memory = { id: newId("mem"), brandId, kind: "preference", text, scope: from.scope || "all", origin: from.origin, campaignId: from.campaignId, active: true, createdAt: now };
    const old = d.action === "replace" && d.replaces ? existing[d.replaces - 1] : undefined;
    if (old?.active) {
      old.active = false;
      old.replacedBy = m.id;
      store.saveMemory(old);
      out.replaced.push({ from: old.text, to: text });
    } else out.added.push(text);
    store.addMemory(m);
  });
  return out;
}
