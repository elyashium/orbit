import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  alternatives, applyAlternative, approve, recoverInterrupted, replanFromBrief, say, signOff, dismissIssue, estimatePlan, fixAsset, planCampaign, recheckAsset, restoreIssue,
  restoreCampaignVersion, restyleAll, retryAsset, setStyle, undoAsset,
} from "./agent.js";
import { compileBrand, pendingChanges, rollbackBrand, sampleBriefs } from "./compile.js";
import { history } from "./history.js";
import { explainFailure, temperatureIgnoredBy } from "./llm.js";
import { recordBrand, recordCampaign } from "./versions.js";
import { config, PRICES } from "./config.js";
import { blockedTerms, resetIndex } from "./context.js";
import { injectionSignals, neutralize } from "./guard.js";
import { initStore, newId, store } from "./store.js";
import { brandHealth, overridesOf, recordOverride, type OverrideOp } from "./overrides.js";
import { sttEnabled, transcribe } from "./speech.js";
import { digests, memories, migrateLegacyMemories, rememberPreferences, withReview } from "./memory.js";
import { catchUp, settleSuggestion, suggestionsCard } from "./reflect.js";
import { forgetThread, handleMessage, resumeInterruptedTurns } from "./turn.js";
import { closeSqlite } from "./graph/sqlite.js";
import { subscribe } from "./live.js";
import { htmlToMarkdown } from "./convert.js";
import type { Brand, Campaign, Memory, Trace } from "../shared/types.js";

const app = express();
app.use(express.json({ limit: "30mb" }));
app.disable("x-powered-by");

// Only this app's own pages may call the API (it runs on this machine, for one person).
// - Origin: another website's page in your browser can't post to it.
// - Host: a website that points its own name at 127.0.0.1 ("DNS rebinding") looks same-origin to the
//   browser, which then sends no Origin header; the Host header still carries the site's name.
const LOCAL = "(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?";
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !new RegExp(`^http://${LOCAL}$`).test(origin)) return res.status(403).json({ error: "Forbidden origin" });
  if (!new RegExp(`^${LOCAL}$`).test(req.headers.host ?? "")) return res.status(403).json({ error: "Forbidden host" });
  next();
});

const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

/** Run agent work in the background, exposing a busy label and surfacing errors in chat. */
function runInBackground(c: Campaign, label: string, work: () => Promise<void>) {
  c.busy = label;
  store.saveCampaign(c);
  void (async () => {
    try {
      await work();
    } catch (e) {
      c.messages.push({ id: newId("m"), role: "assistant", text: explainFailure(e), at: new Date().toISOString() });
    } finally {
      c.busy = undefined;
      store.saveCampaign(c);
    }
  })();
}

