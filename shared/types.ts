// Types shared by the server and the web UI.

export type Channel = "linkedin" | "x" | "email" | "blog" | "landing" | "all";
export type AssetKind = "social" | "email" | "blog" | "landing";
export type Tier = "legal" | "guidelines" | "playbook" | "general" | "historical";

export interface SourceRef {
  doc: string;
  quote: string;
}

export interface Doc {
  path: string;
  title: string;
  tier: Tier;
  role: string;
  tokens: number;
  extracted: boolean;
}

export interface Chunk {
  id: string;
  doc: string;
  heading: string;
  text: string;
}

/** A compiled, checkable brand rule. Deterministic kinds are enforced by code; "style" goes to the judge. */
export interface Rule {
  id: string;
  channel: Channel;
  kind: "max_words" | "max_chars" | "banned_phrase" | "style";
  value?: number;
  field?: string;
  phrases?: string[];
  text: string;
  tier: Tier;
  source: SourceRef;
}

export type ClaimStatus = "approved" | "qualified" | "banned" | "expired" | "not_cleared" | "unverified";

export interface Claim {
  id: string;
  text: string;
  status: ClaimStatus;
  note: string;
  validUntil?: string;
  sources: SourceRef[];
}

export interface Conflict {
  id: string;
  topic: string;
  winner: string;
  loser: string;
  reason: string;
}

export interface Kernel {
  brandName: string;
  brief: string; // compact brand brief (markdown)
  authority: { tier: Tier; label: string; why: string }[];
  constitutionQuote: string;
  rules: Rule[];
  claims: Claim[];
  conflicts: Conflict[];
  restrictions: string[]; // entity-level facts, e.g. "Person X left the company"
  palette: { name: string; hex: string; role: string }[];
  fonts: { role: string; family: string }[];
  /** Hash of the kernel content; assets record it so we can tell when the brand changed under them. */
  version?: string;
  /** Facts used to screen images last time, so an update re-screens only images they affect. */
  imageFacts?: string[];
  /** Condensed rules for prompts (the full lists above stay the source of truth for checks). */
  digest?: { voice: string[]; restrictions: string[]; channels: Record<string, string[]> };
}

export interface ImageRec {
  id: string;
  file: string;
  type: string;
  title: string;
  description: string;
  tags: string[];
  width: number;
  height: number;
  rawRestrictions: string;
  blocked: boolean;
  blockReason: string;
}

export interface Brand {
  id: string;
  /** Soft-deleted: hidden everywhere, files and history kept. */
  deleted?: boolean;
  /** Uploaded through the browser vs a folder on this machine. */
  source?: "upload" | "folder";
  name: string;
  root: string;
  status: "importing" | "compiling" | "ready" | "error";
  progress: string;
  error?: string;
  docs: Doc[];
  kernel?: Kernel;
  images: ImageRec[];
  imagesDir?: string;
  createdAt: string;
  /** Content hash of every source file at the last compile, used to find what changed. */
  snapshot?: Record<string, string>;
  /** True while an update recompiles in the background (the current kernel stays in use). */
  updating?: boolean;
  /** The marketer's corrections, applied on top of every compile (see server/overrides.ts). */
  overrides?: BrandOverrides;
  /** Text in the brand's documents that tried to instruct the AI; removed before any prompt saw it. */
  injections?: { doc: string; text: string }[];
  /** One entry per compile: what changed in the folder and what that changed in the kernel. */
  changelog?: BrandChange[];
}

/**
 * What the marketer changed in the brand kit. Kept separate from what Orbit extracted, so a
 * recompile re-applies it and any single edit can be reverted.
 */
export interface BrandOverrides {
  docTiers: Record<string, Tier>;
  excludedDocs: string[];
  rules: Record<string, { text?: string; value?: number; disabled?: boolean; original: Rule }>;
  addedRules: Rule[];
  claims: Record<string, { text?: string; status?: ClaimStatus; note?: string; original: Claim }>;
  addedClaims: Claim[];
  images: Record<string, { blocked?: boolean; blockReason?: string; description?: string }>;
  brief?: string;
  updatedAt?: string;
}

export interface BrandChange {
  at: string;
  /** Brand version this entry produced (see the version history). */
  version?: number;
  files: { added: string[]; changed: string[]; removed: string[] };
  effects: string[]; // e.g. "+2 rules", "Claim now banned: …"
  calls: number; // model calls this update needed (cache misses)
  tokens: number;
  usd: number | null;
}

export interface PendingChanges {
  added: string[];
  changed: string[];
  removed: string[];
  governance: boolean; // a changed file holds authority rules, so every document is re-ranked
  estimateTokens: number;
}

export interface Question {
  id: string;
  question: string;
  options: string[];
  recommended: string;
  why: string;
  /** What each option would change in the plan (same order as options). */
  effects?: string[];
}

