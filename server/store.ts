import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { authEnabled, LOCAL_USER } from "./auth.js";
import { config } from "./config.js";
import { loadAll, persist, unpersist } from "./persist.js";
import type { Brand, Campaign, Chunk, Memory, Trace } from "../shared/types.js";
import { recordCampaign } from "./versions.js";
import { emit } from "./live.js";

/**
 * Persistence. User data (brands, campaigns, memories) lives in memory and is written through:
 *  - with accounts on: to Supabase Postgres (one row per record, owned by a user),
 *  - without: to JSON files in .data/ (single-user, local).
 * Machine-side data (compile cache, passages, traces, version history, uploads) stays in .data/.
 */
const dir = config.dataDir;
mkdirSync(dir, { recursive: true });

function load<T>(name: string, fallback: T): T {
  const file = path.join(dir, name);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
}

function save(name: string, value: unknown) {
  const file = path.join(dir, name);
  writeFileSync(file + ".tmp", JSON.stringify(value));
  renameSync(file + ".tmp", file);
}

const db = {
  brands: [] as Brand[],
  campaigns: [] as Campaign[],
  memories: [] as Memory[],
};

const owner = (x: { ownerId?: string }) => x.ownerId ?? LOCAL_USER;

/** Load user data from Supabase (accounts on) or the local JSON files. Call once at startup. */
export async function initStore() {
  if (authEnabled()) {
    const all = await loadAll();
    db.brands = all.brand as Brand[];
    db.campaigns = all.campaign as Campaign[];
    db.memories = all.memory as Memory[];
  } else {
    db.brands = load<Brand[]>("brands.json", []);
    db.campaigns = load<Campaign[]>("campaigns.json", []);
    db.memories = load<Memory[]>("memories.json", []);
  }
  // A campaign that was mid-task when the server stopped can't still be busy.
  for (const c of db.campaigns) if (c.busy) c.busy = undefined;
  for (const b of db.brands) if (b.updating) b.updating = false;
}

function write(kind: "brand" | "campaign" | "memory", item?: Brand | Campaign | Memory) {
  if (authEnabled()) {
    if (item) persist(kind, item.id, owner(item), item);
    return;
  }
  if (kind === "brand") save("brands.json", db.brands);
  if (kind === "campaign") save("campaigns.json", db.campaigns);
  if (kind === "memory") save("memories.json", db.memories);
}

export const store = {
  brands: (ownerId?: string) => db.brands.filter((b) => !ownerId || owner(b) === ownerId || b.id === config.demoBrandId),
  brand: (id: string) => db.brands.find((b) => b.id === id),
  isDeleted: (id: string) => !!db.brands.find((b) => b.id === id)?.ownerId?.startsWith("deleted:"),
  saveBrand(b: Brand) {
    const i = db.brands.findIndex((x) => x.id === b.id);
    // A deleted brand stays deleted: a compile still running for it must not save it back.
    if (i >= 0 && db.brands[i].ownerId?.startsWith("deleted:") && !b.ownerId?.startsWith("deleted:")) return;
    if (i >= 0) db.brands[i] = b;
    else db.brands.push(b);
    write("brand", b);
  },

  campaigns: (brandId?: string, ownerId?: string) => db.campaigns.filter((c) => (!brandId || c.brandId === brandId) && (!ownerId || owner(c) === ownerId)),
  campaign: (id: string) => db.campaigns.find((c) => c.id === id),
  saveCampaign(c: Campaign) {
    const i = db.campaigns.findIndex((x) => x.id === c.id);
    if (i >= 0) db.campaigns[i] = c;
    else db.campaigns.push(c);
    write("campaign", c);
    emit(c.id, { type: "changed" }); // tell any open browser to refresh
    // Version history must never break a save.
    try {
      recordCampaign(c);
    } catch (e) {
      console.error("history:", (e as Error).message);
    }
  },
  deleteCampaign(id: string) {
    db.campaigns = db.campaigns.filter((c) => c.id !== id);
    if (authEnabled()) unpersist("campaign", id);
    else save("campaigns.json", db.campaigns);
  },

  /** Memories for a brand; with an owner, only that person's (a shared demo brand has many users). */
  memories: (brandId: string, ownerId?: string) => db.memories.filter((m) => m.brandId === brandId && (!ownerId || owner(m) === ownerId)),
  memory: (id: string) => db.memories.find((m) => m.id === id),
  saveMemory(m: Memory) {
    write("memory", m);
  },
  addMemory(m: Memory) {
    db.memories.push(m);
    write("memory", m);
  },
  deleteMemory(id: string) {
    db.memories = db.memories.filter((m) => m.id !== id);
    if (authEnabled()) unpersist("memory", id);
    else save("memories.json", db.memories);
  },

  chunks: (brandId: string) => load<Chunk[]>(`chunks-${brandId}.json`, []),
  saveChunks: (brandId: string, chunks: Chunk[]) => save(`chunks-${brandId}.json`, chunks),

  /** Compiler intermediate results, cached by content hash so re-imports are free. */
  cacheGet: <T>(key: string): T | undefined => cache()[key] as T | undefined,
  cacheSet(key: string, value: unknown) {
    cache()[key] = value;
    save("compile-cache.json", cache());
  },

  appendTrace(t: Trace) {
    appendFileSync(path.join(dir, "traces.jsonl"), JSON.stringify(t) + "\n");
  },
  traces(filter: { campaignId?: string; brandId?: string }): Trace[] {
    const file = path.join(dir, "traces.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Trace)
      .filter((t) => (!filter.campaignId || t.campaignId === filter.campaignId) && (!filter.brandId || t.brandId === filter.brandId));
  },
};

// The compile cache is read many times per compile; keep it in memory after the first read.
let cacheData: Record<string, unknown> | null = null;
const cache = () => (cacheData ??= load<Record<string, unknown>>("compile-cache.json", {}));

/** Unguessable ids (they appear in URLs and, with accounts, must not be enumerable). */
export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;
