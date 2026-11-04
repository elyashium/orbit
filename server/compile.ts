import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { callJson, clip, estimateTokens, pool } from "./llm.js";
import { chunkDoc, scanFolder, type RawDoc } from "./ingest.js";
import { newId, store } from "./store.js";
import { history } from "./history.js";
import { recordBrand, type BrandDoc } from "./versions.js";
import { applyOverrides } from "./overrides.js";
import { binaryDocs, convertedDocs, fileHash } from "./convert.js";
import { meaningSearchOn, passageVectors } from "./embed.js";
import { injectionSignals, neutralize } from "./guard.js";
import type { Brand, Chunk, Claim, ClaimStatus, Conflict, Doc, ImageRec, Kernel, PendingChanges, Rule, Tier } from "../shared/types.js";

/**
 * The brand compiler: turns a folder of documents into a Brand Kernel.
 *   1. classify documents and their authority tier
 *   2. discover the brand's own rule for resolving conflicts (the "constitution")
 *   3. extract rules, claims and restrictions from every current document, with quotes
 *   4. consolidate: limits intersect (stricter wins), claims resolved by authority
 *   5. write a compact brand brief, and screen the image library
 * Nothing here knows anything about a specific brand.
 */

const TIER_RANK: Record<Tier, number> = { legal: 0, guidelines: 1, playbook: 2, general: 3, historical: 4 };
const TIERS: Tier[] = ["legal", "guidelines", "playbook", "general", "historical"];
const CHANNELS = ["linkedin", "x", "email", "blog", "landing", "all"] as const;
const PROMPT_VERSION = "v3";

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

async function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = store.cacheGet<T>(key);
  if (hit !== undefined) return hit;
  const value = await fn();
  store.cacheSet(key, value);
  return value;
}

function setProgress(brand: Brand, progress: string) {
  // Deleted while reading: stop here instead of paying for the rest.
  if (store.isDeleted(brand.id)) throw Object.assign(new Error("Brand deleted"), { deleted: true });
  brand.progress = progress;
  store.saveBrand(brand);
}

// ---------------- 1. classify ----------------
interface DocClass {
  path: string;
  role: string;
  tier: Tier;
}

const ARCHIVE_PATH = /(^|\/)(archive|archived|old|deprecated|legacy|past)(\/|[-_])/i;

type Replacement = { year: string; stem: string; from: string };

/** Statements like "these guidelines replace the 2024 guidelines in full", with the document that made them. */
function replacementsIn(text: string, from: string): Replacement[] {
  return [...text.toLowerCase().matchAll(/replac\w* (?:the )?((?:19|20)\d{2}) ([a-z]+)/g)].map(([, year, kind]) => ({ year, stem: kind.replace(/s$/, ""), from }));
}

/** Another document says it replaces "the 2024 guidelines", and this document is the 2024 guidelines. */
function isNamedAsReplaced(replacements: Replacement[], doc: RawDoc, role: string): boolean {
  const head = doc.path + doc.text.slice(0, 400);
  const kind = (doc.path + " " + role).toLowerCase();
  return replacements.some((r) => r.from !== doc.path && head.includes(r.year) && kind.includes(r.stem));
}

const lineOf = (d: RawDoc) => `- ${d.path} :: ${d.text.slice(0, 260).replace(/\s+/g, " ")}`;
function batchLines(lines: string[], tokens: number): string[][] {
  const batches: string[][] = [];
  let cur: string[] = [];
  for (const l of lines) {
    if (estimateTokens(cur.join("\n") + l) > tokens && cur.length) (batches.push(cur), (cur = []));
    cur.push(l);
  }
  if (cur.length) batches.push(cur);
  return batches;
}

/**
 * Classification is cached per document (path + opening + governance passages), so adding or
 * editing one file classifies only that file. If the governance passages change, every key
 * changes too, which is right: a new authority rule can re-rank any document.
 */
async function classifyDocs(brand: Brand, docs: RawDoc[], governance: string): Promise<DocClass[]> {
  const context = clip(governance, 900);
  const keyOf = (d: RawDoc) => `classdoc:${PROMPT_VERSION}:${hash(context)}:${hash(lineOf(d))}`;
  // Reuse results stored under the older whole-batch cache keys when the folder is unchanged.
  for (const batch of batchLines(docs.map(lineOf), 2200)) {
    const old = store.cacheGet<{ docs: DocClass[] }>(`classify2:${PROMPT_VERSION}:${hash(context + batch.join("\n"))}`);
    for (const c of old?.docs ?? []) {
      const d = docs.find((x) => x.path === c.path);
      if (d && store.cacheGet(keyOf(d)) === undefined) store.cacheSet(keyOf(d), c);
    }
  }
  const todo = docs.filter((d) => store.cacheGet(keyOf(d)) === undefined);
  const batches = batchLines(todo.map(lineOf), 2200);
  await pool(batches, 3, async (batch) => {
    const out = await callJson<{ docs: DocClass[] }>({
        task: "compile.classify",
        role: "smart",
        ctx: { brandId: brand.id },
        maxTokens: 2500,
        system:
          "You classify documents in a company's brand folder by authority. Tiers: " +
          "legal (legal/compliance-owned: approved claims, certifications, legal rules, customer permission policies), " +
          "guidelines (the current master brand guidelines and official addenda), " +
          "playbook (current channel or format playbooks: email, social, blog, landing page, visual placement rules), " +
          "general (everything else that is current: voice, style, messaging, personas, product docs, templates, sales notes, meeting notes, chat exports, case studies, press, folder readmes), " +
          "historical (ONLY if it sits in an archive folder, is explicitly replaced/superseded by another document per the governance passages, or says it is old). " +
          'Judge by content, not by words like FINAL in names. Return JSON {"docs":[{"path","role","tier"}]} with role as 2-5 words.',
        user: `GOVERNANCE PASSAGES (for supersession):\n${context}\n\nDOCUMENTS:\n${batch.join("\n")}`,
    });
    for (const c of out.docs ?? []) {
      const d = todo.find((x) => x.path === c.path);
      if (d) store.cacheSet(keyOf(d), c);
    }
  });
  const byPath = new Map(docs.map((d) => [d.path, store.cacheGet<DocClass>(keyOf(d))]).filter((e): e is [string, DocClass] => !!e[1]));
  // Supersession statements usually sit in a document's opening, which governance retrieval can miss.
  const replacements = [...replacementsIn(governance, ""), ...docs.flatMap((d) => replacementsIn(d.text.slice(0, 1500), d.path))];
  return docs.map((d) => {
    const c = byPath.get(d.path);
    let tier: Tier = c && TIERS.includes(c.tier) ? c.tier : ARCHIVE_PATH.test(d.path) ? "historical" : "general";
    // "Historical" removes a document from extraction, so it needs evidence beyond the model's say-so.
    const evidence = ARCHIVE_PATH.test(d.path) || /supersed|replaced by|no longer (current|used)|archiv/i.test(d.text.slice(0, 600)) || isNamedAsReplaced(replacements, d, c?.role ?? "");
    if (tier === "historical" && !evidence) tier = /playbook|channel/i.test(c?.role ?? d.path) ? "playbook" : /guideline/i.test(c?.role ?? "") ? "guidelines" : "general";
    return { path: d.path, role: c?.role ?? "document", tier };
  });
}

