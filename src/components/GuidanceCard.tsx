import type { Message } from "../../shared/types";
import { Markdown } from "./Markdown";

export function GuidanceCard({ card, disabled, onDiscuss, onOpenKit }: {
  card: Extract<NonNullable<Message["card"]>, { type: "guidance" }>;
  disabled: boolean;
  onDiscuss: (text: string) => void;
  onOpenKit: () => void;
}) {
  return <section className="guidance-stack" aria-label="Suggested next steps">
    <div className="guidance-heading"><span className="tag">SUGGESTED NEXT STEPS</span><span className="muted small">{card.items.length} suggestions · not applied</span></div>
    {card.items.map((item, i) => <article className="guidance-card" key={i}>
      <div className="guidance-title"><span className="q-num">{String(i + 1).padStart(2, "0")}</span><h3>{item.title}</h3></div>
      <div className="guidance-detail"><Markdown text={item.detail} /></div>
      <div className="guidance-next"><span className="guidance-label">NEXT STEP</span><Markdown text={item.nextStep} /></div>
      <button className="btn ghost" disabled={disabled} onClick={() => onDiscuss(`Explain this suggestion in more detail: ${item.title}. ${item.nextStep}\nOnly explain the options; do not change the brand kit or campaign.`)}>Discuss this step ↗</button>
    </article>)}
    {!!card.sources.length && <details className="guidance-sources"><summary>{card.sources.length} sources</summary><ul>{card.sources.map(s => <li key={s}>{s}</li>)}</ul></details>}
    <button className="chip-link" onClick={onOpenKit}>Open brand kit →</button>
  </section>;
}
