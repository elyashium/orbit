import {
  BaseStore,
  type GetOperation,
  type Item,
  type ListNamespacesOperation,
  type Operation,
  type OperationResults,
  type PutOperation,
  type SearchItem,
  type SearchOperation,
} from "@langchain/langgraph-checkpoint";
import { sqlite } from "./sqlite.js";

/**
 * LangGraph's long-term memory store, on SQLite. Items live under namespaces, the way LangGraph
 * organises memory across threads:
 *   ["memories", "you"]                    your preferences, for every brand
 *   ["memories", "brand", brandId]         one brand's preferences, samples and exceptions
 *   ["memories", "campaign", campaignId]   notes for one campaign
 *   ["digests", brandId]                   what each finished campaign taught
 *   ["events", memoryId]                   the change log of one memory
 *
 * Graph nodes use the async LangGraph API (get/put/search). The rest of the server builds prompts
 * synchronously, so the same operations are also available as *Sync methods on one connection.
 */
const SEP = "␟"; // a separator no id or label contains

type Row = { prefix: string; key: string; value: string; created_at: string; updated_at: string };

const toItem = (r: Row): Item => ({
  namespace: r.prefix.split(SEP),
  key: r.key,
  value: JSON.parse(r.value),
  createdAt: new Date(r.created_at),
  updatedAt: new Date(r.updated_at),
});

/** Plain word overlap, for ranking items against a query (memory is small; no embeddings needed). */
function score(query: string, value: Record<string, unknown>): number {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  const q = words(query);
  if (!q.size) return 0;
  const v = words(JSON.stringify(value));
  let hit = 0;
  for (const w of q) if (v.has(w)) hit++;
  return hit / Math.sqrt(q.size * Math.max(1, v.size));
}

export class SqliteStore extends BaseStore {
  private ready = false;

  private setup() {
    if (this.ready) return;
    sqlite().exec(`
      CREATE TABLE IF NOT EXISTS store (
        prefix TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (prefix, key));
      CREATE INDEX IF NOT EXISTS store_key ON store (key);`);
    this.ready = true;
  }

  getSync(namespace: string[], key: string): Item | null {
    this.setup();
    const r = sqlite().prepare("SELECT * FROM store WHERE prefix = ? AND key = ?").get(namespace.join(SEP), key) as Row | undefined;
    return r ? toItem(r) : null;
  }

  /** Find an item by key anywhere under a namespace prefix (memory ids are unique). */
  findSync(prefix: string[], key: string): Item | null {
    this.setup();
    const p = prefix.join(SEP);
    const r = sqlite().prepare("SELECT * FROM store WHERE key = ? AND (prefix = ? OR prefix LIKE ?)").get(key, p, `${p}${SEP}%`) as Row | undefined;
    return r ? toItem(r) : null;
  }

  putSync(namespace: string[], key: string, value: Record<string, unknown> | null) {
    this.setup();
    const prefix = namespace.join(SEP);
    if (value === null) {
      sqlite().prepare("DELETE FROM store WHERE prefix = ? AND key = ?").run(prefix, key);
      return;
    }
    const now = new Date().toISOString();
    sqlite()
      .prepare(
        "INSERT INTO store (prefix, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (prefix, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .run(prefix, key, JSON.stringify(value), now, now);
  }

  searchSync(namespacePrefix: string[], opts: { filter?: Record<string, unknown>; query?: string; limit?: number; offset?: number } = {}): SearchItem[] {
    this.setup();
    const p = namespacePrefix.join(SEP);
    const rows = (p
      ? sqlite().prepare("SELECT * FROM store WHERE prefix = ? OR prefix LIKE ? ORDER BY created_at").all(p, `${p}${SEP}%`)
      : sqlite().prepare("SELECT * FROM store ORDER BY created_at").all()) as Row[];
    let items: SearchItem[] = rows.map(toItem);
    if (opts.filter) items = items.filter((it) => Object.entries(opts.filter!).every(([k, v]) => it.value[k] === v));
    if (opts.query) items = items.map((it) => ({ ...it, score: score(opts.query!, it.value) })).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const offset = opts.offset ?? 0;
    return items.slice(offset, opts.limit ? offset + opts.limit : undefined);
  }

  listNamespacesSync(op: ListNamespacesOperation): string[][] {
    this.setup();
    const all = (sqlite().prepare("SELECT DISTINCT prefix FROM store").all() as { prefix: string }[]).map((r) => r.prefix.split(SEP));
    const matches = (ns: string[]) =>
      (op.matchConditions ?? []).every((c) => {
        const path = c.path;
        const part = c.matchType === "prefix" ? ns.slice(0, path.length) : ns.slice(-path.length);
        return part.length === path.length && path.every((x, i) => x === "*" || x === part[i]);
      });
    const out = all.filter(matches).map((ns) => (op.maxDepth ? ns.slice(0, op.maxDepth) : ns));
    const unique = [...new Map(out.map((ns) => [ns.join(SEP), ns])).values()];
    return unique.slice(op.offset, op.offset + op.limit);
  }

  async batch<Op extends Operation[]>(operations: Op): Promise<OperationResults<Op>> {
    return operations.map((op) => {
      if ("namespacePrefix" in op) {
        const s = op as SearchOperation;
        return this.searchSync(s.namespacePrefix, s);
      }
      if ("value" in op) {
        const p = op as PutOperation;
        return this.putSync(p.namespace, p.key, p.value);
      }
      if ("key" in op) {
        const g = op as GetOperation;
        return this.getSync(g.namespace, g.key);
      }
      return this.listNamespacesSync(op as ListNamespacesOperation);
    }) as OperationResults<Op>;
  }
}

export const memoryStore = new SqliteStore();
