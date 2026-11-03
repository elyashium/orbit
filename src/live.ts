import { useEffect, useRef, useState } from "react";
import { accessToken } from "./session";

/**
 * Live connection to one campaign (Server-Sent Events). Gives the text being generated right now
 * (the agent's reply, the plan, each asset) and tells the caller when to refetch.
 */
export interface LiveState {
  deltas: Record<string, string>; // "reply" | "plan" | "asset:<id>" → text so far
  connected: boolean;
  /** Forget streamed text (once the final message has arrived, it shouldn't show twice). */
  reset: (keys?: string[]) => void;
}

export function useLive(campaignId: string | undefined, onChanged: () => void): LiveState {
  const [deltas, setDeltas] = useState<Record<string, string>>({});
  const [connected, setConnected] = useState(false);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  useEffect(() => {
    if (!campaignId) return;
    setDeltas({});
    const token = accessToken();
    const es = new EventSource(`/api/campaigns/${campaignId}/events${token ? `?access_token=${token}` : ""}`);
    let pending: number | undefined;
    // Refetch on (re)connect: anything saved before the connection opened would otherwise be missed.
    es.onopen = () => (setConnected(true), changed.current());
    es.onerror = () => setConnected(false);
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as { type: string; key?: string; text?: string };
      if (e.type === "delta" && e.key) setDeltas((d) => ({ ...d, [e.key!]: e.text ?? "" }));
      if (e.type === "changed" || e.type === "step") {
        // Coalesce bursts of saves into one refetch.
        window.clearTimeout(pending);
        pending = window.setTimeout(() => changed.current(), 120);
      }
    };
    return () => {
      window.clearTimeout(pending);
      es.close();
      setConnected(false);
    };
  }, [campaignId]);

  const reset = (keys?: string[]) => setDeltas((d) => (keys ? Object.fromEntries(Object.entries(d).filter(([k]) => !keys.includes(k))) : {}));
  return { deltas, connected, reset };
}
