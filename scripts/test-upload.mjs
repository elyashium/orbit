// End-to-end upload test, exactly like the browser does it: create a brand, send its files in
// batches, start reading, wait, then print what Orbit understood (health, rules, claims, images).
// Usage: node scripts/test-upload.mjs <folder> [name]
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const API = "http://127.0.0.1:8787/api";
const root = process.argv[2] ?? ".data/testbrand-src";
const name = process.argv[3] ?? path.basename(root);
const H = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
const j = async (method, url, body) => {
  const r = await fetch(API + url, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${d.error}`);
  return d;
};
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));

const brand = await j("POST", "/brands/upload", { name });
const files = walk(root).map((f) => ({ path: path.relative(root, f).replaceAll("\\", "/"), data: readFileSync(f).toString("base64") }));
const { saved } = await j("POST", `/brands/${brand.id}/files`, { files });
console.log(`uploaded ${saved}/${files.length} files to ${brand.id}`);
await j("POST", `/brands/${brand.id}/compile`);
const t0 = Date.now();
let b;
for (;;) {
  await new Promise((r) => setTimeout(r, 3000));
  b = await j("GET", `/brands/${brand.id}`);
  process.stdout.write(`\r${Math.round((Date.now() - t0) / 1000)}s ${b.status} ${b.progress}`.padEnd(120));
  if (b.status === "ready" || b.status === "error") break;
}
console.log(`\n\nRESULT: ${b.status} ${b.error ?? ""}`);
if (b.kernel) {
  const kit = await j("GET", `/brands/${brand.id}/kit`);
  console.log("\nHEALTH:"); for (const h of kit.health) console.log(`  [${h.level}] ${h.title}`);
  console.log("\nDOCS:"); for (const d of b.docs) console.log(`  ${d.tier.padEnd(10)} ${d.path} (${d.role})`);
  console.log("\nRULES:"); for (const r of b.kernel.rules) console.log(`  ${r.channel}/${r.kind}${r.value ? " " + r.value : ""}: ${r.text}`);
  console.log("\nCLAIMS:"); for (const c of b.kernel.claims) console.log(`  ${c.status}: ${c.text}`);
  console.log("\nIMAGES:"); for (const i of b.images) console.log(`  ${i.blocked ? "BLOCKED" : "ok"} ${i.file} ${i.blockReason ?? ""}`);
  console.log(`\nBRAND NAME: ${b.kernel.brandName}\nBRIEF:\n${b.kernel.brief.slice(0, 500)}`);
}
