// Scored retrieval test: each question has the document(s) a good answer must come from.
// Reports hit@5 (a right document is in the top 5) and MRR (how high the first right one ranks)
// for keyword search alone vs keyword + meaning search. Half the questions use the marketer's
// own words; half use the brand's exact terms, to check meaning search doesn't hurt those.
// Usage: npx tsx scripts/eval-retrieval.ts            (RRF_K=… to try another merge constant)
import { initStore, store } from "../server/store.js";
import { findPassages, type Lookup } from "../server/context.js";
import { meaningSearchOn, passageVectors } from "../server/embed.js";
import { config } from "../server/config.js";

const CASES: { q: string; want: string[]; words: "marketer" | "brand" }[] = [
  { q: "what can we say about how fast we stop attacks?", want: ["legal/approved-claims-2026.md", "messaging/proof-points.md"], words: "marketer" },
  { q: "is it heavy on servers?", want: ["legal/approved-claims-2026.md", "messaging/proof-points.md", "products/quenchline-overview.md"], words: "marketer" },
  { q: "which compliance badges can we mention?", want: ["legal/certifications-status.md"], words: "marketer" },
  { q: "catch resource leaks before they page anyone", want: ["products/evenburn-overview.md"], words: "marketer" },
  { q: "who do we sell to?", want: ["personas/icp-2026.md", "messaging/messaging-house-2026.md", "guidelines/Brand_Guidelines_2026.md"], words: "marketer" },
  { q: "can I name customers in a post?", want: ["legal/customer-logo-and-quote-policy.md"], words: "marketer" },
  { q: "how much does it cost?", want: ["products/pricing-tiers-2026.md"], words: "marketer" },
  { q: "what's the new thing that isn't out for everyone yet?", want: ["products/leashgate-overview.md", "press/pr-2026-leashgate-early-access.md"], words: "marketer" },
  { q: "how should our posts sound?", want: ["voice/voice-and-tone-2026.md", "guidelines/Brand_Guidelines_2026.md"], words: "marketer" },
  { q: "who are we up against?", want: ["competitive/positioning.md", "competitive/battlecards-internal.md"], words: "marketer" },
  { q: "what do security chiefs care about?", want: ["personas/persona-ciso.md"], words: "marketer" },
  { q: "anything special when we market in Europe?", want: ["legal/regional-rules-eu-uk.md"], words: "marketer" },
  { q: "FedRAMP Moderate authorization status", want: ["legal/certifications-status.md"], words: "brand" },
  { q: "Leashgate early access", want: ["products/leashgate-overview.md", "press/pr-2026-leashgate-early-access.md", "legal/approved-claims-2026.md", "products/release-notes-2026.md"], words: "brand" },
  { q: "SOC 2 Type II", want: ["legal/certifications-status.md", "legal/approved-claims-2026.md"], words: "brand" },
  { q: "median containment 38 seconds", want: ["legal/approved-claims-2026.md", "messaging/proof-points.md"], words: "brand" },
  { q: "product name capitalization", want: ["style/capitalization-product-names.md"], words: "brand" },
  { q: "customer logo and quote policy", want: ["legal/customer-logo-and-quote-policy.md"], words: "brand" },
];

await initStore();
const brand = store.brands().find((b) => b.name === "Wickhold" && b.kernel)!;
if (!meaningSearchOn()) throw new Error("Meaning search isn't configured (EMBED_API_KEY or OPENAI_API_KEY).");
await passageVectors(brand);
const strip = (p: string) => p.replace(/^brand\//, "");

async function score(lookup: Lookup) {
  const rows = [];
  for (const c of CASES) {
    const got = (await findPassages(brand, c.q, 5, lookup)).map((x) => strip(x.chunk.doc));
    const rank = got.findIndex((d) => c.want.includes(d));
    rows.push({ ...c, rank });
  }
  const sum = (words?: string) => {
    const r = rows.filter((x) => !words || x.words === words);
    return { hit: r.filter((x) => x.rank >= 0).length, n: r.length, mrr: r.reduce((a, x) => a + (x.rank >= 0 ? 1 / (x.rank + 1) : 0), 0) / r.length };
  };
  return { rows, all: sum(), marketer: sum("marketer"), brand: sum("brand") };
}

const exact = await score({ mode: "exact" });
const hybrid = await score({ mode: "meaning" });
console.log(`${brand.name} · ${config.embed.model} · RRF_K=${process.env.RRF_K ?? 10}\n`);
console.log("question".padEnd(56), "keyword", "hybrid");
exact.rows.forEach((r, i) => {
  const h = hybrid.rows[i].rank;
  const f = (n: number) => (n < 0 ? "  miss" : `  #${n + 1}  `);
  console.log(`${(r.words === "brand" ? "[brand words] " : "") + r.q}`.slice(0, 56).padEnd(56), f(r.rank), " ", f(h));
});
const line = (name: string, s: { hit: number; n: number; mrr: number }) => `${name}: ${s.hit}/${s.n} found, MRR ${s.mrr.toFixed(2)}`;
console.log(`\nKeyword only   · ${line("marketer's words", exact.marketer)} · ${line("brand's words", exact.brand)}`);
console.log(`Keyword+meaning · ${line("marketer's words", hybrid.marketer)} · ${line("brand's words", hybrid.brand)}`);
