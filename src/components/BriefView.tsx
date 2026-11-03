import { useEffect, useRef, useState } from "react";
import type { Campaign } from "../../shared/types";
import { api } from "../api";
import { Markdown } from "./Markdown";

const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/**
 * The campaign's brief: what it asks for. Orbit collects it from the chat (questions about the
 * brand and small talk stay out), or the marketer pastes, uploads or edits it here. Saving can
 * re-plan from it; written assets stay until the new plan is approved.
 */
/** "https://www.reuters.com/a/b" → "reuters.com" */
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

export function BriefView({ campaign, onSave }: {
  campaign: Campaign;
  onSave: (brief: string, replan: boolean) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(campaign.brief);
  const [note, setNote] = useState("");
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) setText(campaign.brief);
  }, [campaign.brief, editing]);

  const locked = !!campaign.busy || campaign.state === "generating";
  const hasPlan = campaign.plans.length > 0;
  const changed = text.trim() !== campaign.brief.trim();
  const asides = campaign.messages.filter((m) => m.role === "user" && m.aside).length;

  const upload = async (f: File | undefined, mode: "replace" | "append") => {
    if (!f) return;
    setNote(`Reading ${f.name}…`);
    try {
      const data = await new Promise<string>((ok, fail) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(",")[1] ?? "");
        r.onerror = () => fail(r.error);
        r.readAsDataURL(f);
      });
      const { text: got, warnings } = await api.extractText(f.name, data);
      setText((t) => (mode === "append" && t.trim() ? `${t.trimEnd()}\n\n${got}` : got));
      setEditing(true);
      setNote(`Read ${f.name} (${words(got).toLocaleString()} words). ${warnings?.length ? `${warnings[0]}. ` : ""}Review it, then save.`);
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const [mode, setMode] = useState<"replace" | "append">("replace");
  const pick = (m: "replace" | "append") => (setMode(m), file.current?.click());
  const save = (replan: boolean) => void onSave(text, replan).then(() => (setEditing(false), setNote("")));

  return (
    <div className="brief-view">
      <div className="brief-why">
        <b>What the brief does</b>
        <p>
          It's what this campaign is asking for. Orbit plans from it (assets, audience, dates, angle), checks it against the brand, and the brand wins
          when they disagree: a claim the brand doesn't allow is corrected in the plan, and a figure that appears only here is flagged until it's confirmed.
        </p>
        <p className="muted small">
          {campaign.briefEditedAt
            ? `You last edited it ${new Date(campaign.briefEditedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`
            : "Collected from what you said in chat."}
          {asides ? ` ${asides} message${asides === 1 ? " was" : "s were"} left out (questions and small talk).` : ""}
        </p>
      </div>

      <div className="brief-bar">
        <span className="muted small">{words(text).toLocaleString()} words</span>
        <div className="spacer" />
        <button className="btn" disabled={locked} onClick={() => pick("replace")}>Upload a brief</button>
        {campaign.brief.trim() && <button className="btn" disabled={locked} onClick={() => pick("append")}>Add a file to it</button>}
        {!editing && <button className="btn" disabled={locked} onClick={() => setEditing(true)}>Edit</button>}
        <input ref={file} type="file" hidden accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm" onChange={(e) => (void upload(e.target.files?.[0], mode), (e.target.value = ""))} />
      </div>
      {note && <div className="composer-note">{note}</div>}

      {editing ? (
        <>
          <textarea className="kit-textarea tall" value={text} onChange={(e) => setText(e.target.value)} placeholder="What are you making, for whom, by when? Paste or upload a brief." autoFocus />
          <div className="brief-actions">
            <button className="btn ghost" onClick={() => (setEditing(false), setText(campaign.brief), setNote(""))}>Cancel</button>
            <div className="spacer" />
            <button className="btn" disabled={locked || !text.trim() || !changed} onClick={() => save(false)}>Save</button>
            <button className="btn primary" disabled={locked || !text.trim()} onClick={() => save(true)}>{hasPlan ? "Save and re-plan" : "Save and plan"}</button>
          </div>
          {hasPlan && campaign.assets.length > 0 && <p className="muted small">Written assets stay as they are until you approve the new plan.</p>}
        </>
      ) : campaign.brief.trim() ? (
        <div className="brief-text"><Markdown text={campaign.brief} /></div>
      ) : (
        <div className="brief-empty muted">No brief yet. Describe the campaign in chat, or upload one here.</div>
      )}

      {(campaign.web ?? []).length > 0 && (
        <div className="brief-web">
          <b>From the web</b>
          <p className="muted small">What Orbit looked up for this campaign. The plan and the writer use it as dated, cited context, never as brand claims.</p>
          {campaign.web!.map((n) => (
            <div key={n.id} className="web-note">
              <div className="wn-q">{n.query}{n.when ? ` · ${n.when}` : ""}</div>
              <p>{n.summary}</p>
              {n.caution && <p className="wn-caution">Careful: {n.caution}</p>}
              <div className="web-sources">
                {n.sources.map((x) => (
                  <a key={x.url} href={x.url} target="_blank" rel="noreferrer noopener"><span className="ws-host">{hostOf(x.url)}</span><span className="ws-title">{x.title}</span></a>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
