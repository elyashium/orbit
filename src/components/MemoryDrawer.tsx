import { useEffect, useState } from "react";
import type { Campaign, Memory, MemoryEvent } from "../../shared/types";
import { api } from "../api";

const CHANNELS = ["all", "linkedin", "x", "email", "blog", "landing"] as const;
const CHANNEL_LABEL: Record<string, string> = { all: "All channels", linkedin: "LinkedIn", x: "X", email: "Email", blog: "Blog", landing: "Landing page" };
const EVENT_LABEL: Record<MemoryEvent["action"], string> = {
  created: "Saved", suggested: "Suggested", accepted: "You kept it", dismissed: "You turned it down", replaced: "Replaced", edited: "Edited",
  switched_off: "Turned off", switched_on: "Turned on", archived: "Archived", flagged: "Flagged for a look", deleted: "Forgotten",
};

/**
 * Everything the agent remembers, in one place: what it's asking to remember, notes for this
 * campaign, your preferences for every brand, this brand's preferences, samples and exceptions, and
 * earlier versions. Every memory can be edited, scoped to a channel, switched off, archived or
 * forgotten, and has a history.
 */
export function MemoryDrawer({ brandId, campaign, onClose, onChange }: { brandId: string; campaign?: Campaign; onClose: () => void; onChange: () => void }) {
  const [items, setItems] = useState<Memory[]>([]);
  const load = () => void api.memories(brandId, campaign?.id).then(setItems);
  useEffect(load, [brandId, campaign?.id]);
  const changed = () => (load(), onChange());

  const live = items.filter((m) => m.status === "active");
  const suggested = items.filter((m) => m.status === "suggested");
  const notes = live.filter((m) => m.kind === "note");
  const yours = live.filter((m) => m.level === "you");
  const brandPrefs = live.filter((m) => m.level === "brand" && m.kind === "preference");
  const samples = live.filter((m) => m.kind === "sample");
  const exceptions = live.filter((m) => m.kind === "exception");
  const earlier = items.filter((m) => m.status === "off" || m.status === "replaced" || m.status === "archived");

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row spread">
          <h3>What Orbit remembers</h3>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        <p className="muted">Brand rules always win over memory. Nothing is deleted unless you choose Forget: replaced and archived memories stay at the bottom with their history.</p>

        {suggested.length > 0 && (
          <section className="memory-section">
            <h4>Suggested from your work</h4>
            <div className="muted small">Patterns Orbit noticed in your edits. Nothing is used until you keep it.</div>
            {suggested.map((m) => (
              <div key={m.id} className="memory suggest">
                <div className="memory-text">{m.text}</div>
                <div className="muted small">{m.evidence}{m.scope !== "all" ? ` · ${CHANNEL_LABEL[m.scope]}` : ""}</div>
                <div className="row">
                  <button className="btn primary" onClick={() => void api.settleSuggestion(m.id, true).then(changed)}>Keep</button>
                  <button className="btn ghost" onClick={() => void api.settleSuggestion(m.id, false).then(changed)}>No thanks</button>
                </div>
              </div>
            ))}
          </section>
        )}

        {campaign && (
          <Section title="Notes for this campaign" help={`Things you said that hold for "${campaign.title}" only. They end with the campaign.`}>
            {notes.map((m) => <Row key={m.id} m={m} changed={changed} />)}
            <AddForm placeholder="e.g. No pricing in this campaign" onAdd={(text) => api.addMemory(brandId, text, "note", { campaignId: campaign.id }).then(changed)} />
          </Section>
        )}

        <Section title="Your preferences, for every brand" help="How you write, whatever the brand: spelling, sign-offs, your habits.">
          {yours.map((m) => <Row key={m.id} m={m} changed={changed} />)}
          <AddForm placeholder="e.g. Use British spelling" withScope onAdd={(text, scope) => api.addMemory(brandId, text, "preference", { level: "you", scope }).then(changed)} />
        </Section>

        <Section title="Preferences for this brand" help="Applied to every new campaign for this brand. Channel ones only reach that channel's writer.">
          {brandPrefs.map((m) => <Row key={m.id} m={m} changed={changed} />)}
          <AddForm placeholder="e.g. Keep LinkedIn hooks under 12 words" withScope onAdd={(text, scope) => api.addMemory(brandId, text, "preference", { scope }).then(changed)} />
        </Section>

        <Section title="Writing you like" help="Paste a post or email that sounds right. The writer matches its rhythm and directness, never its content.">
          {samples.map((m) => <Row key={m.id} m={m} changed={changed} />)}
          <AddForm placeholder="Paste a piece of writing you like…" rows={4} onAdd={(text) => api.addMemory(brandId, text, "sample").then(changed)} />
        </Section>

        {exceptions.length > 0 && (
          <Section title="Don't flag" help="Checks you've said not to raise again. Turn one off to bring the check back.">
            {exceptions.map((m) => <Row key={m.id} m={m} changed={changed} />)}
          </Section>
        )}

        {earlier.length > 0 && (
          <details className="memory-section">
            <summary><h4>Earlier versions ({earlier.length})</h4></summary>
            <div className="muted small">Turned off, replaced by a newer memory, or archived. Turn one back on any time.</div>
            {earlier.map((m) => <Row key={m.id} m={m} changed={changed} />)}
          </details>
        )}

        {!items.length && <div className="placeholder">Nothing yet. Say “from now on, …” in chat, tick “remember” on a question, or add one above.</div>}
      </aside>
    </div>
  );
}

