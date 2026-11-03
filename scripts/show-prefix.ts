// Prints the brand prefix every prompt starts with, and its size. Usage: npx tsx scripts/show-prefix.ts
import { initStore, store } from "../server/store.js";
await initStore();
import { brandPrefix } from "../server/context.js";
import { estimateTokens } from "../server/llm.js";
const brand = store.brands()[0];
const p = brandPrefix(brand);
console.log(p);
console.log(`\n--- ${estimateTokens(p)} tokens (estimated); digest: ${brand.kernel?.digest ? "yes" : "no"}`);
