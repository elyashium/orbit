import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  alternatives, applyAlternative, approve, recoverInterrupted, replanFromBrief, signOff, dismissIssue, estimatePlan, fixAsset, handleMessage, planCampaign, recheckAsset, restoreIssue,
  restoreCampaignVersion, restyleAll, retryAsset, setStyle, undoAsset,
} from "./agent.js";
import { compileBrand, pendingChanges, rollbackBrand, sampleBriefs } from "./compile.js";
import { history } from "./history.js";
import { temperatureIgnoredBy } from "./llm.js";
import { recordBrand, recordCampaign } from "./versions.js";
import { config, PRICES } from "./config.js";
import { resetIndex } from "./context.js";
import { injectionSignals, neutralize } from "./guard.js";
import { initStore, newId, store } from "./store.js";
import { authEnabled, LOCAL_USER, requireUser, userOf } from "./auth.js";
import { drain } from "./persist.js";
import { brandHealth, overridesOf, recordOverride, type OverrideOp } from "./overrides.js";
import { sttEnabled, transcribe } from "./speech.js";
import { subscribe } from "./live.js";
import { htmlToMarkdown } from "./convert.js";
import type { Brand, Campaign, Trace } from "../shared/types.js";

const app = express();
app.use(express.json({ limit: "30mb" }));
app.disable("x-powered-by");

// Only this app's own pages may call the API: localhost, plus any origins configured for a deployment.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowed = !origin || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) || config.appOrigins.includes(origin);
  if (!allowed) return res.status(403).json({ error: "Forbidden origin" });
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
      c.messages.push({ id: newId("m"), role: "assistant", text: `Something went wrong: ${(e as Error).message}`, at: new Date().toISOString() });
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

const notFound = (what: string) => Object.assign(new Error(`${what} not found`), { status: 404 });
const ownerOf = (x: { ownerId?: string }) => x.ownerId ?? LOCAL_USER;

/** A campaign the signed-in user owns (anything else looks like it doesn't exist). */
function mustCampaign(res: Response, id: string) {
  const c = store.campaign(id);
  if (!c || ownerOf(c) !== userOf(res)) throw notFound("Campaign");
  return c;
}
/** A brand the user owns; with readOnly, also the shared demo brand. */
function mustBrand(res: Response, id: string, readOnly = false) {
  const b = store.brand(id);
  if (!b) throw notFound("Brand");
  if (ownerOf(b) === userOf(res)) return b;
  if (readOnly && b.id === config.demoBrandId) return b;
  throw notFound("Brand");
}
/** History docs are campaigns or brands; check whichever it is. */
function mustDoc(res: Response, docId: string) {
  if (store.campaign(docId)) return mustCampaign(res, docId);
  return mustBrand(res, docId, true);
}

// ---------------- status ----------------
app.get("/api/status", (_req, res) => {
  res.json({
    llmConfigured: !!config.llm.apiKey,
    baseUrl: config.llm.baseUrl,
    models: config.llm.models,
    research: !!config.firecrawlKey,
    stt: sttEnabled(),
    temperatureIgnoredBy: temperatureIgnoredBy(),
    defaultBrandPath: !authEnabled() && existsSync("candidate") ? path.resolve("candidate") : "",
    auth: authEnabled() ? { mode: "supabase", url: config.supabase.url, anonKey: config.supabase.anonKey } : { mode: "local" },
  });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));

// Every route below needs a signed-in user (or the local user when accounts are off).
app.use("/api", requireUser);

app.get("/api/me", (_req, res) => res.json({ id: userOf(res), email: res.locals.email ?? null, accounts: authEnabled() }));

// ---------------- brands ----------------
app.get("/api/brands", (_req, res) => res.json(store.brands(userOf(res)).map(({ kernel, images, docs, ...b }) => ({ ...b, docCount: docs.length }))));

/** Import a folder on this machine (local mode only; hosted users upload instead). */
app.post("/api/brands", wrap((req, res) => {
  if (authEnabled()) return res.status(400).json({ error: "Upload your brand folder instead." });
  const root = path.resolve(String(req.body?.path ?? ""));
  if (!existsSync(root)) return res.status(400).json({ error: `Folder not found: ${root}` });
  const existing = store.brands().find((b) => b.root === root);
  const brand: Brand = existing ?? { id: newId("brand"), ownerId: userOf(res), source: "folder", name: path.basename(root), root, status: "importing", progress: "Starting…", docs: [], images: [], createdAt: new Date().toISOString() };
  if (!brand.kernel) brand.status = "importing"; // an existing brand stays usable while it updates
  brand.error = undefined;
  store.saveBrand(brand);
  resetIndex(brand.id);
  void compileBrand(brand);
  res.json(brand);
}));

