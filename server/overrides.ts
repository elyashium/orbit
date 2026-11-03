import { createHash } from "node:crypto";
import type { Brand, BrandOverrides, Claim, ClaimStatus, Rule, Tier } from "../shared/types.js";

/**
 * The brand kit's edit layer. Orbit extracts rules, claims and image verdicts from the brand's
 * documents; the marketer can correct any of them. Corrections are stored separately and applied
 * on top after every compile, keyed by the content-derived ids, so they survive updates and each
 * one can be reverted to what Orbit originally found.
 */

export const emptyOverrides = (): BrandOverrides => ({ docTiers: {}, excludedDocs: [], rules: {}, addedRules: [], claims: {}, addedClaims: [], images: {} });
export const overridesOf = (b: Brand) => (b.overrides ??= emptyOverrides());
export const YOU = "Brand kit (your edit)";

/** Apply the edit layer to a freshly compiled (or current) kernel. Idempotent. */
export function applyOverrides(b: Brand) {
  const k = b.kernel;
  if (!k || !b.overrides) return;
  const o = b.overrides;
  k.rules = k.rules
    .filter((r) => !o.rules[r.id]?.disabled)
    .map((r) => (o.rules[r.id] ? { ...r, text: o.rules[r.id].text ?? r.text, value: o.rules[r.id].value ?? r.value } : r))
    .filter((r) => !r.id.startsWith("you_"));
  k.rules.push(...o.addedRules);
  k.claims = k.claims
    .map((c) => (o.claims[c.id] ? { ...c, text: o.claims[c.id].text ?? c.text, status: o.claims[c.id].status ?? c.status, note: o.claims[c.id].note ?? c.note } : c))
    .filter((c) => !c.id.startsWith("you_"));
  k.claims.push(...o.addedClaims);
  for (const im of b.images) {
    const e = o.images[im.id];
    if (!e) continue;
    if (e.blocked !== undefined) im.blocked = e.blocked;
    if (e.blockReason !== undefined) im.blockReason = e.blockReason;
    if (e.description !== undefined) im.description = e.description;
  }
  if (o.brief !== undefined) k.brief = o.brief;
  // Assets record the kernel version they were written under; edits count as a new version.
  const base = (k.version ?? "").split("+")[0];
  k.version = `${base}+${createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 8)}`;
}

export type OverrideOp =
  | { op: "docTier"; path: string; tier: Tier | null }
  | { op: "excludeDoc"; path: string; excluded: boolean }
  | { op: "rule"; id: string; text?: string; value?: number; disabled?: boolean; revert?: boolean }
  | { op: "addRule"; channel: Rule["channel"]; kind: Rule["kind"]; text: string; value?: number; field?: string; phrases?: string[] }
  | { op: "removeAddedRule"; id: string }
  | { op: "claim"; id: string; text?: string; status?: ClaimStatus; note?: string; revert?: boolean }
  | { op: "addClaim"; text: string; status: ClaimStatus; note?: string }
  | { op: "removeAddedClaim"; id: string }
  | { op: "image"; id: string; blocked?: boolean; blockReason?: string; description?: string; revert?: boolean }
  | { op: "brief"; text: string | null };

const newYouId = (prefix: string, text: string) => `you_${prefix}_${createHash("sha256").update(text + Date.now()).digest("hex").slice(0, 10)}`;

/**
 * Record one edit. Returns true if the change needs a recompile to take effect (authority tiers
 * and excluded documents change what gets extracted and which source wins); everything else is
 * applied immediately.
 */