/** A readable campaign title: the brief's heading, else its "Re:"/subject line, else its first real sentence. */
function titleOf(brief: string): string {
  const clean = (t: string) => t.replace(/[*_#`]/g, "").replace(/^(campaign brief|re|subject)\s*:\s*/i, "").trim().slice(0, 80);
  const heading = brief.match(/^#{1,3}\s+(.+)$/m)?.[1];
  const re = brief.match(/^\W*(?:re|subject)\W*:\W*\s*(.+)$/im)?.[1];
  const first = brief.split("\n").map((l) => l.trim()).find((l) => l.length > 15 && !/^\W*(from|to|date|cc|status|reviewers)\W*:/i.test(l));
  return clean(heading ?? re ?? first ?? "") || "New campaign";
}

/** The agent is working on this campaign: a reply in progress, or assets being written. */
const working = (c: Campaign) => !!c.busy || c.state === "generating";

const notFound = (what: string) => Object.assign(new Error(`${what} not found`), { status: 404 });
function mustCampaign(id: string) {
  const c = store.campaign(id);
  if (!c) throw notFound("Campaign");
  return c;
}
function mustBrand(id: string) {
  const b = store.brand(id);
  if (!b) throw notFound("Brand");
  return b;
}
/** History docs are campaigns or brands; check whichever it is. */
const mustDoc = (docId: string) => (store.campaign(docId) ? mustCampaign(docId) : mustBrand(docId));

// ---------------- status ----------------
app.get("/api/status", (_req, res) => {
  res.json({
    llmConfigured: !!config.llm.apiKey,
    baseUrl: config.llm.baseUrl,
    models: config.llm.models,
    research: !!config.firecrawlKey,
    stt: sttEnabled(),
    temperatureIgnoredBy: temperatureIgnoredBy(),
    defaultBrandPath: existsSync("candidate") ? path.resolve("candidate") : "",
  });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));

// ---------------- brands ----------------
app.get("/api/brands", (_req, res) => res.json(store.brands().map(({ kernel, images, docs, ...b }) => ({ ...b, docCount: docs.length }))));

/** Import a folder on this machine. */
app.post("/api/brands", wrap((req, res) => {
  const root = path.resolve(String(req.body?.path ?? ""));
  if (!existsSync(root)) return res.status(400).json({ error: `Folder not found: ${root}` });
  const existing = store.brands().find((b) => b.root === root);
  const brand: Brand = existing ?? { id: newId("brand"), source: "folder", name: path.basename(root), root, status: "importing", progress: "Starting…", docs: [], images: [], createdAt: new Date().toISOString() };
  if (!brand.kernel) brand.status = "importing"; // an existing brand stays usable while it updates
  brand.error = undefined;
  store.saveBrand(brand);
  resetIndex(brand.id);
  void compileBrand(brand);
  res.json(brand);
}));

/** What changed in the folder since the last compile (file hashes only, no model calls). */
app.get("/api/brands/:id/changes", wrap((req, res) => {
  res.json(pendingChanges(mustBrand(req.params.id)));
}));

/** Apply folder changes. Unchanged documents, sections and images come from cache. */
app.post("/api/brands/:id/update", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (b.updating || b.status === "compiling") return res.status(409).json({ error: "An update is already running." });
  // Swapping the kernel mid-generation would mix two rule sets within one campaign.
  const writing = store.campaigns(b.id).find((c) => c.state === "generating");
  if (writing) return res.status(409).json({ error: `Wait until "${writing.title}" finishes writing, then update the brand.` });
  resetIndex(b.id);
  void compileBrand(b);
  res.json({ ...b, updating: true });
}));

app.get("/api/brands/:id", wrap((req, res) => res.json(mustBrand(req.params.id))));

app.get("/api/brands/:id/briefs", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  res.json(existsSync(b.root) ? sampleBriefs(b.root) : []);
}));

// ---- browser upload: create an empty brand, send its files in batches, then compile.
const uploadsRoot = path.resolve(config.dataDir, "uploads");
app.post("/api/brands/upload", wrap((req, res) => {
  const name = String(req.body?.name ?? "").trim().slice(0, 80) || "My brand";
  const id = newId("brand");
  const root = path.join(uploadsRoot, id);
  mkdirSync(root, { recursive: true });
  const brand: Brand = { id, source: "upload", name, root, status: "importing", progress: "Waiting for files…", docs: [], images: [], createdAt: new Date().toISOString() };
  store.saveBrand(brand);
  res.json(brand);
}));

