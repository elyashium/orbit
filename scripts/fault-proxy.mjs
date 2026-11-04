// A fault-injecting proxy in front of an OpenAI-compatible API, for robustness tests.
// Point an Orbit instance at it (LLM_BASE_URL=http://127.0.0.1:8799/v1), then choose a fault:
//   curl -X POST localhost:8799/__fault -d '{"mode":"500","times":2,"model":"gpt-6.1-sol"}'
// Modes: pass, 429, 500, hang (never answers), badjson (200 with unparseable content),
// drop (closes the connection mid-response), nomodel (400 "model does not exist").
// "times" faults the next N matching requests (default 1); "model" limits it to one model.
// GET /__log shows what happened to each request. Usage: node scripts/fault-proxy.mjs [port] [upstream]
import http from "node:http";

const port = Number(process.argv[2] ?? 8799);
const upstream = (process.argv[3] ?? "https://api.openai.com/v1").replace(/\/$/, "");
let fault = { mode: "pass", times: 0, model: "" };
const log = [];

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    if (req.url === "/__fault") {
      fault = { mode: "pass", times: 1, model: "", ...JSON.parse(raw.toString() || "{}") };
      return send(res, 200, fault);
    }
    if (req.url === "/__log") return send(res, 200, log.slice(-200));
    if (req.url === "/__reset") return (log.length = 0), (fault = { mode: "pass", times: 0, model: "" }), send(res, 200, { ok: true });

    let body = {};
    try { body = JSON.parse(raw.toString() || "{}"); } catch {}
    const hit = fault.mode !== "pass" && fault.times > 0 && (!fault.model || body.model === fault.model);
    const mode = hit ? fault.mode : "pass";
    if (hit) fault.times--;
    log.push({ at: new Date().toISOString(), path: req.url, model: body.model, mode });

    if (mode === "429") return send(res, 429, { error: { message: "Rate limit reached (injected)" } }, { "retry-after": "1" });
    if (mode === "500") return send(res, 500, { error: { message: "Internal server error (injected)" } });
    if (mode === "hang") return; // never answer
    if (mode === "nomodel") return send(res, 400, { error: { message: `The model \`${body.model}\` does not exist or you do not have access to it.`, code: "model_not_found" } });
    if (mode === "badjson" && !body.stream)
      return send(res, 200, { choices: [{ message: { role: "assistant", content: "Sure! Here is the JSON you asked for: {not valid" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    if (mode === "drop") return req.socket.destroy();

    // Forward to the real API (streaming passes through as it arrives).
    try {
      const up = await fetch(upstream + req.url.replace(/^\/v1/, ""), {
        method: req.method,
        headers: { Authorization: req.headers.authorization ?? "", "Content-Type": "application/json" },
        body: req.method === "GET" ? undefined : raw,
      });
      res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") ?? "application/json" });
      if (mode === "badjson" && up.body) {
        // Streaming: forward the start, then cut the JSON short.
        const reader = up.body.getReader();
        const first = await reader.read();
        res.end(first.value ? Buffer.from(first.value) : "");
        return;
      }
      if (up.body) for await (const c of up.body) res.write(c);
      res.end();
    } catch (e) {
      send(res, 502, { error: { message: `proxy: ${e.message}` } });
    }
  })
  .listen(port, "127.0.0.1", () => console.log(`fault proxy on ${port} → ${upstream}`));
