import { useEffect, useMemo, useRef, useState } from "react";
import type { Brand, Claim, ClaimStatus, Rule, Tier } from "../../shared/types";
import { api, type BrandKitInfo, type DocDetail } from "../api";
import { Markdown } from "./Markdown";

/**
 * The brand kit: everything Orbit took from the brand folder, laid out to review and correct.
 * Corrections are an edit layer on top of the extraction (they survive updates and can each be
 * reverted). Changing a document's authority re-reads the brand; everything else applies at once.
 */

const SECTIONS = ["Overview", "Documents", "Rules", "Claims", "Images", "Conflicts"] as const;
type Section = (typeof SECTIONS)[number];
const TIERS: Tier[] = ["legal", "guidelines", "playbook", "general", "historical"];
const TIER_HELP: Record<Tier, string> = {
  legal: "Approved claims, certifications, legal rules. Wins over everything.",
  guidelines: "The master brand guidelines.",
  playbook: "Channel playbooks: email, social, blog, landing pages.",
  general: "Everything else that is current: messaging, personas, product notes.",
  historical: "Old or replaced material. Kept for reference, never used as a rule.",
};
const CHANNELS = ["all", "linkedin", "x", "email", "blog", "landing"] as const;
const STATUSES: ClaimStatus[] = ["approved", "qualified", "unverified", "banned", "expired", "not_cleared"];
const STATUS_HELP: Record<ClaimStatus, string> = {
  approved: "May be used as worded", qualified: "Usable with its condition", unverified: "Not approved: Orbit won't state it",
  banned: "Must never be said", expired: "Was true, no longer usable", not_cleared: "Waiting on permission",
};

interface Props {
  brand: Brand;
  onBrand: (b: Brand) => void;
  onRollback: (v: number) => void;
  /** Rendered as a full page (from home) rather than a workspace tab. */
  page?: boolean;
  onClose?: () => void;
}

export function BrandKit({ brand, onBrand, onRollback, page, onClose }: Props) {
  const [section, setSection] = useState<Section>("Overview");
  const [kit, setKit] = useState<BrandKitInfo | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const k = brand.kernel;

  const loadKit = () => void api.kit(brand.id).then(setKit, (e) => setError(e.message));
  useEffect(loadKit, [brand.id, brand.kernel?.version, brand.docs.length]);

  /** Send one correction; the server returns the updated brand. */
  const edit = async (op: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const r = await api.editBrand(brand.id, op);
      onBrand(r.brand);
      loadKit();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!k) return <div className="placeholder">{brand.progress}</div>;
  const counts: Record<Section, string> = {
    Overview: "",
    Documents: String(brand.docs.length),
    Rules: String(k.rules.length),
    Claims: String(k.claims.length),
    Images: brand.images.length ? `${brand.images.filter((i) => i.blocked).length} blocked` : "",
    Conflicts: String(k.conflicts.length),
  };

  return (
    <div className={`kit ${page ? "kit-page" : ""}`}>
      <aside className="kit-nav">
        {page && <button className="kit-back" onClick={onClose}>← Back</button>}
        <div className="kit-brand">
          <span className="tag"><span className="tag-dot" />BRAND KIT</span>
          <h2>{brand.name}</h2>
          <div className="muted small">{brand.updating ? "Re-reading…" : brand.progress}</div>
        </div>
        <nav className="kit-tabs">
          {SECTIONS.map((s) => (
            <button key={s} className={`kit-link ${section === s ? "on" : ""}`} onClick={() => setSection(s)}>
              <span>{s}</span>
              {counts[s] && <span className="kit-count">{counts[s]}</span>}
            </button>
          ))}
        </nav>
        <div className="kit-note">Your edits sit on top of what Orbit read from your documents. They survive updates, and each one can be undone.</div>
      </aside>
      <section className="kit-main">
        {error && <div className="panel warn" onClick={() => setError("")}>{error}</div>}
        {brand.updating && <div className="home-notice"><span className="spinner dark" /> Re-reading the brand with your changes… {brand.progress}</div>}
        {section === "Overview" && kit && <Overview brand={brand} kit={kit} edit={edit} busy={busy} onRollback={onRollback} go={setSection} />}
        {section === "Documents" && kit && <Documents brand={brand} kit={kit} edit={edit} busy={busy} reload={loadKit} />}
        {section === "Rules" && kit && <Rules brand={brand} kit={kit} edit={edit} busy={busy} />}
        {section === "Claims" && kit && <Claims brand={brand} kit={kit} edit={edit} busy={busy} />}
        {section === "Images" && kit && <Images brand={brand} kit={kit} edit={edit} busy={busy} />}
        {section === "Conflicts" && <Conflicts brand={brand} />}
      </section>
    </div>
  );
}

