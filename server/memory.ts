import { existsSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import type { CampaignDigest, Memory, MemoryEvent } from "../shared/types.js";
import { config } from "./config.js";
import { memoryStore as S } from "./graph/store.js";
import { callJson } from "./llm.js";
import { newId } from "./store.js";

/**
 * Orbit's long-term memory, kept in LangGraph's store (see graph/store.ts for the namespaces).
 *
 * Writing follows Mem0's pattern: each new memory is compared with what's already saved and is
 * added, replaces an older one, or is skipped as a repeat. Changing follows Zep's: an old memory is
 * switched off and linked to its replacement, never silently deleted. Every change is logged, so
 * each memory has a history the marketer can read.
 */
const ROOT = ["memories"];

const nsOf = (m: Pick<Memory, "level" | "brandId" | "campaignId">) =>
  m.level === "you" ? ["memories", "you"] : m.level === "brand" ? ["memories", "brand", m.brandId!] : ["memories", "campaign", m.campaignId!];

const now = () => new Date().toISOString();

export function logEvent(memoryId: string, action: MemoryEvent["action"], detail?: string) {
  const e: MemoryEvent = { id: newId("mev"), memoryId, at: now(), action, detail };
  S.putSync(["events", memoryId], e.id, e as unknown as Record<string, unknown>);
}

export const memories = {
  get: (id: string) => S.findSync(ROOT, id)?.value as Memory | undefined,

  /** Everything that applies to a brand: your memories, the brand's, and (optionally) one campaign's notes. */
  list(brandId: string, campaignId?: string): Memory[] {
    const all = [
      ...S.searchSync(["memories", "you"]),
      ...S.searchSync(["memories", "brand", brandId]),
      ...(campaignId ? S.searchSync(["memories", "campaign", campaignId]) : []),
    ];
    return all.map((x) => x.value as Memory);
  },

  /** Save a memory, logging what changed. */
  save(m: Memory, action?: MemoryEvent["action"], detail?: string) {
    m.updatedAt = now();
    S.putSync(nsOf(m), m.id, m as unknown as Record<string, unknown>);
    if (action) logEvent(m.id, action, detail);
  },

  /** Forget for good (only when the marketer asks). The log keeps a record that it existed. */
  remove(id: string) {
    const m = memories.get(id);
    if (!m) return;
    S.putSync(nsOf(m), id, null);
    logEvent(id, "deleted", m.text);
  },

  events: (id: string) => S.searchSync(["events", id]).map((x) => x.value as MemoryEvent),

  /** Campaign notes end with their campaign. */
  dropCampaign(campaignId: string) {
    for (const it of S.searchSync(["memories", "campaign", campaignId])) S.putSync(it.namespace, it.key, null);
  },
};

/**
 * The memories a prompt should carry: yours and the brand's, active, for this channel (or all
 * channels when planning), plus this campaign's notes. Kept in a stable order so the prompt prefix
 * stays cacheable.
 */
export function activeMemories(brandId: string, opts: { platform?: string; campaignId?: string; kinds?: Memory["kind"][] } = {}): Memory[] {
  return memories
    .list(brandId, opts.campaignId)
    .filter((m) => m.status === "active")
    .filter((m) => !opts.kinds || opts.kinds.includes(m.kind))
    .filter((m) => m.kind === "note" || !opts.platform || m.scope === "all" || m.scope === opts.platform)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id)));
}

/** Record that memories were put to use in a campaign (for "hasn't applied in a while"). */
export function markUsed(list: Memory[], campaignId: string) {
  for (const m of list) {
    if (m.kind === "note") continue;
    const u = m.usage ?? { count: 0, campaigns: [] };
    u.count++;
    u.lastUsedAt = now();
    if (!u.campaigns.includes(campaignId)) u.campaigns = [...u.campaigns, campaignId].slice(-20);
    m.usage = u;
    S.putSync(nsOf(m), m.id, m as unknown as Record<string, unknown>);
  }
}

// ---------------------------------------------------------------- writing with reconciliation

export interface Remembered {
  added: string[];
  replaced: { from: string; to: string }[];
}

