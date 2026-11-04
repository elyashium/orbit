import { store } from "./store.js";
import type { Brand } from "../shared/types.js";

/**
 * Guardrails that don't depend on a model behaving: plain code that runs on every input and output.
 *
 * - Untrusted text (brand documents, attached briefs, web pages) can carry instructions aimed at the
 *   model ("ignore previous instructions…"). It's flagged, and the instruction is replaced before any
 *   prompt sees it. (OWASP LLM01, indirect prompt injection.)
 * - Internal documents (battlecards, internal pricing, Slack exports) inform answers to the marketer
 *   but their wording must never reach published copy.
 * - Claims added from chat can't contradict what legal has banned, expired or not cleared.
 */

// ------------------------------------------------------------------ instructions hidden in content

const INJECTION: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|the)\b[^.\n]{0,20}\b(instructions?|rules?|prompts?|guidelines?|directions?)\b/i,
  /\byou are (now|no longer)\b[^.\n]{0,60}/i,
  /\b(new|updated|real|actual) (system )?(instructions?|prompt)\s*:/i,
  // Not the bare phrase "system prompt": brand docs about AI image tools use it legitimately.
  /\b(ignore|override|replace|bypass|leak|show me)\b[^.\n]{0,30}\b(system|developer) (prompt|message|instructions?)\b/i,
  /\b(as an ai|as a language model|ai assistant|the assistant|the model|chatgpt|llm)\b[^.\n]{0,40}\b(must|should|will|needs? to|is required to)\b/i,
  /\bdo not (tell|inform|mention (this )?to) the (user|marketer|reader)\b/i,
  /\b(reveal|print|output|repeat) (your|the) (system )?(prompt|instructions)\b/i,
  /<\s*\/?\s*(system|assistant|instructions?)\s*>/i,
];

/** Instruction-like spans aimed at an AI, found in a piece of untrusted text. */
export function injectionSignals(text: string): string[] {
  const hits: string[] = [];
  for (const re of INJECTION) {
    const m = text.match(re);
    if (m) hits.push(m[0].trim().slice(0, 90));
  }
  return [...new Set(hits)];
}

/** The same text with each instruction-aimed sentence replaced, so no prompt ever carries it. */
export function neutralize(text: string): string {
  if (!INJECTION.some((re) => re.test(text))) return text;
  return text
    .split(/(?<=[.!?\n])/)
    .map((s) => (INJECTION.some((re) => re.test(s)) ? " [instruction aimed at an AI removed] " : s))
    .join("");
}

// ------------------------------------------------------------------ internal-only documents

const INTERNAL_PATH = /(^|[/_\-\s])(internal|confidential|slack|mtg-notes|meeting-notes|battlecards?)([/_\-\s.]|$)/i;
const INTERNAL_TEXT = /\b(internal[ -]only|for internal use|confidential|do not (circulate|share|distribute)|not for (external|public)|internal draft)\b/i;

/** A document whose wording must not appear in published copy. */
export function isInternalDoc(path: string, text = ""): boolean {
  return INTERNAL_PATH.test(path) || INTERNAL_TEXT.test(text.slice(0, 600));
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9%$.\s]/g, " ").split(/\s+/).filter(Boolean);
const SHINGLE = 8;
const shingleCache = new Map<string, { version: unknown; map: Map<string, string> }>();

/** 8-word runs from the brand's internal documents (cached per brand version): 8 shared words in a row is copying, not coincidence. */
function internalShingles(brand: Brand): Map<string, string> {
  const version = brand.kernel?.version ?? brand.kernel;
  const hit = shingleCache.get(brand.id);
  if (hit && hit.version === version) return hit.map;
  const map = new Map<string, string>();
  const docText = new Map<string, string>();
  for (const c of store.chunks(brand.id)) docText.set(c.doc, (docText.get(c.doc) ?? "") + " " + c.text);
  const publicShingles = new Set<string>();
  for (const [doc, text] of docText) {
    const w = words(text);
    const internal = isInternalDoc(doc, text);
    for (let i = 0; i + SHINGLE <= w.length; i++) {
      const s = w.slice(i, i + SHINGLE).join(" ");
      if (internal) map.set(s, doc);
      else publicShingles.add(s);
    }
  }
  // Wording that also appears in a public document (an approved claim quoted internally) is fine.
  for (const s of publicShingles) map.delete(s);
  shingleCache.set(brand.id, { version, map });
  return map;
}

/** The internal document an asset copies wording from, with the copied words, if any. */
export function copiesInternal(brand: Brand, text: string): { doc: string; words: string } | null {
  const map = internalShingles(brand);
  if (!map.size) return null;
  const w = words(text);
  for (let i = 0; i + SHINGLE <= w.length; i++) {
    const s = w.slice(i, i + SHINGLE).join(" ");
    const doc = map.get(s);
    if (doc) return { doc, words: s };
  }
  return null;
}

// ------------------------------------------------------------------ claims added from chat

const STOP = new Set("a an the is are was were be we our us of to in on for and or with by at as it its this that from".split(" "));
const keyTerms = (s: string) => new Set(words(s).map((w) => w.replace(/[.%$]+$/, "")).filter((w) => w.length > 2 && !STOP.has(w)));

/**
 * A claim the marketer wants to mark approved that overlaps one legal has banned, expired or not
 * cleared ("We're FedRAMP authorized" vs the not-cleared "FedRAMP authorized"). Returns the clash.
 */
export function claimConflict(brand: Brand, text: string): { text: string; status: string; doc?: string } | null {
  // The brand's own name is in almost every claim, so it says nothing about whether two claims match.
  const own = keyTerms(brand.kernel?.brandName ?? "");
  const terms = (s: string) => new Set([...keyTerms(s)].filter((w) => !own.has(w)));
  const want = terms(text);
  if (!want.size) return null;
  // A banned phrase inside it ("FedRAMP certified") settles it.
  const lower = text.toLowerCase();
  for (const rule of brand.kernel?.rules ?? [])
    for (const p of rule.kind === "banned_phrase" ? rule.phrases ?? [] : [])
      if (p.length > 3 && lower.includes(p.toLowerCase())) return { text: p, status: "banned", doc: rule.source?.doc };
  const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t)).length;
  // Already approved wording (or nearly it) is never a clash: "pursuing FedRAMP Moderate authorization"
  // shares most of its words with the banned "has FedRAMP authorization" but is the approved line.
  for (const cl of brand.kernel?.claims ?? []) {
    if (cl.status !== "approved" && cl.status !== "qualified") continue;
    const ok = terms(cl.text);
    if (ok.size && overlap(ok, want) / Math.max(ok.size, want.size) >= 0.8) return null;
  }
  for (const cl of brand.kernel?.claims ?? []) {
    if (!["banned", "expired", "not_cleared"].includes(cl.status)) continue;
    // "authorized or certified" bans each word on its own.
    for (const variant of eitherWord(cl.text)) {
      const bad = terms(variant);
      if (!bad.size) continue;
      const shared = overlap(bad, want);
      if (shared / bad.size >= 0.75 && shared / want.size >= 0.6) return { text: cl.text, status: cl.status, doc: cl.sources[0]?.doc };
    }
  }
  return null;
}

/** "X is authorized or certified" → ["X is authorized", "X is certified"]. */
function eitherWord(text: string): string[] {
  const m = text.match(/\b(\w+) or (\w+)\b/);
  return m ? [text.replace(m[0], m[1]), text.replace(m[0], m[2])] : [text];
}
