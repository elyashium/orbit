// Converts PDFs / Word / HTML in a folder and shows what the scanner sees (no model calls).
// Usage: npx tsx scripts/test-convert.ts <folder>
import { initStore } from "../server/store.js";
import { convertedDocs } from "../server/convert.js";
import { scanFolder } from "../server/ingest.js";

await initStore();
const root = process.argv[2] ?? ".data/testbrand-src";
const errors: string[] = [];
const extra = await convertedDocs(root, (f, m) => errors.push(`${f}: ${m}`));
const scan = scanFolder(root, extra);
for (const d of scan.docs) console.log(`--- ${d.path} (${d.text.length} chars)\n${d.text.slice(0, 260)}\n`);
console.log("images dir:", scan.imagesDir, "| metadata:", scan.metadataFile ?? "none (file names will be used)");
console.log(errors.length ? `UNREADABLE: ${errors.join("; ")}` : "all files readable");
