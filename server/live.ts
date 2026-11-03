import { EventEmitter } from "node:events";

/**
 * Live events per campaign, sent to the browser over Server-Sent Events:
 *  - "delta": text being generated right now (the agent's reply, or an asset being written),
 *  - "step": a tool the agent started or finished (shown as a step in the chat),
 *  - "changed": the campaign was saved; the client refetches it.
 * In-memory and best-effort: if nobody is listening, events are simply dropped.
 */
export type LiveEvent =
  | { type: "delta"; key: string; text: string }
  | { type: "step"; id: string; label: string; status: "running" | "done" | "failed"; detail?: string }
  | { type: "changed" };

const bus = new EventEmitter();
bus.setMaxListeners(500);

export const emit = (campaignId: string, e: LiveEvent) => bus.emit(campaignId, e);
export function subscribe(campaignId: string, fn: (e: LiveEvent) => void) {
  bus.on(campaignId, fn);
  return () => bus.off(campaignId, fn);
}

/**
 * The value of a string field from JSON that is still being written, e.g. the "reply" while the
 * model is mid-sentence. Handles escapes; returns null until the field has started.
 */
export function partialField(json: string, field: string): string | null {
  const m = new RegExp(`"${field}"\\s*:\\s*"`).exec(json);
  if (!m) return null;
  let out = "";
  for (let i = m.index + m[0].length; i < json.length; i++) {
    const ch = json[i];
    if (ch === "\\") {
      const next = json[i + 1];
      if (next === undefined) break;
      out += next === "n" ? "\n" : next === "t" ? "\t" : next === "u" ? String.fromCharCode(parseInt(json.slice(i + 2, i + 6), 16) || 32) : next;
      i += next === "u" ? 5 : 1;
    } else if (ch === '"') break;
    else out += ch;
  }
  return out;
}

/** Throttle delta events (a token at a time is more than the UI needs). */
export function deltaSender(campaignId: string, key: string, field: string | string[], everyMs = 60) {
  let last = 0, lastText = "";
  const fields = Array.isArray(field) ? field : [field];
  return (soFar: string) => {
    const now = Date.now();
    if (now - last < everyMs) return;
    const text = fields.map((f) => partialField(soFar, f)).find((x) => x !== null);
    if (text == null || text === lastText) return;
    last = now;
    lastText = text;
    emit(campaignId, { type: "delta", key, text });
  };
}
