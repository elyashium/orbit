// Keyword search vs keyword + meaning search, on questions phrased the way a marketer would ask
// them (not in the brand's own words). For each question: the passages each mode returns, and
// which search found them. Needs meaning search configured (EMBED_* or OPENAI_API_KEY).
// Usage: npx tsx scripts/compare-retrieval.ts ["your question" ...]
import { initStore, store } from "../server/store.js";
import { findPassages } from "../server/context.js";
import { meaningSearchOn, passageVectors } from "../server/embed.js";
import { config } from "../server/config.js";

await initStore();
const brand = store.brands().find((b) => b.name === "Wickhold" && b.kernel) ?? store.brands().find((b) => b.kernel)!;
if (!meaningSearchOn()) {
  console.log("Meaning search isn't configured (set EMBED_API_KEY or OPENAI_API_KEY).");
  process.exit(1);
}
console.log(`Brand: ${brand.name} · ${store.chunks(brand.id).length} passages · ${config.embed.model} via ${config.embed.baseUrl}`);
const t = Date.now();
await passageVectors(brand);
console.log(`Passage vectors ready in ${Date.now() - t} ms\n`);

const questions = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "what can we say about how fast we stop attacks?",
      "is it heavy on servers?",
      "which compliance badges can we mention?",
      "catch resource leaks before they page anyone",
      "who do we sell to?",
      "can I name customers in a post?",
    ];

let changed = 0;
for (const q of questions) {
  const exact = await findPassages(brand, q, 5, { mode: "exact" });
  const hybrid = await findPassages(brand, q, 5, { mode: "meaning" });
  const ids = new Set(exact.map((x) => x.chunk.id));
  const added = hybrid.filter((x) => !ids.has(x.chunk.id));
  if (added.length) changed++;
  console.log(`Q: ${q}`);
  console.log(`  keyword only:`);
  for (const x of exact) console.log(`    · ${x.chunk.doc} › ${x.chunk.heading.slice(0, 60)}`);
  if (!exact.length) console.log("    (nothing)");
  console.log(`  keyword + meaning:`);
  for (const x of hybrid) console.log(`    ${ids.has(x.chunk.id) ? "·" : "+"} ${x.chunk.doc} › ${x.chunk.heading.slice(0, 60)}  [${x.from.join(" + ")}]`);
  console.log();
}
console.log(`Meaning search changed the passages for ${changed} of ${questions.length} questions (+ = only found by meaning).`);
