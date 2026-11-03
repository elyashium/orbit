// Re-runs the code checks over the latest campaign's assets (no model calls). Usage: npx tsx scripts/check-figures.ts
import { initStore, store } from "../server/store.js";
await initStore();
import { lintDeterministic } from "../server/context.js";
const c = store.campaigns().at(-1)!;
const brand = store.brand(c.brandId)!;
for (const a of c.assets) {
  const rev = a.revisions.at(-1);
  if (!rev) continue;
  const issues = lintDeterministic(brand, a.planned, rev.content, { brief: c.brief, verified: "" }).filter((i) => /figure/i.test(i.rule));
  console.log(a.planned.label, "→", issues.map((i) => i.message).join(" | ") || "no unsupported figures");
}