const TEXT_OR_DATA = /\.(md|markdown|mdx|txt|json|csv|pdf|docx|html?)$/i;
const IMAGE = /\.(jpe?g|png|webp|gif|svg)$/i;
app.post("/api/brands/:id/files", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (b.source !== "upload") return res.status(400).json({ error: "This brand reads from a folder on disk." });
  const files: { path: string; data: string }[] = Array.isArray(req.body?.files) ? req.body.files : [];
  let saved = 0;
  for (const f of files) {
    const rel = String(f.path ?? "").replaceAll("\\", "/").split("/").filter((p) => p && p !== "." && p !== "..").join("/");
    if (!rel || !(TEXT_OR_DATA.test(rel) || IMAGE.test(rel))) continue; // only brand documents and images
    const buf = Buffer.from(String(f.data ?? ""), "base64");
    if (buf.length > 15 * 1024 * 1024) continue;
    const target = path.resolve(b.root, rel);
    if (!target.startsWith(path.resolve(b.root) + path.sep)) continue; // no escaping the brand folder
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, buf);
    saved++;
  }
  b.progress = `Received files…`;
  store.saveBrand(b);
  res.json({ saved });
}));

app.post("/api/brands/:id/compile", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (b.updating || b.status === "compiling") return res.status(409).json({ error: "Already reading this brand." });
  resetIndex(b.id);
  void compileBrand(b);
  res.json({ ...b, status: b.kernel ? b.status : "compiling" });
}));

app.delete("/api/brands/:id", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (store.campaigns(b.id).some((c) => c.state === "generating")) return res.status(409).json({ error: "A campaign for this brand is still being written." });
  b.status = "error";
  b.error = "Deleted";
  store.saveBrand({ ...b, deleted: true }); // soft delete: hidden, but files and history stay on disk
  res.json({ ok: true });
}));

// ---------------- voice + attachments ----------------
/** Mic button: a short recording in, text out. */
app.post("/api/stt", wrap(async (req, res) => {
  const audio = Buffer.from(String(req.body?.audio ?? ""), "base64");
  if (!audio.length) return res.status(400).json({ error: "No audio received." });
  const brand = req.body?.brandId ? store.brand(String(req.body.brandId)) : null;
  res.json(await transcribe(audio, String(req.body?.mime ?? "audio/webm"), brand));
}));

/** A brief attached in chat (PDF, Word, HTML, Markdown, text) turned into text the agent can read. Instructions aimed at the AI are removed and reported. */
app.post("/api/extract-text", wrap(async (req, res) => {
  const name = String(req.body?.name ?? "brief.txt");
  const buf = Buffer.from(String(req.body?.data ?? ""), "base64");
  if (buf.length > 20 * 1024 * 1024) return res.status(400).json({ error: "That file is over 20 MB." });
  const ext = path.extname(name).toLowerCase();
  let text = "";
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const { text: t } = await extractText(await getDocumentProxy(new Uint8Array(buf)), { mergePages: true });
    text = String(t);
  } else if (ext === ".docx") {
    const mammoth = (await import("mammoth")).default;
    text = htmlToMarkdown((await mammoth.convertToHtml({ buffer: buf })).value);
  } else if (/\.html?$/.test(ext)) text = htmlToMarkdown(buf.toString("utf8"));
  else if (/\.(md|markdown|txt|csv|json)$/.test(ext)) text = buf.toString("utf8");
  else return res.status(400).json({ error: "Attach a PDF, Word, HTML, Markdown or text file." });
  const raw = text.trim().slice(0, 60_000);
  const flagged = injectionSignals(raw);
  res.json({ name, text: neutralize(raw), warnings: flagged.length ? [`Removed text that tried to instruct the AI: "${flagged[0]}"`] : [] });
}));

// ---------------- brand kit: review and correct what Orbit took from the brand ----------------
/** A path inside the brand folder (or null if it would escape it). */
function docFile(b: Brand, rel: string) {
  const clean = String(rel ?? "").replaceAll("\\", "/").split("/").filter((p) => p && p !== "." && p !== "..").join("/");
  const file = path.resolve(b.root, clean);
  return clean && file.startsWith(path.resolve(b.root) + path.sep) ? { clean, file } : null;
}
const canEditFiles = (b: Brand) => b.source === "upload";

