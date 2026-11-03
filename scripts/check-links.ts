// Deterministic check: invented link domains are flagged, the brand's own links pass.
// Usage: npx tsx scripts/check-links.ts
import { initStore, store } from "../server/store.js";
import { lintDeterministic } from "../server/context.js";
await initStore();
const brand = store.brands().find((b) => b.name === "Wickhold")!;
const asset = { id: "t", label: "X 1", kind: "social", platform: "x" } as never;
const run = (text: string) => lintDeterministic(brand, asset, { text } as never, { brief: "", verified: "" }).filter((i) => i.rule === "Unknown link").map((i) => i.message);
const bad = run("Small fires stay small. https://wickhold.com/evenburn");
const good = run("Small fires stay small. https://wickhold.example/containment-report");
console.log("invented:", bad);
console.log("brand link:", good);
if (bad.length !== 1 || good.length) process.exit(1);
console.log("ok");
