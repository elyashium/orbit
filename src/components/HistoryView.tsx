import { useEffect, useState } from "react";
import type { AssetContent, Campaign, Issue, PlannedAsset } from "../../shared/types";
import { api, type VersionSummary } from "../api";
import { asMarkdown, Diff } from "./AssetsView";

interface WorkspaceAsset { id: string; label: string; planned: PlannedAsset; status: string; rev: number; content: AssetContent; issues: Issue[] }
interface Workspace { title: string; plan: Campaign["plans"][number] | null; assets: WorkspaceAsset[] }
type Loaded = { v: number; doc: Workspace; route: { from: string; steps: number; direction: string; ms: number; verified: boolean } };
type Stats = { versions: number; keyframes: number; keyframeEvery: number; bytesStored: number; bytesAsFullCopies: number };

const kb = (n: number) => `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;

/**
 * Every change to the campaign is a version: a diff from the one before, with a full copy every
 * few versions. Pick any version to see it rebuilt (and how), compare it with now, or restore it.
 */
export function HistoryView({ campaign, refreshKey, onRestore, busy }: { campaign: Campaign; refreshKey: number; onRestore: (v: number) => void; busy: boolean }) {
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [head, setHead] = useState(0);
  const [picked, setPicked] = useState<Loaded | null>(null);
  const [compare, setCompare] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void api.history(campaign.id).then((h) => (setVersions(h.versions), setStats(h.stats), setHead(h.head)));
  }, [campaign.id, refreshKey, campaign.messages.length]);

  const open = (v: number) => {
    setError("");
    void api.version<Workspace>(campaign.id, v).then((r) => (setPicked(r), setCompare(null)), (e) => setError(e.message));
  };

  const current = (id: string) => {
    const a = campaign.assets.find((x) => x.id === id);
    const r = a?.revisions.at(-1);
    return a && r ? asMarkdown(a.planned, r.content) : "";
  };

  return (
    <div className="history">
      {stats && (
        <div className="panel history-stats">
          <b>{stats.versions} versions</b> · full copy every {stats.keyframeEvery} ({stats.keyframes} kept) · stored {kb(stats.bytesStored)} instead of {kb(stats.bytesAsFullCopies)} as full copies
          {stats.bytesAsFullCopies > 0 && <> ({Math.max(0, Math.round(100 - (100 * stats.bytesStored) / stats.bytesAsFullCopies))}% less)</>}
          <div className="muted small">To open version N, the app starts from the nearest full copy or a recently opened version and applies the diffs in between, forward or backward, whichever is fewer. Then it checks the result against that version's fingerprint.</div>
        </div>
      )}
      <div className="history-layout">
        <div className="timeline">
          {versions.map((v) => (
            <button key={v.v} className={`version ${picked?.v === v.v ? "on" : ""}`} onClick={() => open(v.v)}>
              <span className="v-num">v{v.v}{v.keyframe && <span className="keyframe" title="Full copy stored">◆</span>}</span>
              <span className="v-label">{v.label}</span>
              <span className="muted small">{new Date(v.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {v.v === 1 ? "full copy" : `${v.ops} change${v.ops === 1 ? "" : "s"} · ${kb(v.patchBytes)}`}</span>
            </button>
          ))}
          {!versions.length && <div className="placeholder">No versions yet. They appear as the plan and assets change.</div>}
        </div>
        <div className="version-detail">
          {error && <div className="panel warn">{error}</div>}
          {!picked && !error && <div className="placeholder">Pick a version to see the campaign as it was.</div>}
          {picked && (
            <>
              <div className="row spread">
                <div>
                  <h3>Version {picked.v}{picked.v === head ? " (current)" : ""}</h3>
                  <div className="muted small">
                    Rebuilt from {picked.route.from}
                    {picked.route.steps ? ` + ${picked.route.steps} ${picked.route.direction} step${picked.route.steps === 1 ? "" : "s"}` : ""} in {picked.route.ms} ms · {picked.route.verified ? "fingerprint verified ✓" : "fingerprint mismatch ✗"}
                  </div>
                </div>
                {picked.v !== head && (
                  <button className="btn primary" disabled={busy} onClick={() => onRestore(picked.v)}>Restore this version</button>
                )}
              </div>
              {picked.doc.plan && <div className="panel"><b>Plan revision {picked.doc.plan.revision}:</b> {picked.doc.plan.objective} · {picked.doc.plan.assets.length} assets planned</div>}
              {picked.doc.assets.map((a) => {
                const then = asMarkdown(a.planned, a.content);
                const now = current(a.id);
                const same = then === now;
                return (
                  <div key={a.id} className="panel">
                    <div className="row spread">
                      <span><span className={`kind k-${a.planned.platform}`}>{a.label}</span> <span className="muted small">revision {a.rev} · {a.status.replace("_", " ")}</span></span>
                      <span className="muted small">
                        {same ? "same as now" : now ? <button className="link-btn" onClick={() => setCompare(compare === a.id ? null : a.id)}>{compare === a.id ? "hide" : "compare with now"}</button> : "not in the current workspace"}
                      </span>
                    </div>
                    {compare === a.id ? <Diff before={then} after={now} /> : <div className="version-text">{then.slice(0, 280)}{then.length > 280 ? "…" : ""}</div>}
                  </div>
                );
              })}
              {!picked.doc.assets.length && <div className="muted">No assets had been written at this version.</div>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
