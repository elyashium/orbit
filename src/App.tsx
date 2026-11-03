import { useCallback, useEffect, useRef, useState } from "react";
import { AuthScreen } from "./components/AuthScreen";
import { BrandSetup } from "./components/BrandSetup";
import { Home } from "./components/Home";
import { currentSession, initSupabase, signOut } from "./session";
import type { Brand, Campaign, PendingChanges } from "../shared/types";
import { api, setUnauthorizedHandler, type BrandSummary, type Status } from "./api";
import { asMarkdown } from "./components/AssetsView";
import { BrandKit } from "./components/BrandKit";
import { MemoryDrawer } from "./components/MemoryDrawer";
import { Workspace } from "./components/Workspace";

type Tab = "plan" | "assets" | "history" | "brand" | "inspector";

function useInterval(fn: () => void, ms: number | null) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms === null) return;
    const id = setInterval(() => ref.current(), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** Download every asset of a campaign as one Markdown file, ready to hand to whoever publishes it. */
function exportCampaign(c: Campaign) {
  const plan = c.plans[c.plans.length - 1];
  const parts = [
    `# ${c.title}`,
    plan ? `${plan.objective}\n\n${plan.summary}` : "",
    ...c.assets
      .filter((a) => a.revisions.length)
      .map((a) => {
        const rev = a.revisions[a.revisions.length - 1];
        const open = rev.issues.filter((i) => !i.dismissed && i.severity === "error");
        const signed = a.signedOff?.rev === rev.rev ? `> ✓ Signed off ${new Date(a.signedOff.at).toLocaleDateString()}` : "> Not signed off yet";
        return [`---\n\n## ${a.planned.label} · ${a.planned.publishDate || "date tbd"} · ${a.planned.audience}`, signed, open.length ? `> ⚠ Open brand-check problems: ${open.map((i) => i.message).join("; ")}` : "", asMarkdown(a.planned, rev.content)].filter(Boolean).join("\n\n");
      }),
  ];
  const url = URL.createObjectURL(new Blob([parts.filter(Boolean).join("\n\n")], { type: "text/markdown" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: `${c.title.replace(/[^\w-]+/g, "-").slice(0, 60)}.md` });
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Tells the marketer when brand files changed since the last compile, and what an update would
 * cost. Updating is their call: an automatic swap could change the rules halfway through their work.
 */
function BrandChanges({ brand, onUpdate }: { brand: Brand; onUpdate: () => void }) {
  const [changes, setChanges] = useState<PendingChanges | null>(null);
  const check = useCallback(() => void api.changes(brand.id).then(setChanges, () => setChanges(null)), [brand.id]);
  useEffect(() => {
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [check, brand.changelog?.[0]?.at]);
  useInterval(check, 30_000);
  if (brand.updating) return <div className="update-bar">Updating the brand in the background… {brand.progress} <span className="muted">(you can keep working; the current rules apply until it finishes)</span></div>;
  if (!changes) return null;
  const n = changes.added.length + changes.changed.length + changes.removed.length;
  if (!n) return null;
  const list = [...changes.added.map((p) => `+ ${p}`), ...changes.changed.map((p) => `~ ${p}`), ...changes.removed.map((p) => `− ${p}`)];
  return (
    <div className="update-bar">
      <span title={list.join("\n")}>
        {n} brand file{n > 1 ? "s" : ""} changed since the last update ({[changes.added.length && `${changes.added.length} new`, changes.changed.length && `${changes.changed.length} edited`, changes.removed.length && `${changes.removed.length} removed`].filter(Boolean).join(", ")}).
        {changes.governance && " One of them sets which documents win, so every document will be re-ranked."}
      </span>
      <span className="muted small">Only changed sections are re-read · up to ≈{Math.round(changes.estimateTokens / 1000)}k tokens</span>
      <button className="btn primary" onClick={onUpdate}>Update brand</button>
    </div>
  );
}

const LAST_BRAND = "orbit:lastBrand";

/** Account menu: who is signed in, memory, brand, sign out. */
function AccountMenu({ email, accounts, memoryCount, brandName, recent, onOpen, onMemory, onBrand, onKit, onSignOut }: {
  email: string | null; accounts: boolean; memoryCount: number; brandName?: string;
  recent: { id: string; title: string; state?: string }[]; onOpen: (id: string) => void;
  onMemory: () => void; onBrand: () => void; onKit: () => void; onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const initial = (email ?? "Y")[0].toUpperCase();
  return (
    <div className="menu-wrap account">
      <button className="avatar-btn" title={email ?? "You"} onClick={() => setOpen(!open)}>{initial}</button>
      {open && (
        <div className="menu right" onMouseLeave={() => setOpen(false)}>
          {email && <div className="menu-head">{email}</div>}
          {recent.length > 0 && (
            <>
              <div className="menu-head">Recent campaigns</div>
              {recent.slice(0, 5).map((c) => (
                <button key={c.id} className="menu-campaign" onClick={() => (setOpen(false), onOpen(c.id))}>
                  <span>{c.title}</span>
                  <span className="muted small">{c.state === "review" ? "written" : c.state === "intake" ? "chatting" : c.state}</span>
                </button>
              ))}
              <div className="menu-sep" />
            </>
          )}
          <button onClick={() => (setOpen(false), onKit())}>Brand kit{brandName ? `: ${brandName}` : ""}</button>
          <button onClick={() => (setOpen(false), onBrand())}>Add or switch brand</button>
          <button onClick={() => (setOpen(false), onMemory())}>What Orbit remembers ({memoryCount})</button>
          {accounts && <button onClick={() => (setOpen(false), onSignOut())}>Sign out</button>}
        </div>
      )}
    </div>
  );
}

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [me, setMe] = useState<{ email: string | null; accounts: boolean } | null>(null);
  const [brands, setBrands] = useState<BrandSummary[]>([]);
  const [brand, setBrand] = useState<Brand | null>(null);
  const [campaigns, setCampaigns] = useState<{ id: string; title: string; createdAt?: string; state?: string }[]>([]);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [tab, setTab] = useState<Tab>("plan");
  const [selected, setSelected] = useState<string | undefined>();
  const [showMemory, setShowMemory] = useState(false);
  const [showBrand, setShowBrand] = useState(false);
  const [showKit, setShowKit] = useState(false);
  const [memoryCount, setMemoryCount] = useState(0);
  const [briefs, setBriefs] = useState<{ path: string; text: string }[]>([]);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);

  // 1. Server config; 2. session (when accounts are on).
  useEffect(() => {
    setUnauthorizedHandler(() => setSignedIn(false));
    void api.status().then(async (s) => {
      setStatus(s);
      if (s.auth.mode === "supabase") {
        const sb = initSupabase(s.auth.url, s.auth.anonKey);
        sb.auth.onAuthStateChange((_e, session) => setSignedIn(!!session));
        setSignedIn(!!(await currentSession()));
      } else setSignedIn(true);
    }, (e) => setError(`Can't reach the Orbit server: ${(e as Error).message}`));
  }, []);

  // 3. Once signed in: who am I, which brands.
  const loadBrands = useCallback(async (preferId?: string) => {
    const bs = await api.brands();
    setBrands(bs);
    const pick = bs.find((b) => b.id === preferId) ?? bs.find((b) => b.id === localStorage.getItem(LAST_BRAND)) ?? bs[0];
    setBrand(pick ? await api.brand(pick.id) : null);
  }, []);
  useEffect(() => {
    if (!signedIn) return;
    void api.me().then(setMe).catch(() => {});
    void loadBrands().catch((e) => setError(e.message));
  }, [signedIn, loadBrands]);
  useEffect(() => {
    if (brand?.id) localStorage.setItem(LAST_BRAND, brand.id);
  }, [brand?.id]);

  // Every campaign has its own link (?c=<id>): open it on load, and keep the address bar in step.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (!signedIn || !brand || deepLinked.current) return;
    deepLinked.current = true;
    const id = new URLSearchParams(location.search).get("c");
    if (id) void api.campaign(id).then(setCampaign, () => history.replaceState(null, "", location.pathname));
  }, [signedIn, brand?.id]);
  useEffect(() => {
    if (!deepLinked.current) return; // don't clear the link before it has been read
    const url = campaign ? `?c=${campaign.id}` : location.pathname;
    if (location.search !== (campaign ? `?c=${campaign.id}` : "")) history.replaceState(null, "", url);
  }, [campaign?.id]);

  const loadBrandSide = useCallback((b: Brand) => {
    void api.campaigns(b.id).then(setCampaigns);
    void api.memories(b.id).then((m) => setMemoryCount(m.filter((x) => x.active).length));
    void api.briefs(b.id).then(setBriefs);
  }, []);
  useEffect(() => {
    if (brand?.status === "ready") loadBrandSide(brand);
  }, [brand?.id, brand?.status, loadBrandSide]);

  // Poll while the brand is being read or the agent works.
  useInterval(() => brand && void api.brand(brand.id).then(setBrand), brand && ((brand.status !== "ready" && brand.status !== "error") || brand.updating) ? 2000 : null);
  // Campaign updates arrive over the live connection (see Workspace / useLive).

  // Move the workspace to where the action is.
  const prevState = useRef<string | undefined>();
  useEffect(() => {
    if (!campaign) return;
    if (campaign.state !== prevState.current) {
      if (campaign.state === "planned" || campaign.state === "clarifying") setTab("plan");
      if (campaign.state === "generating") setTab("assets");
    }
    prevState.current = campaign.state;
  }, [campaign?.state]);

  const guard = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const openCampaign = (id: string) => guard(async () => {
    setSelected(undefined);
    setCampaign(await api.campaign(id));
  });
  const goHome = () => {
    setCampaign(null);
    setSelected(undefined);
    if (brand) loadBrandSide(brand);
  };

  if (error && !status) return <div className="home"><div className="home-card"><p>{error}</p></div></div>;
  if (!status || signedIn === null) return <div className="home"><div className="home-card loading-card"><div className="spinner dark" /></div></div>;
  if (!signedIn) return <AuthScreen onSignedIn={() => setSignedIn(true)} />;

  const selectedLabel = campaign?.assets.find((a) => a.id === selected)?.planned.label;
  const ready = brand?.status === "ready";
  const reading = brand && !ready && brand.status !== "error";
  const account = (
    <AccountMenu
      email={me?.email ?? null}
      accounts={!!me?.accounts}
      memoryCount={memoryCount}
      brandName={brand?.name}
      recent={[...campaigns].reverse()}
      onOpen={(id) => (setShowKit(false), void openCampaign(id))}
      onMemory={() => setShowMemory(true)}
      onBrand={() => setShowBrand(true)}
      onKit={() => setShowKit(true)}
      onSignOut={() => void signOut().then(() => (setSignedIn(false), setCampaign(null), setBrand(null)))}
    />
  );
  const modals = (
    <>
      {showMemory && brand && <MemoryDrawer brandId={brand.id} onClose={() => setShowMemory(false)} onChange={() => loadBrandSide(brand)} />}
      {showBrand && (
        <BrandSetup
          brands={brands}
          current={brand}
          localPath={status.auth.mode === "local" ? status.defaultBrandPath : undefined}
          onClose={() => setShowBrand(false)}
          onReady={(b) => (setShowBrand(false), setCampaign(null), setShowKit(true), void loadBrands(b.id))}
          onSwitch={(id) => (setCampaign(null), void loadBrands(id))}
        />
      )}
    </>
  );

  // ---------- Brand kit as a full page (from home) ----------
  if (showKit && brand) {
    return (
      <div className="app kit-app">
        <header className="topbar">
          <button className="brand-home" onClick={() => setShowKit(false)} title="Back to Orbit home"><span className="mini-orb" /> Orbit</button>
          <span className="crumb">/</span>
          <span className="crumb-title">Brand kit</span>
          <div className="spacer" />
          <button className="btn ghost" onClick={() => setShowBrand(true)}>Add or switch brand</button>
          {account}
        </header>
        {error && <div className="error-bar" onClick={() => setError("")}>{error} (click to dismiss)</div>}
        {ready && <BrandChanges brand={brand} onUpdate={() => void guard(async () => setBrand(await api.updateBrand(brand.id)))} />}
        <BrandKit brand={brand} page onClose={() => setShowKit(false)} onBrand={setBrand} onRollback={(v) => void guard(async () => setBrand(await api.rollbackBrand(brand.id, v)))} />
        {modals}
      </div>
    );
  }

  // ---------- Home: one question, good starting points, recent work ----------
  if (!campaign) {
    return (
      <>
        <div className="home-corner">{account}</div>
        {error && <div className="error-bar floating" onClick={() => setError("")}>{error} (click to dismiss)</div>}
        <Home
          brandName={brand?.name}
          hasBrand={!!ready}
          briefs={briefs}
          models={status.models.writer ?? []}
          recent={[...campaigns].reverse()}
          memoryCount={memoryCount}
          notice={
            reading ? (
              <div className="home-notice"><span className="spinner dark" /> Reading {brand!.name}: {brand!.progress}</div>
            ) : brand?.status === "error" ? (
              <div className="home-notice warn">Couldn't read {brand.name}: {brand.error}. <button className="link-btn" onClick={() => void guard(async () => setBrand(await api.compileBrand(brand.id)))}>Try again</button></div>
            ) : ready && brand?.updating ? (
              <div className="home-notice"><span className="spinner dark" /> Updating {brand.name} in the background…</div>
            ) : null
          }
          onStart={(brief, settings) => guard(async () => {
            const c = await api.createCampaign(brand!.id, brief, settings);
            setCampaign(c);
            setTab("plan");
            setCampaigns((cs) => [...cs, { id: c.id, title: c.title, state: c.state, createdAt: c.createdAt }]);
          })}
          onOpenCampaign={(id) => void openCampaign(id)}
          onAddBrand={() => setShowBrand(true)}
          onOpenKit={() => setShowKit(true)}
          brandId={brand?.id}
          sttEnabled={!!status.stt}
        />
        {modals}
      </>
    );
  }

  // ---------- Workspace: threads | conversation | the work as cards ----------
  return (
    <>
      {error && <div className="error-bar floating" onClick={() => setError("")}>{error} (click to dismiss)</div>}
      {ready && brand && <BrandChanges brand={brand} onUpdate={() => void guard(async () => setBrand(await api.updateBrand(brand.id)))} />}
      {brand && (
        <Workspace
          campaign={campaign}
          brand={brand}
          campaigns={campaigns}
          memoryCount={memoryCount}
          sttEnabled={!!status.stt}
          account={account}
          setCampaign={setCampaign}
          setBrand={setBrand}
          onOpenCampaign={(id) => void openCampaign(id)}
          onNew={goHome}
          onRenamed={(id, title) => setCampaigns((cs) => cs.map((c) => (c.id === id ? { ...c, title } : c)))}
          onExport={() => exportCampaign(campaign)}
          onMemory={() => setShowMemory(true)}
          reloadMemory={() => loadBrandSide(brand)}
          guard={guard}
          onDelete={() =>
            confirm(`Delete "${campaign.title}"? Saved preferences are kept.`) &&
            void guard(async () => {
              await api.deleteCampaign(campaign.id);
              setCampaigns((cs) => cs.filter((x) => x.id !== campaign.id));
              goHome();
            })
          }
        />
      )}
      {modals}
    </>
  );
}