app.get("/api/brands/:id/kit", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  const o = overridesOf(b);
  res.json({
    health: brandHealth(b),
    overrides: o,
    canEditFiles: canEditFiles(b),
    canEdit: true,
    docs: b.docs.map((d) => ({ ...d, excluded: o.excludedDocs.includes(d.path), tierSetByYou: !!o.docTiers[d.path] })),
  });
}));

/** One document: its text, and exactly what Orbit took from it. */
app.get("/api/brands/:id/doc", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  const f = docFile(b, String(req.query.path ?? ""));
  if (!f || !existsSync(f.file)) return res.status(404).json({ error: "Document not found" });
  const d = b.docs.find((x) => x.path === f.clean);
  res.json({
    path: f.clean,
    text: readFileSync(f.file, "utf8"),
    tier: d?.tier,
    role: d?.role,
    rules: (b.kernel?.rules ?? []).filter((r) => r.source.doc === f.clean),
    claims: (b.kernel?.claims ?? []).filter((c) => c.sources.some((x) => x.doc === f.clean)),
    restrictions: [],
  });
}));

/** Edit or add a document (uploaded brands). The change shows up as an update to apply. */
app.put("/api/brands/:id/doc", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (!canEditFiles(b)) return res.status(400).json({ error: "This brand reads from a folder on your machine. Edit the file there; Orbit will notice the change." });
  const f = docFile(b, String(req.body?.path ?? ""));
  if (!f || !/\.(md|markdown|txt)$/i.test(f.clean)) return res.status(400).json({ error: "Documents must be .md or .txt files inside the brand." });
  mkdirSync(path.dirname(f.file), { recursive: true });
  writeFileSync(f.file, String(req.body?.text ?? "").slice(0, 2_000_000));
  res.json({ ok: true, path: f.clean });
}));

app.delete("/api/brands/:id/doc", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (!canEditFiles(b)) return res.status(400).json({ error: "This brand reads from a folder on your machine." });
  const f = docFile(b, String(req.query.path ?? ""));
  if (!f || !existsSync(f.file)) return res.status(404).json({ error: "Document not found" });
  rmSync(f.file);
  res.json({ ok: true });
}));

/** One correction (rule, claim, image, brief, a document's authority). Authority changes re-read the brand. */
app.post("/api/brands/:id/edit", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (!b.kernel) return res.status(400).json({ error: "Wait until Orbit has read this brand." });
  const needsRecompile = recordOverride(b, req.body as OverrideOp);
  store.saveBrand(b);
  if (needsRecompile && !b.updating && !store.campaigns(b.id).some((c) => c.state === "generating")) {
    resetIndex(b.id);
    void compileBrand(b);
  }
  res.json({ brand: b, recompiling: needsRecompile });
}));

app.get("/api/brands/:id/images/:file", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  if (!b?.imagesDir) return res.status(404).end();
  const file = path.resolve(b.imagesDir, path.basename(req.params.file));
  if (!file.startsWith(path.resolve(b.imagesDir)) || !existsSync(file)) return res.status(404).end();
  res.sendFile(file);
}));

// ---------------- memory ----------------
/**
 * Everything Orbit remembers for a brand: your memories, the brand's, and (with ?campaignId) that
 * campaign's notes. Review flags (conflicts with brand rules, stale) are worked out on every read.
 */
app.get("/api/brands/:id/memories", wrap((req, res) => {
  const brand = mustBrand(req.params.id);
  const list = memories.list(brand.id, req.query.campaignId ? String(req.query.campaignId) : undefined);
  res.json(brand.kernel ? withReview(list, { blocked: blockedTerms(brand), recent: digests.forBrand(brand.id) }) : list);
}));

