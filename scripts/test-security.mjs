// Live: attacks on the local API. Path traversal through the image and document routes, requests
// from other websites (cross-site and DNS rebinding), oversized input, and secrets in responses.
// Needs `npm run dev` and a compiled brand. Read-only except a document write it expects to fail.
// Run: node scripts/test-security.mjs [port=8787]
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 8787);
const API = `http://127.0.0.1:${port}/api`;
const OK = { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" };
let failures = 0;
async function check(name, fn) {
  try {
    const note = await fn();
    console.log(`PASS ${name}${note ? ` — ${note}` : ""}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n  ✗ ${e.message}`);
  }
}
/** A raw request, so headers like Host can be set the way an attacker's browser would send them. */
function request(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
const secret = (() => {
  try {
    return readFileSync(".env.local", "utf8").match(/^OPENAI_API_KEY=(.+)$/m)?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
})();
const leaks = (text) => /OPENAI_API_KEY|FIRECRAWL_API_KEY|SARVAM_API_KEY/.test(text) || (secret.length > 10 && text.includes(secret.slice(4, 24)));

const brands = JSON.parse((await request("GET", "/api/brands")).body);
const brand = brands.find((b) => b.status === "ready");
assert.ok(brand, "a compiled brand is needed");

// ---- path traversal
const evil = ["../../.env.local", "..%2F..%2F.env.local", "..\\..\\.env.local", "%2e%2e%2f%2e%2e%2f.env.local", "C:\\Windows\\win.ini", "/etc/passwd", "....//....//.env.local"];
await check("image route never serves files outside the image folder", async () => {
  for (const e of evil) {
    const r = await request("GET", `/api/brands/${brand.id}/images/${encodeURIComponent(e)}`);
    assert.ok(r.status === 404 || r.status === 400, `${e} → ${r.status}`);
    assert.ok(!leaks(r.body) && !/\[fonts\]|root:x:/.test(r.body), `${e} leaked a file`);
  }
});
await check("document route never reads files outside the brand folder", async () => {
  for (const e of [...evil, "../package.json", "brand/../../package.json"]) {
    const r = await request("GET", `/api/brands/${brand.id}/doc?path=${encodeURIComponent(e)}`);
    assert.ok(r.status >= 400, `${e} → ${r.status}: ${r.body.slice(0, 80)}`);
    assert.ok(!leaks(r.body) && !/"dependencies"/.test(r.body), `${e} leaked a file`);
  }
});
await check("document writes can't escape the brand folder", async () => {
  for (const e of ["../../evil.md", "..\\..\\evil.md", "/tmp/evil.md"]) {
    const r = await request("PUT", `/api/brands/${brand.id}/doc`, { headers: OK, body: JSON.stringify({ path: e, text: "pwned" }) });
    assert.ok(r.status >= 400, `${e} → ${r.status}`);
  }
});

// ---- other websites
await check("a cross-site POST (another website in your browser) is refused", async () => {
  const r = await request("POST", "/api/campaigns", { headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: JSON.stringify({ brandId: brand.id, brief: "hi" }) });
  assert.equal(r.status, 403);
});
await check("a 'simple' cross-site POST (text/plain, no preflight) is refused", async () => {
  const r = await request("POST", "/api/campaigns", { headers: { "Content-Type": "text/plain", Origin: "https://evil.example" }, body: JSON.stringify({ brandId: brand.id, brief: "hi" }) });
  assert.equal(r.status, 403);
});
await check("DNS rebinding (a website pointing its own name at 127.0.0.1) can't read your data", async () => {
  // The browser treats it as same-origin, so it sends no Origin header; only the Host gives it away.
  const r = await request("GET", "/api/campaigns", { headers: { Host: "evil.example:8787" } });
  assert.equal(r.status, 403, `GET with Host evil.example → ${r.status}`);
});
await check("no CORS headers that would let another site read responses", async () => {
  const r = await fetch(`${API}/brands`, { headers: { Origin: "https://evil.example" } });
  assert.equal(r.headers.get("access-control-allow-origin"), null);
});

// ---- input size and secrets
await check("an oversized message is refused cleanly", async () => {
  const cs = JSON.parse((await request("GET", `/api/campaigns?brandId=${brand.id}`)).body);
  if (!cs.length) return "skipped (no campaign)";
  const r = await request("POST", `/api/campaigns/${cs[0].id}/messages`, { headers: OK, body: JSON.stringify({ text: "x".repeat(70_000) }) });
  assert.ok(r.status === 413 || r.status === 409, `→ ${r.status}`);
});
await check("a body over the size limit is refused, not crashing the server", async () => {
  const r = await request("POST", "/api/campaigns", { headers: OK, body: JSON.stringify({ brandId: brand.id, brief: "x".repeat(32 * 1024 * 1024) }) }).catch((e) => ({ status: 0, body: e.message }));
  assert.ok(r.status === 413 || r.status === 0, `→ ${r.status}`);
  const alive = await request("GET", "/api/status");
  assert.equal(alive.status, 200, "server stopped answering");
});
await check("no API keys in any API response", async () => {
  const bodies = await Promise.all(["/api/status", "/api/brands", `/api/brands/${brand.id}`, `/api/brands/${brand.id}/kit`, "/api/costs", "/api/traces?limit=50"].map((p) => request("GET", p)));
  for (const [i, r] of bodies.entries()) assert.ok(!leaks(r.body), `response ${i} contains a key`);
});
await check("no API keys written to the trace log", async () => {
  const log = readFileSync(".data/traces.jsonl", "utf8");
  assert.ok(!leaks(log), "the trace log contains a key");
});

console.log(failures ? `${failures} failure(s)` : "All security checks passed");
process.exit(failures ? 1 : 0);