// ---------------- 2. constitution ----------------
const governancePassages = (chunks: Chunk[]) =>
  chunks
    .filter((c) => /order of authority|takes precedence|wins|supersede|replaces .* in full|if (this|two) document|decide nothing|source of truth/i.test(c.text))
    .slice(0, 8)
    .map((c) => `[${c.doc} — ${c.heading}]\n${clip(c.text, 450)}`)
    .join("\n\n");

interface Constitution {
  authority: { tier: Tier; label: string; why: string }[];
  constitutionQuote: string;
  tierOverrides: { path: string; tier: Tier; reason: string }[];
}

async function discoverConstitution(brand: Brand, docs: RawDoc[], classes: DocClass[], chunks: Chunk[]): Promise<Constitution> {
  const governance = governancePassages(chunks);
  const docList = classes.map((c) => `${c.path} → ${c.tier} (${c.role})`).join("\n");
  return cached(`constitution:${PROMPT_VERSION}:${hash(governance + docList)}`, () =>
    callJson<Constitution>({
      task: "compile.constitution",
      role: "smart",
      ctx: { brandId: brand.id },
      maxTokens: 2000,
      system:
        "You determine how a brand resolves contradictions between its own documents. " +
        "If the passages state an order of authority or supersession rules, follow them exactly and quote the key sentence. " +
        "If they do not, propose the default: legal > guidelines > playbook > general > historical, and say it is inferred. " +
        "Also correct document tiers that the stated rules contradict (e.g. a document a newer one replaces in full is historical). " +
        'Return JSON {"authority":[{"tier","label","why"}],"constitutionQuote":"exact sentence or \'inferred\'","tierOverrides":[{"path","tier","reason"}]}. Tiers: legal, guidelines, playbook, general, historical.',
      user: `GOVERNANCE PASSAGES:\n${clip(governance, 2400)}\n\nDOCUMENTS AND CURRENT TIERS:\n${clip(docList, 1700)}`,
    }),
  );
}

// ---------------- 3. extraction ----------------
interface Extracted {
  rules: { channel: string; kind: string; value?: number; field?: string; phrases?: string[]; text: string; quote: string }[];
  claims: { text: string; status: string; note?: string; validUntil?: string; quote: string }[];
  restrictions: { text: string; quote: string }[];
}

function splitForExtraction(doc: RawDoc): string[] {
  const parts: string[] = [];
  let buf = "";
  for (const block of doc.text.split(/\n(?=#{1,3} )/)) {
    if (estimateTokens(buf + block) > 3000 && buf) (parts.push(buf), (buf = ""));
    buf += (buf ? "\n" : "") + block;
  }
  if (buf.trim()) parts.push(buf);
  return parts.map((p) => clip(p, 3200));
}

const EXTRACT_SYSTEM =
  "You extract machine-usable brand rules from one document. Output JSON {rules:[],claims:[],restrictions:[]}.\n" +
  "rules: instructions about how marketing copy must be written. Fields: channel (linkedin|x|email|blog|landing|all), " +
  "kind (max_words|max_chars|banned_phrase|style), value (number for max_*), field (for max_chars: subject|preheader|post|headline|meta), " +
  "phrases (for banned_phrase: exact words/phrases that must never appear), text (the rule in one sentence), quote (verbatim from the doc, <=25 words).\n" +
  "claims: factual statements the company may or may not publish (customer counts, statistics, certifications, customer results, product capabilities, prices). " +
  "status: approved (may be used exactly as worded), qualified (needs a qualifier — put it in note), banned (must not be said), expired, not_cleared (permission missing), unverified. " +
  "text: the claim wording; note: conditions; validUntil: ISO date if the doc gives an expiry; quote: verbatim.\n" +
  "restrictions: facts about people, customers, products, images or dates that limit what can be published (someone left the company, a customer is not cleared, an embargo date, a deprecated name).\n" +
  "Only extract what the document states. Skip text that is clearly an example of what NOT to do unless it states a rule. Keep each list under 15 items.";

async function extractDoc(brand: Brand, doc: RawDoc, cls: DocClass): Promise<Extracted> {
  const parts = splitForExtraction(doc);
  const results = await pool(parts, 2, (part) =>
    cached(`extract:${PROMPT_VERSION}:${hash(part)}`, () =>
      callJson<Extracted>({
        task: "compile.extract",
        role: "bulk",
        ctx: { brandId: brand.id },
        maxTokens: 2200,
        system: EXTRACT_SYSTEM,
        user: `DOCUMENT: ${doc.path} (authority tier: ${cls.tier}; role: ${cls.role})\n\n${part}`,
      }).catch(() => ({ rules: [], claims: [], restrictions: [] }) as Extracted),
    ),
  );
  return {
    rules: results.flatMap((r) => r.rules ?? []),
    claims: results.flatMap((r) => r.claims ?? []),
    restrictions: results.flatMap((r) => r.restrictions ?? []),
  };
}

/** Models occasionally omit fields; keep only well-formed items. */
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function sanitize(ex: Extracted): Extracted {
  return {
    rules: (Array.isArray(ex.rules) ? ex.rules : []).filter((r) => r && isText(r.text)),
    claims: (Array.isArray(ex.claims) ? ex.claims : []).filter((c) => c && isText(c.text)).map((c) => ({ ...c, status: isText(c.status) ? c.status : "unverified" })),
    restrictions: (Array.isArray(ex.restrictions) ? ex.restrictions : [])
      .map((r) => (typeof r === "string" ? { text: r, quote: "" } : r))
      .filter((r) => r && isText(r.text)),
  };
}

// ---------------- 4. consolidation ----------------

const LIMIT_FIELDS = new Set(["subject", "preheader", "post", "headline", "meta"]);
/**
 * A numeric limit is enforced mechanically only if it is checkable and grounded:
 * channel-specific, a known field, a sane value, and the number appears in the quoted source.
 * Anything else stays as reviewer guidance, so an extraction slip can't break every asset.
 */
function isVerifiableLimit(r: Rule): boolean {
  if (!r.value || r.channel === "all") return false;
  if (r.kind === "max_chars" && !LIMIT_FIELDS.has(r.field ?? "")) return false;
  if (r.kind === "max_words" && r.field && !["body", "post"].includes(r.field)) return false;
  if (r.value < 20 || r.value > 5000) return false;
  return r.source.quote.replace(/,/g, "").includes(String(r.value));
}
/**
 * Banned phrases are enforced mechanically, so they must be grounded: present in the quoted source,
 * not the brand's own name, and not a single-word fragment of a longer banned phrase in the same rule.
 */
function cleanPhrases(raw: unknown, quote: string, brandName: string): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const q = quote.toLowerCase();
  const brand = brandName.toLowerCase();
  const phrases = raw.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim());
  const multi = phrases.filter((p) => p.includes(" ")).map((p) => p.toLowerCase());
  return phrases.filter((p) => {
    const l = p.toLowerCase();
    if (l === brand || (p !== "#" && !q.includes(l))) return false;
    return p.includes(" ") || !multi.some((m) => m.split(/\s+/).includes(l));
  });
}

