import { useEffect, useState } from "react";
import type { Campaign, CampaignStyle } from "../../shared/types";
import { api } from "../api";
import { plannedFace } from "./WorkCards";

/** Plans saved before the server normalised model output can hold objects where text belongs. */
const str = (v: unknown): string =>
  v == null ? "" : typeof v === "string" ? v : typeof v === "object" ? Object.values(v as object).map(str).filter(Boolean).join(" · ") : String(v);

interface Props {
  campaign: Campaign;
  onApprove: (revision: number) => void;
  onStyle: (style: CampaignStyle) => void;
  onRestyle: () => void;
  busy: boolean;
}

const TONES = ["plain-spoken", "confident", "warm", "bold", "technical"];
const PERSPECTIVES = ["brand (we)", "founder (I)", "reader (you)"];
const LENGTHS: CampaignStyle["length"][] = ["tighter", "as planned", "roomier"];

/** How the campaign should sound. Choices are plain words passed to the writer, not hidden settings. */
function StyleControls({ style, onChange, written, onRestyle, busy }: { style: CampaignStyle; onChange: (s: CampaignStyle) => void; written: boolean; onRestyle: () => void; busy: boolean }) {
  const [notes, setNotes] = useState(style.notes ?? "");
  const [creativity, setCreativity] = useState(style.creativity ?? 0.7);
  useEffect(() => {
    setCreativity(style.creativity ?? 0.7);
  }, [style.creativity]);
  const commitCreativity = () => creativity !== (style.creativity ?? 0.7) && onChange({ ...style, creativity });
  useEffect(() => {
    setNotes(style.notes ?? "");
  }, [style.notes]);
  const tone = style.tone ?? "";
  const toggle = (k: keyof CampaignStyle, v: string) => onChange({ ...style, [k]: style[k] === v ? undefined : v });
  return (
    <div className="panel style-panel">
      <div className="row spread">
        <h4>Voice for this campaign</h4>
        {written && <button className="btn" disabled={busy} onClick={onRestyle}>Restyle written assets</button>}
      </div>
      <div className="style-row">
        <span className="muted small">Tone</span>
        <div className="chips">
          {[...new Set([...TONES, ...(tone && !TONES.includes(tone) ? [tone] : [])])].map((t) => (
            <button key={t} disabled={busy} className={`chip ${tone === t ? "on" : ""}`} onClick={() => toggle("tone", t)}>{t}</button>
          ))}
        </div>
      </div>
      <div className="style-row">
        <span className="muted small">Voice</span>
        <div className="chips">
          {PERSPECTIVES.map((p) => <button key={p} disabled={busy} className={`chip ${style.perspective === p ? "on" : ""}`} onClick={() => toggle("perspective", p)}>{p}</button>)}
        </div>
      </div>
      <div className="style-row">
        <span className="muted small">Length</span>
        <div className="chips">
          {LENGTHS.map((l) => <button key={l} disabled={busy} className={`chip ${(style.length ?? "as planned") === l ? "on" : ""}`} onClick={() => onChange({ ...style, length: l === "as planned" ? undefined : l })}>{l}</button>)}
        </div>
      </div>
      <div className="style-row">
        <span className="muted small">Creativity</span>
        <div className="creativity">
          <input type="range" min={0} max={1.2} step={0.1} value={creativity} disabled={busy}
            onChange={(e) => setCreativity(Number(e.target.value))} onMouseUp={commitCreativity} onKeyUp={commitCreativity} onTouchEnd={commitCreativity} />
          <span className="small">{creativity.toFixed(1)} · {creativity <= 0.35 ? "safe: proven brand phrasing" : creativity >= 0.95 ? "bold: fresh angles" : "balanced"}</span>
        </div>
      </div>
      <div className="style-row">
        <span className="muted small">Notes</span>
        <input
          value={notes}
          placeholder="e.g. no jargon in the first line; sound like an engineer, not a vendor"
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => notes !== (style.notes ?? "") && onChange({ ...style, notes })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
      </div>
      <div className="muted small">Creativity sets the writer's temperature (checks and extraction always run at 0, so they stay consistent). Brand rules still win.</div>
    </div>
  );
}