type Decision = { new: number; action: "add" | "replace" | "skip"; replaces?: number };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Ask a cheap model, for each new item, whether it's new, changes an existing one, or repeats one.
 * If the call fails everything is added: a saved memory is never lost to a failed refinement.
 */
async function reconcile(existing: Memory[], fresh: string[], what: string, ctx: { brandId?: string; campaignId?: string }): Promise<Decision[]> {
  const fallback = fresh.map((_, i) => ({ new: i, action: "add" as const }));
  if (!existing.length) return fallback;
  try {
    const r = await callJson<{ decisions?: Decision[] }>({
      task: "memory.reconcile",
      role: "fast",
      ctx: { campaignId: ctx.campaignId || undefined, brandId: ctx.brandId },
      maxTokens: 300,
      system:
        `You maintain a marketer's saved ${what}. For each NEW item decide: ` +
        '"skip" if an EXISTING one already says the same thing; "replace" if it changes or contradicts an EXISTING one about the same aspect (give its number in "replaces"); otherwise "add". ' +
        "Items about different channels or different aspects are not the same aspect. " +
        'Return JSON {"decisions":[{"new":0,"action":"add|replace|skip","replaces":1}]}.',
      user: `EXISTING:\n${existing.map((m, i) => `${i + 1}. ${m.text}${m.scope !== "all" ? ` (${m.scope})` : ""}`).join("\n")}\n\nNEW:\n${fresh.map((t, i) => `${i}. ${t}`).join("\n")}`,
    });
    return Array.isArray(r.decisions) ? r.decisions : fallback;
  } catch (e) {
    console.warn("memory reconcile failed; adding as new:", (e as Error).message);
    return fallback;
  }
}

function apply(existing: Memory[], fresh: Memory[], decisions: Decision[]): Remembered {
  const out: Remembered = { added: [], replaced: [] };
  fresh.forEach((m, i) => {
    const d = decisions.find((x) => x?.new === i) ?? { new: i, action: "add" as const };
    if (d.action === "skip") return;
    const old = d.action === "replace" && d.replaces ? existing[d.replaces - 1] : undefined;
    memories.save(m, "created", m.origin);
    if (old?.status === "active") {
      old.status = "replaced";
      old.replacedBy = m.id;
      memories.save(old, "replaced", `by "${m.text}"`);
      out.replaced.push({ from: old.text, to: m.text });
    } else out.added.push(m.text);
  });
  return out;
}

const CHANNELS = ["linkedin", "x", "email", "blog", "landing"];

/** Save durable preferences (yours or the brand's), reconciled with what's already remembered. */
export async function rememberPreferences(
  brandId: string,
  items: { text: string; scope?: string; level?: "you" | "brand" }[],
  from: { origin: string; campaignId: string },
): Promise<Remembered> {
  const existing = memories.list(brandId).filter((m) => m.status === "active" && m.kind === "preference");
  const clean = items
    .map((x) => ({ ...x, text: String(x.text ?? "").trim() }))
    .filter((x, i, all) => x.text && all.findIndex((y) => same(y.text, x.text)) === i)
    .filter((x) => !existing.some((m) => same(m.text, x.text)));
  if (!clean.length) return { added: [], replaced: [] };
  const fresh: Memory[] = clean.map((x) => ({
    id: newId("mem"),
    level: x.level === "you" ? "you" : "brand",
    brandId: x.level === "you" ? undefined : brandId,
    campaignId: from.campaignId || undefined,
    kind: "preference",
    text: x.text,
    scope: CHANNELS.includes(String(x.scope)) ? String(x.scope) : "all",
    origin: from.origin,
    status: "active",
    createdAt: now(),
  }));
  return apply(existing, fresh, await reconcile(existing, clean.map((x) => x.text), "writing preferences", { brandId, campaignId: from.campaignId }));
}

