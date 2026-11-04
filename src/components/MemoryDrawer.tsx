import { useEffect, useState } from "react";
import type { Memory } from "../../shared/types";
import { api } from "../api";

const SECTIONS: { kind: NonNullable<Memory["kind"]>; title: string; help: string; placeholder: string }[] = [
  { kind: "preference", title: "Preferences", help: "How you like things written. Applied to every new campaign.", placeholder: "e.g. Keep LinkedIn hooks under 12 words" },
  { kind: "sample", title: "Writing you like", help: "Paste a post or email that sounds right. The writer matches its rhythm and directness, never its content.", placeholder: "Paste a piece of writing you like…" },
  { kind: "exception", title: "Don't flag", help: "Checks you've said not to raise again. Remove one to bring the check back.", placeholder: "" },
];

/** What the agent remembers across campaigns: visible, editable, and switchable. */
export function MemoryDrawer({ brandId, onClose, onChange }: { brandId: string; onClose: () => void; onChange: () => void }) {
  const [items, setItems] = useState<Memory[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState<Record<string, string>>({});
  const load = () => void api.memories(brandId).then(setItems);
  useEffect(load, [brandId]);
  const changed = () => (load(), onChange());

  const update = async (id: string, patch: Partial<Memory>) => {
    await api.updateMemory(id, patch);
    changed();
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row spread">
          <h3>What I remember</h3>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
        <p className="muted">Kept for every campaign for this brand. Campaign details like deadlines aren't remembered. Brand rules always win over preferences.</p>
        {SECTIONS.map((s) => {
          const list = items.filter((m) => (m.kind ?? "preference") === s.kind);
          if (s.kind === "exception" && !list.length) return null;
          return (
            <section key={s.kind} className="memory-section">
              <h4>{s.title}</h4>
              <div className="muted small">{s.help}</div>
              {list.map((m) => (
                <div key={m.id} className={`memory ${m.active ? "" : "off"}`}>
                  {editing === m.id ? (
                    <div className="row">
                      <textarea value={draft} rows={s.kind === "sample" ? 5 : 2} onChange={(e) => setDraft(e.target.value)} />
                      <button className="btn primary" onClick={() => void update(m.id, { text: draft }).then(() => setEditing(null))}>Save</button>
                    </div>
                  ) : (
                    <div className={`memory-text ${s.kind === "sample" ? "sample" : ""}`}>{m.text}</div>
                  )}
                  <div className="muted small">From: “{m.origin.slice(0, 140)}” · {new Date(m.createdAt).toLocaleDateString()}{m.scope !== "all" ? ` · ${m.scope}` : ""}{m.replacedBy ? " · replaced by a newer preference" : ""}</div>
                  <div className="row">
                    <button className="link-btn" onClick={() => (setEditing(m.id), setDraft(m.text))}>Edit</button>
                    <button className="link-btn" onClick={() => void update(m.id, { active: !m.active })}>{m.active ? "Turn off" : "Turn on"}</button>
                    <button className="link-btn danger" onClick={() => void api.deleteMemory(m.id).then(changed)}>Forget</button>
                  </div>
                </div>
              ))}
              {s.kind !== "exception" && (
                <div className="memory-add">
                  <textarea rows={s.kind === "sample" ? 4 : 1} value={adding[s.kind] ?? ""} placeholder={s.placeholder} onChange={(e) => setAdding({ ...adding, [s.kind]: e.target.value })} />
                  <button
                    className="btn"
                    disabled={!adding[s.kind]?.trim()}
                    onClick={() => void api.addMemory(brandId, adding[s.kind], s.kind).then(() => (setAdding({ ...adding, [s.kind]: "" }), changed()))}
                  >
                    Add
                  </button>
                </div>
              )}
            </section>
          );
        })}
        {!items.length && <div className="placeholder">Nothing yet. Say “from now on, …” in chat, tick “remember” on a question, or add one above.</div>}
      </aside>
    </div>
  );
}
