import { useState } from "react";
import type { AssetContent, ImageRec, Kernel, PlannedAsset } from "../../shared/types";
import { Markdown } from "./Markdown";

interface Props {
  planned: PlannedAsset;
  content: AssetContent;
  image?: ImageRec;
  imageUrl?: string;
  kernel: Kernel;
}

/** Only web and mail links: a model-written "javascript:" or "data:" URL never becomes a live link. */
const safeHref = (url?: string | null) => (url && /^(https?:|mailto:)/i.test(url.trim()) ? url : "#");
const initials = (s: string) => s.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const words = (s = "") => (s.match(/\S+/g) ?? []).length;
const accent = (k: Kernel) => k.palette.find((p) => /primary|accent/i.test(p.role))?.hex ?? k.palette[0]?.hex ?? "#c2501f";
const ink = (k: Kernel) => k.palette.find((p) => /ink|text|dark/i.test(p.role))?.hex ?? "#15181c";
const ground = (k: Kernel) => k.palette.find((p) => /ground|background|light/i.test(p.role))?.hex ?? "#f6f3ee";

function Avatar({ name, color }: { name: string; color: string }) {
  return <div className="avatar" style={{ background: color }}>{initials(name)}</div>;
}

function LinkedIn({ planned, content, imageUrl, kernel }: Props) {
  const [expanded, setExpanded] = useState(false);
  const text = content.text ?? "";
  const fold = 210;
  const isPerson = !/company|page|brand|main/i.test(planned.author) && planned.author.trim().split(/\s+/).length <= 3 && !planned.author.toLowerCase().includes(kernel.brandName.toLowerCase());
  const name = isPerson ? planned.author : kernel.brandName;
  return (
    <div className="li-card">
      {isPerson && <div className="draft-banner">Draft for {planned.author} — they rewrite it and decide whether it runs. Not scheduled.</div>}
      <div className="li-head">
        <Avatar name={name} color={accent(kernel)} />
        <div>
          <div className="li-name">{name}</div>
          <div className="li-sub">{isPerson ? "Member" : "Company page"} · {planned.publishDate || "draft"}</div>
        </div>
      </div>
      <div className="li-text">
        {expanded || text.length <= fold ? text : text.slice(0, fold)}
        {!expanded && text.length > fold && (
          <button className="link-btn" onClick={() => setExpanded(true)}>…see more</button>
        )}
      </div>
      {imageUrl && <img className="li-img" src={imageUrl} alt={content.altText ?? ""} />}
      <div className="li-actions"><span>Like</span><span>Comment</span><span>Repost</span><span>Send</span></div>
      <div className="meter">{words(text)} words · fold after ~{fold} characters</div>
    </div>
  );
}

function X({ content, kernel }: Props) {
  const text = content.text ?? "";
  const handle = "@" + kernel.brandName.toLowerCase().replace(/[^a-z0-9]/g, "");
  return (
    <div className="x-card">
      <div className="x-head">
        <Avatar name={kernel.brandName} color={ink(kernel)} />
        <div><b>{kernel.brandName}</b> <span className="muted">{handle}</span></div>
      </div>
      <div className="x-text">{text}</div>
      <div className="x-actions"><span>Reply</span><span>Repost</span><span>Like</span><span>Share</span></div>
      <div className={`meter ${text.length > 280 ? "bad" : ""}`}>{text.length} / 280 characters</div>
    </div>
  );
}