/** What changed in the folder since the last compile (file hashes only, no model calls). */
app.get("/api/brands/:id/changes", wrap((req, res) => {
  const b = mustBrand(res, req.params.id, true);
  if (ownerOf(b) !== userOf(res)) return res.json({ added: [], changed: [], removed: [], governance: false, estimateTokens: 0 });
  res.json(pendingChanges(b));
}));

/** Apply folder changes. Unchanged documents, sections and images come from cache. */
app.post("/api/brands/:id/update", wrap((req, res) => {
  const b = mustBrand(res, req.params.id);
  if (b.updating || b.status === "compiling") return res.status(409).json({ error: "An update is already running." });
  // Swapping the kernel mid-generation would mix two rule sets within one campaign.
  const writing = store.campaigns(b.id).find((c) => c.state === "generating");
  if (writing) return res.status(409).json({ error: `Wait until "${writing.title}" finishes writing, then update the brand.` });
  resetIndex(b.id);
  void compileBrand(b);
  res.json({ ...b, updating: true });
}));

app.get("/api/brands/:id", wrap((req, res) => res.json(mustBrand(res, req.params.id, true))));

app.get("/api/brands/:id/briefs", wrap((req, res) => {
  const b = mustBrand(res, req.params.id, true);
  res.json(existsSync(b.root) ? sampleBriefs(b.root) : []);
}));

// ---- hosted upload: create an empty brand, send its files in batches, then compile.
const uploadsRoot = path.resolve(config.dataDir, "uploads");
app.post("/api/brands/upload", wrap((req, res) => {
  const name = String(req.body?.name ?? "").trim().slice(0, 80) || "My brand";
  const id = newId("brand");
  const root = path.join(uploadsRoot, userOf(res).replace(/[^\w-]/g, "_"), id);
  mkdirSync(root, { recursive: true });
  const brand: Brand = { id, ownerId: userOf(res), source: "upload", name, root, status: "importing", progress: "Waiting for files…", docs: [], images: [], createdAt: new Date().toISOString() };
  store.saveBrand(brand);
  res.json(brand);
}));

const TEXT_OR_DATA = /\.(md|markdown|mdx|txt|json|csv|pdf|docx|html?)$/i;
const IMAGE = /\.(jpe?g|png|webp|gif|svg)$/i;
app.post("/api/brands/:id/files", wrap((req, res) => {
  const b = mustBrand(res, req.params.id);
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
  const b = mustBrand(res, req.params.id);
  if (b.updating || b.status === "compiling") return res.status(409).json({ error: "Already reading this brand." });
  resetIndex(b.id);
  void compileBrand(b);
  res.json({ ...b, status: b.kernel ? b.status : "compiling" });
}));

app.delete("/api/brands/:id", wrap((req, res) => {
  const b = mustBrand(res, req.params.id);
  if (store.campaigns(b.id).some((c) => c.state === "generating")) return res.status(409).json({ error: "A campaign for this brand is still being written." });
  b.status = "error";
  b.error = "Deleted";
  store.saveBrand({ ...b, ownerId: `deleted:${ownerOf(b)}` }); // soft delete: hidden from the owner, recoverable by an admin
  res.json({ ok: true });
}));

