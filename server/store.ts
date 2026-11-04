import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import type { Brand, Campaign, Chunk, Memory, Trace } from "../shared/types.js";
import { recordCampaign } from "./versions.js";
import { emit } from "./live.js";

/**
 * Persistence: single user, on this machine. Brands, campaigns and memories live in memory and
 * are written through to JSON files in .data/ (atomic rename, so a crash never leaves half a file).
 * Compile cache, passages, traces, version history and uploads sit alongside them.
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

/** Load the local JSON files. Call once at startup. */
export function initStore() {
  db.brands = load<Brand[]>("brands.json", []);
  db.campaigns = load<Campaign[]>("campaigns.json", []);
  db.memories = load<Memory[]>("memories.json", []);
  // Older builds marked a deleted brand with ownerId "deleted:…" and stamped an owner on everything.
  for (const x of [...db.brands, ...db.campaigns, ...db.memories] as { ownerId?: string; deleted?: boolean }[]) {
    if (x.ownerId?.startsWith("deleted:")) x.deleted = true;
    delete x.ownerId;
  }
  // A campaign that was mid-task when the server stopped can't still be busy.
  for (const c of db.campaigns) if (c.busy) c.busy = undefined;
  for (const b of db.brands) if (b.updating) b.updating = false;
}

export const store = {
  /** Brands the user can see (deleted ones are kept on disk but hidden). */
  brands: () => db.brands.filter((b) => !b.deleted),
  brand: (id: string) => db.brands.find((b) => b.id === id && !b.deleted),
  isDeleted: (id: string) => !!db.brands.find((b) => b.id === id)?.deleted,
  saveBrand(b: Brand) {
    const i = db.brands.findIndex((x) => x.id === b.id);
    // A deleted brand stays deleted: a compile still running for it must not save it back.
    if (i >= 0 && db.brands[i].deleted && !b.deleted) return;
    if (i >= 0) db.brands[i] = b;
    else db.brands.push(b);
    save("brands.json", db.brands);
  },

  campaigns: (brandId?: string) => db.campaigns.filter((c) => !brandId || c.brandId === brandId),
  campaign: (id: string) => db.campaigns.find((c) => c.id === id),
  saveCampaign(c: Campaign) {
    const i = db.campaigns.findIndex((x) => x.id === c.id);
    if (i >= 0) db.campaigns[i] = c;
    else db.campaigns.push(c);
    save("campaigns.json", db.campaigns);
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
    save("campaigns.json", db.campaigns);
  },

  memories: (brandId: string) => db.memories.filter((m) => m.brandId === brandId),
  memory: (id: string) => db.memories.find((m) => m.id === id),
  saveMemory(_m: Memory) {
    save("memories.json", db.memories);
  },
  addMemory(m: Memory) {
    db.memories.push(m);
    save("memories.json", db.memories);
  },
  deleteMemory(id: string) {
    db.memories = db.memories.filter((m) => m.id !== id);
    save("memories.json", db.memories);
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
    if (spendData && t.campaignId) addSpend(spendData, t);
  },
  /** Recorded spend for one campaign: known dollars, model calls, and calls whose price is unknown. */
  campaignSpend(campaignId: string) {
    spendData ??= (() => {
      const m = new Map<string, Spend>();
      for (const t of store.traces({})) if (t.campaignId) addSpend(m, t);
      return m;
    })();
    return spendData.get(campaignId) ?? { usd: 0, calls: 0, unknown: 0 };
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

type Spend = { usd: number; calls: number; unknown: number };
let spendData: Map<string, Spend> | null = null;
function addSpend(m: Map<string, Spend>, t: Trace) {
  const s = m.get(t.campaignId!) ?? { usd: 0, calls: 0, unknown: 0 };
  s.calls++;
  if (t.costUsd === null || t.costUsd === undefined) s.unknown++;
  else s.usd += t.costUsd;
  m.set(t.campaignId!, s);
}

// The compile cache is read many times per compile; keep it in memory after the first read.
let cacheData: Record<string, unknown> | null = null;
const cache = () => (cacheData ??= load<Record<string, unknown>>("compile-cache.json", {}));

/** Short random ids (they appear in URLs). */
export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;