type SectionProps = { brand: Brand; kit: BrandKitInfo; edit: (op: Record<string, unknown>) => Promise<void>; busy: boolean };

// ---------------------------------------------------------------- Overview
function Overview({ brand, kit, edit, busy, onRollback, go }: SectionProps & { onRollback: (v: number) => void; go: (s: Section) => void }) {
  const k = brand.kernel!;
  const [editing, setEditing] = useState(false);
  const [brief, setBrief] = useState(k.brief);
  useEffect(() => setBrief(k.brief), [k.brief]);
  const gaps = kit.health.filter((h) => h.level !== "good");
  return (
    <div className="kit-grid">
      <div className="kit-col">
        <div className="kit-card">
          <h3>What Orbit understood</h3>
          <div className="health">
            {kit.health.map((h, i) => (
              <div key={i} className={`health-row ${h.level}`}>
                <span className="health-dot" />
                <div><b>{h.title}</b><div className="muted small">{h.detail}</div></div>
              </div>
            ))}
          </div>
          {gaps.length > 0 && <div className="muted small">Fix gaps by adding documents in Documents, or add rules and claims directly.</div>}
        </div>
        <div className="kit-card">
          <div className="row spread">
            <h3>Brand brief</h3>
            <div className="row">
              {kit.overrides.brief !== undefined && !editing && <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "brief", text: null })}>Use Orbit's version</button>}
              {kit.canEdit && <button className="btn" onClick={() => (editing ? void edit({ op: "brief", text: brief }).then(() => setEditing(false)) : setEditing(true))}>{editing ? "Save" : "Edit"}</button>}
            </div>
          </div>
          <div className="muted small">Every piece of writing starts from this.{kit.overrides.brief !== undefined ? " You edited it." : ""}</div>
          {editing ? <textarea className="kit-textarea" rows={16} value={brief} onChange={(e) => setBrief(e.target.value)} /> : <Markdown text={k.brief} />}
        </div>
      </div>
      <div className="kit-col">
        <div className="kit-card">
          <h3>Who wins when documents disagree</h3>
          <ol className="authority">{k.authority.map((a, i) => <li key={i}><b>{a.label}</b> <span className="tier">{a.tier}</span></li>)}</ol>
          {k.constitutionQuote && <blockquote>{k.constitutionQuote}</blockquote>}
          <button className="link-btn" onClick={() => go("Documents")}>Change a document's authority →</button>
        </div>
        <div className="kit-card stats">
          {(["Documents", "Rules", "Claims", "Images"] as Section[]).map((s) => (
            <button key={s} className="stat-btn" onClick={() => go(s)}>
              <span className="stat-n">{s === "Documents" ? brand.docs.length : s === "Rules" ? k.rules.length : s === "Claims" ? k.claims.filter((c) => c.status === "approved" || c.status === "qualified").length : brand.images.length}</span>
              <span>{s === "Claims" ? "approved claims" : s.toLowerCase()}</span>
            </button>
          ))}
        </div>
        {k.palette.length > 0 && (
          <div className="kit-card">
            <h3>Palette & type</h3>
            <div className="swatches">{k.palette.map((p) => <div key={p.hex} className="swatch"><span style={{ background: p.hex }} />{p.name} {p.hex}</div>)}</div>
            <div className="muted small">{k.fonts.map((f) => `${f.role}: ${f.family}`).join(" · ")}</div>
          </div>
        )}
        {(brand.changelog?.length ?? 0) > 0 && (
          <div className="kit-card">
            <h3>Update history</h3>
            {brand.changelog!.slice(0, 5).map((ch, idx) => (
              <div key={ch.at} className="change">
                <div className="row spread muted small">
                  <span>{ch.version ? <b>v{ch.version} · </b> : null}{new Date(ch.at).toLocaleString()}</span>
                  {idx > 0 && ch.version ? <button className="link-btn" onClick={() => confirm(`Roll the brand back to version ${ch.version}?`) && onRollback(ch.version!)}>Roll back</button> : null}
                </div>
                <div className="small">{ch.effects[0]}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Documents
function Documents({ brand, kit, edit, busy, reload }: SectionProps & { reload: () => void }) {
  const [q, setQ] = useState("");
  // Start on the most authoritative document (legal first), not whatever came first on disk.
  const [open, setOpen] = useState<string | null>(() => [...kit.docs].sort((x, y) => TIERS.indexOf(x.tier) - TIERS.indexOf(y.tier))[0]?.path ?? null);
  const [doc, setDoc] = useState<DocDetail | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(null);
    setDoc(null);
    if (open) void api.doc(brand.id, open).then(setDoc, (e) => setError(e.message));
  }, [open, brand.id, brand.kernel?.version]);

  const groups = useMemo(() => {
    const docs = kit.docs.filter((d) => !q || `${d.path} ${d.title} ${d.role}`.toLowerCase().includes(q.toLowerCase()));
    return TIERS.map((t) => ({ tier: t, docs: docs.filter((d) => d.tier === t) })).filter((g) => g.docs.length);
  }, [kit.docs, q]);
  const meta = kit.docs.find((d) => d.path === open);

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const batch = await Promise.all(
      Array.from(files).filter((f) => /\.(md|markdown|txt)$/i.test(f.name)).map(async (f) => ({ path: f.name, data: btoa(unescape(encodeURIComponent(await f.text()))) })),
    );
    await api.uploadFiles(brand.id, batch);
    reload();
    setError(`Added ${batch.length} document${batch.length === 1 ? "" : "s"}. Use "Update brand" at the top to read ${batch.length === 1 ? "it" : "them"}.`);
  };

  return (
    <div className="docs">
      <div className="doc-list">
        <input className="kit-search" placeholder="Search documents" value={q} onChange={(e) => setQ(e.target.value)} />
        {kit.canEditFiles && (
          <div className="row">
            <button className="btn" onClick={() => fileInput.current?.click()}>+ Add documents</button>
            <button className="btn" onClick={() => {
              const name = prompt("New document name (e.g. channels/podcast-playbook.md)");
              if (name) void api.saveDoc(brand.id, /\.(md|txt)$/i.test(name) ? name : `${name}.md`, `# ${name.replace(/\.(md|txt)$/i, "")}\n\n`).then(() => (reload(), setOpen(/\.(md|txt)$/i.test(name) ? name : `${name}.md`)), (e) => setError(e.message));
            }}>New</button>
            <input ref={fileInput} type="file" multiple accept=".md,.markdown,.txt" hidden onChange={(e) => void addFiles(e.target.files)} />
          </div>
        )}
        {groups.map((g) => (
          <div key={g.tier}>
            <div className="doc-group">{g.tier} · {g.docs.length}</div>
            {g.docs.map((d) => (
              <button key={d.path} className={`doc-row ${open === d.path ? "on" : ""} ${d.excluded ? "off" : ""}`} onClick={() => setOpen(d.path)}>
                <span className="doc-title">{d.title}</span>
                <span className="muted small">{d.path}{d.tierSetByYou ? " · authority set by you" : ""}{d.excluded ? " · ignored" : ""}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="doc-view">
        {error && <div className="panel info" onClick={() => setError("")}>{error}</div>}
        {!doc && <div className="placeholder">{open ? "Opening…" : "Pick a document."}</div>}
        {doc && meta && (
          <>
            <div className="doc-head">
              <div>
                <h3>{meta.title}</h3>
                <div className="muted small">{doc.path} · {meta.role} · {meta.tokens.toLocaleString()} tokens</div>
              </div>
              <div className="row">
                {kit.canEditFiles && draft === null && <button className="btn" onClick={() => setDraft(doc.text)}>Edit text</button>}
                {draft !== null && (
                  <>
                    <button className="btn" onClick={() => setDraft(null)}>Cancel</button>
                    <button className="btn primary" onClick={() => void api.saveDoc(brand.id, doc.path, draft).then(() => (setDraft(null), setError('Saved. Use "Update brand" at the top so Orbit re-reads it (only this document is re-read).'), reload()), (e) => setError(e.message))}>Save</button>
                  </>
                )}
                {kit.canEditFiles && draft === null && (
                  <button className="btn subtle" onClick={() => confirm(`Delete ${doc.path}?`) && void api.deleteDoc(brand.id, doc.path).then(() => (setOpen(null), reload()), (e) => setError(e.message))}>Delete</button>
                )}
              </div>
            </div>

            {kit.canEdit && (
              <div className="doc-controls">
                <label>
                  <span className="muted small">Authority</span>
                  <select value={kit.overrides.docTiers[doc.path] ?? ""} disabled={busy} onChange={(e) => void edit({ op: "docTier", path: doc.path, tier: e.target.value || null })}>
                    <option value="">Decided by Orbit ({meta.tier})</option>
                    {TIERS.map((t) => <option key={t} value={t}>{t}: {TIER_HELP[t]}</option>)}
                  </select>
                </label>
                <label className="menu-check">
                  <input type="checkbox" checked={!meta.excluded} disabled={busy} onChange={(e) => void edit({ op: "excludeDoc", path: doc.path, excluded: !e.target.checked })} />
                  Use this document
                </label>
              </div>
            )}

            <div className="doc-split">
              <div className="doc-text">
                {draft !== null ? <textarea className="kit-textarea tall" value={draft} onChange={(e) => setDraft(e.target.value)} /> : <Markdown text={doc.text} />}
              </div>
              <div className="doc-took">
                <h4>What Orbit took from it</h4>
                {meta.tier === "historical" && <div className="muted small">Marked historical, so nothing here is used as a rule.</div>}
                {doc.rules.length === 0 && doc.claims.length === 0 && meta.tier !== "historical" && <div className="muted small">No rules or claims came from this document.</div>}
                {doc.rules.map((r) => (
                  <div key={r.id} className="took-item">
                    <span className="pill">{r.channel} · {r.kind.replace("_", " ")}{r.value ? ` ${r.value}` : ""}</span> {r.text}
                  </div>
                ))}
                {doc.claims.map((c) => (
                  <div key={c.id} className="took-item">
                    <span className={`pill ${c.status}`}>{c.status.replace("_", " ")}</span> {c.text}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Rules
function Rules({ brand, kit, edit, busy }: SectionProps) {
  const k = brand.kernel!;
  const [channel, setChannel] = useState<string>("everything");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState<{ channel: string; kind: Rule["kind"]; text: string; value: string } | null>(null);
  const disabled = Object.values(kit.overrides.rules).filter((e) => e.disabled).map((e) => e.original);
  const rows = k.rules.filter((r) => (channel === "everything" || r.channel === channel) && (!q || r.text.toLowerCase().includes(q.toLowerCase())));
  const edited = (r: Rule) => !!kit.overrides.rules[r.id] || r.id.startsWith("you_");

  return (
    <div>
      <div className="kit-toolbar">
        <div className="chips">
          {["everything", ...CHANNELS].map((c) => <button key={c} className={`chip ${channel === c ? "on" : ""}`} onClick={() => setChannel(c)}>{c === "all" ? "all channels" : c}</button>)}
        </div>
        <input className="kit-search" placeholder="Search rules" value={q} onChange={(e) => setQ(e.target.value)} />
        {kit.canEdit && <button className="btn primary" onClick={() => setAdding({ channel: channel === "everything" ? "all" : channel, kind: "style", text: "", value: "" })}>+ Add rule</button>}
      </div>
      {adding && (
        <div className="kit-card add-form">
          <select value={adding.channel} onChange={(e) => setAdding({ ...adding, channel: e.target.value })}>{CHANNELS.map((c) => <option key={c} value={c}>{c === "all" ? "all channels" : c}</option>)}</select>
          <select value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value as Rule["kind"] })}>
            <option value="style">Writing rule</option><option value="max_words">Word limit</option><option value="max_chars">Character limit</option><option value="banned_phrase">Never say</option>
          </select>
          {(adding.kind === "max_words" || adding.kind === "max_chars") && <input type="number" placeholder="Limit" value={adding.value} onChange={(e) => setAdding({ ...adding, value: e.target.value })} />}
          <input className="grow" placeholder={adding.kind === "banned_phrase" ? "Phrases, comma-separated" : "The rule, in one sentence"} value={adding.text} onChange={(e) => setAdding({ ...adding, text: e.target.value })} />
          <button className="btn" onClick={() => setAdding(null)}>Cancel</button>
          <button className="btn primary" disabled={busy || !adding.text.trim()} onClick={() => void edit({
            op: "addRule", channel: adding.channel, kind: adding.kind,
            text: adding.kind === "banned_phrase" ? `Never use: ${adding.text}` : adding.kind === "style" ? adding.text : `${adding.kind === "max_words" ? "Maximum words" : "Maximum characters"}: ${adding.value}. ${adding.text}`,
            value: adding.value ? Number(adding.value) : undefined,
            phrases: adding.kind === "banned_phrase" ? adding.text.split(",").map((p) => p.trim()).filter(Boolean) : undefined,
          }).then(() => setAdding(null))}>Add</button>
        </div>
      )}
      <div className="kit-table">
        {rows.map((r) => (
          <div key={r.id} className={`kit-row ${edited(r) ? "edited" : ""}`}>
            <span className="pill">{r.channel === "all" ? "all" : r.channel}</span>
            <div className="kit-row-main">
              {editing === r.id ? (
                <div className="row">
                  <input className="grow" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
                  <button className="btn primary" disabled={busy} onClick={() => void edit({ op: "rule", id: r.id, text: draft }).then(() => setEditing(null))}>Save</button>
                  <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              ) : (
                <div>{r.text}</div>
              )}
              <div className="muted small">
                {r.kind === "style" ? "checked by the reviewer" : r.kind === "banned_phrase" ? `blocked: ${r.phrases?.join(", ")}` : `${r.kind === "max_words" ? "word" : "character"} limit ${r.value}`} · {r.source.doc} <span className="tier">{r.tier}</span>
              </div>
            </div>
            {kit.canEdit && editing !== r.id && (
              <div className="kit-actions">
                {!r.id.startsWith("you_") && <button className="link-btn" onClick={() => (setEditing(r.id), setDraft(r.text))}>Edit</button>}
                {r.id.startsWith("you_") ? (
                  <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "removeAddedRule", id: r.id })}>Remove</button>
                ) : (
                  <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "rule", id: r.id, disabled: true })}>Turn off</button>
                )}
                {kit.overrides.rules[r.id] && <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "rule", id: r.id, revert: true })}>Undo edit</button>}
              </div>
            )}
          </div>
        ))}
        {!rows.length && <div className="placeholder">No rules here.</div>}
      </div>
      {disabled.length > 0 && (
        <details className="kit-card">
          <summary>{disabled.length} rule{disabled.length === 1 ? "" : "s"} turned off</summary>
          {disabled.map((r) => (
            <div key={r.id} className="kit-row off">
              <span className="pill">{r.channel}</span>
              <div className="kit-row-main"><s>{r.text}</s></div>
              <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "rule", id: r.id, revert: true })}>Turn back on</button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Claims
function Claims({ brand, kit, edit, busy }: SectionProps) {
  const k = brand.kernel!;
  const [status, setStatus] = useState<string>("usable");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<{ text: string; status: ClaimStatus; note: string } | null>(null);
  const filter = (c: Claim) =>
    (status === "all" || (status === "usable" ? c.status === "approved" || c.status === "qualified" : status === "blocked" ? ["banned", "expired", "not_cleared"].includes(c.status) : c.status === status)) &&
    (!q || c.text.toLowerCase().includes(q.toLowerCase()));
  const rows = k.claims.filter(filter);
  const count = (f: string) => k.claims.filter((c) => (f === "usable" ? c.status === "approved" || c.status === "qualified" : f === "blocked" ? ["banned", "expired", "not_cleared"].includes(c.status) : c.status === f)).length;

  return (
    <div>
      <p className="muted">Orbit states facts and figures only from <b>usable</b> claims. <b>Unverified</b> ones were found in lower-authority documents; approve them here if they're cleared.</p>
      <div className="kit-toolbar">
        <div className="chips">
          {[["usable", "Usable"], ["unverified", "Unverified"], ["blocked", "Never say"], ["all", "All"]].map(([v, l]) => (
            <button key={v} className={`chip ${status === v ? "on" : ""}`} onClick={() => setStatus(v)}>{l} {v !== "all" ? `(${count(v)})` : ""}</button>
          ))}
        </div>
        <input className="kit-search" placeholder="Search claims" value={q} onChange={(e) => setQ(e.target.value)} />
        {kit.canEdit && <button className="btn primary" onClick={() => setAdding({ text: "", status: "approved", note: "" })}>+ Add claim</button>}
      </div>
      {adding && (
        <div className="kit-card add-form">
          <input className="grow" placeholder='Exact wording, e.g. "Trusted by more than 140 customers"' value={adding.text} onChange={(e) => setAdding({ ...adding, text: e.target.value })} />
          <select value={adding.status} onChange={(e) => setAdding({ ...adding, status: e.target.value as ClaimStatus })}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select>
          <input placeholder="Condition or source (optional)" value={adding.note} onChange={(e) => setAdding({ ...adding, note: e.target.value })} />
          <button className="btn" onClick={() => setAdding(null)}>Cancel</button>
          <button className="btn primary" disabled={busy || !adding.text.trim()} onClick={() => void edit({ op: "addClaim", ...adding }).then(() => setAdding(null))}>Add</button>
        </div>
      )}
      <div className="kit-table">
        {rows.map((c) => (
          <div key={c.id} className={`kit-row ${kit.overrides.claims[c.id] || c.id.startsWith("you_") ? "edited" : ""}`}>
            {kit.canEdit ? (
              <select className={`status-select ${c.status}`} value={c.status} disabled={busy} title={STATUS_HELP[c.status]} onChange={(e) => void edit({ op: "claim", id: c.id, status: e.target.value })}>
                {STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
              </select>
            ) : (
              <span className={`pill ${c.status}`}>{c.status.replace("_", " ")}</span>
            )}
            <div className="kit-row-main">
              <div>{c.text}</div>
              <div className="muted small">{c.note}{c.validUntil ? ` · valid until ${c.validUntil}` : ""} · {c.sources.map((s) => s.doc).join(", ")}</div>
            </div>
            {kit.canEdit && (
              <div className="kit-actions">
                {kit.overrides.claims[c.id] && <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "claim", id: c.id, revert: true })}>Undo edit</button>}
                {c.id.startsWith("you_") && <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "removeAddedClaim", id: c.id })}>Remove</button>}
              </div>
            )}
          </div>
        ))}
        {!rows.length && <div className="placeholder">No claims here.</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Images
function Images({ brand, kit, edit, busy }: SectionProps) {
  const [show, setShow] = useState<"all" | "blocked" | "allowed">("all");
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const imgs = brand.images.filter((i) => show === "all" || (show === "blocked" ? i.blocked : !i.blocked));
  const cur = brand.images.find((i) => i.id === open);
  if (!brand.images.length) return <div className="placeholder">No image library yet. Upload images with a metadata file (JSON or CSV: file, description, tags, rights) so Orbit can pick visuals.</div>;
  return (
    <div className="images-kit">
      <div className="kit-toolbar">
        <div className="chips">
          {(["all", "blocked", "allowed"] as const).map((s) => <button key={s} className={`chip ${show === s ? "on" : ""}`} onClick={() => setShow(s)}>{s} ({s === "all" ? brand.images.length : brand.images.filter((i) => (s === "blocked" ? i.blocked : !i.blocked)).length})</button>)}
        </div>
      </div>
      <div className="images-layout">
        <div className="image-grid">
          {imgs.map((im) => (
            <button key={im.id} className={`img-tile ${im.blocked ? "blocked" : ""} ${open === im.id ? "on" : ""}`} onClick={() => (setOpen(im.id), setReason(im.blockReason))}>
              <img src={api.imageUrl(brand.id, im.file)} alt={im.description} loading="lazy" />
              {im.blocked && <span className="img-flag">Blocked</span>}
              {kit.overrides.images[im.id] && <span className="img-flag you">Edited</span>}
            </button>
          ))}
        </div>
        {cur && (
          <aside className="img-detail kit-card">
            <img src={api.imageUrl(brand.id, cur.file)} alt={cur.description} />
            <b>{cur.title || cur.file}</b>
            <div className="small">{cur.description}</div>
            <div className="muted small">{cur.type} · {cur.width}×{cur.height} · {cur.tags.join(", ")}</div>
            {cur.rawRestrictions && <div className="small"><b>Rights:</b> {cur.rawRestrictions}</div>}
            <div className={`img-verdict ${cur.blocked ? "blocked" : "ok"}`}>{cur.blocked ? `Blocked: ${cur.blockReason}` : "Allowed for new work"}</div>
            {kit.canEdit && (
              <>
                {cur.blocked ? (
                  <button className="btn" disabled={busy} onClick={() => void edit({ op: "image", id: cur.id, blocked: false, blockReason: "" })}>Allow this image</button>
                ) : (
                  <div className="row">
                    <input className="grow" placeholder="Why it can't be used" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <button className="btn" disabled={busy} onClick={() => void edit({ op: "image", id: cur.id, blocked: true, blockReason: reason || "Blocked by you" })}>Block</button>
                  </div>
                )}
                {kit.overrides.images[cur.id] && <button className="link-btn" disabled={busy} onClick={() => void edit({ op: "image", id: cur.id, revert: true })}>Undo, use Orbit's verdict</button>}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Conflicts
function Conflicts({ brand }: { brand: Brand }) {
  const k = brand.kernel!;
  return (
    <div>
      <p className="muted">Where your documents disagreed, and which source won (by the authority order in Overview).</p>
      {k.conflicts.map((c) => (
        <div key={c.id} className="kit-card conflict">
          <b>{c.topic}</b>
          <div className="win">✓ {c.winner}</div>
          <div className="lose"><s>{c.loser}</s></div>
          <div className="muted small">{c.reason}</div>
        </div>
      ))}
      {!k.conflicts.length && <div className="placeholder">No contradictions found.</div>}
    </div>
  );
}
