import { useEffect, useState } from "react";
import type { Trace } from "../../shared/types";
import { api, type Costs, type TraceSummary } from "../api";

const usd = (n: number | null) => (n === null ? "unknown" : `$${n.toFixed(n < 0.01 ? 5 : 4)}`);

/** Every model call: exact request, response, tokens and cost. */
export function Inspector({ campaignId, brandId, refreshKey }: { campaignId?: string; brandId: string; refreshKey: number }) {
  const [scope, setScope] = useState<"campaign" | "brand">(campaignId ? "campaign" : "brand");
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [costs, setCosts] = useState<Costs | null>(null);
  const [open, setOpen] = useState<Trace | null>(null);
  const q = scope === "campaign" && campaignId ? { campaignId } : { brandId };

  useEffect(() => {
    void api.traces(q).then(setTraces);
    void api.costs(q).then(setCosts);
  }, [scope, campaignId, brandId, refreshKey]);

  const messages = (open?.request as { messages?: { role: string; content: string }[] })?.messages ?? [];
  const output = (open?.response as { choices?: { message?: { content?: string } }[] })?.choices?.[0]?.message?.content;

  return (
    <div className="inspector">
      <div className="tabs">
        {campaignId && <button className={scope === "campaign" ? "on" : ""} onClick={() => setScope("campaign")}>This campaign</button>}
        <button className={scope === "brand" ? "on" : ""} onClick={() => setScope("brand")}>Everything for this brand</button>
      </div>

      {costs && (
        <div className="cost-grid">
          <div className="stat"><div className="stat-n">{usd(costs.total.usd)}</div><div>total</div></div>
          <div className="stat"><div className="stat-n">{costs.total.calls}</div><div>model calls</div></div>
          <div className="stat"><div className="stat-n">{(costs.total.input / 1000).toFixed(1)}k</div><div>input tokens</div></div>
          <div className="stat"><div className="stat-n">{costs.total.input ? Math.round((100 * costs.total.cached) / costs.total.input) : 0}%</div><div>cached</div></div>
          <div className="stat"><div className="stat-n">{(costs.total.output / 1000).toFixed(1)}k</div><div>output tokens</div></div>
          <div className="stat" title="Cached input is billed at a fraction of the normal price. Saved = cached tokens × (input price − cached price), minus any cache-write premium."><div className="stat-n">{usd(costs.total.savedUsd)}</div><div>saved by caching</div></div>
          <table className="table small">
            <thead><tr><th>Step</th><th>Calls</th><th>Input</th><th>Cached</th><th>Output</th><th>Cost</th><th>Saved</th></tr></thead>
            <tbody>
              {Object.entries(costs.byTask).map(([k, r]) => (
                <tr key={k}><td>{k}</td><td>{r.calls}</td><td>{r.input}</td><td>{r.cached}</td><td>{r.output}</td><td>{usd(r.usd)}</td><td>{usd(r.savedUsd)}</td></tr>
              ))}
            </tbody>
          </table>
          {costs.research > 0 && <div className="muted small">Web research requests: {costs.research}</div>}
        </div>
      )}

      <div className="trace-layout">
        <div className="trace-list">
          {traces.map((t) => (
            <button key={t.id} className={`trace-row ${open?.id === t.id ? "on" : ""} ${t.ok ? "" : "err"}`} onClick={() => void api.trace(t.id).then(setOpen)}>
              <span className="mono">{t.task}</span>
              <span className="muted small">{t.model.split("/").pop()} · {t.usage.input}→{t.usage.output} tok · {usd(t.costUsd)} · {(t.ms / 1000).toFixed(1)}s</span>
            </button>
          ))}
          {!traces.length && <div className="muted">No calls yet.</div>}
        </div>
        <div className="trace-detail">
          {!open && <div className="placeholder">Select a call to see the exact prompt sent to the model.</div>}
          {open && (
            <>
              <div className="row spread">
                <b>{open.task}</b>
                <span className="muted small">{open.model} · attempt {open.attempt} · {new Date(open.at).toLocaleTimeString()}</span>
              </div>
              {open.error && <div className="panel warn">{open.error}</div>}
              <div className="muted small">Parameters: {JSON.stringify(Object.fromEntries(Object.entries(open.request as object).filter(([k]) => k !== "messages")))}</div>
              {messages.map((m, i) => (
                <div key={i} className="prompt-part">
                  <div className="eyebrow">
                    {m.role}
                    {m.content.startsWith("# BRAND KERNEL") && " · brand kernel — identical on every call for this brand, so the provider can cache it"}
                    {m.content.startsWith("## Marketer's saved preferences") && " · saved memory"}
                    {m.content.startsWith("## CAMPAIGN") && " · campaign context — shared by every asset in this campaign"}
                  </div>
                  <pre>{m.content}</pre>
                </div>
              ))}
              <div className="prompt-part">
                <div className="eyebrow">response · {open.usage.input} in / {open.usage.cached} cached / {open.usage.output} out ({open.usage.reasoning} reasoning) · {usd(open.costUsd)}</div>
                <pre>{output ?? JSON.stringify(open.response, null, 2)}</pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
