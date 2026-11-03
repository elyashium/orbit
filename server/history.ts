import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/**
 * Version history for JSON documents: every version stores a forward diff and its inverse, and a
 * full snapshot (keyframe) is kept at version 1 and every KEYFRAME_EVERY versions after that.
 *
 * Reaching version N picks the cheapest route, counted in patches applied:
 *   - from the nearest keyframe at or below N, applying forward diffs (v100 → v53: keyframe 50 + 3),
 *   - from the nearest keyframe above N, applying inverse diffs (keyframe 60 − 7),
 *   - from a recently rebuilt version held in memory (the head is always there).
 * Each version records the hash of its full document, so a rebuilt version is verified, and a
 * broken chain is detected instead of silently returning wrong content.
 *
 * Storage is append-only JSONL. Restoring an old version never rewrites history; it appends a new
 * version whose content equals the old one.
 */

export const KEYFRAME_EVERY = 10;
/** Also take a keyframe early when the diffs since the last one outgrow half the document. */
const KEYFRAME_IF_PATCHES_EXCEED = 0.5;
const LRU_SIZE = 6;

// ---------------------------------------------------------------- diff / patch

export type Path = (string | number)[];
export type Op =
  | { op: "set"; path: Path; value: unknown }
  | { op: "del"; path: Path }
  | { op: "splice"; path: Path; index: number; remove: number; insert: unknown[] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** JSON with sorted keys, so equal documents always hash the same. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export const hashDoc = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex").slice(0, 16);

/**
 * Structural diff from a to b. Returns forward ops and inverse ops (apply inverse to b to get a).
 * Arrays are diffed by longest common subsequence, so inserting one rule into a list of 478 is one
 * small splice rather than 478 changed positions.
 */
export function diff(a: unknown, b: unknown): { forward: Op[]; inverse: Op[] } {
  const forward: Op[] = [];
  const inverse: Op[] = [];
  walk(a, b, [], forward, inverse);
  return { forward, inverse: inverse.reverse() };
}

function walk(a: unknown, b: unknown, p: Path, fwd: Op[], inv: Op[]) {
  if (a === b) return;
  if (Array.isArray(a) && Array.isArray(b)) return walkArray(a, b, p, fwd, inv);
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const inA = a[k] !== undefined, inB = b[k] !== undefined;
      if (inA && !inB) (fwd.push({ op: "del", path: [...p, k] }), inv.push({ op: "set", path: [...p, k], value: a[k] }));
      else if (!inA && inB) (fwd.push({ op: "set", path: [...p, k], value: b[k] }), inv.push({ op: "del", path: [...p, k] }));
      else if (inA && inB) walk(a[k], b[k], [...p, k], fwd, inv);
    }
    return;
  }
  if (canonical(a) === canonical(b)) return;
  fwd.push({ op: "set", path: p, value: b });
  inv.push({ op: "set", path: p, value: a });
}

