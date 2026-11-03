import type { Brand, Campaign, CampaignSettings, CampaignStyle, Memory, PendingChanges, Trace } from "../shared/types";
import { accessToken } from "./session";

/** Called when the server says the session is gone (expired or signed out elsewhere). */
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export interface BrandKitInfo {
  health: { level: "good" | "gap" | "tip"; title: string; detail: string }[];
  overrides: import("../shared/types").BrandOverrides;
  canEditFiles: boolean;
  canEdit: boolean;
  docs: (import("../shared/types").Doc & { excluded: boolean; tierSetByYou: boolean })[];
}
export interface DocDetail {
  path: string; text: string; tier?: string; role?: string;
  rules: import("../shared/types").Rule[];
  claims: import("../shared/types").Claim[];
}
export interface VersionSummary { v: number; at: string; label: string; ops: number; patchBytes: number; bytes: number; keyframe: boolean }

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body) headers["Content-Type"] = "application/json";
  const token = accessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw new Error((json as { error?: string }).error ?? res.statusText);
  return json as T;
}

export interface Status {
  llmConfigured: boolean;
  baseUrl: string;
  models: Record<string, string[]>;
  research: boolean;
  defaultBrandPath: string;
  temperatureIgnoredBy: string[];
  stt: boolean;
  auth: { mode: "local" } | { mode: "supabase"; url: string; anonKey: string };
}
export type BrandSummary = Omit<Brand, "kernel" | "images" | "docs"> & { docCount: number };
export type TraceSummary = Omit<Trace, "request" | "response" | "brandId" | "campaignId">;
export interface CostRow { calls: number; input: number; cached: number; written: number; output: number; usd: number; savedUsd: number }
export interface Costs {
  byTask: Record<string, CostRow>;
  total: CostRow;
  unknownCost: number;
  editCalls: number;
  research: number;
}