// ---------------- voice + attachments ----------------
/** Mic button: a short recording in, text out. */
app.post("/api/stt", wrap(async (req, res) => {
  const audio = Buffer.from(String(req.body?.audio ?? ""), "base64");
  if (!audio.length) return res.status(400).json({ error: "No audio received." });
  const brand = req.body?.brandId ? store.brand(String(req.body.brandId)) : null;
  res.json(await transcribe(audio, String(req.body?.mime ?? "audio/webm"), brand && (ownerOf(brand) === userOf(res) || brand.id === config.demoBrandId) ? brand : null));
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
const canEditFiles = (b: Brand, res: Response) => b.source === "upload" && ownerOf(b) === userOf(res);

app.get("/api/brands/:id/kit", wrap((req, res) => {
  const b = mustBrand(res, req.params.id, true);
  const o = overridesOf(b);
  res.json({
    health: brandHealth(b),
    overrides: o,
    canEditFiles: canEditFiles(b, res),
    canEdit: ownerOf(b) === userOf(res),
    docs: b.docs.map((d) => ({ ...d, excluded: o.excludedDocs.includes(d.path), tierSetByYou: !!o.docTiers[d.path] })),
  });
}));

/** One document: its text, and exactly what Orbit took from it. */
app.get("/api/brands/:id/doc", wrap((req, res) => {
  const b = mustBrand(res, req.params.id, true);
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
  const b = mustBrand(res, req.params.id);
  if (!canEditFiles(b, res)) return res.status(400).json({ error: "This brand reads from a folder on your machine. Edit the file there; Orbit will notice the change." });
  const f = docFile(b, String(req.body?.path ?? ""));
  if (!f || !/\.(md|markdown|txt)$/i.test(f.clean)) return res.status(400).json({ error: "Documents must be .md or .txt files inside the brand." });
  mkdirSync(path.dirname(f.file), { recursive: true });
  writeFileSync(f.file, String(req.body?.text ?? "").slice(0, 2_000_000));
  res.json({ ok: true, path: f.clean });
}));

app.delete("/api/brands/:id/doc", wrap((req, res) => {
  const b = mustBrand(res, req.params.id);
  if (!canEditFiles(b, res)) return res.status(400).json({ error: "This brand reads from a folder on your machine." });
  const f = docFile(b, String(req.query.path ?? ""));
  if (!f || !existsSync(f.file)) return res.status(404).json({ error: "Document not found" });
  rmSync(f.file);
  res.json({ ok: true });
}));

/** One correction (rule, claim, image, brief, a document's authority). Authority changes re-read the brand. */
app.post("/api/brands/:id/edit", wrap((req, res) => {
  const b = mustBrand(res, req.params.id);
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
  const b = mustBrand(res, req.params.id, true);
  if (!b?.imagesDir) return res.status(404).end();
  const file = path.resolve(b.imagesDir, path.basename(req.params.file));
  if (!file.startsWith(path.resolve(b.imagesDir)) || !existsSync(file)) return res.status(404).end();
  res.sendFile(file);
}));

// ---------------- memory ----------------
app.get("/api/brands/:id/memories", wrap((req, res) => res.json(store.memories(mustBrand(res, req.params.id, true).id, userOf(res)))));

/** Add a memory by hand: a preference, or a writing sample the marketer likes. */
app.post("/api/brands/:id/memories", wrap((req, res) => {
  const text = String(req.body?.text ?? "").trim();
  const kind = (["preference", "sample", "exception"] as const).find((k) => k === req.body?.kind) ?? "preference";
  if (!text) return res.status(400).json({ error: "Empty memory" });
  const m = { id: newId("mem"), ownerId: userOf(res), brandId: mustBrand(res, req.params.id, true).id, text, kind, scope: String(req.body?.scope ?? "all"), origin: "Added in the memory panel", campaignId: "", active: true, createdAt: new Date().toISOString() };
  store.addMemory(m);
  res.json(m);
}));
const mustMemory = (res: Response, id: string) => {
  const m = store.memory(id);
  if (!m || ownerOf(m) !== userOf(res)) throw notFound("Memory");
  return m;
};
app.patch("/api/memories/:id", wrap((req, res) => {
  const m = mustMemory(res, req.params.id);
  if (typeof req.body.text === "string") m.text = req.body.text.slice(0, 4000);
  if (typeof req.body.active === "boolean") m.active = req.body.active;
  store.saveMemory(m);
  res.json(m);
}));
app.delete("/api/memories/:id", wrap((req, res) => {
  store.deleteMemory(mustMemory(res, req.params.id).id);
  res.json({ ok: true });
}));

// ---------------- campaigns ----------------
app.get("/api/campaigns", (req, res) =>
  res.json(store.campaigns(req.query.brandId as string | undefined, userOf(res)).map((c) => ({ id: c.id, title: c.title, state: c.state, createdAt: c.createdAt }))),
);

app.post("/api/campaigns", wrap((req, res) => {
  const brand = mustBrand(res, String(req.body.brandId), true);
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
    ownerId: userOf(res),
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
    memoryUsed: [],
    createdAt: new Date().toISOString(),
  };
  // The first message goes to the agent like any other: it may be a brief, a question, or just "hi".
  runInBackground(c, "Thinking…", () => handleMessage(c, brief));
  res.json(c);
}));

app.get("/api/campaigns/:id", wrap((req, res) => res.json(mustCampaign(res, req.params.id))));

/** Live updates for one campaign (Server-Sent Events): streamed text, tool steps, "changed" pings. */
app.get("/api/campaigns/:id/events", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
  const off = subscribe(c.id, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
  const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
  req.on("close", () => (off(), clearInterval(ping)));
}));

/** Rename a campaign. */
app.patch("/api/campaigns/:id", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  const title = String(req.body?.title ?? "").trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: "Give the campaign a name." });
  c.title = title;
  store.saveCampaign(c);
  res.json(c);
}));