export interface PlannedAsset {
  id: string;
  label: string; // stable label, e.g. "LinkedIn 2"
  kind: AssetKind;
  platform: "linkedin" | "x" | "email" | "blog" | "landing";
  audience: string;
  author: string;
  publishDate: string;
  purpose: string;
  keyMessages: string[];
  cta: string;
  imageDirection: string;
  notes: string;
  /** What this asset is measured by, e.g. "clicks to the Quenchline page". */
  kpi?: string;
}

export interface Plan {
  revision: number;
  /** Saved memories and campaign notes the planner was given. */
  applied?: AppliedMemory[];
  summary: string;
  objective: string;
  audiences: string[];
  corrections: { request: string; problem: string; instead: string }[];
  decisions: { decision: string; because: string }[];
  assumptions: string[];
  researchQueries: string[];
  imageConstraints: string;
  /** Brand facts the brief explicitly and credibly changes for this campaign only (e.g. a confirmed launch). */
  overrides: { rule: string; override: string; because: string }[];
  /** How this campaign should sound, set by the marketer. */
  style: CampaignStyle;
  /** How the campaign will be judged: the metric, a target only if the brief or brand gives one, and where to read it. */
  success?: { metric: string; target: string; measure: string };
  assets: PlannedAsset[];
}

export interface CampaignStyle {
  tone?: string; // e.g. "plain-spoken", "confident", "warm", "bold"
  length?: "tighter" | "as planned" | "roomier";
  perspective?: string; // "brand (we)", "founder (I)", "reader (you)"
  notes?: string;
  /** 0 (safe, close to proven brand phrasing) … 1.2 (bold). Sent as temperature where the model supports it. */
  creativity?: number;
}

export interface AssetContent {
  // social
  text?: string;
  // email
  subject?: string;
  preheader?: string;
  // blog
  title?: string;
  dek?: string;
  metaDescription?: string;
  // landing
  headline?: string;
  subhead?: string;
  sections?: { heading: string; body: string }[];
  faq?: { q: string; a: string }[];
  // shared
  body?: string; // markdown-lite
  ctaLabel?: string;
  ctaUrl?: string;
  altText?: string;
}

export interface Issue {
  severity: "error" | "warning";
  /** Set when the marketer decided this is fine (false positive or accepted risk). */
  dismissed?: { at: string; always: boolean; note?: string };
  rule: string;
  message: string;
  source?: string;
}

export interface AssetRevision {
  rev: number;
  content: AssetContent;
  imageId?: string;
  imageReason?: string;
  issues: Issue[];
  cause: "draft" | "repair" | "edit" | "undo" | "restore";
  instruction?: string;
  /** Saved memories the writer was given for this revision. */
  applied?: AppliedMemory[];
  hash: string;
  at: string;
  kernelVersion?: string;
}

export interface Asset {
  id: string;
  planned: PlannedAsset;
  status: "queued" | "writing" | "checking" | "ready" | "needs_attention" | "failed";
  revisions: AssetRevision[];
  error?: string;
  /** The marketer signed off this revision for publishing. A new revision clears it. */
  signedOff?: { rev: number; at: string };
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: string;
  /** A message that isn't part of the brief (a question about the brand, small talk). */
  aside?: boolean;
  card?:
    | { type: "questions"; questions: Question[] }
    | { type: "plan"; revision: number }
    | { type: "edit"; assetId: string; fromRev: number; toRev: number; unchanged: number; proof: string }
    | { type: "memory"; saved: string[]; replaced?: { from: string; to: string }[]; notes?: string[]; level?: "you" | "brand" }
    | { type: "suggestions"; items: { id: string; text: string; evidence?: string; scope: string }[] }
    | { type: "steps"; steps: AgentStep[] }
    | { type: "guidance"; items: { title: string; detail: string; nextStep: string }[]; sources: string[] }
    | { type: "sources"; items: { url: string; title: string; date?: string }[] }
    | { type: "confirm"; actions: { tool: string; args: Record<string, unknown>; label: string }[]; status: "pending" | "done" | "cancelled" | "lapsed" | "failed"; result?: string };
}

/** One tool call the agent made in response to a message, shown as a step in the chat. */
export interface AgentStep {
  id: string;
  tool: string;
  label: string;
  status: "running" | "done" | "failed";
  detail?: string;
}

/** Something looked up on the web for a campaign: summary, checked facts, and what it means for the brand. */
export interface WebNote {
  id: string;
  query: string;
  at: string;
  summary: string;
  when?: string;
  forBrand?: string;
  caution?: string;
  facts: { text: string; url: string; title: string; date?: string; verified: boolean }[];
  sources: { url: string; title: string; date?: string }[];
}

export interface ResearchItem {
  query: string;
  url: string;
  title: string;
  fact: string;
  verified: boolean;
}

