// Live: look up the eMudhra story the way the agent does (search, read, digest, check quotes).
// Usage: npx tsx scripts/test-web.ts ["question"]
import { initStore, store } from "../server/store.js";
import { researchTopic, webLane } from "../server/web.js";
import type { Campaign } from "../shared/types.js";

await initStore();
const brand = store.brands().find((b) => b.name === "Wickhold" && b.kernel)!;
const c = { id: "test-web", brandId: brand.id, research: [], web: [] } as unknown as Campaign;
const q = process.argv[2] ?? "eMudhra news";
const t = Date.now();
const note = await researchTopic(c, brand, q, { recent: true });
console.log(`${q} → ${Date.now() - t} ms\n`);
console.log("SUMMARY:", note.summary);
console.log("WHEN:", note.when);
console.log("FOR BRAND:", note.forBrand);
console.log("CAUTION:", note.caution);
for (const f of note.facts) console.log(`  ${f.verified ? "✓" : "✗"} ${f.text}  [${f.title}]`);
console.log("\nSOURCES:", note.sources.map((s) => s.url).join("\n  "));
console.log(`\nResearch facts added: ${c.research.length}\n\n${webLane(c)}`);