/** Replace the brief (edited or uploaded on the Brief card); with replan, plan again from it. */
app.put("/api/campaigns/:id/brief", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy || c.state === "generating") return res.status(409).json({ error: "Wait until the agent finishes." });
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
  const c = mustCampaign(res, req.params.id);
  if (c.busy || c.state === "generating") return res.status(409).json({ error: "Wait until the agent finishes before deleting." });
  store.deleteCampaign(c.id);
  res.json({ ok: true });
}));

app.post("/api/campaigns/:id/messages", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working; wait for it to finish." });
  const text = String(req.body.text ?? "").trim();
  if (!text) return res.status(400).json({ error: "Empty message" });
  if (text.length > 60_000) return res.status(413).json({ error: "That message is too long (over 60,000 characters). Attach it as a file on the Brief card instead." });
  // Answers the marketer ticked "remember" on become preferences right away (explicit, not inferred).
  for (const r of (Array.isArray(req.body.remember) ? req.body.remember : []).map(String).filter(Boolean))
    if (!store.memories(c.brandId, c.ownerId).some((m) => m.text.toLowerCase() === r.toLowerCase()))
      store.addMemory({ id: newId("mem"), ownerId: c.ownerId, brandId: c.brandId, kind: "preference", text: r, scope: "all", origin: "Answer to a planning question", campaignId: c.id, active: true, createdAt: new Date().toISOString() });
  runInBackground(c, "Thinking…", () => handleMessage(c, text, req.body.selectedAssetId));
  res.json(c);
}));

app.get("/api/campaigns/:id/estimate", wrap((req, res) => res.json(estimatePlan(mustCampaign(res, req.params.id)))));

app.post("/api/campaigns/:id/style", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  const st = req.body?.style ?? {};
  const creativity = Number.isFinite(Number(st.creativity)) ? Math.min(1.2, Math.max(0, Number(st.creativity))) : undefined;
  setStyle(c, { tone: st.tone || undefined, length: st.length || undefined, perspective: st.perspective || undefined, notes: st.notes || undefined, creativity });
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/campaigns/:id/restyle", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Restyling assets…", () => restyleAll(c));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/issues/:index/dismiss", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  dismissIssue(c, req.params.assetId, Number(req.params.index), !!req.body?.always, req.body?.note ? String(req.body.note) : undefined);
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/issues/:index/restore", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  restoreIssue(c, req.params.assetId, Number(req.params.index));
  store.saveCampaign(c);
  res.json(c);
}));

/** Sign an asset off for publishing (or take the sign-off back). */
app.post("/api/campaigns/:id/assets/:assetId/signoff", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  signOff(c, req.params.assetId, req.body?.on !== false);
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/fix", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Fixing the flagged issues…", () => fixAsset(c, req.params.assetId, !!req.body?.includeNotes));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/recheck", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  runInBackground(c, "Re-checking against the current brand rules…", () => recheckAsset(c, req.params.assetId));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/alternatives", wrap(async (req, res) => {
  const c = mustCampaign(res, req.params.id);
  res.json(await alternatives(c, req.params.assetId));
}));

app.post("/api/campaigns/:id/assets/:assetId/apply", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  const text = String(req.body?.text ?? "").trim();
  if (!text) return res.status(400).json({ error: "Nothing to apply" });
  runInBackground(c, "Swapping it in and re-checking…", () => applyAlternative(c, req.params.assetId, text));
  res.json(c);
}));