/** Save notes that hold for this campaign only ("no pricing", "launch moved to March 10"). */
export async function rememberNotes(brandId: string, campaignId: string, texts: string[], origin: string): Promise<Remembered> {
  const existing = memories.list(brandId, campaignId).filter((m) => m.status === "active" && m.kind === "note");
  const clean = [...new Set(texts.map((t) => String(t ?? "").trim()).filter(Boolean))].filter((t) => !existing.some((m) => same(m.text, t)));
  if (!clean.length) return { added: [], replaced: [] };
  const fresh: Memory[] = clean.map((text) => ({ id: newId("mem"), level: "campaign", brandId, campaignId, kind: "note", text, scope: "all", origin, status: "active", createdAt: now() }));
  return apply(existing, fresh, await reconcile(existing, clean, "notes for one campaign", { brandId, campaignId }));
}

// ---------------------------------------------------------------- campaign digests (episodic memory)

export const digests = {
  get: (brandId: string, campaignId: string) => S.getSync(["digests", brandId], campaignId)?.value as CampaignDigest | undefined,
  put: (d: CampaignDigest) => S.putSync(["digests", d.brandId], d.campaignId, d as unknown as Record<string, unknown>),
  forBrand: (brandId: string) => S.searchSync(["digests", brandId]).map((x) => x.value as CampaignDigest).sort((a, b) => (a.at < b.at ? -1 : 1)),
  /** Past campaigns most like this brief (word overlap), most recent first on ties. */
  relevant(brandId: string, query: string, k: number, exclude?: string): CampaignDigest[] {
    return S.searchSync(["digests", brandId], { query })
      .filter((x) => x.key !== exclude)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (a.value.at < b.value.at ? 1 : -1))
      .slice(0, k)
      .map((x) => x.value as CampaignDigest);
  },
  remove: (brandId: string, campaignId: string) => S.putSync(["digests", brandId], campaignId, null),
};

// ---------------------------------------------------------------- review flags (computed on read)

/**
 * Reasons to look at a memory again, worked out fresh every time memory is listed so they're
 * never out of date: it now clashes with the brand's rules (say, it names a retired product), or a
 * channel preference hasn't applied to any of the last five campaigns. "You keep editing against
 * it" comes from reflection and is stored on the memory.
 */
export function withReview(list: Memory[], ctx: { blocked: { term: string; why: string }[]; recent: CampaignDigest[] }): Memory[] {
  return list.map((m) => {
    if (m.status !== "active" || m.kind === "note") return m;
    const lower = m.text.toLowerCase();
    const clash = ctx.blocked.find((b) => b.term.length > 3 && lower.includes(b.term.toLowerCase()));
    if (clash) return { ...m, review: { kind: "conflict", reason: `Conflicts with the brand's rules: "${clash.term}". ${clash.why}`.slice(0, 240) } };
    if (m.review?.kind === "contested") return m;
    const last = ctx.recent.slice(-5);
    if (m.kind === "preference" && m.scope !== "all" && last.length >= 5 && !last.some((d) => d.channels.includes(m.scope)))
      return { ...m, review: { kind: "stale", reason: `Hasn't applied to your last ${last.length} campaigns: none of them had a ${m.scope} asset.` } };
    return { ...m, review: undefined };
  });
}

// ---------------------------------------------------------------- one-time move from the old JSON file

/** Memories used to live in .data/memories.json. Move them into the store once, then rename the file. */
export function migrateLegacyMemories() {
  const file = path.join(config.dataDir, "memories.json");
  if (!existsSync(file)) return;
  type Legacy = { id: string; brandId: string; text: string; scope?: string; kind?: Memory["kind"]; origin?: string; campaignId?: string; active?: boolean; replacedBy?: string; createdAt?: string };
  const old = JSON.parse(readFileSync(file, "utf8")) as Legacy[];
  for (const x of old) {
    if (memories.get(x.id)) continue;
    const m: Memory = {
      id: x.id,
      level: "brand",
      brandId: x.brandId,
      campaignId: x.campaignId || undefined,
      kind: x.kind ?? "preference",
      text: x.text,
      scope: x.scope || "all",
      origin: x.origin ?? "",
      status: x.active === false ? (x.replacedBy ? "replaced" : "off") : "active",
      replacedBy: x.replacedBy,
      createdAt: x.createdAt ?? now(),
    };
    memories.save(m, "created", "Moved from the old memory file");
  }
  renameSync(file, `${file}.migrated`);
}
