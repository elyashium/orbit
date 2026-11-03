import { authEnabled, supabaseAdmin } from "./auth.js";

/**
 * Durable storage for user data when accounts are on: one Postgres table (`orbit_records`) with
 * a row per brand, campaign or memory, owned by a user and protected by row-level security.
 *
 * The server keeps working data in memory and writes through. Saves to the same record within a
 * short window are coalesced (a campaign is saved many times while it is being written), so the
 * database sees the latest state without a write per status change. Failures are retried and
 * logged; they never block the user's request.
 */

export type Kind = "brand" | "campaign" | "memory";
interface Row { kind: Kind; id: string; owner_id: string; data: unknown; updated_at: string }

const TABLE = "orbit_records";
const pending = new Map<string, { row: Row | null; kind: Kind; id: string; timer: NodeJS.Timeout }>();

async function flush(key: string, attempt = 1) {
  const p = pending.get(key);
  if (!p) return;
  pending.delete(key);
  const q = p.row
    ? supabaseAdmin().from(TABLE).upsert(p.row, { onConflict: "kind,id" })
    : supabaseAdmin().from(TABLE).delete().eq("kind", p.kind).eq("id", p.id);
  const { error } = await q;
  if (error) {
    console.error(`persist ${key} (attempt ${attempt}):`, error.message);
    if (attempt < 4 && !pending.has(key)) {
      pending.set(key, { ...p, timer: setTimeout(() => void flush(key, attempt + 1), 1000 * 2 ** attempt) });
    }
  }
}

function schedule(kind: Kind, id: string, row: Row | null) {
  if (!authEnabled()) return;
  const key = `${kind}:${id}`;
  const prev = pending.get(key);
  if (prev) clearTimeout(prev.timer);
  pending.set(key, { row, kind, id, timer: setTimeout(() => void flush(key), row ? 400 : 0) });
}

export function persist(kind: Kind, id: string, ownerId: string, data: unknown) {
  // structuredClone: the in-memory object keeps changing while the write is pending.
  schedule(kind, id, { kind, id, owner_id: ownerId, data: structuredClone(data), updated_at: new Date().toISOString() });
}
export const unpersist = (kind: Kind, id: string) => schedule(kind, id, null);

/** Load every record at startup (single server instance; see DEPLOY.md for scaling notes). */
export async function loadAll(): Promise<Record<Kind, unknown[]>> {
  const out: Record<Kind, unknown[]> = { brand: [], campaign: [], memory: [] };
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabaseAdmin().from(TABLE).select("kind,data").range(from, from + pageSize - 1);
    if (error) throw new Error(`Could not load data from Supabase: ${error.message}. Did you run supabase/migrations/001_orbit.sql?`);
    for (const r of data ?? []) out[r.kind as Kind]?.push(r.data);
    if (!data || data.length < pageSize) break;
  }
  return out;
}

/** Wait for queued writes (used on shutdown). */
export async function drain() {
  await Promise.all([...pending.keys()].map((k) => {
    clearTimeout(pending.get(k)!.timer);
    return flush(k);
  }));
}