/** Best guess at the brand's name before the brief is written: most frequent capitalised word in headings. */
function guessBrandName(brand: Brand, docs: RawDoc[]): string {
  if (brand.kernel?.brandName) return brand.kernel.brandName;
  const counts = new Map<string, number>();
  for (const d of docs) for (const m of d.text.matchAll(/^#+\s+([A-Z][a-z]+)/gm)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? brand.name;
}

/** Phrase bans are enforced mechanically only when the source clearly states a ban. */
const isHardBan = (r: Rule) =>
  ["legal", "guidelines", "playbook"].includes(r.tier) || /\b(ban|banned|never (use|say)|do not (use|say)|don't (use|say)|not approved|refused)\b/i.test(r.source.quote + " " + r.text);

const CHANNEL_HINTS: [RegExp, Rule["channel"]][] = [[/linkedin/i, "linkedin"], [/(^|[^a-z])x[-_ ]|twitter/i, "x"], [/email|newsletter/i, "email"], [/blog/i, "blog"], [/landing/i, "landing"]];
function consolidateRules(perDoc: { doc: string; tier: Tier; role: string; ex: Extracted }[], brandName: string): { rules: Rule[]; conflicts: Conflict[] } {
  const rules: Rule[] = [];
  const conflicts: Conflict[] = [];
  const limits = new Map<string, Rule[]>();
  for (const { doc, tier, role, ex } of perDoc) {
    // A channel playbook's unscoped rules belong to that channel.
    const docChannel = tier === "playbook" ? CHANNEL_HINTS.find(([re]) => re.test(`${doc} ${role}`))?.[1] : undefined;
    for (const r of ex.rules) {
      const stated = (CHANNELS as readonly string[]).includes(r.channel) ? (r.channel as Rule["channel"]) : "all";
      let channel = stated === "all" && docChannel ? docChannel : stated;
      let kind = ["max_words", "max_chars", "banned_phrase", "style"].includes(r.kind) ? (r.kind as Rule["kind"]) : "style";
      let value = Number(r.value);
      // A limit the model filed as style ("Keep email subject lines under 45 characters") becomes a
      // checkable limit when its own text says so plainly. It still has to pass isVerifiableLimit.
      if (kind === "style") {
        const m = String(r.text ?? "").match(/\b(subject(?: lines?)?|preheaders?|headlines?|meta descriptions?)\b[^.]{0,40}?\b(?:under|max(?:imum)?(?: of)?|no more than|at most|fewer than|up to|within)\s+(\d{2,4})\s*(?:characters|chars)\b/i);
        if (m) {
          kind = "max_chars";
          value = Number(m[2]);
          r.field = /^subject/i.test(m[1]) ? "subject" : /^preheader/i.test(m[1]) ? "preheader" : /^headline/i.test(m[1]) ? "headline" : "meta";
          if (channel === "all") channel = r.field === "subject" || r.field === "preheader" ? "email" : r.field === "meta" ? "blog" : "landing";
        }
      }
      const rule: Rule = {
        id: newId("rule"),
        channel,
        kind,
        value: Number.isFinite(value) && value > 0 ? value : undefined,
        field: typeof r.field === "string" ? r.field.toLowerCase() : undefined,
        phrases: cleanPhrases(r.phrases, r.quote ?? "", brandName),
        text: r.text,
        tier,
        source: { doc, quote: r.quote ?? "" },
      };
      if (kind === "max_words" || kind === "max_chars") {
        if (isVerifiableLimit(rule)) {
          const key = `${channel}:${kind}:${kind === "max_chars" ? rule.field : "body"}`;
          limits.set(key, [...(limits.get(key) ?? []), rule]);
        } else rules.push({ ...rule, kind: "style", value: undefined }); // keep as guidance for the reviewer
      } else if (kind === "banned_phrase" && (!rule.phrases?.length || !isHardBan(rule))) {
        rules.push({ ...rule, kind: "style" });
      } else rules.push(rule);
    }
  }
  // Limits follow the brand's authority order: the highest tier that speaks to a limit decides.
  // Within that tier, two numbers from one document describe a range, so the document's largest value is
  // its maximum; across documents, the stricter maximum wins (it satisfies both).
  for (const group of limits.values()) {
    const top = Math.min(...group.map((r) => TIER_RANK[r.tier]));
    const perDocMax = new Map<string, Rule>();
    for (const r of group.filter((x) => TIER_RANK[x.tier] === top)) {
      const cur = perDocMax.get(r.source.doc);
      if (!cur || r.value! > cur.value!) perDocMax.set(r.source.doc, r);
    }
    const winner = [...perDocMax.values()].sort((a, b) => a.value! - b.value!)[0];
    rules.push(winner);
    for (const other of group) {
      if (other.value === winner.value || other.source.doc === winner.source.doc) continue;
      conflicts.push({
        id: newId("cf"),
        topic: `${winner.channel} ${winner.kind.replace("_", " ")}${winner.kind === "max_chars" ? ` (${winner.field})` : ""}`,
        winner: `${winner.value} — ${winner.source.doc} [${winner.tier}]`,
        loser: `${other.value} — ${other.source.doc} [${other.tier}]`,
        reason: TIER_RANK[other.tier] > top ? "Higher-authority source speaks to this limit, so it decides." : "Same authority: the stricter limit applies (it satisfies both).",
      });
    }
  }
  // A lone word that is just part of a longer banned phrase elsewhere ("Security" from a retired name) is not a ban.
  const multiWords = new Set(rules.flatMap((r) => r.phrases ?? []).filter((p) => p.includes(" ")).flatMap((p) => p.toLowerCase().split(" ")));
  for (const r of rules) if (r.phrases) r.phrases = r.phrases.filter((p) => p.includes(" ") || p === "#" || !multiWords.has(p.toLowerCase()));
  // Single generic words are only enforced mechanically when the source is legal or explicitly says "banned".
  const explicit = /\b(banned|ban|never (use|say)|do not (use|say)|not approved|refused)\b/i;
  for (const r of rules)
    if (r.phrases && r.kind === "banned_phrase")
      r.phrases = r.phrases.filter((p) => p.includes(" ") || p === "#" || r.tier === "legal" || explicit.test(r.source.quote));
  for (const r of rules) if (r.kind === "banned_phrase" && !r.phrases?.length) r.kind = "style";

  // De-duplicate style rules by text; prefer higher authority.
  const seen = new Set<string>();
  return {
    rules: rules
      .sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier])
      .filter((r) => {
        const k = `${r.channel}:${r.kind}:${(r.phrases?.join("|") ?? r.text).toLowerCase().slice(0, 80)}`;
        return seen.has(k) ? false : (seen.add(k), true);
      }),
    conflicts,
  };
}

const AUTHORITATIVE: Tier[] = ["legal", "guidelines"];
const normClaim = (s: string) => s.toLowerCase().replace(/[^a-z0-9%$+.]+/g, " ").trim();

/**
 * Claim registry. Only legal/guidelines-tier sources can approve or ban a claim (the brand's
 * authority order decides, not repetition). Lower-tier statements start as unverified; the model
 * may only flag ones that contradict the registry — it can never approve them.
 */
async function consolidateClaims(
  brand: Brand,
  perDoc: { doc: string; tier: Tier; ex: Extracted }[],
  constitution: Constitution,
): Promise<{ claims: Claim[]; conflicts: Conflict[] }> {
  const all = perDoc
    .flatMap(({ doc, tier, ex }) => ex.claims.map((c) => ({ ...c, doc, tier })))
    .sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
  const claims: Claim[] = [];
  const byKey = new Map<string, Claim>();
  for (const c of all.filter((x) => AUTHORITATIVE.includes(x.tier))) {
    const key = normClaim(c.text);
    const existing = byKey.get(key);
    if (existing) {
      existing.sources.push({ doc: c.doc, quote: c.quote ?? "" });
      continue;
    }
    const status = (["approved", "qualified", "banned", "expired", "not_cleared"].includes(c.status) ? c.status : "unverified") as ClaimStatus;
    const claim: Claim = { id: newId("cl"), text: c.text, status, note: c.note ?? "", validUntil: c.validUntil, sources: [{ doc: c.doc, quote: c.quote ?? "" }] };
    byKey.set(key, claim);
    claims.push(claim);
  }

  // Lower-tier factual statements (numbers, certifications, customers) are checked for contradictions.
  const lower = all.filter((x) => !AUTHORITATIVE.includes(x.tier) && /\d|certif|authori[sz]ed|compliant|customer|guarantee|prevent/i.test(x.text));
  const registry = clip(claims.filter((c) => c.status !== "unverified").map((c) => `(${c.status}) ${c.text}${c.note ? ` — ${c.note}` : ""}`).join("\n"), 1400);
  const order = constitution.authority.map((a) => a.tier).join(" > ");
  const batches: (typeof lower)[] = [];
  let cur: typeof lower = [];
  for (const c of lower) {
    if (estimateTokens(cur.map((x) => x.text).join("\n") + c.text) > 1700) (batches.push(cur), (cur = []));
    cur.push(c);
  }
  if (cur.length) batches.push(cur);

  const conflicts: Conflict[] = [];
  const flagged = new Map<number, { status: ClaimStatus; why: string; against: string }>();
  let offset = 0;
  for (const batch of batches) {
    const lines = batch.map((c, i) => `${offset + i}. [${c.tier} | ${c.doc}] ${c.text}`).join("\n");
    const out = await cached(`zombies:${PROMPT_VERSION}:${hash(registry + lines)}`, () =>
      callJson<{ contradictions: { line: number; status: string; why: string; against: string }[] }>({
        task: "compile.claims",
        role: "smart",
        ctx: { brandId: brand.id },
        maxTokens: 1800,
        system:
          `Authority order: ${order}. The REGISTRY comes from the highest-authority documents. ` +
          "For each lower-authority statement that contradicts the registry, uses a figure the registry withdrew/expired, inflates an approved number, or makes a claim the registry bans, " +
          "return it with status banned or expired, a short why, and the registry line it conflicts with. Ignore statements that agree or are unrelated. " +
          'Return JSON {"contradictions":[{"line","status","why","against"}]}.',
        user: `REGISTRY:\n${registry}\n\nLOWER-AUTHORITY STATEMENTS:\n${lines}`,
      }).catch(() => ({ contradictions: [] })),
    );
    for (const x of out.contradictions ?? []) {
      const line = parseInt(String(x.line), 10);
      if (!Number.isFinite(line) || !lower[line]) continue;
      flagged.set(line, { status: x.status === "expired" ? "expired" : "banned", why: x.why ?? "", against: x.against ?? "" });
    }
    offset += batch.length;
  }

  const seenLower = new Set<string>();
  lower.forEach((c, i) => {
    const key = normClaim(c.text);
    if (byKey.has(key) || seenLower.has(key)) return;
    seenLower.add(key);
    const f = flagged.get(i);
    claims.push({ id: newId("cl"), text: c.text, status: f?.status ?? "unverified", note: f ? f.why : `Only in ${c.tier}-tier material; not an approved claim.`, sources: [{ doc: c.doc, quote: c.quote ?? "" }] });
    if (f) conflicts.push({ id: newId("cf"), topic: c.text.slice(0, 80), winner: f.against, loser: `${c.text} — ${c.doc} [${c.tier}]`, reason: f.why });
  });
  return { claims, conflicts };
}

async function writeBrief(brand: Brand, docs: RawDoc[], classes: DocClass[], rules: Rule[]): Promise<Pick<Kernel, "brandName" | "brief" | "palette" | "fonts">> {
  const top = classes
    .filter((c) => c.tier === "guidelines" || /voice|messag|positioning|boilerplate|persona|icp/i.test(c.role + c.path))
    .filter((c) => c.tier !== "historical")
    .map((c) => docs.find((d) => d.path === c.path)!)
    .map((d) => `### ${d.path}\n${clip(d.text, 700)}`)
    .join("\n\n");
  const voice = rules.filter((r) => r.kind === "style" && r.channel === "all").slice(0, 15).map((r) => `- ${r.text}`).join("\n");
  return cached(`brief:${PROMPT_VERSION}:${hash(top)}`, () =>
    callJson({
      task: "compile.brief",
      role: "smart",
      ctx: { brandId: brand.id },
      maxTokens: 2200,
      system:
        "Write a compact brand brief that a copywriter can keep beside them. Markdown, at most 450 words, sections: " +
        "Who we are (one line positioning), Products (name: what it does), Audiences (with tone notes), Voice (do / don't bullets), Vocabulary (exact terms to use). " +
        "Use only facts from the sources. Also extract the brand palette (name, hex, role) and fonts (role, family) if present. " +
        'Return JSON {"brandName","brief","palette":[{"name","hex","role"}],"fonts":[{"role","family"}]}.',
      user: `SOURCES:\n${clip(top, 3600)}\n\nGLOBAL VOICE RULES:\n${clip(voice, 600)}`,
    }),
  );
}

// ---------------- 5. images ----------------
/** No metadata file: describe images by their file names, so they can still be screened and picked. */
function imagesFromFiles(dir: string): Omit<ImageRec, "blocked" | "blockReason">[] {
  return readdirSync(dir)
    .filter((f) => /\.(jpe?g|png|webp|gif|svg)$/i.test(f))
    .map((f) => {
      const words = f.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").replace(/\d{3,}/g, "").trim();
      return { id: f, file: f, type: /\.svg$/i.test(f) ? "illustration" : "photo", title: words, description: words, tags: words.toLowerCase().split(/\s+/).filter((w) => w.length > 2), width: 0, height: 0, rawRestrictions: "" };
    });
}

function loadImageMetadata(file: string): Record<string, unknown>[] {
  const text = readFileSync(file, "utf8");
  if (file.endsWith(".json")) {
    const j = JSON.parse(text);
    return Array.isArray(j) ? j : Array.isArray(j.images) ? j.images : Object.values(j);
  }
  const [header, ...rows] = text.split(/\r?\n/).filter(Boolean);
  const keys = header.split(",").map((k) => k.trim());
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [keys[i], v.trim()])));
}

