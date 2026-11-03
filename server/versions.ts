import { canonical, history } from "./history.js";
import type { AssetContent, Brand, Campaign, Issue, Kernel, PlannedAsset } from "../shared/types.js";

/**
 * The two documents we version:
 *  - a campaign's workspace (the "canvas"): the current plan and every written asset as it stands,
 *  - a brand's compiled kernel (rules, claims, image verdicts, document tiers, file hashes).
 * Transient state (who is busy, assets mid-write) is left out, so a version is a real change.
 */

export interface WorkspaceAsset {
  id: string;
  label: string;
  planned: PlannedAsset;
  status: string;
  rev: number;
  content: AssetContent;
  imageId?: string;
  imageReason?: string;
  issues: Issue[];
  kernelVersion?: string;
}
export interface Workspace {
  title: string;
  plan: Campaign["plans"][number] | null;
  approvedRevision?: number;
  assets: WorkspaceAsset[];
}

export function workspaceOf(c: Campaign): Workspace {
  return {
    title: c.title,
    plan: c.plans[c.plans.length - 1] ?? null,
    approvedRevision: c.approvedRevision,
    assets: c.assets
      .filter((a) => a.revisions.length)
      .map((a) => {
        const r = a.revisions[a.revisions.length - 1];
        return { id: a.id, label: a.planned.label, planned: a.planned, status: a.status, rev: r.rev, content: r.content, imageId: r.imageId, imageReason: r.imageReason, issues: r.issues, kernelVersion: r.kernelVersion };
      }),
  };
}

/** A short human label for what changed between two workspace versions. */
function describe(prev: Workspace | undefined, next: Workspace, c: Campaign): string {
  if (!prev) return next.plan ? `Plan revision ${next.plan.revision}` : "Campaign started";
  const parts: string[] = [];
  if (prev.plan?.revision !== next.plan?.revision) parts.push(`Plan revision ${next.plan?.revision}`);
  else if (canonical(prev.plan) !== canonical(next.plan)) parts.push("Plan updated");
  if (prev.approvedRevision !== next.approvedRevision && next.approvedRevision) parts.push(`Approved revision ${next.approvedRevision}`);
  for (const a of next.assets) {
    const before = prev.assets.find((x) => x.id === a.id);
    const rev = c.assets.find((x) => x.id === a.id)?.revisions.at(-1);
    if (!before) parts.push(`${a.label} written`);
    else if (before.rev !== a.rev) parts.push(`${a.label}: ${rev?.cause ?? "changed"}${rev?.instruction ? ` (“${rev.instruction.slice(0, 50)}”)` : ""}`);
    else if (canonical(before.issues) !== canonical(a.issues)) parts.push(`${a.label}: checks updated`);
  }
  for (const a of prev.assets) if (!next.assets.some((x) => x.id === a.id)) parts.push(`${a.label} removed`);
  return parts.join(" · ") || "Updated";
}

const lastWorkspace = new Map<string, Workspace>();

/** Record a campaign version if its workspace changed (called on every save; cheap when nothing did). */
export function recordCampaign(c: Campaign) {
  const log = history(c.id);
  const ws = workspaceOf(c);
  if (!ws.plan && !ws.assets.length) return;
  let prev = lastWorkspace.get(c.id);
  if (!prev && log.head) prev = log.materialize<Workspace>(log.head).doc;
  if (prev && canonical(prev) === canonical(ws)) return;
  log.record(ws, describe(prev, ws, c));
  lastWorkspace.set(c.id, structuredClone(ws)); // a copy: plans and assets are edited in place
}

export interface BrandDoc {
  kernel: Kernel | undefined;
  docs: Brand["docs"];
  images: { id: string; blocked: boolean; blockReason: string }[];
  snapshot: Brand["snapshot"];
}
export const brandDocOf = (b: Brand): BrandDoc => ({
  kernel: b.kernel,
  docs: b.docs,
  images: b.images.map((i) => ({ id: i.id, blocked: i.blocked, blockReason: i.blockReason })),
  snapshot: b.snapshot,
});

/** Record a brand version after a compile, update or rollback. Returns the version number. */
export function recordBrand(b: Brand, label: string): number {
  const log = history(b.id);
  return log.record(brandDocOf(b), label) ?? log.head;
}