export const api = {
  status: () => req<Status>("GET", "/api/status"),
  brands: () => req<BrandSummary[]>("GET", "/api/brands"),
  brand: (id: string) => req<Brand>("GET", `/api/brands/${id}`),
  importBrand: (path: string) => req<Brand>("POST", "/api/brands", { path }),
  briefs: (brandId: string) => req<{ path: string; text: string }[]>("GET", `/api/brands/${brandId}/briefs`),
  // <img> can't send headers, so the token rides along as a query parameter when signed in.
  imageUrl: (brandId: string, file: string) => `/api/brands/${brandId}/images/${encodeURIComponent(file)}${accessToken() ? `?access_token=${accessToken()}` : ""}`,
  me: () => req<{ id: string; email: string | null; accounts: boolean }>("GET", "/api/me"),
  createUploadBrand: (name: string) => req<Brand>("POST", "/api/brands/upload", { name }),
  uploadFiles: (brandId: string, files: { path: string; data: string }[]) => req<{ saved: number }>("POST", `/api/brands/${brandId}/files`, { files }),
  kit: (brandId: string) => req<BrandKitInfo>("GET", `/api/brands/${brandId}/kit`),
  doc: (brandId: string, path: string) => req<DocDetail>("GET", `/api/brands/${brandId}/doc?path=${encodeURIComponent(path)}`),
  saveDoc: (brandId: string, path: string, text: string) => req<{ ok: boolean }>("PUT", `/api/brands/${brandId}/doc`, { path, text }),
  deleteDoc: (brandId: string, path: string) => req<{ ok: boolean }>("DELETE", `/api/brands/${brandId}/doc?path=${encodeURIComponent(path)}`),
  editBrand: (brandId: string, op: Record<string, unknown>) => req<{ brand: Brand; recompiling: boolean }>("POST", `/api/brands/${brandId}/edit`, op),
  compileBrand: (brandId: string) => req<Brand>("POST", `/api/brands/${brandId}/compile`),

  memories: (brandId: string) => req<Memory[]>("GET", `/api/brands/${brandId}/memories`),
  updateMemory: (id: string, patch: Partial<Memory>) => req<Memory>("PATCH", `/api/memories/${id}`, patch),
  deleteMemory: (id: string) => req("DELETE", `/api/memories/${id}`),

  campaigns: (brandId: string) => req<{ id: string; title: string; state: string; createdAt: string }[]>("GET", `/api/campaigns?brandId=${brandId}`),
  campaign: (id: string) => req<Campaign>("GET", `/api/campaigns/${id}`),
  deleteCampaign: (id: string) => req<{ ok: boolean }>("DELETE", `/api/campaigns/${id}`),
  renameCampaign: (id: string, title: string) => req<Campaign>("PATCH", `/api/campaigns/${id}`, { title }),
  updateBrief: (id: string, brief: string, replan: boolean) => req<Campaign>("PUT", `/api/campaigns/${id}/brief`, { brief, replan }),
  stt: (audio: string, mime: string, brandId?: string) => req<{ text: string; language: string | null }>("POST", "/api/stt", { audio, mime, brandId }),
  extractText: (name: string, data: string) => req<{ name: string; text: string; warnings?: string[] }>("POST", "/api/extract-text", { name, data }),
  createCampaign: (brandId: string, brief: string, settings?: CampaignSettings) => req<Campaign>("POST", "/api/campaigns", { brandId, brief, settings }),
  send: (id: string, text: string, selectedAssetId?: string) => req<Campaign>("POST", `/api/campaigns/${id}/messages`, { text, selectedAssetId }),
  approve: (id: string, revision: number) => req<Campaign>("POST", `/api/campaigns/${id}/approve`, { revision }),
  undo: (id: string, assetId: string) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/undo`),
  retry: (id: string, assetId: string) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/retry`),

  changes: (brandId: string) => req<PendingChanges>("GET", `/api/brands/${brandId}/changes`),
  updateBrand: (brandId: string) => req<Brand>("POST", `/api/brands/${brandId}/update`),
  addMemory: (brandId: string, text: string, kind: Memory["kind"]) => req<Memory>("POST", `/api/brands/${brandId}/memories`, { text, kind }),

  sendWith: (id: string, text: string, opts: { selectedAssetId?: string; remember?: string[] }) => req<Campaign>("POST", `/api/campaigns/${id}/messages`, { text, ...opts }),
  estimate: (id: string) => req<{ usd: number | null; minutes: number; basis: string }>("GET", `/api/campaigns/${id}/estimate`),
  setStyle: (id: string, style: CampaignStyle) => req<Campaign>("POST", `/api/campaigns/${id}/style`, { style }),
  restyle: (id: string) => req<Campaign>("POST", `/api/campaigns/${id}/restyle`),
  dismiss: (id: string, assetId: string, index: number, always: boolean) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/issues/${index}/dismiss`, { always }),
  restoreIssue: (id: string, assetId: string, index: number) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/issues/${index}/restore`),
  signOff: (id: string, assetId: string, on: boolean) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/signoff`, { on }),
  fix: (id: string, assetId: string, includeNotes: boolean) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/fix`, { includeNotes }),
  recheck: (id: string, assetId: string) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/recheck`),
  alternatives: (id: string, assetId: string) => req<{ field: string; current: string; options: { text: string; angle: string }[] }>("POST", `/api/campaigns/${id}/assets/${assetId}/alternatives`),
  applyAlternative: (id: string, assetId: string, text: string) => req<Campaign>("POST", `/api/campaigns/${id}/assets/${assetId}/apply`, { text }),

  history: (docId: string) => req<{ head: number; versions: VersionSummary[]; stats: { versions: number; keyframes: number; keyframeEvery: number; bytesStored: number; bytesAsFullCopies: number } }>("GET", `/api/history/${docId}`),
  version: <T,>(docId: string, v: number) => req<{ v: number; doc: T; route: { from: string; steps: number; direction: string; ms: number; verified: boolean } }>("GET", `/api/history/${docId}/${v}`),
  restoreVersion: (id: string, v: number) => req<Campaign>("POST", `/api/campaigns/${id}/restore`, { v }),
  rollbackBrand: (brandId: string, v: number) => req<Brand>("POST", `/api/brands/${brandId}/rollback`, { v }),

  traces: (q: { campaignId?: string; brandId?: string }) =>
    req<TraceSummary[]>("GET", `/api/traces?${new URLSearchParams(q as Record<string, string>)}`),
  trace: (id: string) => req<Trace>("GET", `/api/traces/${id}`),
  costs: (q: { campaignId?: string; brandId?: string }) => req<Costs>("GET", `/api/costs?${new URLSearchParams(q as Record<string, string>)}`),
};
