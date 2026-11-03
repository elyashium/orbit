// Builds a small brand folder that looks nothing like the sample: a PDF guide, an HTML page, a loose
// .txt note, and images with no metadata file. Usage: node scripts/make-test-brand.mjs <folder>
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const T = process.argv[2] ?? ".data/testbrand-src";
rmSync(T, { recursive: true, force: true });
mkdirSync(path.join(T, "docs"), { recursive: true });
mkdirSync(path.join(T, "assets"), { recursive: true });

// A minimal, valid two-page PDF (text objects + a correct xref table).
const pages = [
  "Northwind Coffee Brand Guide. Voice: warm, plain, never snobby. Always say Northwind Coffee, never NW Coffee.",
  "Approved claims: Roasted within 48 hours of shipping. Banned claim: the best coffee in the world. LinkedIn posts max 120 words.",
];
const objs = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
];
pages.forEach((p, i) => {
  // Wrap like a real document: one long line would run off the page, and PDF readers drop off-page text.
  const lines = p.replace(/[()\\]/g, "").match(/.{1,80}(\s|$)/g).map((l) => l.trim());
  const stream = `BT /F1 11 Tf 14 TL 40 760 Td ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
  objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
  objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
});
let pdf = "%PDF-1.4\n";
const offsets = [];
objs.forEach((o, i) => {
  offsets.push(pdf.length);
  pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
});
const xref = pdf.length;
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
writeFileSync(path.join(T, "docs", "brand-guide.pdf"), pdf, "latin1");

writeFileSync(path.join(T, "docs", "email-rules.html"), `<html><head><style>p{color:red}</style></head><body>
<h1>Email rules</h1><p>Subject lines under 45 characters.</p>
<ul><li>No exclamation marks in subject lines</li><li>Sign off as the roaster, by first name</li></ul>
<script>track()</script></body></html>`);
writeFileSync(path.join(T, "social notes.txt"), "Our social voice is friendly. Do not use hashtags on LinkedIn. Mention the 48 hour roast promise often.\n");

const imgs = readdirSync("candidate/images").filter((f) => /\.jpe?g$/i.test(f)).slice(0, 3);
["barista-pouring-latte.jpg", "old-logo-2019.jpg", "cafe-interior.jpg"].forEach((name, i) => copyFileSync(path.join("candidate/images", imgs[i]), path.join(T, "assets", name)));
console.log("test brand written to", T);