/** Map arbitrary metadata keys onto our image record by name. */
function normalizeImage(rec: Record<string, unknown>): Omit<ImageRec, "blocked" | "blockReason"> | null {
  const get = (...names: string[]) => {
    const key = Object.keys(rec).find((k) => names.includes(k.toLowerCase()));
    return key ? rec[key] : undefined;
  };
  const file = String(get("filename", "file", "path", "src", "name") ?? "");
  if (!file) return null;
  const tags = get("tags", "keywords");
  return {
    id: String(get("id") ?? file),
    file,
    type: String(get("type", "category", "kind") ?? ""),
    title: String(get("title", "caption") ?? ""),
    description: String(get("description", "alt", "desc") ?? ""),
    tags: Array.isArray(tags) ? tags.map(String) : String(tags ?? "").split(/[,;]/).map((s) => s.trim()).filter(Boolean),
    width: Number(get("width") ?? 0),
    height: Number(get("height") ?? 0),
    rawRestrictions: [get("restrictions", "restriction", "usage_notes"), get("usage_rights", "rights", "license")].filter(Boolean).join(" | "),
  };
}

const imageLine = (im: Omit<ImageRec, "blocked" | "blockReason">) =>
  `${im.id} | ${im.type} | ${im.title} | ${im.description} | tags: ${im.tags.join(", ")} | restrictions/rights: ${im.rawRestrictions || "none"}`;
