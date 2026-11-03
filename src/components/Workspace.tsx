import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Brand, Campaign } from "../../shared/types";
import { api, type Costs } from "../api";
import { useLive } from "../live";
import { AssetsView } from "./AssetsView";
import { BrandKit } from "./BrandKit";
import { BriefView } from "./BriefView";
import { ChatPane } from "./ChatPane";
import { HistoryView } from "./HistoryView";
import { Inspector } from "./Inspector";
import { PlanView } from "./PlanView";
import { WorkCards, type Expanded } from "./WorkCards";

interface Props {
  campaign: Campaign;
  brand: Brand;
  campaigns: { id: string; title: string; state?: string; createdAt?: string }[];
  memoryCount: number;
  sttEnabled: boolean;
  account: ReactNode;
  setCampaign: (c: Campaign) => void;
  setBrand: (b: Brand) => void;
  onOpenCampaign: (id: string) => void;
  onNew: () => void;
  onRenamed: (id: string, title: string) => void;
  onDelete: () => void;
  onExport: () => void;
  onMemory: () => void;
  guard: (fn: () => Promise<unknown>) => Promise<void>;
  reloadMemory: () => void;
}

/** A campaign title you can click to rename (Enter saves, Escape cancels). */
function EditableTitle({ title, onSave, className }: { title: string; onSave: (t: string) => void; className?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  useEffect(() => setDraft(title), [title]);
  if (!editing)
    return (
      <button className={`editable-title ${className ?? ""}`} title="Rename" onClick={() => setEditing(true)}>
        <span>{title}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" /></svg>
      </button>
    );
  const save = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== title) onSave(draft.trim());
  };
  return (
    <input
      className={`title-input ${className ?? ""}`}
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") (setDraft(title), setEditing(false));
      }}
    />
  );
}

const STATE_LABEL: Record<string, string> = { intake: "chatting", clarifying: "needs answers", planned: "plan ready", generating: "writing", review: "written" };

/**
 * The campaign workspace, three columns: your campaign threads, the conversation, and the work as
 * cards. Expanding a card widens the right column into a full panel; the chat stays alongside so
 * you can keep talking about what you're looking at.
 */