app.post("/api/campaigns/:id/approve", wrap(async (req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy) return res.status(409).json({ error: "The agent is still working." });
  await approve(c, Number(req.body.revision));
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/undo", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  undoAsset(c, req.params.assetId);
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/campaigns/:id/assets/:assetId/retry", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  runInBackground(c, "Rewriting asset…", () => retryAsset(c, req.params.assetId));
  res.json(c);
}));

// ---------------- version history ----------------
/** Versions of a campaign workspace or brand kernel, with storage stats. */
app.get("/api/history/:docId", wrap((req, res) => {
  mustDoc(res, req.params.docId);
  const log = history(req.params.docId);
  res.json({ head: log.head, versions: log.list().reverse(), stats: log.stats() });
}));

/** Rebuild one version (cheapest route from a keyframe or a cached version), verified by hash. */
app.get("/api/history/:docId/:v", wrap((req, res) => (mustDoc(res, req.params.docId), res.json(history(req.params.docId).materialize(Number(req.params.v))))));

app.post("/api/campaigns/:id/restore", wrap((req, res) => {
  const c = mustCampaign(res, req.params.id);
  if (c.busy || c.state === "generating") return res.status(409).json({ error: "Wait until the agent finishes." });
  restoreCampaignVersion(c, Number(req.body?.v));
  store.saveCampaign(c);
  res.json(c);
}));

app.post("/api/brands/:id/rollback", wrap((req, res) => {
  const b = mustBrand(res, req.params.id);
  rollbackBrand(b, Number(req.body?.v));
  res.json(b);
}));

// ---------------- traces + costs ----------------
const summarize = (t: Trace) => ({ id: t.id, at: t.at, task: t.task, model: t.model, ok: t.ok, error: t.error, ms: t.ms, usage: t.usage, costUsd: t.costUsd, attempt: t.attempt, assetId: t.assetId });

/** Traces and costs are scoped to a campaign or brand the user can see. */
function scopeOf(req: Request, res: Response) {
  const campaignId = req.query.campaignId as string | undefined;
  const brandId = req.query.brandId as string | undefined;
  if (campaignId) mustCampaign(res, campaignId);
  else if (brandId) mustBrand(res, brandId, true);
  else throw Object.assign(new Error("Pass a campaignId or brandId"), { status: 400 });
  // On a shared demo brand, show only this user's campaigns' calls (plus the brand's own compile).
  const mine = new Set(store.campaigns(undefined, userOf(res)).map((c) => c.id));
  return (t: Trace) => !t.campaignId || mine.has(t.campaignId);
}

app.get("/api/traces", wrap((req, res) => {
  const visible = scopeOf(req, res);
  const traces = store.traces({ campaignId: req.query.campaignId as string, brandId: req.query.brandId as string });
  res.json(traces.filter(visible).map(summarize).reverse());
}));
app.get("/api/traces/:id", wrap((req, res) => {
  const t = store.traces({}).find((x) => x.id === req.params.id);
  if (!t) return res.status(404).end();
  if (t.campaignId) mustCampaign(res, t.campaignId);
  else if (t.brandId) mustBrand(res, t.brandId, true);
  res.json(t);
}));

/**
 * Cost per step, plus what prompt caching did: tokens read from cache, tokens written to it (a
 * premium on some models), and the dollars saved versus paying full input price for all of them.
 */
app.get("/api/costs", wrap((req, res) => {
  const visible = scopeOf(req, res);
  const traces = store.traces({ campaignId: req.query.campaignId as string, brandId: req.query.brandId as string }).filter((t) => t.model !== "firecrawl" && visible(t));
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

await initStore();
// Baseline versions for anything created before version history existed.
for (const b of store.brands()) if (b.kernel && !history(b.id).head) recordBrand(b, "Baseline");
for (const c of store.campaigns()) recordCampaign(c);
// Replies and writing cut off by a restart: say so, and finish the writing.
recoverInterrupted();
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
  console.log(`Orbit API on http://${config.host}:${config.port} · accounts: ${authEnabled() ? "Supabase" : "off (single user, local)"}`);
  if (!config.llm.apiKey) console.warn("No LLM_API_KEY set: add it to .env.local");
});
// Finish queued database writes before exiting.
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    server.close();
    void drain().finally(() => process.exit(0));
  });