export function recordOverride(b: Brand, op: OverrideOp): boolean {
  const o = overridesOf(b);
  const k = b.kernel!;
  o.updatedAt = new Date().toISOString();
  switch (op.op) {
    case "docTier":
      if (op.tier) o.docTiers[op.path] = op.tier;
      else delete o.docTiers[op.path];
      return true;
    case "excludeDoc":
      o.excludedDocs = op.excluded ? [...new Set([...o.excludedDocs, op.path])] : o.excludedDocs.filter((p) => p !== op.path);
      return true;
    case "rule": {
      const current = k.rules.find((r) => r.id === op.id) ?? o.rules[op.id]?.original;
      if (!current) throw Object.assign(new Error("Rule not found"), { status: 404 });
      if (op.revert) delete o.rules[op.id];
      else {
        const e = (o.rules[op.id] ??= { original: o.rules[op.id]?.original ?? structuredClone(current) });
        if (op.text !== undefined) e.text = op.text.slice(0, 600);
        if (op.value !== undefined) e.value = op.value;
        if (op.disabled !== undefined) e.disabled = op.disabled;
      }
      // Re-derive from the original so a revert restores it exactly.
      const orig = o.rules[op.id]?.original ?? current;
      k.rules = k.rules.filter((r) => r.id !== op.id);
      k.rules.push(structuredClone(orig));
      break;
    }
    case "addRule":
      o.addedRules.push({ id: newYouId("rule", op.text), channel: op.channel, kind: op.kind, text: op.text.slice(0, 600), value: op.value, field: op.field, phrases: op.phrases, tier: "guidelines", source: { doc: YOU, quote: "" } });
      break;
    case "removeAddedRule":
      o.addedRules = o.addedRules.filter((r) => r.id !== op.id);
      break;
    case "claim": {
      const current = k.claims.find((c) => c.id === op.id) ?? o.claims[op.id]?.original;
      if (!current) throw Object.assign(new Error("Claim not found"), { status: 404 });
      if (op.revert) {
        const orig = o.claims[op.id]?.original;
        delete o.claims[op.id];
        if (orig) k.claims = k.claims.map((c) => (c.id === op.id ? structuredClone(orig) : c));
      } else {
        const e = (o.claims[op.id] ??= { original: structuredClone(current) });
        if (op.text !== undefined) e.text = op.text.slice(0, 400);
        if (op.status !== undefined) e.status = op.status;
        if (op.note !== undefined) e.note = op.note.slice(0, 400);
      }
      break;
    }
    case "addClaim":
      o.addedClaims.push({ id: newYouId("cl", op.text), text: op.text.slice(0, 400), status: op.status, note: op.note ?? "Added in the brand kit", sources: [{ doc: YOU, quote: "" }] } as Claim);
      break;
    case "removeAddedClaim":
      o.addedClaims = o.addedClaims.filter((c) => c.id !== op.id);
      break;
    case "image":
      if (op.revert) delete o.images[op.id];
      else o.images[op.id] = { ...o.images[op.id], ...(op.blocked !== undefined ? { blocked: op.blocked } : {}), ...(op.blockReason !== undefined ? { blockReason: op.blockReason } : {}), ...(op.description !== undefined ? { description: op.description } : {}) };
      break;
    case "brief":
      if (op.text === null) delete o.brief;
      else o.brief = op.text.slice(0, 8000);
      break;
  }
  applyOverrides(b);
  return false;
}

/** Plain-language gaps in what the brand folder gives Orbit, with what to add. */
export function brandHealth(b: Brand) {
  const k = b.kernel;
  if (!k) return [];
  const out: { level: "good" | "gap" | "tip"; title: string; detail: string }[] = [];
  const approved = k.claims.filter((c) => c.status === "approved" || c.status === "qualified").length;
  out.push(approved
    ? { level: "good", title: `${approved} approved claims`, detail: "Orbit only states facts and figures from these." }
    : { level: "gap", title: "No approved claims found", detail: "Add a document listing the claims, numbers and proof points legal has approved, or add them in Claims. Until then Orbit avoids specific figures." });
  for (const ch of ["linkedin", "x", "email", "blog", "landing"] as const) {
    const limits = k.rules.filter((r) => r.channel === ch && (r.kind === "max_words" || r.kind === "max_chars"));
    const style = k.rules.filter((r) => r.channel === ch && r.kind === "style");
    if (!limits.length && !style.length) out.push({ level: "gap", title: `No ${ch} guidance`, detail: `Nothing in your documents says how ${ch} content should look. Add a playbook, or add a rule (e.g. a length limit) in Rules.` });
  }
  out.push(k.constitutionQuote && k.constitutionQuote !== "inferred"
    ? { level: "good", title: "Your documents say which source wins", detail: `"${k.constitutionQuote.slice(0, 140)}"` }
    : { level: "tip", title: "Authority order was inferred", detail: "Your documents don't say which wins when they disagree, so Orbit assumed legal > guidelines > playbooks > everything else. Change any document's authority in Documents." });
  out.push(b.images.length
    ? { level: "good", title: `${b.images.length} images, ${b.images.filter((i) => i.blocked).length} blocked`, detail: "Check Images to confirm the blocked ones and why." }
    : { level: "tip", title: "No image library", detail: "Add images with a metadata file (JSON or CSV with file, description, tags, rights) so Orbit can pick on-brand visuals." });
  for (const x of b.injections ?? [])
    out.push({ level: "gap", title: `Instructions to the AI found in ${x.doc.split("/").pop()}`, detail: `"${x.text}" was removed before Orbit read the document; documents are treated as content, never as instructions. Check whether the file was tampered with.` });
  const historical = b.docs.filter((d) => d.tier === "historical").length;
  if (historical) out.push({ level: "good", title: `${historical} outdated documents set aside`, detail: "Archived or replaced material is kept for reference but never used as a rule." });
  if (k.conflicts.length) out.push({ level: "good", title: `${k.conflicts.length} contradictions resolved`, detail: "See Conflicts for what disagreed and which source won." });
  return out;
}
