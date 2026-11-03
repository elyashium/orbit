// Live check that streaming works with the configured provider (one small call).
// Usage: npx tsx scripts/test-stream.ts
import { initStore, store } from "../server/store.js";
import { callJson } from "../server/llm.js";

await initStore();
let deltas = 0, last = "";
const out = await callJson<{ reply: string }>({
  task: "test.stream",
  role: "fast",
  maxTokens: 300,
  system: 'Reply in JSON {"reply": "two short friendly sentences about paper planes"}.',
  user: "Go.",
  onDelta: (soFar) => {
    deltas++;
    last = soFar;
  },
});
const t = store.traces({}).at(-1)!;
console.log({ deltas, finalLength: last.length, reply: out.reply, usage: t.usage, cost: t.costUsd, streamed: (t.response as { streamed?: boolean })?.streamed });
