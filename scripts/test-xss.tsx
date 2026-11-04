// Offline: hostile text in model output, brand documents or chat can't run script in the app.
// Renders every asset preview, a brand document and a chat message with attack strings and checks
// the HTML. Usage: npx tsx scripts/test-xss.tsx
import React from "react";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { AssetPreview } from "../src/components/Previews.js";
import { Markdown } from "../src/components/Markdown.js";
import type { AssetContent, Kernel, PlannedAsset } from "../shared/types.js";

const ATTACKS = [
  `<script>alert(1)</script>`,
  `<img src=x onerror=alert(1)>`,
  `<svg onload=alert(1)>`,
  `[click](javascript:alert(1))`,
  `[click](JaVaScRiPt:alert(1))`,
  `[click](data:text/html,<script>alert(1)</script>)`,
  `![x](javascript:alert(1))`,
  `<a href="javascript:alert(1)">x</a>`,
  `<iframe src="https://evil.example"></iframe>`,
  `" onmouseover="alert(1)`,
];
const BAD = [/<script/i, /<[^>]*\son\w+=/i, /href="\s*(javascript|data|vbscript):/i, /src="\s*javascript:/i, /<iframe/i, /<svg/i];

let failed = 0;
const check = (name: string, html: string) => {
  // Event handlers only count as real attributes, not as escaped text inside another attribute's value.
  const tagsOnly = html.replace(/="[^"]*"/g, '=""');
  const hit = BAD.find((re) => (re.source.includes("on\\w+") ? re.test(tagsOnly) : re.test(html)));
  if (hit) {
    failed++;
    console.log(`✗ ${name}: ${hit} in …${html.slice(Math.max(0, html.search(hit) - 60), html.search(hit) + 80)}…`);
  }
};

const kernel = { palette: [], fonts: [], brandName: "Acme" } as unknown as Kernel;
const kinds: [PlannedAsset["platform"], PlannedAsset["kind"]][] = [["linkedin", "social"], ["x", "social"], ["email", "email"], ["blog", "blog"], ["landing", "landing"]];
for (const attack of ATTACKS) {
  for (const [platform, kind] of kinds) {
    const content: AssetContent = {
      text: attack, subject: attack, preheader: attack, body: attack, ctaLabel: attack, ctaUrl: attack.includes("javascript") ? "javascript:alert(1)" : attack,
      title: attack, dek: attack, metaDescription: attack, headline: attack, subhead: attack, altText: attack,
      sections: [{ heading: attack, body: attack }], faq: [{ q: attack, a: attack }],
    } as unknown as AssetContent;
    const planned = { id: "a", label: "Test", platform, kind, author: "Acme", audience: "x", purpose: "x", keyMessages: [], publishDate: "2027-01-01" } as unknown as PlannedAsset;
    check(`${platform} preview with ${attack.slice(0, 30)}`, renderToStaticMarkup(<AssetPreview planned={planned} content={content} kernel={kernel} imageUrl="/img.png" />));
  }
  check(`document with ${attack.slice(0, 30)}`, renderToStaticMarkup(<Markdown text={`# Doc\n\n${attack}\n\nMore ${attack}`} />));
  check(`chat with ${attack.slice(0, 30)}`, renderToStaticMarkup(<Markdown text={attack} variant="chat" />));
}
// Ordinary links still work.
const ok = renderToStaticMarkup(<Markdown text="[Docs](https://example.com/docs) and [mail](mailto:a@b.co)" />);
assert.match(ok, /href="https:\/\/example.com\/docs"/);
assert.match(ok, /href="mailto:a@b.co"/);
console.log(failed ? `\n${failed} unsafe renderings` : `PASS: ${ATTACKS.length} attacks × (5 previews + document + chat) render safely; ordinary links still work`);
process.exit(failed ? 1 : 0);