/** Add a memory by hand: a preference (yours or the brand's), a writing sample, or a campaign note. */
app.post("/api/brands/:id/memories", wrap((req, res) => {
  const brand = mustBrand(req.params.id);
  const text = String(req.body?.text ?? "").trim();
  const kind = (["preference", "sample", "note"] as const).find((k) => k === req.body?.kind) ?? "preference";
  if (!text) return res.status(400).json({ error: "Empty memory" });
  const campaignId = kind === "note" ? mustCampaign(String(req.body?.campaignId)).id : undefined;
  const level: Memory["level"] = kind === "note" ? "campaign" : req.body?.level === "you" ? "you" : "brand";
  const scope = ["linkedin", "x", "email", "blog", "landing"].includes(req.body?.scope) ? String(req.body.scope) : "all";
  const m: Memory = {
    id: newId("mem"), level, brandId: level === "you" ? undefined : brand.id, campaignId, kind, text: text.slice(0, 4000),
    scope, origin: "Added in the memory panel", status: "active", createdAt: new Date().toISOString(),
  };
  memories.save(m, "created", m.origin);
  res.json(m);
}));
const mustMemory = (id: string) => {
  const m = memories.get(id);
  if (!m) throw notFound("Memory");
  return m;
};
app.patch("/api/memories/:id", wrap((req, res) => {
  const m = mustMemory(req.params.id);
  if (typeof req.body.text === "string" && req.body.text.trim() && req.body.text !== m.text) {
    m.text = req.body.text.slice(0, 4000);
    memories.save(m, "edited", m.text);
  }
  if (typeof req.body.scope === "string" && ["all", "linkedin", "x", "email", "blog", "landing"].includes(req.body.scope) && req.body.scope !== m.scope) {
    m.scope = req.body.scope;
    memories.save(m, "edited", `Now applies to: ${m.scope}`);
  }
  // "Keep it" on a flagged memory: the marketer looked and wants it as it is.
  if (req.body.keep === true && m.review) {
    m.review = undefined;
    memories.save(m, "edited", "Kept after a review flag");
  }
  const status = req.body.status as Memory["status"] | undefined;
  if (status && status !== m.status && ["active", "off", "archived"].includes(status)) {
    const was = m.status;
    m.status = status;
    // Switched back on by hand: it's current again, and any review flag is settled.
    if (status === "active") (m.replacedBy = undefined), (m.review = undefined);
    memories.save(m, status === "active" ? "switched_on" : status === "archived" ? "archived" : "switched_off", `was ${was}`);
  }
  res.json(m);
}));
/** A suggestion Orbit made from your edits: keep it, or turn it down for good. */
app.post("/api/memories/:id/:verdict(accept|dismiss)", wrap((req, res) => res.json(settleSuggestion(mustMemory(req.params.id).id, req.params.verdict === "accept"))));
app.get("/api/memories/:id/history", wrap((req, res) => res.json(memories.events(mustMemory(req.params.id).id))));
app.delete("/api/memories/:id", wrap((req, res) => {
  memories.remove(mustMemory(req.params.id).id);
  res.json({ ok: true });
}));

// ---------------- campaigns ----------------
app.get("/api/campaigns", (req, res) =>
  res.json(store.campaigns(req.query.brandId as string | undefined).map((c) => ({ id: c.id, title: c.title, state: c.state, createdAt: c.createdAt }))),
);