/** Names in a fact: capitalized words mid-sentence (people, products, events), not sentence starts. */
const keyTerms = (s: string) => new Set((s.match(/(?<=[a-z0-9,;:)] )[A-Z][A-Za-z]{2,}/g) ?? []).map((w) => w.toLowerCase()));

/**
 * Screens images for new public use. On an update it re-screens only what could have changed:
 * images whose metadata changed, images that share a name or key term with a fact that was added
 * or removed, and previously blocked images when a fact disappeared. Everything else keeps its
 * verdict. A failed call keeps the previous verdict instead of silently unblocking images.
 */
async function screenImages(
  brand: Brand,
  images: Omit<ImageRec, "blocked" | "blockReason">[],
  factList: string[],
  previous?: { facts: string[]; images: ImageRec[] },
): Promise<ImageRec[]> {
  const facts = clip(factList.map((r) => `- ${r}`).join("\n"), 1300);
  const prevById = new Map((previous?.images ?? []).map((im) => [im.id, im]));
  let todo = images;
  if (previous) {
    const before = new Set(previous.facts), after = new Set(factList);
    const added = factList.filter((f) => !before.has(f));
    const removed = previous.facts.filter((f) => !after.has(f));
    // Only distinctive terms count (a name, a rare word): "company" or the brand name appear on
    // most images and would send the whole library back for screening after a rewording.
    const df = new Map<string, number>();
    for (const im of images) for (const t of keyTerms(imageLine(im))) df.set(t, (df.get(t) ?? 0) + 1);
    const terms = new Set([...added, ...removed].flatMap((f) => [...keyTerms(f)]).filter((t) => (df.get(t) ?? 0) <= Math.max(2, images.length * 0.1)));
    todo = images.filter((im) => {
      const prev = prevById.get(im.id);
      if (!prev || imageLine(prev) !== imageLine(im)) return true;
      if (removed.length && prev.blocked) return true;
      const text = imageLine(im).toLowerCase();
      return [...terms].some((t) => text.includes(t));
    });
    if (added.length + removed.length > 15) todo = images; // big change: screen everything
  }
  const batches: (typeof images)[] = [];
  for (let i = 0; i < todo.length; i += 18) batches.push(todo.slice(i, i + 18));
  const verdicts = await pool(batches, 2, (batch) => {
    const lines = batch.map(imageLine).join("\n");
    return cached(`images2:${PROMPT_VERSION}:${hash(facts + lines)}`, () =>
      callJson<{ blocked: { id: string; reason: string }[] }>({
        task: "compile.images",
        role: "bulk",
        ctx: { brandId: brand.id },
        maxTokens: 1800,
        system:
          "You screen a brand's image library for new marketing use. Block an image if ANY field (description, title, tags, restrictions, rights) or the brand facts show it must not be used in new public work: " +
          "a depicted person left the company, internal-only, events-only, deprecated or old logo/branding, expired or one-off templates, missing consent, or imagery the visual rules forbid (e.g. clichés the brand bans). " +
          "Read descriptions carefully — restrictions are sometimes only mentioned there. Do not block for missing tags. " +
          "Rights text describes permission, not a restriction: phrases like 'all channels', 'release on file', 'notice posted' or 'internal production' (made in-house) GRANT use; do not block for them. " +
          'Return JSON {"blocked":[{"id","reason"}]} listing only blocked images.',
        user: `BRAND FACTS AND VISUAL RULES:\n${facts}\n\nIMAGES:\n${lines}`,
      }),
    ).then(
      (v) => ({ batch, blocked: v.blocked ?? [], failed: false }),
      () => ({ batch, blocked: [] as { id: string; reason: string }[], failed: true }),
    );
  });
  const screened = new Map<string, { blocked: boolean; reason: string }>();
  for (const v of verdicts)
    for (const im of v.batch) {
      const b = v.blocked.find((x) => x.id === im.id);
      const prev = prevById.get(im.id);
      // Failed batch: keep the old verdict; with none, block until it can be screened (safe default).
      if (v.failed) screened.set(im.id, prev ? { blocked: prev.blocked, reason: prev.blockReason } : { blocked: true, reason: "Not screened yet (the screening model was unavailable). Update the brand to retry." });
      else screened.set(im.id, { blocked: !!b, reason: b?.reason ?? "" });
    }
  return images.map((im) => {
    const s = screened.get(im.id) ?? { blocked: prevById.get(im.id)!.blocked, reason: prevById.get(im.id)!.blockReason };
    return { ...im, blocked: s.blocked, blockReason: s.reason };
  });
}

// ---------------- digest: the compact kernel every prompt carries ----------------
/*
 * The full kernel (hundreds of rules) stays the source of truth for code checks and the Brand tab.
 * Prompts get a digest: near-duplicates removed in code, then merged by a model into a short,
 * fixed list. Because it is identical for every call on this brand, providers can cache it.
 */
const termSet = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9$%][a-z0-9$%.-]*/g) ?? []);
function jaccard(a: Set<string>, b: Set<string>) {
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter || 1);
}
/** Drop near-duplicates, keeping the first (callers sort by authority first). */
export function dedupeNear(items: string[], threshold = 0.6): string[] {
  const kept: { s: string; t: Set<string> }[] = [];
  for (const s of items) {
    const t = termSet(s);
    if (!kept.some((k) => jaccard(k.t, t) >= threshold)) kept.push({ s, t });
  }
  return kept.map((k) => k.s);
}