/** Choices made on the home screen when starting a campaign. */
export interface CampaignSettings {
  writerModel?: string;
  creativity?: number;
  research?: boolean;
  /** What the campaign is for; shapes the asset mix and the calls to action. */
  goal?: "awareness" | "consideration" | "conversion";
  /** Only plan these channels (empty = any). */
  channels?: ("linkedin" | "x" | "email" | "blog" | "landing")[];
  /** How hard the brand check is: relaxed lets small things go, strict flags everything. */
  strictness?: "relaxed" | "balanced" | "strict";
}

export interface Campaign {
  id: string;
  settings?: CampaignSettings;
  brandId: string;
  title: string;
  /** What the campaign asks for: collected from the chat, or pasted, uploaded or edited on the Brief card. */
  brief: string;
  /** When the marketer last edited the brief by hand. */
  briefEditedAt?: string;
  /** intake: talking, no brief yet · clarifying: questions asked · planned · generating · review */
  state: "intake" | "clarifying" | "planned" | "generating" | "review";
  messages: Message[];
  plans: Plan[];
  approvedRevision?: number;
  assets: Asset[];
  answers: string[];
  research: ResearchItem[];
  /** Web lookups made in chat (news, events, competitors, pasted links). */
  web?: WebNote[];
  busy?: string; // what the agent is doing right now, shown in the UI
  createdAt: string;
}

/**
 * Something Orbit remembers. Three levels, like a person's memory of a client:
 * - you: how you like to work, for every brand ("British spelling")
 * - brand: preferences, samples and don't-flag exceptions for one brand
 * - campaign: notes that hold for one campaign only ("no pricing in this one"); they end with it
 */
export interface Memory {
  id: string;
  level: "you" | "brand" | "campaign";
  /** Brand it belongs to (brand and campaign levels). */
  brandId?: string;
  /** For campaign notes, the campaign it belongs to. For others, where it was learned. */
  campaignId?: string;
  /** preference: applies to writing; sample: writing the marketer likes; exception: a check not to raise; note: a campaign-only instruction. */
  kind: "preference" | "sample" | "exception" | "note";
  text: string;
  /** "all", or the one channel it applies to (linkedin, x, email, blog, landing). */
  scope: string;
  /** The message or action it came from. */
  origin: string;
  /**
   * active: used in prompts. suggested: Orbit noticed it and is asking first. off: switched off by hand.
   * replaced: a newer memory changed it. archived: retired (stale or no longer wanted). Nothing is
   * deleted unless the marketer asks.
   */
  status: "active" | "suggested" | "off" | "replaced" | "archived";
  replacedBy?: string;
  /** Why Orbit suggested it: the edits or choices it was learned from. */
  evidence?: string;
  /** When a suggestion was offered in chat (it's offered once; after that it waits in the memory panel). */
  offeredAt?: string;
  /** A reason to look at it again: it conflicts with current brand rules, you keep editing against it, or it hasn't applied in a while. */
  review?: { kind: "conflict" | "contested" | "stale"; reason: string };
  /** How often it has been put to use. */
  usage?: { count: number; lastUsedAt?: string; campaigns: string[] };
  createdAt: string;
  updatedAt?: string;
}

/** One change to a memory, kept as an append-only log so every memory has a history. */
export interface MemoryEvent {
  id: string;
  memoryId: string;
  at: string;
  action: "created" | "suggested" | "accepted" | "dismissed" | "replaced" | "edited" | "switched_off" | "switched_on" | "archived" | "flagged" | "deleted";
  detail?: string;
}

/** What a finished campaign taught: kept per brand so later plans can reuse the right past choices. */
export interface CampaignDigest {
  campaignId: string;
  brandId: string;
  title: string;
  at: string;
  /** Updated when the campaign changes after the last digest. */
  campaignUpdatedAt: string;
  objective: string;
  audiences: string[];
  mix: string;
  tone?: string;
  answers: string[];
  /** Brand conflicts the plan corrected ("FedRAMP authorized" → "pursuing FedRAMP"). */
  corrections: string[];
  /** What the marketer changed after writing. */
  edits: string[];
  /** Checks the marketer dismissed. */
  dismissed: string[];
  /** Channels the campaign used, for knowing which memories applied. */
  channels: string[];
}

/** A memory as it was applied to a plan or an asset (shown as a chip). */
export interface AppliedMemory {
  id: string;
  text: string;
}

export interface Trace {
  id: string;
  at: string;
  task: string;
  model: string;
  campaignId?: string;
  brandId?: string;
  assetId?: string;
  request: unknown;
  response: unknown;
  ok: boolean;
  error?: string;
  ms: number;
  usage: { input: number; cached: number; written?: number; output: number; reasoning: number };
  costUsd: number | null;
  attempt: number;
}