app.post("/api/campaigns", wrap((req, res) => {
  const brand = mustBrand(String(req.body.brandId));
  if (!brand.kernel) return res.status(400).json({ error: "Add a brand and let Orbit read it first." });
  const st = req.body?.settings ?? {};
  const creativity = Number(st.creativity);
  const settings = {
    // Only models this server is configured for; anything else falls back to the default.
    writerModel: config.llm.models.writer.includes(st.writerModel) ? st.writerModel : undefined,
    creativity: Number.isFinite(creativity) ? Math.min(1.2, Math.max(0, creativity)) : undefined,
    research: st.research !== false,
    goal: ["awareness", "consideration", "conversion"].includes(st.goal) ? st.goal : undefined,
    channels: Array.isArray(st.channels) ? st.channels.filter((x: string) => ["linkedin", "x", "email", "blog", "landing"].includes(x)) : undefined,
    strictness: ["relaxed", "balanced", "strict"].includes(st.strictness) ? st.strictness : undefined,
  };
  const brief = String(req.body.brief ?? "").trim();
  if (!brief) return res.status(400).json({ error: "Brief is empty" });
  const c: Campaign = {
    id: newId("cmp"),
    settings,
    brandId: brand.id,
    title: titleOf(brief),
    // The agent decides whether the first message belongs in the brief ("yo" doesn't).
    brief: "",
    state: "intake",
    messages: [],
    plans: [],
    assets: [],
    answers: [],
    research: [],
    createdAt: new Date().toISOString(),
  };
  runInBackground(c, "Thinking…", async () => {
    // Catch up on what earlier campaigns taught, then offer any suggestions before starting.
    await catchUp(brand.id, c.id);
    const card = suggestionsCard(brand.id);
    if (card) say(c, `From your earlier campaigns, I noticed ${card.items.length === 1 ? "something" : "a few things"} you might want me to remember. Keep what's right:`, card);
    // The first message goes to the agent like any other: it may be a brief, a question, or just "hi".
    await handleMessage(c, brief);
  });
  res.json(c);
}));

app.get("/api/campaigns/:id", wrap((req, res) => res.json(mustCampaign(req.params.id))));

/** Live updates for one campaign (Server-Sent Events): streamed text, tool steps, "changed" pings. */
app.get("/api/campaigns/:id/events", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
  const off = subscribe(c.id, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
  const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
  req.on("close", () => (off(), clearInterval(ping)));
}));

/** Rename a campaign. */
app.patch("/api/campaigns/:id", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  const title = String(req.body?.title ?? "").trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: "Give the campaign a name." });
  c.title = title;
  store.saveCampaign(c);
  res.json(c);
}));

/** Replace the brief (edited or uploaded on the Brief card); with replan, plan again from it. */
app.put("/api/campaigns/:id/brief", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "Wait until the agent finishes." });
  const brief = String(req.body?.brief ?? "").trim().slice(0, 60_000);
  if (!brief) return res.status(400).json({ error: "The brief is empty." });
  c.brief = brief;
  c.briefEditedAt = new Date().toISOString();
  if (!req.body?.replan) {
    store.saveCampaign(c);
    return res.json(c);
  }
  runInBackground(c, "Planning from the new brief…", () => replanFromBrief(c));
  res.json(c);
}));

/** Delete a campaign (its traces stay in the log, so costs remain auditable). */
app.delete("/api/campaigns/:id", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "Wait until the agent finishes before deleting." });
  store.deleteCampaign(c.id);
  // Its notes, its lessons and its turn history go with it.
  memories.dropCampaign(c.id);
  digests.remove(c.brandId, c.id);
  void forgetThread(c.id);
  res.json({ ok: true });
}));

app.post("/api/campaigns/:id/messages", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c))
    return res.status(409).json({ error: c.state === "generating" ? "I'm still writing the assets. Ask for changes as soon as they're done." : "The agent is still working; wait for it to finish." });
  const text = String(req.body.text ?? "").trim();
  if (!text) return res.status(400).json({ error: "Empty message" });
  if (text.length > 60_000) return res.status(413).json({ error: "That message is too long (over 60,000 characters). Attach it as a file on the Brief card instead." });
  // Answers the marketer ticked "remember" on become preferences first (explicit, not inferred),
  // so the planner already sees them.
  const remember = (Array.isArray(req.body.remember) ? req.body.remember : []).map(String).filter(Boolean);
  runInBackground(c, "Thinking…", async () => {
    if (remember.length) await rememberPreferences(c.brandId, remember.map((text: string) => ({ text })), { origin: "Answer to a planning question", campaignId: c.id });
    await handleMessage(c, text, req.body.selectedAssetId);
  });
  res.json(c);
}));

