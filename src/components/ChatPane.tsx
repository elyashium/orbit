import { useEffect, useRef, useState } from "react";
import type { AgentStep, Campaign, Memory, Message, Question } from "../../shared/types";
import { api } from "../api";
import { Composer } from "./Composer";
import { Markdown } from "./Markdown";
import { GuidanceCard } from "./GuidanceCard";

interface Props {
  campaign: Campaign;
  deltas: Record<string, string>;
  selectedLabel?: string;
  memoryCount: number;
  brandId: string;
  sttEnabled: boolean;
  onSend: (text: string, remember?: string[]) => Promise<void>;
  onOpen: (what: "plan" | "brand" | { asset: string }) => void;
  onClearSelection: () => void;
  extraMenu: { label: string; onClick: () => void }[];
}

/** Text that types itself out once, the first time a new message appears. */
/** "https://www.reuters.com/a/b" → "reuters.com" */
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

function Reveal({ text, animate }: { text: string; animate: boolean }) {
  const [n, setN] = useState(animate ? 0 : text.length);
  useEffect(() => {
    if (!animate) return setN(text.length);
    let i = 0;
    const step = Math.max(2, Math.ceil(text.length / 60)); // about a second, whatever the length
    const id = window.setInterval(() => {
      i = Math.min(text.length, i + step);
      setN(i);
      if (i >= text.length) window.clearInterval(id);
    }, 16);
    return () => window.clearInterval(id);
  }, [text, animate]);
  return <><Markdown text={text.slice(0, n)} variant="chat" />{n < text.length && <span className="caret" />}</>;
}

