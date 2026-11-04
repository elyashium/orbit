/**
 * Speech key terms: every compiled brand's terms must be accepted by Sarvam (no commas or
 * semicolons inside an item). With an audio file argument and SARVAM_API_KEY set, it also runs
 * a live transcription with those terms.
 *
 *   npx tsx scripts/test-speech.ts [clip.wav]
 */
import { readFileSync } from "node:fs";
import { keyTerms, sttEnabled, transcribe } from "../server/speech.js";
import { initStore, store } from "../server/store.js";
import type { Brand } from "../shared/types.js";

let failed = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) failed++;
};

// A brand name and brief that previously broke dictation.
const fake = { kernel: { brandName: "Acme, Inc.", brief: "We sell **Quenchline**; also **Flow; Pro** and **x**." } } as unknown as Brand;
const t = keyTerms(fake);
check(JSON.stringify(t) === JSON.stringify(["Acme", "Inc.", "Quenchline", "Flow", "Pro"]), `splits on commas and semicolons → ${JSON.stringify(t)}`);
check(keyTerms(null).length === 0, "no brand → no terms");

initStore();
for (const b of store.brands().filter((x) => x.kernel)) {
  const terms = keyTerms(b);
  check(terms.every((x) => !/[,;]/.test(x)), `${b.name}: ${terms.length} terms, none with , or ;`);
}

const clip = process.argv[2];
if (clip && sttEnabled()) {
  const brand = store.brands().find((x) => x.kernel) ?? null;
  const { text } = await transcribe(readFileSync(clip), "audio/wav", brand);
  check(text.length > 0, `live transcription with ${brand?.name ?? "no brand"}'s terms: "${text}"`);
}

if (failed) process.exit(1);