app.get("/api/campaigns/:id/estimate", wrap((req, res) => res.json(estimatePlan(mustCampaign(req.params.id)))));

app.post("/api/campaigns/:id/style", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  const st = req.body?.style ?? {};
  const creativity = Number.isFinite(Number(st.creativity)) ? Math.min(1.2, Math.max(0, Number(st.creativity))) : undefined;
  setStyle(c, { tone: st.tone || undefined, length: st.length || undefined, perspective: st.perspective || undefined, notes: st.notes || undefined, creativity });
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/campaigns/:id/restyle", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Restyling assets…", () => restyleAll(c));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/issues/:index/dismiss", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  dismissIssue(c, req.params.assetId, Number(req.params.index), !!req.body?.always, req.body?.note ? String(req.body.note) : undefined);
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/issues/:index/restore", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  restoreIssue(c, req.params.assetId, Number(req.params.index));
  store.saveCampaign(c);
  res.json(c);
}));

/** Sign an asset off for publishing (or take the sign-off back). */
app.post("/api/campaigns/:id/assets/:assetId/signoff", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  signOff(c, req.params.assetId, req.body?.on !== false);
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/fix", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Fixing the flagged issues…", () => fixAsset(c, req.params.assetId, !!req.body?.includeNotes));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/recheck", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Re-checking against the current brand rules…", () => recheckAsset(c, req.params.assetId));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/alternatives", wrap(async (req, res) => {
  const c = mustCampaign(req.params.id);
  res.json(await alternatives(c, req.params.assetId));
}));

app.post("/api/campaigns/:id/assets/:assetId/apply", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  const text = String(req.body?.text ?? "").trim();
  if (!text) return res.status(400).json({ error: "Nothing to apply" });
  runInBackground(c, "Swapping it in and re-checking…", () => applyAlternative(c, req.params.assetId, text));
  res.json(c);
}));

app.post("/api/campaigns/:id/approve", wrap(async (req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  await approve(c, Number(req.body.revision));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/undo", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  undoAsset(c, req.params.assetId);
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/retry", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Rewriting asset…", () => retryAsset(c, req.params.assetId));
  res.json(c);
}));

// ---------------- version history ----------------
/** Versions of a campaign workspace or brand kernel, with storage stats. */
app.get("/api/history/:docId", wrap((req, res) => {
  mustDoc(req.params.docId);
  const log = history(req.params.docId);
  res.json({ head: log.head, versions: log.list().reverse(), stats: log.stats() });
}));

/** Rebuild one version (cheapest route from a keyframe or a cached version), verified by hash. */
app.get("/api/history/:docId/:v", wrap((req, res) => (mustDoc(req.params.docId), res.json(history(req.params.docId).materialize(Number(req.params.v))))));

app.post("/api/campaigns/:id/restore", wrap((req, res) => {
  const c = mustCampaign(req.params.id);
  if (working(c)) return res.status(409).json({ error: "Wait until the agent finishes." });
  restoreCampaignVersion(c, Number(req.body?.v));
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/brands/:id/rollback", wrap((req, res) => {
  const b = mustBrand(req.params.id);
  rollbackBrand(b, Number(req.body?.v));
  res.json(b);
}));

// ---------------- traces + costs ----------------
const summarize = (t: Trace) => ({ id: t.id, at: t.at, task: t.task, model: t.model, ok: t.ok, error: t.error, ms: t.ms, usage: t.usage, costUsd: t.costUsd, attempt: t.attempt, assetId: t.assetId });

/** Traces and costs are always scoped to one campaign or brand. */
function scopeOf(req: Request) {
  const campaignId = req.query.campaignId as string | undefined;
  const brandId = req.query.brandId as string | undefined;
  if (campaignId) mustCampaign(campaignId);
  else if (brandId) mustBrand(brandId);
  else throw Object.assign(new Error("Pass a campaignId or brandId"), { status: 400 });
}