export function Workspace(p: Props) {
  const { campaign, brand } = p;
  const [expanded, setExpanded] = useState<Expanded | null>(null);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "work">("chat");
  const [costs, setCosts] = useState<Costs | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useRef<() => void>(() => {});
  refresh.current = () =>
    void api.campaign(campaign.id).then((c) => {
      p.setCampaign(c);
      setTick((t) => t + 1);
    });
  const live = useLive(campaign.id, () => refresh.current());

  // A new message means the streamed text it came from is final.
  const msgCount = campaign.messages.length;
  useEffect(() => live.reset(["reply"]), [msgCount]);
  useEffect(() => {
    if (!campaign.busy) live.reset(["plan"]);
  }, [campaign.busy]);
  useEffect(() => {
    setExpanded(null);
  }, [campaign.id]);
  useEffect(() => {
    void api.costs({ campaignId: campaign.id }).then(setCosts, () => {});
  }, [campaign.id, tick]);
  // Fallback polling if the live connection drops.
  useEffect(() => {
    if (live.connected) return;
    const id = window.setInterval(() => refresh.current(), 4000);
    return () => window.clearInterval(id);
  }, [live.connected]);
  // When writing starts, open the first asset so you can watch it being written.
  const prevState = useRef(campaign.state);
  useEffect(() => {
    if (prevState.current !== "generating" && campaign.state === "generating" && campaign.assets[0]) setMobileTab("work");
    prevState.current = campaign.state;
  }, [campaign.state]);

  const selectedId = expanded?.kind === "asset" ? expanded.id : undefined;
  const selectedLabel = campaign.assets.find((a) => a.id === selectedId)?.planned.label;
  const set = (c: Campaign) => p.setCampaign(c);

  const panel = expanded && (
    <div className="expand-panel">
      <div className="expand-bar">
        <button className="btn ghost" onClick={() => setExpanded(null)}>← All cards</button>
        <b>{expanded.kind === "asset" ? selectedLabel : expanded.kind === "brief" ? "Brief" : expanded.kind === "plan" ? "Plan" : expanded.kind === "history" ? "History" : expanded.kind === "inspector" ? "Inspector" : "Brand kit"}</b>
        <div className="spacer" />
        <button className="icon-btn" title="Close" onClick={() => setExpanded(null)}>✕</button>
      </div>
      <div className="expand-body">
        {expanded.kind === "brief" && <BriefView campaign={campaign} onSave={(brief, replan) => p.guard(async () => set(await api.updateBrief(campaign.id, brief, replan)))} />}
        {expanded.kind === "plan" && (
          <PlanView
            campaign={campaign}
            busy={!!campaign.busy}
            onApprove={(rev) => void p.guard(async () => set(await api.approve(campaign.id, rev)))}
            onStyle={(style) => void p.guard(async () => set(await api.setStyle(campaign.id, style)))}
            onRestyle={() => void p.guard(async () => set(await api.restyle(campaign.id)))}
          />
        )}
        {expanded.kind === "asset" && (
          <AssetsView campaign={campaign} brand={brand} selectedId={expanded.id} onSelect={(id) => setExpanded({ kind: "asset", id })} run={(call) => void p.guard(async () => set(await call()))} />
        )}
        {expanded.kind === "history" && (
          <HistoryView campaign={campaign} refreshKey={tick} busy={!!campaign.busy} onRestore={(v) => void p.guard(async () => set(await api.restoreVersion(campaign.id, v)))} />
        )}
        {expanded.kind === "inspector" && <Inspector campaignId={campaign.id} brandId={brand.id} refreshKey={tick} />}
        {expanded.kind === "brand" && <BrandKit brand={brand} onBrand={p.setBrand} onRollback={(v) => void p.guard(async () => p.setBrand(await api.rollbackBrand(brand.id, v)))} />}
      </div>
    </div>
  );

  return (
    <div className={`ws ${expanded ? "is-expanded" : ""} ${threadsOpen ? "threads-open" : ""} m-${mobileTab}`}>
      {/* Left: campaign threads */}
      <aside className="ws-threads">
        <div className="threads-top">
          <button className="brand-home" onClick={p.onNew} title="Orbit home"><span className="mini-orb" /> Orbit</button>
          <button className="icon-btn threads-close" onClick={() => setThreadsOpen(false)} title="Close">✕</button>
        </div>
        <button className="btn primary new-thread" onClick={p.onNew}>+ New campaign</button>
        <div className="threads-label">Campaigns · {brand.name}</div>
        <div className="threads-list">
          {[...p.campaigns].reverse().map((c) => (
            <button key={c.id} className={`thread ${c.id === campaign.id ? "on" : ""}`} onClick={() => (p.onOpenCampaign(c.id), setThreadsOpen(false))}>
              <span className="thread-title">{c.title}</span>
              <span className="thread-meta">
                <span className={`dot d-${c.state}`} />
                {STATE_LABEL[c.state ?? ""] ?? c.state}
                {c.createdAt ? ` · ${new Date(c.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""}
              </span>
            </button>
          ))}
        </div>
        <div className="threads-foot">
          <button className="link-btn" onClick={p.onMemory}>What Orbit remembers ({p.memoryCount})</button>
        </div>
      </aside>

      {/* Middle: the conversation */}
      <main className="ws-chat">
        <header className="chat-header">
          <button className="icon-btn threads-toggle" onClick={() => setThreadsOpen(true)} title="Campaigns">☰</button>
          <EditableTitle title={campaign.title} onSave={(t) => void p.guard(async () => (set(await api.renameCampaign(campaign.id, t)), p.onRenamed(campaign.id, t)))} />
          <span className="brand-chip small">{brand.name}</span>
          <div className="spacer" />
          <div className="mobile-tabs">
            <button className={mobileTab === "chat" ? "on" : ""} onClick={() => setMobileTab("chat")}>Chat</button>
            <button className={mobileTab === "work" ? "on" : ""} onClick={() => setMobileTab("work")}>Work</button>
          </div>
          {campaign.assets.some((a) => a.revisions.length) && <button className="btn ghost hide-sm" onClick={p.onExport}>Export</button>}
          {!campaign.busy && campaign.state !== "generating" && <button className="btn ghost subtle hide-sm" onClick={p.onDelete}>Delete</button>}
          {p.account}
        </header>
        <ChatPane
          campaign={campaign}
          deltas={live.deltas}
          selectedLabel={selectedLabel}
          memoryCount={p.memoryCount}
          brandId={brand.id}
          sttEnabled={p.sttEnabled}
          onSend={(text, remember) => p.guard(async () => {
            set(await api.sendWith(campaign.id, text, { selectedAssetId: selectedId, remember }));
            if (remember?.length) p.reloadMemory();
          })}
          onOpen={(w) => (setExpanded(w === "plan" ? { kind: "plan" } : w === "brand" ? { kind: "brand" } : { kind: "asset", id: w.asset }), setMobileTab("work"))}
          onClearSelection={() => setExpanded(null)}
          extraMenu={[
            { label: "See or edit the brief", onClick: () => (setExpanded({ kind: "brief" }), setMobileTab("work")) },
            { label: "Open the brand kit", onClick: () => (setExpanded({ kind: "brand" }), setMobileTab("work")) },
          ]}
        />
      </main>

      {/* Right: the work, as cards (or one card expanded) */}
      <aside className="ws-cards">{panel || <WorkCards campaign={campaign} deltas={live.deltas} costs={costs} expanded={expanded} onExpand={setExpanded} />}</aside>
      {threadsOpen && <div className="scrim" onClick={() => setThreadsOpen(false)} />}
    </div>
  );
}