function Email({ planned, content, imageUrl, kernel }: Props) {
  const [mode, setMode] = useState<"html" | "plain" | "noimg">("html");
  const plain = `${content.body ?? ""}\n\n${content.ctaLabel ?? ""}${content.ctaUrl ? `: ${content.ctaUrl}` : ""}`;
  return (
    <div className="email">
      <div className="inbox-row">
        <Avatar name={planned.author || kernel.brandName} color={accent(kernel)} />
        <div className="inbox-text">
          <div className="inbox-from">{planned.author || kernel.brandName}</div>
          <div className="inbox-subject">{content.subject}</div>
          <div className="inbox-pre">{content.preheader}</div>
        </div>
        <div className="muted small">{planned.publishDate}</div>
      </div>
      <div className="tabs small-tabs">
        {(["html", "noimg", "plain"] as const).map((m) => (
          <button key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m === "html" ? "Email" : m === "noimg" ? "Images off" : "Plain text"}</button>
        ))}
      </div>
      {mode === "plain" ? (
        <pre className="plain">{plain}</pre>
      ) : (
        <div className="email-body" style={{ ["--accent" as string]: accent(kernel) }}>
          <div className="email-brand" style={{ color: ink(kernel) }}>{kernel.brandName}</div>
          {imageUrl && (mode === "html" ? <img src={imageUrl} alt={content.altText ?? ""} /> : <div className="img-off">[image: {content.altText}]</div>)}
          <Markdown text={content.body ?? ""} />
          {content.ctaLabel && <a className="cta" href={safeHref(content.ctaUrl)} onClick={(e) => e.preventDefault()}>{content.ctaLabel}</a>}
          <div className="email-foot">You are receiving this because you subscribed to updates from {kernel.brandName}. Unsubscribe · Preferences</div>
        </div>
      )}
      <div className="meter">Subject {content.subject?.length ?? 0} chars · body {words(content.body)} words</div>
    </div>
  );
}

function Blog({ planned, content, imageUrl, kernel }: Props) {
  const minutes = Math.max(1, Math.round(words(content.body) / 230));
  return (
    <article className="blog" style={{ ["--accent" as string]: accent(kernel) }}>
      <div className="serp">
        <div className="serp-url">{kernel.brandName.toLowerCase().replace(/\s+/g, "")}.com › blog</div>
        <div className="serp-title">{content.title}</div>
        <div className="serp-desc">{content.metaDescription}</div>
      </div>
      <h1>{content.title}</h1>
      {content.dek && <p className="dek">{content.dek}</p>}
      <div className="byline">By {planned.author} · {planned.publishDate || "unscheduled"} · {minutes} min read</div>
      {imageUrl && <img className="hero" src={imageUrl} alt={content.altText ?? ""} />}
      <Markdown text={content.body ?? ""} />
      <div className="meter">{words(content.body)} words</div>
    </article>
  );
}

function Landing({ content, imageUrl, kernel }: Props) {
  const [mobile, setMobile] = useState(false);
  return (
    <div>
      <div className="tabs small-tabs">
        <button className={!mobile ? "on" : ""} onClick={() => setMobile(false)}>Desktop</button>
        <button className={mobile ? "on" : ""} onClick={() => setMobile(true)}>Mobile</button>
      </div>
      <div className={`landing ${mobile ? "mobile" : ""}`} style={{ ["--accent" as string]: accent(kernel), ["--ink" as string]: ink(kernel), ["--ground" as string]: ground(kernel) }}>
        <nav><b>{kernel.brandName}</b><span>Product</span><span>Docs</span><span>Pricing</span></nav>
        <section className="lp-hero">
          <div>
            <h1>{content.headline}</h1>
            <p>{content.subhead}</p>
            {content.ctaLabel && <span className="cta">{content.ctaLabel}</span>}
          </div>
          {imageUrl && <img src={imageUrl} alt={content.altText ?? ""} />}
        </section>
        {(content.sections ?? []).map((s, i) => (
          <section key={i} className={`lp-section ${i % 2 ? "alt" : ""}`}>
            <h2>{s.heading}</h2>
            <Markdown text={s.body} />
          </section>
        ))}
        {!!content.faq?.length && (
          <section className="lp-section">
            <h2>Questions</h2>
            {content.faq.map((f, i) => (
              <details key={i}><summary>{f.q}</summary><p>{f.a}</p></details>
            ))}
          </section>
        )}
        <footer>© {kernel.brandName}</footer>
      </div>
    </div>
  );
}

export function AssetPreview(props: Props) {
  switch (props.planned.platform) {
    case "linkedin": return <LinkedIn {...props} />;
    case "x": return <X {...props} />;
    case "email": return <Email {...props} />;
    case "blog": return <Blog {...props} />;
    case "landing": return <Landing {...props} />;
  }
}
