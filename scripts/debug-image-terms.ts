// Debug helper: which fact terms would send images back for screening. npx tsx scripts/debug-image-terms.ts
import { store } from "../server/store.js";
const b = store.brands()[0];
const facts = b.kernel!.imageFacts ?? [];
console.log("facts:", facts.length, "images:", b.images.length);
const line = (im: any) => `${im.id} | ${im.type} | ${im.title} | ${im.description} | tags: ${im.tags.join(", ")} | restrictions/rights: ${im.rawRestrictions || "none"}`;
const keyTerms = (s: string) => new Set((s.match(/(?<=[a-z0-9,;:)] )[A-Z][A-Za-z]{2,}/g) ?? []).map((w) => w.toLowerCase()));
const df = new Map<string, number>();
for (const im of b.images) for (const t of keyTerms(line(im))) df.set(t, (df.get(t) ?? 0) + 1);
const terms = [...new Set(facts.flatMap((f) => [...keyTerms(f)]))].filter((t) => (df.get(t) ?? 0) > 0 && (df.get(t) ?? 0) <= Math.max(2, b.images.length * 0.1));
console.log("rare terms shared with images:", terms.map((t) => `${t}(${df.get(t)})`).join(" "));