export function PlanView({ campaign, onApprove, onStyle, onRestyle, busy }: Props) {
  const plan = campaign.plans[campaign.plans.length - 1];
  const [estimate, setEstimate] = useState<{ usd: number | null; minutes: number; basis: string } | null>(null);
  useEffect(() => {
    if (plan) void api.estimate(campaign.id).then(setEstimate, () => setEstimate(null));
  }, [campaign.id, plan?.revision]);
  if (!plan) return <div className="placeholder">{campaign.state === "clarifying" ? "Answer the question in chat and the plan will appear here." : "Planning…"}</div>;
  const prev = campaign.plans[campaign.plans.length - 2];
  const prevKeys = new Set(prev?.assets.map((a) => `${a.label}|${a.purpose}|${a.audience}|${a.publishDate}`) ?? []);
  const approved = campaign.approvedRevision === plan.revision;
  const sorted = [...plan.assets].sort((a, b) => (a.publishDate || "9").localeCompare(b.publishDate || "9"));

  const dated = sorted.filter((x) => /^\d{4}-\d{2}-\d{2}/.test(x.publishDate));
  const fmt = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });
  const span = dated.length ? (dated.length > 1 ? `${fmt(dated[0].publishDate)} → ${fmt(dated.at(-1)!.publishDate)}` : fmt(dated[0].publishDate)) : "dates open";
  const channels = [...new Set(plan.assets.map((x) => x.platform))];

  return (
    <div className="plan v2">
      {/* Hero: what this campaign is, at a glance */}
      <section className="plan-hero">
        <div className="plan-hero-main">
          <span className="tag"><span className="tag-dot" />PLAN · REVISION {plan.revision}{approved ? " · APPROVED" : ""}</span>
          <h2>{str(plan.objective) || "Campaign plan"}</h2>
          <p className="plan-summary">{str(plan.summary)}</p>
          <div className="plan-stats">
            <div><b>{plan.assets.length}</b><span>assets</span></div>
            <div><b className="chan-dots">{channels.map((c) => <i key={c} className={`cd cd-${c}`} title={c} />)}</b><span>{channels.length} channel{channels.length === 1 ? "" : "s"}</span></div>
            <div><b>{span}</b><span>publishing</span></div>
            <div><b>{plan.audiences.length || 1}</b><span>{plan.audiences.length === 1 ? "audience" : "audiences"}</span></div>
          </div>
          {plan.success?.metric && (
            <div className="plan-success">
              <span className="ps-label">SUCCESS LOOKS LIKE</span>
              <b>{str(plan.success.metric)}</b>
              <span>{str(plan.success.target)}{plan.success.measure ? ` · read it in ${str(plan.success.measure)}` : ""}</span>
            </div>
          )}
          {plan.audiences.length > 0 && <div className="aud-chips">{plan.audiences.map((x, i) => <span key={i} className="aud">{str(x)}</span>)}</div>}
          {(plan.applied?.length ?? 0) > 0 && (
            <div className="applied-chips" title="Saved preferences and campaign notes the planner was given">
              <span className="ps-label">REMEMBERED</span>
              {plan.applied!.map((m) => <span key={m.id} className="applied">{m.text}</span>)}
            </div>
          )}
        </div>
        {!approved && (
          <div className="approve-box">
            <button className="btn primary big" disabled={busy || campaign.state !== "planned"} onClick={() => onApprove(plan.revision)}>
              Approve & write {plan.assets.length} assets
            </button>
            {estimate && <div className="muted small" title={estimate.basis}>≈ {estimate.usd !== null ? `$${estimate.usd.toFixed(estimate.usd < 0.1 ? 3 : 2)}` : "cost unknown"} · ~{estimate.minutes} min</div>}
            <div className="muted small">Or say what to change in chat.</div>
          </div>
        )}
      </section>

      {/* The assets, as the same cards you see in the work column */}
      <section>
        <h4 className="section-title">The assets</h4>
        <div className="plan-cards">
          {sorted.map((x, i) => (
            <div key={x.id} className={`plan-card ${prev && !prevKeys.has(`${x.label}|${x.purpose}|${x.audience}|${x.publishDate}`) ? "changed" : ""}`}>
              {plannedFace(x, i, campaign.assets.find((w) => w.id === x.id)?.status ?? "planned")}
              <div className="plan-card-detail">
                {x.keyMessages.length > 0 && <ul>{x.keyMessages.slice(0, 3).map((m, k) => <li key={k}>{str(m)}</li>)}</ul>}
                <div className="pcd-row"><span>CTA</span>{str(x.cta) || "—"}</div>
                {x.kpi && <div className="pcd-row"><span>KPI</span>{str(x.kpi)}</div>}
                <div className="pcd-row"><span>Visual</span>{str(x.imageDirection) || "—"}</div>
                {x.notes && <div className="pcd-row"><span>Notes</span>{str(x.notes)}</div>}
              </div>
            </div>
          ))}
        </div>
      </section>

      {(plan.overrides?.length > 0 || plan.corrections.length > 0) && (
        <section>
          <h4 className="section-title">Brief check</h4>
          <div className="checks-grid">
            {plan.corrections.map((c, i) => (
              <div key={`c${i}`} className="fix-card">
                <div className="fix-from"><s>{str(c.request)}</s></div>
                <div className="fix-why">{str(c.problem)}</div>
                <div className="fix-to">→ {str(c.instead)}</div>
              </div>
            ))}
            {plan.overrides?.map((o, i) => (
              <div key={`o${i}`} className="fix-card override">
                <div className="fix-from"><s>{o.rule}</s></div>
                <div className="fix-why">{o.because} (this campaign only)</div>
                <div className="fix-to">→ {o.override}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <StyleControls style={plan.style ?? {}} onChange={onStyle} written={campaign.assets.some((w) => w.revisions.length)} onRestyle={onRestyle} busy={busy} />

      {(plan.decisions.length > 0 || plan.assumptions.length > 0) && (
        <section className="grid2">
          {plan.decisions.length > 0 && (
            <div className="note-card">
              <h4>Decisions from your brand rules</h4>
              {plan.decisions.map((d, i) => <div key={i} className="note-line"><b>{str(typeof d === "string" ? d : d.decision)}</b><span>{typeof d === "string" ? "" : str(d.because)}</span></div>)}
            </div>
          )}
          {plan.assumptions.length > 0 && (
            <div className="note-card">
              <h4>Assumptions <small>say if any are wrong</small></h4>
              {plan.assumptions.map((x, i) => <div key={i} className="note-line"><span>{str(x)}</span></div>)}
            </div>
          )}
        </section>
      )}

      {(plan.researchQueries.length > 0 || plan.imageConstraints) && (
        <section className="note-card">
          {plan.researchQueries.length > 0 && <div className="pcd-row"><span>Research</span>{plan.researchQueries.join(" · ")}</div>}
          {plan.imageConstraints && <div className="pcd-row"><span>Images</span>{plan.imageConstraints}</div>}
        </section>
      )}
    </div>
  );
}
