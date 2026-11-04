import { useState } from "react";
import type { AssetContent, Brand, Campaign, PlannedAsset } from "../../shared/types";
import { api } from "../api";
import { AssetPreview } from "./Previews";

interface Props {
  campaign: Campaign;
  brand: Brand;
  selectedId?: string;
  onSelect: (id: string) => void;
  /** Run an API call that returns the updated campaign (errors are shown by the caller). */
  run: (p: () => Promise<Campaign>) => void;
}

const STATUS: Record<string, string> = { queued: "Queued", writing: "Writing", checking: "Checking", ready: "Ready", needs_attention: "Needs a look", failed: "Failed" };

/** Word-level diff between two texts, rendered inline. */
export function Diff({ before, after }: { before: string; after: string }) {
  const a = before.split(/(\s+)/);
  const b = after.split(/(\s+)/);
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: JSX.Element[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push(<span key={out.length}>{a[i++]}</span>), j++;
    else if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) out.push(<ins key={out.length}>{b[j++]}</ins>);
    else out.push(<del key={out.length}>{a[i++]}</del>);
  }
  return <div className="diff">{out}</div>;
}

const flatten = (c: object) => Object.values(c).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("\n\n");

/** The asset as the marketer would paste it into the channel's own editor. */
export function asMarkdown(p: PlannedAsset, c: AssetContent): string {
  if (p.kind === "social") return c.text ?? "";
  if (p.kind === "email") return [`Subject: ${c.subject ?? ""}`, `Preheader: ${c.preheader ?? ""}`, "", c.body ?? "", c.ctaLabel ? `\n[${c.ctaLabel}](${c.ctaUrl ?? "#"})` : ""].join("\n");
  if (p.kind === "blog") return [`# ${c.title ?? ""}`, c.dek ? `_${c.dek}_` : "", "", c.body ?? "", "", `Meta description: ${c.metaDescription ?? ""}`].join("\n");
  return [
    `# ${c.headline ?? ""}`, c.subhead ?? "", c.ctaLabel ? `[${c.ctaLabel}](${c.ctaUrl ?? "#"})` : "",
    ...(c.sections ?? []).flatMap((s) => ["", `## ${s.heading}`, s.body]),
    ...(c.faq?.length ? ["", "## FAQ", ...c.faq.flatMap((f) => [`**${f.q}**`, f.a])] : []),
  ].join("\n");
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn" onClick={() => void navigator.clipboard.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}>
      {done ? "Copied ✓" : label}
    </button>
  );
}

/** Three other hooks / subject lines / headlines, each with its angle; one click swaps it in. */
function Alternatives({ campaign, assetId, run, field }: { campaign: Campaign; assetId: string; run: Props["run"]; field: string }) {
  const [state, setState] = useState<{ loading: boolean; error?: string; options?: { text: string; angle: string }[] }>({ loading: false });
  if (!state.options && !state.loading)
    return (
      <button className="btn" disabled={!!campaign.busy} onClick={() => (setState({ loading: true }), api.alternatives(campaign.id, assetId).then((r) => setState({ loading: false, options: r.options }), (e) => setState({ loading: false, error: e.message })))}>
        Other {field}s
      </button>
    );
  return (
    <div className="panel alts">
      <div className="row spread"><h4>Other {field}s</h4><button className="link-btn" onClick={() => setState({ loading: false })}>close</button></div>
      {state.loading && <div className="muted">Writing three options…</div>}
      {state.error && <div className="panel warn">{state.error}</div>}
      {state.options?.map((o) => (
        <div key={o.text} className="alt">
          <div><span className="pill">{o.angle}</span> {o.text}</div>
          <button className="btn" disabled={!!campaign.busy} onClick={() => (run(() => api.applyAlternative(campaign.id, assetId, o.text)), setState({ loading: false }))}>Use this</button>
        </div>
      ))}
    </div>
  );
}