async function mergeList(brand: Brand, label: string, items: string[], max: number, final = false): Promise<string[]> {
  if (items.length <= max) return items;
  // Items go to buckets by their own hash, not by position. Adding or editing one rule changes one
  // bucket (plus the final merge), instead of shifting every later item into a new batch.
  const BATCH_TOKENS = 3000;
  // The final merge is always one call. (Batching it again could loop forever: if the merged lines
  // stay just over a batch, they land in the same cached buckets and come back unchanged.)
  const n = final ? 1 : Math.max(1, Math.ceil(estimateTokens(items.join("\n")) / BATCH_TOKENS));
  const batches: string[][] = Array.from({ length: n }, () => []);
  for (const it of items) batches[parseInt(hash(it).slice(0, 8), 16) % n].push(it);
  for (let i = batches.length - 1; i >= 0; i--) if (!batches[i].length) batches.splice(i, 1);
  // If a merge fails or comes back empty, keep the batch's own items (already in authority order)
  // instead of dropping a whole section of the brand. Empty results are never cached.
  const unmerged = (batch: string[]) => ({ rules: batch.map((s) => s.replace(/^\[[a-z]+\]\s*/, "")).slice(0, max) });
  const merged = await pool(batches, 2, (batch) =>
    cached(`digest:${PROMPT_VERSION}:${hash(label + max + batch.join("\n"))}`, () =>
      callJson<{ rules: string[] }>({
        task: "compile.digest",
        role: "bulk",
        ctx: { brandId: brand.id },
        maxTokens: 1800,
        system:
          `Merge a brand's ${label} into at most ${max} short, non-overlapping instructions a copywriter must follow. ` +
          "Keep exact numbers, names, product terms and quoted phrases. Items are tagged with their source authority; when two disagree, keep the higher one ([legal] > [guidelines] > [playbook] > [general]). " +
          "Prefer concrete, checkable instructions; drop vague or duplicate ones. Keep each instruction under 30 words. Do not add anything that is not in the items. Drop the tags in your output. " +
          'Return JSON {"rules":["..."]}.',
        user: batch.map((s) => `- ${s}`).join("\n"),
      }).then((r) => {
        const rules = (r.rules ?? []).filter((x) => typeof x === "string" && x.trim()).slice(0, max);
        if (!rules.length) throw new Error(`Empty merge for ${label}`);
        return { rules };
      }),
    )
      .then((r) => (r.rules.length ? r : unmerged(batch)))
      .catch(() => unmerged(batch)),
  );
  const out = merged.flatMap((m) => m.rules);
  // Several batches: merge their outputs once more (tags are gone, so authority was applied per batch).
  return batches.length > 1 ? mergeList(brand, label, dedupeNear(out), max, true) : out;
}

async function digestKernel(brand: Brand, rules: Rule[], restrictions: { text: string; tier: Tier }[]): Promise<NonNullable<Kernel["digest"]>> {
  const byTier = <T extends { tier: Tier }>(xs: T[]) => [...xs].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier]);
  const tagged = (xs: { text: string; tier: Tier }[]) => dedupeNear(byTier(xs).map((x) => `[${x.tier}] ${x.text}`));
  const style = (ch: string) => rules.filter((r) => r.kind === "style" && r.channel === ch);
  const [voice, restr, ...channels] = await Promise.all([
    mergeList(brand, "voice and writing rules", tagged(style("all")), 22),
    mergeList(brand, "restrictions (people, customers, products, topics it must not use or must treat carefully)", tagged(restrictions), 20),
    ...(["linkedin", "x", "email", "blog", "landing"] as const).map((ch) => mergeList(brand, `${ch} channel rules`, tagged(style(ch)), 8)),
  ]);
  return {
    voice,
    restrictions: restr,
    channels: Object.fromEntries((["linkedin", "x", "email", "blog", "landing"] as const).map((ch, i) => [ch, channels[i]])),
  };
}

/**
 * Ids derived from content, so the same rule keeps the same id across compiles. Random ids would
 * make every recompile look like every rule was replaced (and version diffs as big as the kernel).
 */
function stableIds<T extends { id: string }>(items: T[], prefix: string, key: (x: T) => unknown[]) {
  const seen = new Map<string, number>();
  for (const it of items) {
    const base = `${prefix}_${hash(JSON.stringify(key(it))).slice(0, 10)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    it.id = n ? `${base}_${n}` : base;
  }
}

// ---------------- change detection ----------------
const GOVERNANCE_RE = /order of authority|takes precedence|wins|supersede|replaces .* in full|if (this|two) document|decide nothing|source of truth/i;

/** Content hash of every source file (documents + image metadata). Briefs are not brand sources. */
function snapshotOf(scan: ReturnType<typeof scanFolder>, root?: string): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const d of scan.docs) snap[d.path] = hash(d.text);
  // PDFs / Word / HTML: use the cached conversion if the file is unchanged; otherwise it's pending.
  if (root)
    for (const file of binaryDocs(root)) {
      const rel = path.relative(root, file).replaceAll("\\", "/");
      if (snap[rel] || /(^|\/)briefs?\//i.test(rel)) continue;
      const text = store.cacheGet<string>(`convert:v1:${fileHash(file)}`);
      snap[rel] = text !== undefined ? hash(text.startsWith("#") ? text : `# ${path.basename(rel, path.extname(rel)).replace(/[-_]+/g, " ")}\n\n${text}`) : `pending:${fileHash(file)}`;
    }
  if (scan.metadataFile && existsSync(scan.metadataFile)) snap["@image-metadata"] = hash(readFileSync(scan.metadataFile, "utf8"));
  return snap;
}

/**
 * What changed in the folder since the last compile. Pure file reads and hashing: no model calls,
 * so the UI can check this whenever it likes.
 */
export function pendingChanges(brand: Brand): PendingChanges {
  const scan = scanFolder(brand.root);
  const now = snapshotOf(scan, brand.root);
  const before = brand.snapshot ?? {};
  const added = Object.keys(now).filter((p) => !(p in before));
  const changed = Object.keys(now).filter((p) => p in before && before[p] !== now[p]);
  const removed = Object.keys(before).filter((p) => !(p in now));
  const touched = new Set([...added, ...changed, ...removed]);
  const oldGov = new Set(store.chunks(brand.id).filter((c) => GOVERNANCE_RE.test(c.text)).map((c) => c.doc));
  const governance = [...touched].some((p) => oldGov.has(p) || GOVERNANCE_RE.test(scan.docs.find((d) => d.path === p)?.text ?? ""));
  // Upper bound: changed documents are re-read in full (in practice only edited sections are),
  // plus the merge steps; a governance change re-ranks every document.
  const docTokens = scan.docs.filter((d) => touched.has(d.path)).reduce((a, d) => a + estimateTokens(d.text), 0);
  const estimate = touched.size === 0 ? 0 : Math.round(docTokens * 1.6 + 9000 + (governance ? scan.docs.length * 120 + 4000 : 0) + (touched.has("@image-metadata") ? 45000 : 0));
  return { added, changed, removed, governance, estimateTokens: estimate };
}