function Section({ title, help, children }: { title: string; help: string; children: React.ReactNode }) {
  return (
    <section className="memory-section">
      <h4>{title}</h4>
      <div className="muted small">{help}</div>
      {children}
    </section>
  );
}

function Row({ m, changed }: { m: Memory; changed: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.text);
  const [events, setEvents] = useState<MemoryEvent[] | null>(null);
  const update = (patch: Parameters<typeof api.updateMemory>[1]) => void api.updateMemory(m.id, patch).then(changed);
  const status = { off: "Off", replaced: "Replaced by a newer memory", archived: "Archived" }[m.status as "off" | "replaced" | "archived"];
  const used = m.usage?.campaigns.length ?? 0;

  return (
    <div className={`memory ${m.status === "active" ? "" : "off"}`}>
      {editing ? (
        <div className="row">
          <textarea value={draft} rows={m.kind === "sample" ? 5 : 2} onChange={(e) => setDraft(e.target.value)} />
          <button className="btn primary" onClick={() => (update({ text: draft }), setEditing(false))}>Save</button>
        </div>
      ) : (
        <div className={`memory-text ${m.kind === "sample" ? "sample" : ""}`}>{m.text}</div>
      )}
      {m.review && (
        <div className={`mem-review r-${m.review.kind}`}>
          {m.review.kind === "conflict" ? "Conflicts with brand rules" : m.review.kind === "contested" ? "You've been editing against this" : "Hasn't applied lately"}: {m.review.reason}
        </div>
      )}
      <div className="muted small">
        {status ? `${status} · ` : ""}From: “{m.origin.slice(0, 120)}” · {new Date(m.createdAt).toLocaleDateString()}
        {used ? ` · used in ${used} campaign${used > 1 ? "s" : ""}` : ""}
      </div>
      <div className="row">
        {m.kind === "preference" && m.status === "active" && (
          <select className="mem-scope" value={m.scope} onChange={(e) => update({ scope: e.target.value })} aria-label="Applies to">
            {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
          </select>
        )}
        {m.status === "active" && <button className="link-btn" onClick={() => (setDraft(m.text), setEditing(true))}>Edit</button>}
        <button className="link-btn" onClick={() => update({ status: m.status === "active" ? "off" : "active" })}>{m.status === "active" ? "Turn off" : "Turn on"}</button>
        {m.status === "active" && m.review && m.review.kind === "contested" && <button className="link-btn" onClick={() => update({ keep: true })}>Keep it</button>}
        {m.status === "active" && m.review && <button className="link-btn" onClick={() => update({ status: "archived" })}>Archive</button>}
        <button className="link-btn" onClick={() => (events ? setEvents(null) : void api.memoryHistory(m.id).then(setEvents))}>{events ? "Hide history" : "History"}</button>
        <button className="link-btn danger" onClick={() => confirm("Forget this for good?") && void api.deleteMemory(m.id).then(changed)}>Forget</button>
      </div>
      {events && (
        <ol className="mem-history">
          {events.map((e) => (
            <li key={e.id}>
              <span>{EVENT_LABEL[e.action]}</span> {e.detail ? <span className="muted">{e.detail.slice(0, 120)}</span> : null} <span className="muted small">{new Date(e.at).toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function AddForm({ placeholder, rows = 1, withScope, onAdd }: { placeholder: string; rows?: number; withScope?: boolean; onAdd: (text: string, scope: string) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const [scope, setScope] = useState("all");
  return (
    <div className="memory-add">
      <textarea rows={rows} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
      {withScope && (
        <select className="mem-scope" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Applies to">
          {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
        </select>
      )}
      <button className="btn" disabled={!text.trim()} onClick={() => void onAdd(text.trim(), scope).then(() => setText(""))}>Add</button>
    </div>
  );
}
