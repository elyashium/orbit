import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { estimateTokens } from "./llm.js";
import type { Chunk } from "../shared/types.js";

export interface RawDoc {
  path: string; // relative to the brand root, forward slashes
  text: string;
}

export interface FolderScan {
  docs: RawDoc[];
  briefs: RawDoc[];
  metadataFile?: string;
  imagesDir?: string;
}

const TEXT_EXT = new Set([".md", ".markdown", ".mdx", ".txt"]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".data"]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/**
 * Scans a brand folder without assuming its layout. Text files become documents;
 * files inside a folder named like "brief(s)" are offered as sample briefs instead;
 * the JSON/CSV file sitting next to the most images is treated as image metadata.
 */
/** `extra`: documents converted from PDF/Word/HTML (see convert.ts), merged in as if they were Markdown. */
export function scanFolder(root: string, extra: RawDoc[] = []): FolderScan {
  const files = walk(root);
  const rel = (p: string) => path.relative(root, p).replaceAll("\\", "/");
  const docs: RawDoc[] = [];
  const briefs: RawDoc[] = [];
  for (const f of files) {
    if (!TEXT_EXT.has(path.extname(f).toLowerCase())) continue;
    if (statSync(f).size > 2_000_000) continue;
    const doc = { path: rel(f), text: readFileSync(f, "utf8") };
    if (/(^|\/)briefs?\//i.test(doc.path)) briefs.push(doc);
    else if (!/(^|\/)readme\.md$/i.test(doc.path) || doc.path.includes("/")) docs.push(doc);
  }
  for (const doc of extra) (/(^|\/)briefs?\//i.test(doc.path) ? briefs : docs).push(doc);

  // Image metadata: a .json/.csv file in the directory holding the most images.
  const imageDirs = new Map<string, number>();
  for (const f of files) if (IMAGE_EXT.has(path.extname(f).toLowerCase())) imageDirs.set(path.dirname(f), (imageDirs.get(path.dirname(f)) ?? 0) + 1);
  const imagesDir = [...imageDirs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  let metadataFile = imagesDir ? files.find((f) => path.dirname(f) === imagesDir && /\.(json|csv)$/i.test(f)) : undefined;
  // Metadata kept elsewhere (e.g. a root-level images.csv): any JSON/CSV that names several of the images.
  if (imagesDir && !metadataFile) {
    const names = files.filter((f) => IMAGE_EXT.has(path.extname(f).toLowerCase())).map((f) => path.basename(f));
    metadataFile = files.find((f) => {
      if (!/\.(json|csv)$/i.test(f) || statSync(f).size > 5_000_000) return false;
      const text = readFileSync(f, "utf8");
      return names.filter((n) => text.includes(n)).length >= Math.min(3, names.length);
    });
  }
  return { docs, briefs, metadataFile, imagesDir };
}

/** Split markdown along headings into chunks of at most ~400 tokens, keeping tables whole. */
export function chunkDoc(doc: RawDoc): Chunk[] {
  const sections = doc.text.split(/\n(?=#{1,4} )/);
  const chunks: Chunk[] = [];
  for (const section of sections) {
    const heading = section.match(/^#{1,4} (.+)/)?.[1]?.trim() ?? "";
    const blocks = section.split(/\n\s*\n/);
    let buf = "";
    const flush = () => {
      if (buf.trim()) chunks.push({ id: `${doc.path}#${chunks.length}`, doc: doc.path, heading, text: buf.trim() });
      buf = "";
    };
    for (const block of blocks) {
      if (estimateTokens(buf + block) > 400 && buf) flush();
      buf += (buf ? "\n\n" : "") + block;
    }
    flush();
  }
  return chunks;
}

// ---------- BM25 retrieval ----------
const tokenize = (s: string) => s.toLowerCase().match(/[a-z0-9][a-z0-9+%.-]*/g) ?? [];

export class Bm25 {
  private tf: Map<string, number>[];
  private len: number[];
  private avg: number;
  private df = new Map<string, number>();
  constructor(private chunks: Chunk[]) {
    this.tf = chunks.map((c) => {
      const m = new Map<string, number>();
      for (const t of tokenize(`${c.heading} ${c.text}`)) m.set(t, (m.get(t) ?? 0) + 1);
      return m;
    });
    this.len = this.tf.map((m) => [...m.values()].reduce((a, b) => a + b, 0));
    this.avg = this.len.reduce((a, b) => a + b, 0) / Math.max(1, this.len.length);
    for (const m of this.tf) for (const t of m.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
  }
  /**
   * How strongly the best passage matches, per query word. Queries in the brand's own terms
   * ("Leashgate early access", "SOC 2 Type II") score 4-9; questions in the marketer's words
   * ("which compliance badges can we mention?") mostly 1-3. Measured on the sample brand.
   */
  matchStrength(query: string): number {
    const terms = [...new Set(tokenize(query))];
    if (!terms.length) return 0;
    return (this.scored(query, 1)[0]?.s ?? 0) / terms.length;
  }
  /** Top matches with their BM25 scores (for re-ranking by authority and diversity). */
  scored(query: string, k: number, filter?: (c: Chunk) => boolean): { c: Chunk; s: number }[] {
    const N = this.chunks.length;
    const q = [...new Set(tokenize(query))];
    return this.chunks
      .map((c, i) => {
        let s = 0;
        for (const t of q) {
          const f = this.tf[i].get(t);
          if (!f) continue;
          const df = this.df.get(t)!;
          s += Math.log(1 + (N - df + 0.5) / (df + 0.5)) * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * this.len[i]) / this.avg)));
        }
        return { c, s };
      })
      .filter((x) => x.s > 0 && (!filter || filter(x.c)))
      .sort((a, b) => b.s - a.s)
      .slice(0, k);
  }
  search(query: string, k: number, filter?: (c: Chunk) => boolean): Chunk[] {
    const N = this.chunks.length;
    const q = [...new Set(tokenize(query))];
    return this.chunks
      .map((c, i) => {
        let s = 0;
        for (const t of q) {
          const f = this.tf[i].get(t);
          if (!f) continue;
          const df = this.df.get(t)!;
          s += Math.log(1 + (N - df + 0.5) / (df + 0.5)) * ((f * 2.2) / (f + 1.2 * (0.25 + (0.75 * this.len[i]) / this.avg)));
        }
        return { c, s };
      })
      .filter((x) => x.s > 0 && (!filter || filter(x.c)))
      .sort((a, b) => b.s - a.s)
      .slice(0, k)
      .map((x) => x.c);
  }
}