/** Follow-up questions: one card each, options as tiles, your own words, and "remember this". */
function Questions({ questions, onSend, disabled }: { questions: Question[]; onSend: (t: string, remember?: string[]) => void; disabled: boolean }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  const answerOf = (q: Question, defaults: boolean) => (defaults ? q.recommended : custom[q.id]?.trim() || picked[q.id] || q.recommended);
  const send = (defaults: boolean) =>
    onSend(
      questions.map((q) => `${q.question} → ${answerOf(q, defaults)}`).join("\n"),
      questions.filter((q) => remember[q.id]).map((q) => `${q.question.replace(/\?$/, "")}: ${answerOf(q, defaults)}`),
    );
  return (
    <div className="q-stack">
      {questions.map((q, n) => (
        <div key={q.id} className="q-card">
          <div className="q-head">
            <span className="q-num">{n + 1}/{questions.length}</span>
            <div>
              <div className="q-text">{q.question}</div>
              <div className="q-why">{q.why}</div>
            </div>
          </div>
          <div className="q-options">
            {q.options.map((o, i) => {
              const on = !custom[q.id]?.trim() && (picked[q.id] ?? q.recommended) === o;
              return (
                <button key={o} className={`q-option ${on ? "on" : ""}`} disabled={disabled} onClick={() => (setPicked({ ...picked, [q.id]: o }), setCustom({ ...custom, [q.id]: "" }))}>
                  <span className="q-radio" />
                  <span className="q-option-body">
                    <span className="q-option-label">{o}{o === q.recommended && <em>recommended</em>}</span>
                    {q.effects?.[i] && <span className="q-option-effect">{q.effects[i]}</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="q-foot">
            <input className="q-custom" placeholder="…or answer in your own words" value={custom[q.id] ?? ""} disabled={disabled} onChange={(e) => setCustom({ ...custom, [q.id]: e.target.value })} />
            <label className="switch" title="Save this answer so future campaigns don't ask again">
              <input type="checkbox" checked={!!remember[q.id]} onChange={(e) => setRemember({ ...remember, [q.id]: e.target.checked })} />
              <span className="switch-track" /> remember
            </label>
          </div>
        </div>
      ))}
      <div className="q-actions">
        <button className="btn primary" disabled={disabled || questions.some(q => !answerOf(q, false)?.trim())} onClick={() => send(false)}>Send answers</button>
        <button className="btn ghost" disabled={disabled || questions.some(q => !q.options.includes(q.recommended))} onClick={() => send(true)}>Use your recommendations</button>
      </div>
    </div>
  );
}

function Steps({ steps }: { steps: AgentStep[] }) {
  return (
    <div className="steps">
      <div className="activity-heading"><span>AGENT ACTIVITY</span><span>{steps.filter(s => s.status === "done").length}/{steps.length} done</span></div>
      {steps.map((s) => (
        <div key={s.id} className={`step ${s.status}`}>
          <span className="step-icon">{s.status === "running" ? <span className="spinner dark" /> : s.status === "done" ? "✓" : "!"}</span>
          <span className="step-label">{s.label}</span>
          <span className="step-status">{s.status === "running" ? "Running" : s.status === "done" ? "Done" : "Failed"}</span>
          {s.detail && <div className="step-detail"><Markdown text={s.detail} /></div>}
        </div>
      ))}
    </div>
  );
}

/** Memories Orbit suggests from your earlier edits: keep each one, or turn it down for good. */
function Suggestions({ brandId, items }: { brandId: string; items: { id: string; text: string; evidence?: string; scope: string }[] }) {
  const [status, setStatus] = useState<Record<string, Memory["status"]>>({});
  useEffect(() => void api.memories(brandId).then((all) => setStatus(Object.fromEntries(all.map((m) => [m.id, m.status])))), [brandId]);
  const settle = (id: string, accept: boolean) => void api.settleSuggestion(id, accept).then((m) => setStatus((s) => ({ ...s, [id]: m.status })));
  return (
    <div className="suggest-card">
      {items.map((x) => (
        <div key={x.id} className="suggest-item">
          <div className="suggest-text">{x.text}{x.scope !== "all" ? <span className="muted small"> · {x.scope}</span> : null}</div>
          {x.evidence && <div className="muted small">{x.evidence}</div>}
          {status[x.id] === "suggested" ? (
            <div className="confirm-actions">
              <button className="btn primary" onClick={() => settle(x.id, true)}>Keep</button>
              <button className="btn ghost" onClick={() => settle(x.id, false)}>No thanks</button>
            </div>
          ) : status[x.id] ? (
            <div className="confirm-status">{status[x.id] === "active" ? "✓ Kept" : status[x.id] === "archived" ? "Turned down" : "Changed in memory"}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Bubble({ m, campaign, fresh, onSend, onOpen }: { m: Message; campaign: Campaign; fresh: boolean; onSend: Props["onSend"]; onOpen: Props["onOpen"] }) {
  const [open, setOpen] = useState(false);
  const card = m.card;
  if (m.role === "user") {
    const long = m.text.length > 500;
    return (
      <div className="cmsg user">
        <div className="cbubble">
          {long && !open ? `${m.text.slice(0, 280).trimEnd()}…` : m.text}
          {long && <button className="link-btn on-dark" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show full brief"}</button>}
        </div>
      </div>
    );
  }
  const lastQuestions = card?.type === "questions" && campaign.state === "clarifying" && campaign.messages.at(-1)?.id === m.id;
  return (
    <div className="cmsg assistant">
      <span className="cavatar" aria-hidden="true" />
      <div className="cbody">
        <div className="ctext"><Reveal text={m.text} animate={fresh} /></div>
        {card?.type === "steps" && <Steps steps={card.steps} />}
        {card?.type === "guidance" && <GuidanceCard card={card} disabled={!!campaign.busy} onDiscuss={t => void onSend(t)} onOpenKit={() => onOpen("brand")} />}
        {card?.type === "questions" && lastQuestions && <Questions questions={card.questions} onSend={(t, r) => void onSend(t, r)} disabled={!!campaign.busy} />}
        {card?.type === "plan" && (
          <button className="chip-link" onClick={() => onOpen("plan")}>Plan revision {card.revision} · {campaign.plans.find((p) => p.revision === card.revision)?.assets.length ?? 0} assets →</button>
        )}
        {card?.type === "edit" && (
          <button className="chip-link proof" onClick={() => onOpen({ asset: card.assetId })}>✓ revision {card.fromRev} → {card.toRev} · {card.unchanged} other assets untouched</button>
        )}
        {card?.type === "memory" && (
          <div className="chip-link memory">
            {card.saved.length > 0 && <div>Remembered: {card.saved.join("; ")}</div>}
            {card.notes?.length ? <div>Noted for this campaign: {card.notes.join("; ")}</div> : null}
            {card.replaced?.map((r) => <div key={r.to}>Updated: <s>{r.from}</s> → {r.to}</div>)}
          </div>
        )}
        {card?.type === "suggestions" && <Suggestions brandId={campaign.brandId} items={card.items} />}
        {card?.type === "sources" && (
          <div className="web-sources">
            {card.items.map((x) => (
              <a key={x.url} href={x.url} target="_blank" rel="noreferrer noopener" title={x.url}>
                <span className="ws-host">{hostOf(x.url)}</span>
                <span className="ws-title">{x.title}</span>
                {x.date && <span className="ws-date">{x.date}</span>}
              </a>
            ))}
          </div>
        )}
        {card?.type === "confirm" && (
          <div className={`confirm-card c-${card.status}`}>
            <ul>{card.actions.map((x, i) => <li key={i}>{x.label}</li>)}</ul>
            {card.status === "pending" ? (
              <div className="confirm-actions">
                <button className="btn primary" disabled={!!campaign.busy} onClick={() => void onSend("Yes")}>Yes, do it</button>
                <button className="btn ghost" disabled={!!campaign.busy} onClick={() => void onSend("No")}>Cancel</button>
              </div>
            ) : (
              <div className="confirm-status">{card.status === "done" ? `✓ Done${card.result ? ` · ${card.result}` : ""}` : card.status === "cancelled" ? "Cancelled" : card.status === "lapsed" ? "Not applied (you moved on)" : `Failed: ${card.result ?? ""}`}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function suggestions(c: Campaign, selectedLabel?: string): string[] {
  if (c.busy) return [];
  if (selectedLabel) return [`Make ${selectedLabel} punchier`, `Cut ${selectedLabel} by a third`, `Warmer, less salesy`, `Open with the reader's problem`];
  if (c.state === "intake") return ["A LinkedIn and email push for our new launch", "What claims am I allowed to make?", "What's our word limit on LinkedIn?"];
  if (c.state === "planned") return ["Approve and write it", "Add an X post", "Move everything a week later", "Make the tone more direct"];
  if (c.state === "review" && c.assets.length) return ["Fix anything that needs a look", `Rename this campaign`, "From now on, sign emails with a person's name"];
  return [];
}

/**
 * The conversation, centred like a chat app: messages scroll, the composer stays at the bottom.
 * Replies stream in as they're generated; tool steps tick off as the agent works.
 */
export function ChatPane({ campaign, deltas, selectedLabel, memoryCount, brandId, sttEnabled, onSend, onOpen, onClearSelection, extraMenu }: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string> | null>(null);
  // Messages that exist when the campaign opens don't animate; new ones do.
  if (seen.current === null) seen.current = new Set(campaign.messages.map((m) => m.id));
  useEffect(() => {
    seen.current = new Set(campaign.messages.map((m) => m.id));
  }, [campaign.id]);

  // Before the reply is posted, stream the reply; after it, stream whatever the tools are producing (a plan).
  const lastIsUser = campaign.messages.at(-1)?.role === "user";
  const live = campaign.busy ? (lastIsUser ? deltas.reply : deltas.plan) : "";
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 240) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [campaign.messages.length, campaign.busy, live]);

  const submit = async (value = text, remember?: string[]) => {
    if (!value.trim() || sending) return;
    setSending(true);
    try {
      await onSend(value, remember);
      setText("");
    } finally {
      setSending(false);
    }
  };
  const tips = suggestions(campaign, selectedLabel);

  return (
    <div className="chat-pane">
      <div className="chat-scroll" ref={scroller}>
        <div className="chat-col">
          {(campaign.plans.at(-1)?.applied?.length ?? 0) > 0 && (
            <div className="memory-note">Using what you've told me: {campaign.plans.at(-1)!.applied!.map((m) => m.text).join(" · ")}</div>
          )}
          {campaign.messages.map((m) => {
            const fresh = !seen.current!.has(m.id);
            if (fresh) queueMicrotask(() => seen.current!.add(m.id));
            return <Bubble key={m.id} m={m} campaign={campaign} fresh={fresh} onSend={submit} onOpen={onOpen} />;
          })}
          {campaign.busy && (
            <div className="cmsg assistant">
              <span className="cavatar thinking" aria-hidden="true" />
              <div className="cbody">
                <div className="ctext">{live ? <><Markdown text={live} variant="chat" /><span className="caret" /></> : <span className="thinking-text">{campaign.busy}</span>}</div>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="chat-dock">
        <div className="chat-col">
          {selectedLabel && <div className="target">Talking about <b>{selectedLabel}</b> <button className="link-btn" onClick={onClearSelection}>clear</button></div>}
          {tips.length > 0 && (
            <div className="chips tips">
              {tips.map((t) => <button key={t} className="chip" onClick={() => setText(t)}>{t}</button>)}
            </div>
          )}
          <Composer
            value={text}
            onChange={setText}
            onSubmit={() => void submit()}
            placeholder={campaign.state === "generating" ? "Writing the assets… you can ask for changes when they're done." : campaign.state === "intake" ? "Tell me what you're making, or ask about the brand…" : campaign.state === "clarifying" ? "Answer, or tell me more about the campaign…" : selectedLabel ? `What should change in ${selectedLabel}?` : "Ask for anything: change the plan, edit an asset, rename, set the voice…"}
            busy={sending || !!campaign.busy || campaign.state === "generating"}
            brandId={brandId}
            sttEnabled={sttEnabled}
            extraMenu={extraMenu}
          />
          <div className="dock-hint">Enter to send · Shift+Enter for a new line{memoryCount ? ` · ${memoryCount} saved preference${memoryCount > 1 ? "s" : ""}` : ""}</div>
        </div>
      </div>
    </div>
  );
}