function walkArray(a: unknown[], b: unknown[], p: Path, fwd: Op[], inv: Op[]) {
  const ka = a.map(canonical), kb = b.map(canonical);
  let start = 0;
  while (start < a.length && start < b.length && ka[start] === kb[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && ka[endA - 1] === kb[endB - 1]) (endA--, endB--);
  if (start === endA && start === endB) return;

  // Hunks over the differing middle, as [indexInA, removeCount, insertItems].
  const hunks: [number, number, unknown[]][] = [];
  const n = endA - start, m = endB - start;
  if (n * m > 2_000_000) hunks.push([start, n, b.slice(start, endB)]); // too large for LCS: one replacement
  else {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = ka[start + i] === kb[start + j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    let cur: [number, number, unknown[]] | null = null;
    const flush = () => cur && (hunks.push(cur), (cur = null));
    while (i < n || j < m) {
      if (i < n && j < m && ka[start + i] === kb[start + j]) (flush(), i++, j++);
      else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) ((cur ??= [start + i, 0, []])[2].push(b[start + j]), j++);
      else ((cur ??= [start + i, 0, []])[1]++, i++);
    }
    flush();
  }
  // Apply from the highest index down, so each hunk's index is still valid when it runs.
  for (const [index, remove, insert] of hunks.reverse()) {
    if (remove === 1 && insert.length === 1 && isObj(a[index]) && isObj(insert[0])) {
      walk(a[index], insert[0], [...p, index], fwd, inv); // one element changed: diff inside it
      continue;
    }
    fwd.push({ op: "splice", path: p, index, remove, insert });
    inv.push({ op: "splice", path: p, index, remove: insert.length, insert: a.slice(index, index + remove) });
  }
}

/** Apply ops to a document (the input is not modified). */
export function patch<T>(doc: T, ops: Op[]): T {
  const root = { v: structuredClone(doc) as unknown };
  for (const op of ops) {
    const full: Path = ["v", ...op.path];
    let parent: any = root;
    for (const k of full.slice(0, -1)) parent = parent[k];
    const key = full[full.length - 1];
    if (op.op === "set") parent[key] = structuredClone(op.value);
    else if (op.op === "del") Array.isArray(parent) ? parent.splice(Number(key), 1) : delete parent[key];
    else parent[key].splice(op.index, op.remove, ...structuredClone(op.insert));
  }
  return root.v as T;
}

// ---------------------------------------------------------------- the log

export interface VersionRecord {
  v: number;
  at: string;
  label: string;
  hash: string;
  bytes: number; // size of the full document at this version
  forward: Op[];
  inverse: Op[];
  patchBytes: number;
  snapshot?: unknown; // present on keyframes
}

export interface VersionSummary {
  v: number;
  at: string;
  label: string;
  ops: number;
  patchBytes: number;
  bytes: number;
  keyframe: boolean;
}

export interface Materialized<T = unknown> {
  v: number;
  doc: T;
  route: { from: string; steps: number; direction: "forward" | "backward" | "none"; ms: number; verified: boolean };
}

class VersionLog {
  private records: VersionRecord[] = [];
  private cache = new Map<number, unknown>(); // recently rebuilt versions (insertion order = LRU)
  constructor(private file: string) {
    if (existsSync(file))
      this.records = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as VersionRecord);
  }

  get head(): number {
    return this.records.length ? this.records[this.records.length - 1].v : 0;
  }

  private remember(v: number, doc: unknown) {
    this.cache.delete(v);
    this.cache.set(v, doc);
    while (this.cache.size > LRU_SIZE) {
      const oldest = [...this.cache.keys()].find((k) => k !== this.head);
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  /** Append a version if the document changed. Returns the new version number, or null if unchanged. */
  record(live: unknown, label: string): number | null {
    // Work on a copy: the diff ops would otherwise hold references into the caller's document, and a
    // later in-place edit there (a rule's text) would silently rewrite this version in memory.
    const doc = structuredClone(live);
    const hash = hashDoc(doc);
    const last = this.records[this.records.length - 1];
    if (last?.hash === hash) return null;
    const prev = last ? this.materialize(last.v).doc : undefined;
    const { forward, inverse } = last ? diff(prev, doc) : { forward: [], inverse: [] };
    const v = (last?.v ?? 0) + 1;
    const bytes = canonical(doc).length;
    const patchBytes = JSON.stringify(forward).length + JSON.stringify(inverse).length;
    // Keyframe at v1, every KEYFRAME_EVERY versions, or when diffs since the last keyframe got big.
    let sinceKeyframe = 0;
    for (let i = this.records.length - 1; i >= 0 && !this.records[i].snapshot; i--) sinceKeyframe += this.records[i].patchBytes;
    const keyframe = v === 1 || v % KEYFRAME_EVERY === 0 || sinceKeyframe + patchBytes > bytes * KEYFRAME_IF_PATCHES_EXCEED;
    const rec: VersionRecord = { v, at: new Date().toISOString(), label, hash, bytes, forward, inverse, patchBytes, ...(keyframe ? { snapshot: structuredClone(doc) } : {}) };
    this.records.push(rec);
    appendFileSync(this.file, JSON.stringify(rec) + "\n");
    this.remember(v, structuredClone(doc));
    return v;
  }

  /** Rebuild any version by the cheapest route, then verify it against its recorded hash. */
  materialize<T = unknown>(target: number): Materialized<T> {
    const started = performance.now();
    const rec = this.records.find((r) => r.v === target);
    if (!rec) throw Object.assign(new Error(`Version ${target} does not exist`), { status: 404 });
    // Candidate starting points: cached versions and keyframes, each costed by patches to apply.
    const starts: { v: number; doc: () => unknown; from: string }[] = [
      ...[...this.cache.entries()].map(([v, doc]) => ({ v, doc: () => doc, from: v === this.head ? `head v${v} (in memory)` : `v${v} (in memory)` })),
      ...this.records.filter((r) => r.snapshot !== undefined).map((r) => ({ v: r.v, doc: () => r.snapshot, from: `keyframe v${r.v}` })),
    ];
    const best = starts.sort((x, y) => Math.abs(x.v - target) - Math.abs(y.v - target) || (x.from.includes("memory") ? -1 : 1))[0];
    let doc = best.doc();
    const byV = new Map(this.records.map((r) => [r.v, r]));
    if (target > best.v) for (let v = best.v + 1; v <= target; v++) doc = patch(doc, byV.get(v)!.forward);
    else for (let v = best.v; v > target; v--) doc = patch(doc, byV.get(v)!.inverse);
    if (target === best.v) doc = structuredClone(doc);
    const verified = hashDoc(doc) === rec.hash;
    if (!verified) throw new Error(`Version ${target} failed verification (rebuilt from ${best.from}); the history file may be damaged.`);
    this.remember(target, doc);
    return {
      v: target,
      doc: structuredClone(doc) as T,
      route: { from: best.from, steps: Math.abs(target - best.v), direction: target > best.v ? "forward" : target < best.v ? "backward" : "none", ms: +(performance.now() - started).toFixed(2), verified },
    };
  }

  list(): VersionSummary[] {
    return this.records.map((r) => ({ v: r.v, at: r.at, label: r.label, ops: r.forward.length, patchBytes: r.patchBytes, bytes: r.bytes, keyframe: r.snapshot !== undefined }));
  }

  stats() {
    const stored = existsSync(this.file) ? statSync(this.file).size : 0;
    const fullCopies = this.records.reduce((a, r) => a + r.bytes, 0);
    return { versions: this.records.length, keyframes: this.records.filter((r) => r.snapshot !== undefined).length, keyframeEvery: KEYFRAME_EVERY, bytesStored: stored, bytesAsFullCopies: fullCopies };
  }
}

const logs = new Map<string, VersionLog>();
/** The version log for one document (a campaign workspace or a brand kernel). */
export function history(docId: string): VersionLog {
  let log = logs.get(docId);
  if (!log) {
    const dir = path.join(config.dataDir, "history");
    mkdirSync(dir, { recursive: true });
    log = new VersionLog(path.join(dir, `${docId.replace(/[^\w-]/g, "_")}.jsonl`));
    logs.set(docId, log);
  }
  return log;
}
