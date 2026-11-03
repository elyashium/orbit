// Offline test of the version log (no model calls). Usage: npx tsx scripts/test-history.ts
// Builds 120 versions of a brand-kernel-sized document with random edits, then rebuilds every
// version by the cheapest route and checks it is byte-identical to what was recorded.
import { rmSync } from "node:fs";
import { canonical, diff, history, patch } from "../server/history.js";
import { initStore, store } from "../server/store.js";
await initStore();

const id = "test-history-doc";
rmSync(`.data/history/${id}.jsonl`, { force: true });
const log = history(id);

// Start from the real compiled kernel if there is one, so sizes are realistic.
const brand = store.brands()[0];
let doc: any = brand?.kernel ? structuredClone({ kernel: brand.kernel, docs: brand.docs }) : { kernel: { rules: [], claims: [] }, docs: [] };
const truth: string[] = []; // truth[v - 1] = canonical document at version v
let seed = 7;
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);

for (let v = 1; truth.length < 120; v++) {
  if (v > 1) {
    const r = doc.kernel.rules;
    const kind = rnd(5);
    if (kind === 0 && r.length) r.splice(rnd(r.length), 1); // remove a rule
    else if (kind === 1) r.splice(rnd(r.length + 1), 0, { channel: "linkedin", kind: "style", text: `New rule ${v}`, tier: "playbook", source: { doc: "x.md" } }); // insert
    else if (kind === 2 && r.length) r[rnd(r.length)].text += ` (edited v${v})`; // edit in place
    else if (kind === 3) doc.kernel.brief = `${doc.kernel.brief ?? ""}\nLine ${v}`; // change a string
    else (doc.kernel.claims[rnd(Math.max(1, doc.kernel.claims.length))] ??= {}).status = ["approved", "banned", "expired"][rnd(3)];
  }
  if (log.record(doc, `edit ${v}`) !== null) truth.push(canonical(doc));
}

// Round-trip property on one big diff.
const a = JSON.parse(truth[0]), b = JSON.parse(truth[119]);
const d = diff(a, b);
console.log("diff v1→v120:", d.forward.length, "ops; forward ok:", canonical(patch(a, d.forward)) === truth[119], "· inverse ok:", canonical(patch(b, d.inverse)) === truth[0]);

let bad = 0;
const routes: string[] = [];
for (const target of [53, 1, 100, 59, 61, 120, 7, 99, ...Array.from({ length: 120 }, (_, i) => i + 1)]) {
  const m = log.materialize(target);
  if (canonical(m.doc) !== truth[target - 1]) bad++;
  if (routes.length < 8) routes.push(`v${target}: from ${m.route.from}, ${m.route.steps} ${m.route.direction} step(s), ${m.route.ms} ms`);
}
console.log(routes.join("\n"));
const s = log.stats();
console.log(`\n${s.versions} versions, ${s.keyframes} keyframes · stored ${(s.bytesStored / 1024).toFixed(0)} KB vs ${(s.bytesAsFullCopies / 1024).toFixed(0)} KB as full copies (${Math.round(100 - (100 * s.bytesStored) / s.bytesAsFullCopies)}% less)`);
console.log(bad === 0 ? "ALL VERSIONS REBUILT EXACTLY ✓" : `${bad} MISMATCHES ✗`);
rmSync(`.data/history/${id}.jsonl`, { force: true });
