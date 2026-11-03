import type { Asset, Campaign, PlannedAsset } from "../../shared/types";
import type { Costs } from "../api";
import { Illustration } from "./Illustrations";

/** Card colours, in the order a campaign's cards cycle through them. */
const TONES = ["pink", "orange", "paper", "pink", "paper", "orange"] as const;
const CHANNEL_NAME: Record<string, string> = { linkedin: "LinkedIn", x: "X", email: "Email", blog: "Blog", landing: "Landing page" };

function dateParts(iso?: string) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const d = new Date(`${iso.slice(0, 10)}T12:00:00`);
  return { day: d.getDate(), month: d.toLocaleString("en", { month: "short" }).toUpperCase(), year: `'${String(d.getFullYear()).slice(2)}` };
}

const STATUS: Record<string, string> = { signed: "Signed off", queued: "Queued", writing: "Writing…", checking: "Checking…", ready: "Ready", needs_attention: "Needs a look", failed: "Failed", planned: "Planned" };

/** The face of one card: a big date, an illustration, a title, a byline. */
export function CardFace({ tone, illustration, day, sub, title, by, status, live, compact }: {
  tone: string; illustration: string; day?: string | number; sub?: string; title: string; by?: string; status?: string; live?: string; compact?: boolean;
}) {
  return (
    <div className={`card-face tone-${tone} ${compact ? "compact" : ""}`}>
      <div className="cf-top">
        <span className="cf-ill"><Illustration kind={illustration} size={compact ? 54 : 74} /></span>
        {day !== undefined && (
          <span className="cf-date">
            <span className="cf-day">{day}</span>
            {sub && <span className="cf-sub">{sub}</span>}
          </span>
        )}
      </div>
      {live ? <div className="cf-live">{live.slice(-220)}<span className="caret" /></div> : <div className="cf-title">{title}</div>}
      <div className="cf-foot">
        {by && <span className="cf-by">{by}</span>}
        {status && <span className={`cf-status s-${status}`}>{STATUS[status] ?? status}</span>}
      </div>
    </div>
  );
}

export function plannedFace(a: PlannedAsset, i: number, status = "planned", live?: string) {
  const d = dateParts(a.publishDate);
  return (
    <CardFace
      tone={TONES[i % TONES.length]}
      illustration={a.platform}
      day={d?.day ?? CHANNEL_NAME[a.platform]?.[0]}
      sub={d ? `${d.month} ${d.year}` : CHANNEL_NAME[a.platform]}
      title={(typeof a.purpose === "string" ? a.purpose : "") || a.label}
      by={`${a.label} · ${a.author ? `by ${a.author}` : a.audience}`.toUpperCase()}
      status={status}
      live={live}
    />
  );
}

export type Expanded = { kind: "brief" } | { kind: "plan" } | { kind: "asset"; id: string } | { kind: "history" } | { kind: "inspector" } | { kind: "brand" };

/**
 * The right-hand column: the campaign's work as cards. The plan, each asset (written or planned),
 * then history, inspector and the brand kit. Click a card to expand it.
 */
export function WorkCards({ campaign, deltas, costs, expanded, onExpand }: {
  campaign: Campaign;
  deltas: Record<string, string>;
  costs: Costs | null;
  expanded: Expanded | null;
  onExpand: (e: Expanded) => void;
}) {
  const plan = campaign.plans.at(-1);
  const written = campaign.assets;
  const isOn = (e: Expanded) => expanded && JSON.stringify(expanded) === JSON.stringify(e);
  const assetFor = (p: PlannedAsset): Asset | undefined => written.find((a) => a.id === p.id || a.planned.label === p.label);
  const items = plan ? plan.assets : [];
  const briefWords = campaign.brief.trim() ? campaign.brief.trim().split(/\s+/).length : 0;

  return (
    <div className="work-cards">
      <div className="wc-head">
        <span className="tag"><span className="tag-dot" />THE WORK</span>
      </div>

      {!plan && (
        <div className="wc-empty">
          <Illustration kind="plan" size={90} />
          <p>{campaign.busy ? "Reading your brief against the brand…" : campaign.state === "clarifying" ? "Answer the questions and the plan will appear here." : campaign.state === "intake" ? "Tell Orbit what you're making. The plan and its assets will appear here." : "The plan and its assets will appear here."}</p>
          {deltas.plan && <div className="cf-live small">{deltas.plan}<span className="caret" /></div>}
        </div>
      )}

      {plan && (
        <button className={`wc-card ${isOn({ kind: "plan" }) ? "on" : ""}`} onClick={() => onExpand({ kind: "plan" })}>
          <CardFace
            tone="paper"
            illustration="plan"
            day={plan.assets.length}
            sub={plan.assets.length === 1 ? "ASSET" : "ASSETS"}
            title={typeof plan.objective === "string" && plan.objective ? plan.objective : typeof plan.summary === "string" ? plan.summary : "Plan"}
            by={`PLAN · REVISION ${plan.revision}${campaign.approvedRevision === plan.revision ? " · APPROVED" : ""}`}
            status={campaign.approvedRevision === plan.revision ? undefined : "planned"}
          />
        </button>
      )}

      {items.map((p, i) => {
        const a = assetFor(p);
        const live = a && (a.status === "writing" || campaign.busy) ? deltas[`asset:${a.id}`] : undefined;
        return (
          <button key={p.id} className={`wc-card ${a && isOn({ kind: "asset", id: a.id }) ? "on" : ""} ${a ? "" : "ghost"}`} disabled={!a} onClick={() => a && onExpand({ kind: "asset", id: a.id })}>
            {plannedFace(p, i, a?.signedOff && a.signedOff.rev === a.revisions.at(-1)?.rev ? "signed" : a?.status ?? "planned", live)}
          </button>
        );
      })}

      <div className="wc-tools">
        <button className={`wc-mini ${isOn({ kind: "brief" }) ? "on" : ""}`} onClick={() => onExpand({ kind: "brief" })}>
          <Illustration kind="brief" size={40} />
          <span><b>Brief</b><small>{briefWords ? `${briefWords.toLocaleString()} words · ${campaign.briefEditedAt ? "edited by you" : "from the chat"}` : "none yet · add or upload one"}</small></span>
        </button>
        <button className={`wc-mini ${isOn({ kind: "history" }) ? "on" : ""}`} onClick={() => onExpand({ kind: "history" })}>
          <Illustration kind="history" size={40} />
          <span><b>History</b><small>every version, restorable</small></span>
        </button>
        <button className={`wc-mini ${isOn({ kind: "inspector" }) ? "on" : ""}`} onClick={() => onExpand({ kind: "inspector" })}>
          <Illustration kind="inspector" size={40} />
          <span><b>Inspector</b><small>{costs ? `$${costs.total.usd.toFixed(costs.total.usd < 0.1 ? 4 : 2)} · ${costs.total.calls} calls` : "prompts, tokens, cost"}</small></span>
        </button>
        <button className={`wc-mini ${isOn({ kind: "brand" }) ? "on" : ""}`} onClick={() => onExpand({ kind: "brand" })}>
          <Illustration kind="brand" size={40} />
          <span><b>Brand kit</b><small>rules, claims, images</small></span>
        </button>
      </div>
    </div>
  );
}