export function AssetsView({ campaign, brand, selectedId, onSelect, run }: Props) {
  const [showDiff, setShowDiff] = useState(false);
  const asset = campaign.assets.find((a) => a.id === selectedId) ?? campaign.assets[0];
  if (!asset) return <div className="placeholder">Approve the plan to write assets.</div>;
  const rev = asset.revisions[asset.revisions.length - 1];
  const prevRev = asset.revisions[asset.revisions.length - 2];
  const image = rev?.imageId ? brand.images.find((i) => i.id === rev.imageId) : undefined;
  const open = rev?.issues.map((i, k) => ({ i, k })).filter(({ i }) => !i.dismissed) ?? [];
  const errors = open.filter(({ i }) => i.severity === "error");
  const notes = open.filter(({ i }) => i.severity === "warning");
  const dismissed = rev?.issues.map((i, k) => ({ i, k })).filter(({ i }) => i.dismissed) ?? [];
  const stale = !!(rev?.kernelVersion && brand.kernel?.version && rev.kernelVersion !== brand.kernel.version);
  const busy = !!campaign.busy;
  const field = asset.planned.kind === "email" ? "subject line" : asset.planned.kind === "social" ? "hook" : "headline";

  return (
    <div className="assets">
      <div className="rail">
        {campaign.assets.map((a) => (
          <button key={a.id} className={`rail-item ${a.id === asset.id ? "on" : ""}`} onClick={() => onSelect(a.id)}>
            <span className={`kind k-${a.planned.platform}`}>{a.planned.label}</span>
            <span className={`status ${a.status}`}>{STATUS[a.status]}</span>
            <span className="rail-sub">{a.planned.purpose}</span>
          </button>
        ))}
      </div>
      <div className="stage">
        <div className="stage-bar">
          <div>
            <b>{asset.planned.label}</b> · {asset.planned.audience} · {asset.planned.publishDate || "date tbd"}
            {rev && <span className="muted"> · revision {rev.rev} ({rev.cause})</span>}
          </div>
          <div className="row">
            {rev && <CopyButton text={asMarkdown(asset.planned, rev.content)} />}
            {prevRev && <button className="btn" onClick={() => setShowDiff(!showDiff)}>{showDiff ? "Hide changes" : "Show changes"}</button>}
            {prevRev && <button className="btn" disabled={busy} onClick={() => run(() => api.undo(campaign.id, asset.id))}>Undo</button>}
            {(asset.status === "failed" || asset.status === "needs_attention") && <button className="btn" disabled={busy} onClick={() => run(() => api.retry(campaign.id, asset.id))}>Write again</button>}
            {rev && (asset.signedOff?.rev === rev.rev ? (
              <button className="btn signed" disabled={busy} title="Take the sign-off back" onClick={() => run(() => api.signOff(campaign.id, asset.id, false))}>✓ Signed off</button>
            ) : (
              <button className="btn primary" disabled={busy} title="Mark this version ready to publish" onClick={() => run(() => api.signOff(campaign.id, asset.id, true))}>Sign off</button>
            ))}
          </div>
        </div>
        {asset.error && <div className="panel warn">{asset.error}</div>}
        {stale && (
          <div className="panel info row spread">
            <span>The brand rules were updated after this was written.</span>
            <button className="btn" disabled={busy} onClick={() => run(() => api.recheck(campaign.id, asset.id))}>Re-check against the new rules</button>
          </div>
        )}
        {!rev && <div className="placeholder">{STATUS[asset.status]}…</div>}
        {rev && showDiff && prevRev && (
          <div className="panel">
            <h4>Changes in revision {rev.rev}{rev.instruction ? ` — “${rev.instruction}”` : ""}</h4>
            <Diff before={flatten(prevRev.content)} after={flatten(rev.content)} />
          </div>
        )}
        {rev && (
          <div className="preview-wrap">
            <AssetPreview planned={asset.planned} content={rev.content} image={image} imageUrl={image ? api.imageUrl(brand.id, image.file) : undefined} kernel={brand.kernel!} />
          </div>
        )}
        {rev && <Alternatives key={asset.id + rev.rev} campaign={campaign} assetId={asset.id} run={run} field={field} />}
        {rev && (
          <div className="checks">
            <div className="row spread">
              <h4>Brand check {errors.length === 0 ? "✓ passed" : `— ${errors.length} problem${errors.length > 1 ? "s" : ""}`}{notes.length ? ` · ${notes.length} note${notes.length > 1 ? "s" : ""}` : ""}</h4>
              <div className="row">
                {errors.length > 0 && <button className="btn primary" disabled={busy} onClick={() => run(() => api.fix(campaign.id, asset.id, false))}>Fix problems</button>}
                {notes.length > 0 && <button className="btn" disabled={busy} onClick={() => run(() => api.fix(campaign.id, asset.id, true))}>Fix notes too</button>}
              </div>
            </div>
            {open.length === 0 && <div className="muted">No issues against {brand.kernel!.rules.filter((r) => r.channel === asset.planned.platform || r.channel === "all").length} applicable rules.</div>}
            {open.map(({ i, k }) => (
              <div key={k} className={`issue ${i.severity}`}>
                <div><b>{i.severity === "error" ? "Problem" : "Note"}:</b> {i.message}</div>
                <div className="row spread">
                  <span className="muted small">{i.rule}{i.source ? ` · ${i.source}` : ""}</span>
                  <span className="row">
                    <button className="link-btn" disabled={busy} title="Accept it for this asset" onClick={() => run(() => api.dismiss(campaign.id, asset.id, k, false))}>Fine as is</button>
                    <button className="link-btn" disabled={busy} title="Stop raising this for the brand (saved in Memory, where you can undo it)" onClick={() => run(() => api.dismiss(campaign.id, asset.id, k, true))}>Don't flag again</button>
                  </span>
                </div>
              </div>
            ))}
            {dismissed.length > 0 && (
              <details className="dismissed">
                <summary className="muted small">{dismissed.length} accepted by you</summary>
                {dismissed.map(({ i, k }) => (
                  <div key={k} className="issue dismissed-item">
                    <s>{i.message}</s> <button className="link-btn" disabled={busy} onClick={() => run(() => api.restoreIssue(campaign.id, asset.id, k))}>restore</button>
                  </div>
                ))}
              </details>
            )}
            {image && <div className="muted small">Image: {image.title} — {rev.imageReason}</div>}
            {(rev.applied?.length ?? 0) > 0 && (
              <div className="applied-chips" title="Saved preferences and campaign notes the writer was given for this revision">
                <span className="ps-label">WRITTEN WITH</span>
                {rev.applied!.map((m) => <span key={m.id} className="applied">{m.text}</span>)}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
