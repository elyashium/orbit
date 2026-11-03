import { useEffect, useState, type ReactNode } from "react";
import type { CampaignSettings } from "../../shared/types";
import { AsciiField } from "./AsciiField";
import { Composer } from "./Composer";
import { OrbitScene } from "./OrbitScene";

/** Scale the hero with the window height, so the whole home screen always fits without scrolling. */
function useHeroSize() {
  const calc = () => Math.round(Math.max(120, Math.min(Math.min(window.innerWidth * 0.13, 240), (window.innerHeight - 420) * 0.5 + 110)));
  const [size, setSize] = useState(calc);
  useEffect(() => {
    const on = () => setSize(calc());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return size;
}

interface Props {
  brandName?: string;
  hasBrand: boolean;
  briefs: { path: string; text: string }[];
  models: string[];
  recent: { id: string; title: string; state?: string; createdAt?: string }[];
  memoryCount: number;
  /** Status line under the title (e.g. the brand is still being read). */
  notice?: ReactNode;
  onStart: (brief: string, settings: CampaignSettings) => Promise<void>;
  onOpenCampaign: (id: string) => void;
  onAddBrand: () => void;
  onOpenKit: () => void;
  brandId?: string;
  sttEnabled: boolean;
}

const GOALS: ["awareness" | "consideration" | "conversion", string, string][] = [
  ["awareness", "Awareness", "Get the name out: reach, memorable ideas, soft calls to action"],
  ["consideration", "Consideration", "Help people evaluate: proof, comparisons, depth"],
  ["conversion", "Conversion", "Drive the action: demos, sign-ups, clear calls to action"],
];
const CHANNELS: ["linkedin" | "x" | "email" | "blog" | "landing", string][] = [["linkedin", "LinkedIn"], ["x", "X"], ["email", "Email"], ["blog", "Blog"], ["landing", "Landing page"]];
const STRICT: ["relaxed" | "balanced" | "strict", string, string][] = [
  ["relaxed", "Relaxed", "Only real problems are flagged; small overruns and style notes are let go"],
  ["balanced", "Balanced", "Problems are flagged, small things become notes"],
  ["strict", "Strict", "Every limit is exact and every note is raised"],
];

/** The front door: the mark on the left, one conversation on the right. Recent work lives in the account menu. */
/**
 * The customise control: a dial with tick marks, a filled arc and a marker. The face turns when the
 * panel opens (the button itself doesn't move, so its dotted shadow stays put).
 */
function Dial() {
  const ticks = [-60, -30, 0, 30, 60, 90].map((deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return { x1: 24 + Math.cos(a) * 19.5, y1: 24 + Math.sin(a) * 19.5, x2: 24 + Math.cos(a) * 22.5, y2: 24 + Math.sin(a) * 22.5 };
  });
  return (
    <svg className="dial-face" width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="22.5" fill="#fff" stroke="currentColor" strokeWidth="2" />
      {/* the filled band on the left, between the outer ring and the inner face */}
      <path d="M 7.4 33.6 A 19.2 19.2 0 0 1 14.4 7.4" fill="none" stroke="var(--pink)" strokeWidth="5.4" />
      {ticks.map((t, i) => <line key={i} {...t} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />)}
      <circle cx="24" cy="24" r="16.5" fill="#fff" stroke="currentColor" strokeWidth="2" />
      <circle cx="17.5" cy="15" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

/** Open a menu on whichever side of its button has more room, and cap its height to that room (it scrolls inside). */
function fitMenu(el: HTMLDivElement | null) {
  if (!el?.parentElement || window.matchMedia("(max-width: 760px)").matches) return; // phones: a bottom sheet (CSS)
  const anchor = el.parentElement.getBoundingClientRect();
  const height = el.getBoundingClientRect().height;
  const below = window.innerHeight - anchor.bottom - 16;
  const above = anchor.top - 16;
  if (height > below && above > below) Object.assign(el.style, { top: "auto", bottom: "calc(100% + 12px)" });
  else Object.assign(el.style, { top: "calc(100% + 12px)", bottom: "auto" });
}

export function Home({ brandName, hasBrand, models, memoryCount, notice, onStart, onAddBrand, onOpenKit, brandId, sttEnabled }: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [model, setModel] = useState(models[0] ?? "");
  const [settings, setSettings] = useState<CampaignSettings>({ creativity: 0.7, research: true });
  const [menu, setMenu] = useState<"model" | "settings" | null>(null);
  const heroSize = useHeroSize();
  useEffect(() => setModel((m) => m || models[0] || ""), [models]);

  const submit = async () => {
    if (!text.trim() || sending || !hasBrand) return;
    setSending(true);
    try {
      await onStart(text.trim(), { ...settings, writerModel: model || undefined });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="home split-home" onClick={() => setMenu(null)}>
      <AsciiField />
      {/* Left: the mark, out in the open on the page */}
      <div className="home-left">
        <OrbitScene size={heroSize} planes={1} />
        <div className="hero-text">
          <span className="tag"><span className="tag-dot" />CAMPAIGN AGENT</span>
          <h1 className="home-title">Orbit</h1>
          <p className="home-sub">Your AI partner for work that matters.</p>
        </div>
      </div>
      {/* Right: just the conversation, on a translucent panel over the field */}
      <div className="home-right">
       <div className="home-card chat-only">
        <h2 className="chat-hello">{hasBrand ? "What are we making today?" : "Let's start with your brand."}</h2>
        {notice}

        <Composer
          value={text}
          onChange={setText}
          onSubmit={() => void submit()}
          placeholder={hasBrand ? "Describe a campaign, or paste or attach a brief…" : "Add your brand first, so everything I write sounds like you"}
          disabled={!hasBrand}
          busy={sending}
          brandId={brandId}
          sttEnabled={sttEnabled}
          extraMenu={[{ label: "Open the brand kit", onClick: onOpenKit }, { label: "Add or switch brand", onClick: onAddBrand }]}
          autoFocus
        />

        <div className="home-tools" onClick={(e) => e.stopPropagation()}>
          {hasBrand && <button className="brand-chip" title="Open the brand kit: see and correct what Orbit knows about your brand" onClick={onOpenKit}>{brandName} · brand kit</button>}
          <div className="spacer" />
          {models.length > 0 && (
            <div className="menu-wrap">
              <button className="tool-btn" onClick={() => setMenu(menu === "model" ? null : "model")}>
                {model.split("/").pop()} <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
              </button>
              {menu === "model" && (
                <div className="menu">
                  <div className="menu-head">Writing model</div>
                  {models.map((m) => (
                    <button key={m} className={m === model ? "on" : ""} onClick={() => (setModel(m), setMenu(null))}>{m.split("/").pop()}</button>
                  ))}
                  <div className="menu-note">Planning and brand checks use their own models.</div>
                </div>
              )}
            </div>
          )}
          <div className="menu-wrap">
            <button className={`dial-btn ht ${menu === "settings" ? "on" : ""}`} title="Customise this campaign" aria-label="Customise this campaign" aria-expanded={menu === "settings"} onClick={() => setMenu(menu === "settings" ? null : "settings")}>
              <Dial />
            </button>
            {menu === "settings" && (
              <div className="menu wide settings-menu" ref={fitMenu}>
                <div className="sm-col">
                  <div className="menu-head">Goal</div>
                  <div className="pill-seg ht">
                    {GOALS.map(([v, l, hint]) => (
                      <button key={v} title={hint} className={settings.goal === v ? "on" : ""} onClick={() => setSettings({ ...settings, goal: settings.goal === v ? undefined : v })}>{l}</button>
                    ))}
                  </div>
                  <div className="menu-head">Brand check</div>
                  <div className="pill-seg ht">
                    {STRICT.map(([v, l, hint]) => (
                      <button key={v} title={hint} className={(settings.strictness ?? "balanced") === v ? "on" : ""} onClick={() => setSettings({ ...settings, strictness: v })}>{l}</button>
                    ))}
                  </div>
                  <label className="switch-row">
                    <span>Look up fresh statistics and news on the web</span>
                    <input type="checkbox" checked={settings.research !== false} onChange={(e) => setSettings({ ...settings, research: e.target.checked })} />
                    <span className={`switch ${settings.research !== false ? "on" : ""}`} aria-hidden="true"><span className="sw-knob ht" /></span>
                  </label>
                </div>
                <div className="sm-col">
                  <div className="menu-head">Channels <span className="menu-head-note">{settings.channels?.length ? "only these" : "none picked: Orbit chooses"}</span></div>
                  <div className="chip-row">
                    {CHANNELS.map(([v, l]) => {
                      const on = settings.channels?.includes(v);
                      return (
                        <button key={v} className={`chip-toggle ht ${on ? "on" : ""}`} aria-pressed={!!on} onClick={() => setSettings({ ...settings, channels: on ? settings.channels!.filter((x) => x !== v) : [...(settings.channels ?? []), v] })}>
                          <span className="tick"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5 9-10" /></svg></span>
                          {l}
                        </button>
                      );
                    })}
                  </div>
                  <div className="menu-head">Creativity · {(settings.creativity ?? 0.7).toFixed(1)} <span className="menu-head-note">{(settings.creativity ?? 0.7) <= 0.35 ? "close to proven phrasing" : (settings.creativity ?? 0.7) >= 0.95 ? "fresher angles, same rules" : "balanced"}</span></div>
                  <div className="knob-slider" style={{ ["--f" as string]: String((settings.creativity ?? 0.7) / 1.2) }}>
                    <div className="ks-track"><div className="ks-fill" /></div>
                    <input type="range" min={0} max={1.2} step={0.1} value={settings.creativity ?? 0.7} aria-label="Creativity" onChange={(e) => setSettings({ ...settings, creativity: Number(e.target.value) })} />
                    <div className="ks-knob ht" />
                  </div>
                  <div className="slider-ends"><span>SAFE</span><span>BALANCED</span><span>BOLD</span></div>
                  {memoryCount > 0 && <div className="menu-note">{memoryCount} saved preference{memoryCount > 1 ? "s" : ""} will apply.</div>}
                </div>
              </div>
            )}
          </div>
        </div>

        {!hasBrand && !notice && (
          <button className="add-brand-cta" onClick={onAddBrand}>
            <b>Start by adding your brand</b>
            <span>Upload your brand folder (guidelines, playbooks, claims, image library). Orbit reads it once and keeps everything you make on-brand.</span>
          </button>
        )}

       </div>
      </div>
    </div>
  );
}
