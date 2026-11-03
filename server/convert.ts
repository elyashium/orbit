import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { RawDoc } from "./ingest.js";
import { store } from "./store.js";

/**
 * Brand folders in the wild aren't all Markdown. PDFs, Word documents and HTML pages are turned
 * into text here, cached by file content (re-reading a 40-page PDF on every update would be slow).
 * Nothing is written into the person's folder: the text lives in Orbit's cache.
 */

export const BINARY_DOC = /\.(pdf|docx|html?)$/i;
const SKIP = new Set(["node_modules", ".git", ".data"]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".") || SKIP.has(e.name)) return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** Files in the folder that need converting (absolute paths). */
export function binaryDocs(root: string): string[] {
  return walk(root).filter((f) => BINARY_DOC.test(f) && statSync(f).size < 40 * 1024 * 1024);
}

export const fileHash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);

/** Plain-ish Markdown from HTML: headings, lists and paragraphs survive; scripts and styles don't. */
export function htmlToMarkdown(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, "")
    .replace(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n, t) => `\n\n${"#".repeat(Number(n))} ${t.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, t) => `\n- ${t.replace(/<[^>]+>/g, "").trim()}`)
    .replace(/<(br|\/p|\/div|\/tr|\/section|\/article)[^>]*>/gi, "\n")
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function convertOne(file: string): Promise<string> {
  const ext = path.extname(file).toLowerCase();
  const buf = readFileSync(file);
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: false });
    // One section per page keeps passages small and lets citations say which page.
    return (text as string[]).map((t, i) => `## Page ${i + 1}\n\n${t.replace(/[ \t]+/g, " ").trim()}`).join("\n\n");
  }
  if (ext === ".docx") {
    const mammoth = (await import("mammoth")).default;
    const { value } = await mammoth.convertToHtml({ buffer: buf });
    return htmlToMarkdown(value);
  }
  return htmlToMarkdown(buf.toString("utf8"));
}

/**
 * Text versions of every PDF / Word / HTML document in the folder, as documents the rest of the
 * pipeline treats like Markdown. A file that can't be read is reported, not fatal.
 */
export async function convertedDocs(root: string, onError?: (file: string, message: string) => void): Promise<RawDoc[]> {
  const out: RawDoc[] = [];
  for (const file of binaryDocs(root)) {
    const rel = path.relative(root, file).replaceAll("\\", "/");
    const key = `convert:v1:${fileHash(file)}`;
    let text = store.cacheGet<string>(key);
    if (text === undefined) {
      try {
        text = await convertOne(file);
        store.cacheSet(key, text);
      } catch (e) {
        onError?.(rel, (e as Error).message);
        continue;
      }
    }
    const title = path.basename(rel, path.extname(rel)).replace(/[-_]+/g, " ");
    if (text.trim().length > 40) out.push({ path: rel, text: text.startsWith("#") ? text : `# ${title}\n\n${text}` });
  }
  return out;
}
