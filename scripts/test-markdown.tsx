// Renders every brand document with the app's Markdown component; reports any that are slow or throw.
// Usage: npx tsx scripts/test-markdown.tsx [folder]
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
void React;
import { Markdown } from "../src/components/Markdown";

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
const files = walk(process.argv[2] ?? "candidate/brand").filter((f) => /\.md$/.test(f));
for (const f of files) {
  const t0 = Date.now();
  console.log("…", f);
  renderToStaticMarkup(<Markdown text={readFileSync(f, "utf8")} />);
  if (Date.now() - t0 > 200) console.log("slow:", f, Date.now() - t0, "ms");
}
console.log("rendered", files.length, "documents");