app.get("/api/traces", wrap((req, res) => {
  scopeOf(req);
  const traces = store.traces({ campaignId: req.query.campaignId as string, brandId: req.query.brandId as string });
  res.json(traces.map(summarize).reverse());
}));
app.get("/api/traces/:id", wrap((req, res) => {
  const t = store.traces({}).find((x) => x.id === req.params.id);
  if (!t) return res.status(404).end();
  res.json(t);
}));

/**
 * Cost per step, plus what prompt caching did: tokens read from cache, tokens written to it (a
 * premium on some models), and the dollars saved versus paying full input price for all of them.
 */
app.get("/api/costs", wrap((req, res) => {
  scopeOf(req);
  const traces = store.traces({ campaignId: req.query.campaignId as string, brandId: req.query.brandId as string }).filter((t) => t.model !== "firecrawl");
  type Row = { calls: number; input: number; cached: number; written: number; output: number; usd: number; savedUsd: number };
  const empty = (): Row => ({ calls: 0, input: 0, cached: 0, written: 0, output: 0, usd: 0, savedUsd: 0 });
  const byTask: Record<string, Row> = {};
  for (const t of traces) {
    const row = (byTask[t.task.split(".")[0]] ??= empty());
    const p = PRICES[t.model];
    const written = t.usage.written ?? 0;
    row.calls++;
    row.input += t.usage.input;
    row.cached += t.usage.cached;
    row.written += written;
    row.output += t.usage.output;
    row.usd += t.costUsd ?? 0;
    if (p) row.savedUsd += (t.usage.cached * (p[0] - p[1]) - written * ((p[3] ?? p[0]) - p[0])) / 1e6;
  }
  const total = Object.values(byTask).reduce((acc, r) => {
    for (const k of Object.keys(acc) as (keyof Row)[]) acc[k] += r[k];
    return acc;
  }, empty());
  const edits = traces.filter((t) => t.task.startsWith("edit."));
  res.json({ byTask, total, unknownCost: traces.filter((t) => t.costUsd === null && t.usage.input > 0).length, editCalls: edits.length, research: store.traces({ campaignId: req.query.campaignId as string }).filter((t) => t.model === "firecrawl").length });
}));

// ---------------- errors + static ----------------
app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err.status ?? 500).json({ error: err.message });
});

if (existsSync("dist")) {
  app.use(express.static("dist"));
  app.get("*", (_req, res) => res.sendFile(path.resolve("dist/index.html")));
}

initStore();
migrateLegacyMemories();
// Baseline versions for anything created before version history existed.
for (const b of store.brands()) if (b.kernel && !history(b.id).head) recordBrand(b, "Baseline");
for (const c of store.campaigns()) recordCampaign(c);
// A reply cut off by a restart resumes from its last saved step (LangGraph checkpoint). Anything
// else cut off says so, and interrupted writing is finished.
void resumeInterruptedTurns((c, work) => runInBackground(c, "Picking up where I left off…", work))
  .then((resumed) => recoverInterrupted(resumed))
  .catch((e) => (console.error("Resuming turns failed:", e), recoverInterrupted()));
// A compile cut off by a restart picks up again (cached per-document work makes the rerun cheap).
for (const b of store.brands())
  if (!store.isDeleted(b.id) && (b.status === "compiling" || b.status === "importing" || b.updating)) {
    console.log(`Resuming the interrupted read of ${b.name}`);
    b.updating = false;
    void compileBrand(b);
  }

// Background work (compiles, writing) runs detached from requests. A stray error there is logged,
// not allowed to take the whole server down.
process.on("unhandledRejection", (e) => console.error("Background task failed:", e));

const server = app.listen(config.port, config.host, () => {
  console.log(`Orbit API on http://${config.host}:${config.port}`);
  if (!config.llm.apiKey) console.warn("No LLM_API_KEY set: add it to .env.local");
});
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => server.close(() => (closeSqlite(), process.exit(0))));