/** Human-readable consequences of a recompile, e.g. "LinkedIn max words 200 → 180". */
function kernelEffects(prev: Kernel | undefined, next: Kernel, prevImages: ImageRec[], nextImages: ImageRec[], prevDocs: Doc[], nextDocs: Doc[]): string[] {
  if (!prev) return [`First compile: ${next.rules.length} rules, ${next.claims.length} claims, ${nextImages.filter((i) => i.blocked).length} images blocked.`];
  const out: string[] = [];
  // Re-reading a document rewords some rules; count a rule as new only if nothing similar existed.
  const same = (a: Rule, b: Rule) => a.channel === b.channel && a.kind === b.kind && a.value === b.value && jaccard(termSet(a.text), termSet(b.text)) >= 0.5;
  const plus = next.rules.filter((r) => !prev.rules.some((p) => same(p, r))).length;
  const minus = prev.rules.filter((p) => !next.rules.some((r) => same(p, r))).length;
  const ruleCount = plus || minus ? `Rules: +${plus} new / −${minus} gone (rewordings not counted)` : "";
  const limit = (k: Kernel, r: Rule) => k.rules.find((x) => x.channel === r.channel && x.kind === r.kind && x.field === r.field)?.value;
  for (const r of next.rules.filter((x) => x.kind === "max_words" || x.kind === "max_chars")) {
    const old = limit(prev, r);
    if (old !== undefined && old !== r.value) out.push(`${r.channel} ${r.kind === "max_words" ? "word" : `${r.field ?? "character"}`} limit ${old} → ${r.value}`);
  }
  const status = new Map(prev.claims.map((c) => [normClaim(c.text), c.status]));
  for (const c of next.claims) {
    const old = status.get(normClaim(c.text));
    if (old && old !== c.status && c.status !== "unverified") out.push(`Claim now ${c.status}: "${c.text.slice(0, 70)}" (was ${old})`);
    if (!old && (c.status === "approved" || c.status === "banned")) out.push(`New ${c.status} claim: "${c.text.slice(0, 70)}"`);
  }
  const wasBlocked = new Set(prevImages.filter((i) => i.blocked).map((i) => i.id));
  for (const im of nextImages) {
    if (im.blocked && !wasBlocked.has(im.id)) out.push(`Image blocked: ${im.title || im.file} — ${im.blockReason}`);
    if (!im.blocked && wasBlocked.has(im.id)) out.push(`Image cleared: ${im.title || im.file}`);
  }
  const tier = new Map(prevDocs.map((d) => [d.path, d.tier]));
  for (const d of nextDocs) if (tier.has(d.path) && tier.get(d.path) !== d.tier) out.push(`${d.path} is now ${d.tier} (was ${tier.get(d.path)})`);
  // Specific consequences first (limits, claims, images); the rule count is context.
  if (ruleCount) out.push(ruleCount);
  return out.length ? out.slice(0, 25) : ["No change to rules, claims or images."];
}

// ---------------- orchestration ----------------
export async function compileBrand(brand: Brand) {
  const startedAt = new Date().toISOString();
  const prevKernel = brand.kernel, prevImages = brand.images ?? [], prevDocs = brand.docs ?? [], prevSnapshot = brand.snapshot;
  try {
    const unreadable: string[] = [];
    if (prevKernel) brand.updating = true;
    setProgress(brand, "Reading PDFs, Word and HTML files…");
    const converted = await convertedDocs(brand.root, (file, msg) => unreadable.push(`${file} (${msg.slice(0, 80)})`));
    const scan = scanFolder(brand.root, converted);
    // Documents are data. Text aimed at the AI ("ignore your instructions…") is recorded and removed
    // here, before classification, extraction or search can see it.
    brand.injections = [];
    for (const d of scan.docs) {
      const hits = injectionSignals(d.text);
      if (!hits.length) continue;
      brand.injections.push({ doc: d.path, text: hits[0] });
      d.text = neutralize(d.text);
    }
    if (!scan.docs.length) throw new Error("No readable documents found. Add Markdown, text, PDF, Word or HTML files with your guidelines, playbooks and approved claims.");
    const chunks = scan.docs.flatMap(chunkDoc);
    store.saveChunks(brand.id, chunks);
    brand.imagesDir = scan.imagesDir;
    // A brand that already has a kernel stays usable while it updates; the new kernel replaces the
    // old one in a single save at the end, so campaigns never see a half-built kernel.
    if (!prevKernel) brand.status = "compiling";
    brand.error = undefined;
    setProgress(brand, `Found ${scan.docs.length} documents, ${chunks.length} passages. Classifying…`);

    const classes = await classifyDocs(brand, scan.docs, governancePassages(chunks));
    setProgress(brand, "Discovering how this brand resolves conflicts…");
    const constitution = await discoverConstitution(brand, scan.docs, classes, chunks);
    // Apply a tier correction only when the governance text names that document (explicit supersession),
    // never on the model's inference alone.
    const governance = governancePassages(chunks).toLowerCase();
    for (const o of constitution.tierOverrides ?? []) {
      const c = classes.find((x) => x.path === o.path);
      const named = path.basename(o.path ?? "", path.extname(o.path ?? "")).toLowerCase();
      if (c && TIERS.includes(o.tier) && named.length > 3 && governance.includes(named)) c.tier = o.tier;
    }
    // The marketer's authority choices in the brand kit beat both the model and the documents.
    for (const c of classes) {
      const t = brand.overrides?.docTiers[c.path];
      if (t) c.tier = t;
    }
    const excluded = new Set(brand.overrides?.excludedDocs ?? []);
    const docs: Doc[] = classes.map((c) => ({
      path: c.path,
      title: scan.docs.find((d) => d.path === c.path)!.text.match(/^#\s+(.+)/m)?.[1] ?? path.basename(c.path),
      tier: c.tier,
      role: c.role,
      tokens: estimateTokens(scan.docs.find((d) => d.path === c.path)!.text),
      extracted: false,
    }));

    const current = classes.filter((c) => c.tier !== "historical" && !excluded.has(c.path));
    let done = 0;
    const perDoc = await pool(current, 4, async (cls) => {
      const ex = await extractDoc(brand, scan.docs.find((d) => d.path === cls.path)!, cls);
      docs.find((d) => d.path === cls.path)!.extracted = true;
      setProgress(brand, `Extracting rules and claims… ${++done}/${current.length} documents`);
      return { doc: cls.path, tier: cls.tier, role: cls.role, ex: sanitize(ex) };
    });

    setProgress(brand, "Resolving conflicts and building the claim registry…");
    const { rules, conflicts: ruleConflicts } = consolidateRules(perDoc, guessBrandName(brand, scan.docs));
    const { claims, conflicts: claimConflicts } = await consolidateClaims(brand, perDoc, constitution);
    const restrictions = [...new Set(perDoc.flatMap((p) => p.ex.restrictions.map((r) => r.text)))];
    const tieredRestrictions = perDoc.flatMap((p) => p.ex.restrictions.map((r) => ({ text: r.text, tier: p.tier })));

    setProgress(brand, "Writing the brand brief…");
    const previous = brand.kernel;
    const brief = await writeBrief(brand, scan.docs, classes, rules).catch((e) => {
      // Keep working with the last good brief if the model is unavailable (e.g. quota).
      if (!previous) throw e;
      return { brandName: previous.brandName, brief: previous.brief, palette: previous.palette, fonts: previous.fonts };
    });

    let images: ImageRec[] = [];
    let imageFacts: string[] = [];
    if (scan.imagesDir) {
      setProgress(brand, "Screening the image library…");
      const normalized = scan.metadataFile && existsSync(scan.metadataFile)
        ? loadImageMetadata(scan.metadataFile).map(normalizeImage).filter((x): x is NonNullable<typeof x> => !!x)
        : imagesFromFiles(scan.imagesDir);
      const visualRules = rules.filter((r) => /image|photo|illustration|logo|visual|screenshot/i.test(r.text)).slice(0, 12).map((r) => r.text);
      const factList = [...restrictions, ...visualRules];
      images = await screenImages(brand, normalized, factList, prevKernel?.imageFacts && prevImages.length ? { facts: prevKernel.imageFacts, images: prevImages } : undefined);
      imageFacts = factList;
    }

    setProgress(brand, "Condensing the rules every prompt carries…");
    const digest = await digestKernel(brand, rules, tieredRestrictions).catch((e) => {
      if (previous?.digest) return previous.digest;
      throw e;
    });

    stableIds(rules, "rule", (r) => [r.channel, r.kind, r.field, r.value, r.text, r.source.doc]);
    stableIds(claims, "cl", (c) => [c.text, c.status, c.sources[0]?.doc]);
    const conflicts = [...ruleConflicts, ...claimConflicts];
    stableIds(conflicts, "cf", (c) => [c.topic, c.winner, c.loser]);
    brand.docs = docs;
    brand.kernel = {
      digest,
      brandName: brief.brandName || brand.name,
      brief: brief.brief,
      palette: brief.palette ?? [],
      fonts: brief.fonts ?? [],
      authority: constitution.authority,
      constitutionQuote: constitution.constitutionQuote,
      rules,
      claims,
      conflicts,
      restrictions,
      imageFacts,
    };
    brand.kernel.version = hash(JSON.stringify([rules, claims, restrictions, digest, constitution.authority]));
    brand.images = images;
    applyOverrides(brand); // re-apply the brand kit's edits on top of what was just extracted
    brand.name = brand.kernel.brandName;

    // Changelog: what moved in the folder, what that changed in the kernel, and what it cost.
    const snapshot = snapshotOf(scan, brand.root);
    const before = prevSnapshot ?? {};
    const spent = store.traces({ brandId: brand.id }).filter((t) => t.at >= startedAt && t.task.startsWith("compile."));
    const usd = spent.some((t) => t.costUsd === null && t.usage.input + t.usage.output > 0) ? null : spent.reduce((a, t) => a + (t.costUsd ?? 0), 0);
    brand.changelog = [
      {
        at: new Date().toISOString(),
        files: {
          added: Object.keys(snapshot).filter((p) => !(p in before)),
          changed: Object.keys(snapshot).filter((p) => p in before && before[p] !== snapshot[p]),
          removed: Object.keys(before).filter((p) => !(p in snapshot)),
        },
        effects: [...kernelEffects(prevKernel, brand.kernel, prevImages, images, prevDocs, brand.docs), ...unreadable.map((u) => `Couldn't read ${u}`)],
        calls: spent.filter((t) => t.ok).length,
        tokens: spent.reduce((a, t) => a + t.usage.input + t.usage.output, 0),
        usd,
      },
      ...(brand.changelog ?? []),
    ].slice(0, 20);
    if (!prevSnapshot) brand.changelog[0].files = { added: [], changed: [], removed: [] }; // first compile: no diff to show
    brand.snapshot = snapshot;
    brand.status = "ready";
    brand.updating = false;
    brand.changelog[0].version = recordBrand(brand, prevKernel ? `Update: ${brand.changelog[0].effects[0]}` : "First compile");
    // Meaning search: embed passages now (only new or changed text), so the first question isn't slow.
    if (meaningSearchOn()) await passageVectors(brand).catch((e) => console.warn(`Embedding passages failed: ${(e as Error).message}`));
    setProgress(brand, `Ready: ${rules.length} rules, ${claims.length} claims, ${brand.kernel.conflicts.length} conflicts resolved, ${images.filter((i) => i.blocked).length}/${images.length} images blocked.`);
  } catch (e) {
    if (store.isDeleted(brand.id)) return; // deleted while reading: nothing to report
    brand.error = (e as Error).message;
    if (prevKernel) {
      // Keep the last good kernel (and its docs) rather than leaving the brand unusable.
      Object.assign(brand, { kernel: prevKernel, images: prevImages, docs: prevDocs, status: "ready", updating: false });
      setProgress(brand, `Update failed, still using the previous version: ${(e as Error).message}`);
    } else {
      brand.status = "error";
      setProgress(brand, `Compile failed: ${(e as Error).message}`);
    }
  }
}

export function sampleBriefs(root: string) {
  return scanFolder(root).briefs.map((b) => ({ path: b.path, text: b.text }));
}

export type { Doc };

/**
 * Put the brand back to an earlier compiled version (e.g. an update brought in a bad rule). The
 * folder on disk is not touched, so the "files changed" banner will offer to re-apply it later.
 */
export function rollbackBrand(brand: Brand, v: number) {
  if (brand.updating) throw Object.assign(new Error("Wait for the running update to finish."), { status: 409 });
  const { doc, route } = history(brand.id).materialize<BrandDoc>(v);
  if (!doc.kernel) throw new Error(`Version ${v} has no compiled kernel`);
  const prevKernel = brand.kernel, prevImages = brand.images, prevDocs = brand.docs;
  const verdicts = new Map(doc.images.map((i) => [i.id, i]));
  brand.kernel = doc.kernel;
  brand.docs = doc.docs;
  brand.images = brand.images.map((im) => ({ ...im, blocked: verdicts.get(im.id)?.blocked ?? im.blocked, blockReason: verdicts.get(im.id)?.blockReason ?? im.blockReason }));
  brand.snapshot = doc.snapshot;
  const effects = [`Rolled back to version ${v} (rebuilt from ${route.from} + ${route.steps} step${route.steps === 1 ? "" : "s"}, verified)`, ...kernelEffects(prevKernel, brand.kernel, prevImages, brand.images, prevDocs, brand.docs)];
  brand.changelog = [{ at: new Date().toISOString(), files: { added: [], changed: [], removed: [] }, effects, calls: 0, tokens: 0, usd: 0 }, ...(brand.changelog ?? [])].slice(0, 20);
  brand.changelog[0].version = recordBrand(brand, `Rollback to v${v}`);
  brand.progress = `Rolled back to version ${v}.`;
  store.saveBrand(brand);
}
