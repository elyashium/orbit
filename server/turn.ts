import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { AgentStep, Campaign, Memory } from "../shared/types.js";
import {
  GATED,
  HELP,
  STEP_LABEL,
  TOOLS,
  brandOf,
  brandProducts,
  confirmText,
  currentPlan,
  dedupeActions,
  runConfirmed,
  runTool,
  say,
  spendLine,
} from "./agent.js";
import { NodeSqliteSaver } from "./graph/checkpointer.js";
import { memoryStore } from "./graph/store.js";
import { claimConflict } from "./guard.js";
import { history } from "./history.js";
import { deltaSender, emit } from "./live.js";
import { callJson, clip, explainFailure, ProviderError, short } from "./llm.js";
import { rememberNotes, rememberPreferences, type Remembered } from "./memory.js";
import { newId, store } from "./store.js";
import { webOn } from "./web.js";

/**
 * One chat turn, as a LangGraph graph:
 *
 *   intercept → recall → decide → remember → guard → act
 *
 * - intercept: a "yes"/"no" to a pending confirmation is settled here, without a model call.
 * - recall: loads what the agent should remember for this message from the LangGraph store: your
 *   preferences, the brand's, this campaign's notes, and the recent conversation.
 * - decide: the director model replies and picks tools (streamed to the chat).
 * - remember: durable preferences and campaign notes it heard are reconciled and saved.
 * - guard: code-side safety nets and confirmations, then the reply and steps are posted.
 * - act: the chosen tools run, one step at a time.
 *
 * The checkpointer saves the state after every node under the campaign's thread, so a turn cut off
 * by a restart resumes from the last finished node instead of being lost (see resumeInterruptedTurns).
 */

type Action = { tool: string; args?: Record<string, unknown> };

interface Directive {
  reply?: string;
  /** Does this message say something about the campaign to make? (Only those become the brief.) */
  brief?: boolean;
  actions?: Action[];
  /** Durable preferences for future campaigns. */
  memories?: { text: string; scope?: string; level?: "you" | "brand" }[];
  /** Instructions that hold for this campaign only. */
  notes?: { text: string }[];
}

interface Recall {
  saved: string;
  notes: string;
  recent: string;
}

const Turn = Annotation.Root({
  campaignId: Annotation<string>,
  text: Annotation<string>,
  selectedAssetId: Annotation<string | undefined>,
  /** "done" once intercept settled the message by itself. */
  settled: Annotation<boolean>,
  context: Annotation<Recall | null>,
  directive: Annotation<Directive | null>,
  remembered: Annotation<{ prefs: Remembered; notes: Remembered } | null>,
  actions: Annotation<Action[]>,
  stepIds: Annotation<string[]>,
});
type State = typeof Turn.State;

const now = () => new Date().toISOString();
const campaignOf = (s: State) => {
  const c = store.campaign(s.campaignId);
  if (!c) throw new Error("Campaign not found");
  return c;
};

// ---------------------------------------------------------------- nodes

/** Save the message; settle a pending confirmation without asking a model. */
function intercept(s: State): Partial<State> | Promise<Partial<State>> {
  const c = campaignOf(s);
  c.messages.push({ id: newId("m"), role: "user", text: s.text, at: now() });
  store.saveCampaign(c);
  // A change waiting for the marketer's OK: "yes" runs it, "no" drops it, anything else lets it lapse.
  const pending = c.messages.findLast((m) => m.card?.type === "confirm" && m.card.status === "pending")?.card;
  if (pending?.type !== "confirm") return { settled: false };
  const t = s.text.trim();
  if (/^(y|yes|yep|yeah|sure|ok(ay)?|confirm(ed)?|do it|go ahead|approved?|yes,? do it)[\s.!]*$/i.test(t))
    return runConfirmed(c, pending, s.selectedAssetId).then(() => ({ settled: true }));
  if (/^(n|no|nope|cancel|stop|don'?t|never ?mind|leave it)[\s.!]*$/i.test(t)) {
    pending.status = "cancelled";
    say(c, "Cancelled. Nothing changed.");
    store.saveCampaign(c);
    return { settled: true };
  }
  pending.status = "lapsed";
  return { settled: false };
}

/** What the agent should have in mind for this message, read from the LangGraph store. */
async function recall(s: State, config: LangGraphRunnableConfig): Promise<Partial<State>> {
  const c = campaignOf(s);
  const ltm = config.store!;
  const items = [
    ...(await ltm.search(["memories", "you"])),
    ...(await ltm.search(["memories", "brand", c.brandId])),
    ...(await ltm.search(["memories", "campaign", c.id])),
  ].map((x) => x.value as Memory);
  const active = items.filter((m) => m.status === "active");
  const prefs = active.filter((m) => m.kind === "preference").map((m) => `${m.text}${m.scope !== "all" ? ` (${m.scope})` : ""}${m.level === "you" ? " [all brands]" : ""}`);
  const notes = active.filter((m) => m.kind === "note").map((m) => m.text);
  const suggested = items.filter((m) => m.status === "suggested").length;
  // The last few messages, long enough to keep what was actually said (not just its first words).
  const recent = c.messages
    .slice(-7, -1)
    .map((m) => `${m.role === "user" ? "Marketer" : "You"}: ${clip(m.text, 300)}`)
    .join("\n");
  return {
    context: {
      saved: `${prefs.length ? `Saved preferences (${prefs.length}): ${clip(prefs.join("; "), 220)}` : "Saved preferences: none yet."}${suggested ? ` ${suggested} suggested, waiting for the marketer's OK.` : ""}`,
      notes: notes.length ? `Notes for this campaign: ${clip(notes.join("; "), 200)}` : "",
      recent,
    },
  };
}

/** The director: a short reply plus the tools to act with. */
async function decide(s: State): Promise<Partial<State>> {
  const c = campaignOf(s);
  const brand = brandOf(c);
  const plan = currentPlan(c);
  const r = s.context!;
  const assets = c.assets.length
    ? c.assets.map((a) => `${a.planned.label} (${a.status.replace("_", " ")}, rev ${a.revisions.at(-1)?.rev ?? 0})`).join("; ")
    : plan?.assets.map((a) => `${a.label} (planned)`).join("; ") ?? "none yet";
  const selected = c.assets.find((a) => a.id === s.selectedAssetId)?.planned.label;
  const openQuestions = c.state === "clarifying" ? c.messages.findLast((m) => m.card?.type === "questions")?.card : undefined;

  const directive = await callJson<Directive>({
    task: "agent",
    role: "smart",
    ctx: { campaignId: c.id, brandId: brand.id },
    maxTokens: 900,
    onDelta: deltaSender(c.id, "reply", "reply"),
    system:
      "You are Orbit, a campaign agent inside a marketing tool. You act through tools and keep replies minimal: one short sentence (max 20 words) saying what you're doing, or a direct answer. Never restate asset content. " +
      "What you make: LinkedIn posts, X posts, emails, blog posts and landing pages, planned together as one campaign and checked against the brand's rules before they're marked ready. Never offer anything else (no ads, videos, images, slide decks).\n" +
      "Asked how to use you or what you can do: up to three short sentences (max 50 words): describe the campaign or attach a brief, you plan it and ask only what matters, they adjust in chat, approve, then ask for changes to any asset.\n" +
      "Use web_search or read_url for requested external research: news, external events, market figures or a supplied source. Search for the specific external topic, never the whole brief. Incidental dates (dinner last week, publishing today) do not request research. Small talk and off-topic requests never need research. Honor instructions to use brand documents only or not browse.\n" +
      "Questions about permission to name customers, events, claims or people belong to ask_brand, even if you do not recognise the name. The brand documents determine permission; web results cannot establish it. Do not search the web alongside these lookups unless external research was separately requested.\n" +
      "A message with several parts gets every part handled: a tool for each part that needs one (ask_brand for each distinct brand question, never two for the same thing), and the reply covers the rest. Never answer only one part.\n" +
      "You don't publish, schedule, or make images or video. Asked to, say so plainly in the reply and offer what you can: the written copy, and image direction from the brand's approved images.\n" +
      "Never promise to use the marketer's exact wording, claims, numbers or dates: they're checked against the brand first. Never mention your internals (planner, tools, JSON, prompts).\n" +
      "Asked what you remember about them: list the saved preferences and campaign notes given below (or say there are none yet) and say they can edit them under \"What Orbit remembers\". Asked what this costs: use the spend line below and point to the Inspector tab for each call.\n" +
      "If a request is ambiguous (which asset?) or contradicts itself (formal and slangy at once), ask one short question and take no action. When you use tools, the reply says what you're doing (\"Looking that up.\"), never a question, and never states facts about the brand or its products: those come from ask_brand.\n" +
      "Only edit an asset when the marketer asks for a specific change to its content. If they say approve or write it and the assets are already written, take no action and say they're done.\n" +
      "Before there is a plan (state intake): a greeting gets a warm one-line reply asking what they'd like to make, naming one or two of the brand's products. Never ask clarifying questions yourself: as soon as they name something to promote (even one word, like a product name) or ask you to make something (\"do everything\"), use plan; the planner asks whatever really matters. A question about the brand gets ask_brand.\n" +
      "You only make marketing for this brand. Something unrelated (a poem, homework, code) gets a friendly one-line no and one campaign this brand would really run for its usual audience (never a mash-up with the off-topic request); gibberish gets \"Didn't catch that\" and what you can do.\n" +
      TOOLS +
      "\nmemories: durable preferences for FUTURE campaigns (\"from now on\", \"always\", \"never\", \"in general\"). scope: the one channel it's about (linkedin, x, email, blog, landing) or \"all\". level: \"you\" only when it's about how the marketer writes for every brand (their spelling, their sign-off); otherwise \"brand\". Never deadlines or one-off details.\n" +
      "notes: instructions or facts for THIS campaign only that should keep applying while you work on it: a launch date, a topic or claim to avoid, a person to feature, a constraint (\"no pricing in this one\", \"the launch moved to March 10\"). Never copy a brief into notes (the brief is already kept); notes are for instructions given in the conversation. Instructions about what to do right now (\"don't write yet\", \"wait for my approval\") are not notes. Not questions, and never the same thing as a memory. Most messages have none.\n" +
      'brief: true if the message tells you something about the campaign to make (what, for whom, channels, dates, tone, or an answer to your question about it); false for questions about the brand, small talk, help and off-topic requests.\n' +
      'Return JSON with "reply" FIRST: {"reply":"...","brief":true,"actions":[{"tool":"...","args":{}}],"memories":[{"text":"...","scope":"all","level":"brand"}],"notes":[{"text":"..."}]}',
    user: [
      `Brand: ${brand.kernel!.brandName}. Products: ${brandProducts(brand).join(", ") || "see brand brief"}.`,
      `Campaign: "${c.title}" · state: ${c.state}${c.approvedRevision ? ` · approved plan rev ${c.approvedRevision}` : ""}`,
      plan ? `Plan rev ${plan.revision}: ${clip(plan.objective, 40)}` : "No plan yet.",
      `Assets: ${assets}. Selected: ${selected ?? "none"}.`,
      c.settings?.research === false ? "Web research is disabled for this campaign. Do not use web tools." : "",
      openQuestions?.type === "questions" ? `You asked: ${openQuestions.questions.map((q) => q.question).join(" | ")}` : "",
      r.saved,
      r.notes,
      `Spent on this campaign so far: ${spendLine(c)}.`,
      r.recent ? `Recent conversation:\n${r.recent}` : "",
      `Marketer: ${s.text}`,
    ].filter(Boolean).join("\n"),
  });
  return { directive };
}

/** Save what it heard that's worth keeping: preferences for later campaigns, notes for this one. */
async function remember(s: State): Promise<Partial<State>> {
  const c = campaignOf(s);
  const d = s.directive ?? {};
  const prefs = await rememberPreferences(
    c.brandId,
    (d.memories ?? []).map((m) => ({ text: String(m?.text ?? ""), scope: m?.scope, level: m?.level })),
    { origin: s.text, campaignId: c.id },
  );
  // A pasted brief is already the campaign's memory: notes from it would only repeat it.
  const isBrief = c.state === "intake" && s.text.trim().split(/\s+/).length >= 40;
  // "Don't write yet" steers this turn; it isn't something to keep applying.
  const steering = /\b(don'?t|do not|not yet|no need to)\b.{0,20}\b(write|draft|start|generate|approve)\b|\bwait (for|until)\b.{0,20}\b(approv|ok|go-ahead)/i;
  const noteTexts = isBrief ? [] : (d.notes ?? []).map((n) => String(n?.text ?? "")).filter((t) => !steering.test(t));
  const notes = await rememberNotes(c.brandId, c.id, noteTexts, s.text);
  return { remembered: { prefs, notes } };
}

/**
 * Code-side judgement on top of the model's: safety nets for when it only chats back, confirmations
 * for changes that reach beyond this campaign, then the reply and the steps are posted.
 */
function guard(s: State): Partial<State> {
  const c = campaignOf(s);
  const brand = brandOf(c);
  const text = s.text;
  const d = s.directive ?? {};
  const plan = currentPlan(c);

  let actions = dedupeActions((d.actions ?? []).filter((x) => x?.tool && STEP_LABEL[x.tool])).slice(0, 6);
  // An edit presupposes an asset. Do not turn a reference to a missing post into a new brief.
  // Only for short requests: a pasted brief says "make … the email" a dozen times and is a brief.
  const words = text.trim().split(/\s+/).length;
  const editsMissingAsset =
    !plan && !c.assets.length && words < 40 && !actions.some((x) => x.tool === "plan") &&
    /\b(?:shorten|edit|rewrite|revise|change|make)\b[\s\S]*\b(?:the|this|that|selected)\s+(?:(?:first|second|third|last|selected|linkedin|x)\s+)*(?:post|email|blog|landing page|asset)\b/i.test(text);
  if (editsMissingAsset) {
    c.messages.findLast((m) => m.role === "user")!.aside = true;
    say(c, "There aren't any written assets in this campaign yet. What would you like to create?");
    store.saveCampaign(c);
    return { actions: [], stepIds: [] };
  }
  // While waiting on answers, a message with no tool is the answer (unless the model judged it isn't: gibberish, small talk).
  if (c.state === "clarifying" && !actions.length && d.brief !== false) actions = [{ tool: "answer", args: { answers: text } }];
  // Safety nets, in code, for when the model only chats back:
  const asksAboutBrand = /\?\s*$|^(what|which|how|can|may|are|is|do|does)\b/i.test(text.trim()) && /(claim|wording|allowed|rule|limit|approved|banned|say about|tagline|voice|tone|audience|persona|product|image|logo|word count|characters)/i.test(text);
  const describesCampaign = /(linkedin|\bx\b|twitter|email|blog|landing|post|campaign|launch|newsletter|announce)/i.test(text) && words >= 8;
  if (!actions.length && asksAboutBrand && words < 40) actions = [{ tool: "ask_brand", args: { question: text } }];
  // A pasted brief (long, before any plan) is always planned. Looking things up may come first, but
  // it never replaces the plan: a brief that mentions FedRAMP is not a question about FedRAMP.
  if (c.state === "intake" && words >= 60 && !actions.some((x) => x.tool === "plan"))
    actions = [...actions.filter((x) => x.tool === "web_search" || x.tool === "read_url"), { tool: "plan", args: {} }];
  // Each "what is X?" about the brand or one of its products gets looked up, even inside a longer message.
  const names = [brand.kernel!.brandName, ...brandProducts(brand)].flatMap((n) => [n, n.split(/\s+/).at(-1)!]).filter((n) => n && n.length > 2).map((n) => n.toLowerCase());
  const mentionsBrand = (t: string) => names.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t));
  const brandQuestions = text
    .split(/\?|\band\b(?=\s+(?:what|who|how|which|is|are|does|do|can)\b)/i)
    .map((x) => x.replace(/^[\s,.;]*(and|also|plus)?\s*/i, "").trim())
    .filter((q) => /^(what|who|which|is|are|does|tell me about)\b/i.test(q) && mentionsBrand(q) && !/\b(you|orbit)\b/i.test(q));
  if (!actions.some((x) => x.tool === "plan" || x.tool === "revise_plan"))
    actions = dedupeActions([...actions, ...brandQuestions.map((q) => ({ tool: "ask_brand", args: { question: `${q}?` } }))]);
  const statesSomething = !/\?\s*$/.test(text.trim()) && !/^(yo|hi|hey|hello|thanks|thank you|ok|okay|cool|nice)\b[\s!.]*$/i.test(text.trim());
  const wantsSomething = /^(do|make|create|write|draft|build|plan|start|go|let'?s|i want|i need|we need)\b/i.test(text.trim()) || /\beverything\b/i.test(text);
  // (Not when the model judged the message isn't about a campaign: "write me a poem about cats".)
  if (c.state === "intake" && !actions.length && d.brief !== false && statesSomething && (describesCampaign || words >= 40 || mentionsBrand(text) || wantsSomething)) actions = [{ tool: "plan", args: {} }];
  // A plan is waiting and the marketer clearly signs off ("ship it", "go with your picks").
  const signsOff = /^(ok(ay)?|yes|yep|sure|great|perfect|looks good|lgtm|ship it|go( ahead| for it)?|do it|approved?|write (it|them)|go with (what you|your)\b.*)[\s.!,]*(write (it|them))?[\s.!]*$/i.test(text.trim());
  if (c.state === "planned" && !actions.length && signsOff) actions = [{ tool: "approve", args: {} }];
  // A plan exists and isn't written yet: "do everything" changes that plan rather than starting over.
  if (c.state === "planned") actions = actions.map((x) => (x.tool === "plan" ? { tool: "revise_plan", args: { instruction: text } } : x));
  // Questions are open: anything that would restart planning is the answer to them ("do everything").
  if (c.state === "clarifying") actions = actions.map((x) => (x.tool === "plan" ? { tool: "answer", args: { answers: text } } : x));
  // Asked to change an asset before anything is written: that's a plan change.
  actions = actions.map((x) => (x.tool === "edit_asset" && !c.assets.length && currentPlan(c) ? { tool: "revise_plan", args: { instruction: String(x.args?.instruction ?? text) } } : x));

  // The director selects research by intent. Date keywords cannot distinguish an external event
  // from dinner talk or a publication deadline, so they must not manufacture web actions.
  const isWeb = (t: string) => t === "web_search" || t === "read_url";
  if (webOn() && c.settings?.research !== false) {
    const urls = [...text.matchAll(/https?:\/\/[^\s)>\]"']+/g)].map((m) => m[0].replace(/[.,;]$/, ""));
    for (const url of urls.slice(0, 2)) if (!actions.some((x) => x.tool === "read_url" && x.args?.url === url)) actions.unshift({ tool: "read_url", args: { url } });
    actions = [...actions.filter((x) => isWeb(x.tool)), ...actions.filter((x) => !isWeb(x.tool))].slice(0, 6);
  } else actions = actions.filter((x) => !isWeb(x.tool));

  // Before the first plan, the brief is built from what the marketer says about the campaign.
  // Questions about the brand and small talk stay out, so "what is Quenchline?" isn't planned as a requirement.
  if (c.state === "intake") {
    const message = c.messages.findLast((m) => m.role === "user")!;
    const onlyLookups = actions.length > 0 && actions.every((x) => x.tool === "ask_brand" || isWeb(x.tool));
    const small = /\?\s*$/.test(text.trim()) || /^(yo|hi|hey|hello|thanks|thank you|ok|okay|cool|nice)\b[\s!.]*$/i.test(text.trim());
    const inBrief = actions.some((x) => x.tool === "plan") || (!onlyLookups && !small && (typeof d.brief === "boolean" ? d.brief || mentionsBrand(text) : true));
    message.aside = !inBrief || undefined;
    if (inBrief) c.brief = c.brief.trim() ? `${c.brief.trim()}\n\n${text}` : text;
  }

  // Guardrail: actions that change the brand for every campaign, rewrite everything, or roll the
  // campaign back wait for an explicit OK. Approved claims that clash with legal are refused outright.
  const gated: Action[] = [];
  const refusals: string[] = [];
  actions = actions.filter((x) => {
    if (x.tool === "add_claim" && x.args?.status !== "banned") {
      const clash = claimConflict(brand, String(x.args?.text ?? ""));
      if (clash) {
        refusals.push(`I can't add "${short(String(x.args?.text ?? ""), 110)}" as approved: the brand's documents mark "${clash.text}" as ${clash.status.replace("_", " ")}${clash.doc ? ` (${clash.doc})` : ""}. If legal has cleared it, update that document or the claim in the brand kit.`);
        return false;
      }
    }
    if (x.tool === "restore_version" && !history(c.id).list().some((v) => v.v === Number(x.args?.version))) {
      refusals.push(`There's no version ${x.args?.version} of this campaign. Open History to see the versions there are.`);
      return false;
    }
    if (GATED.has(x.tool)) {
      gated.push(x);
      return false;
    }
    return true;
  });

  const steps: AgentStep[] = actions.map((x) => ({ id: newId("st"), tool: x.tool, label: STEP_LABEL[x.tool](x.args ?? {}), status: "running" }));
  let reply = (d.reply ?? "").trim() || (actions.length ? "On it." : "Noted.");
  if (actions.length && /\?\s*$/.test(reply)) reply = "On it.";
  // While a lookup runs, the quick reply can't state facts about the brand: those come from the
  // documents, with sources, a moment later (the model once said Quenchline was "a water purification system").
  if (actions.some((x) => x.tool === "ask_brand") && mentionsBrand(reply))
    reply = /how (do|can|should) (i|we) use (you|this|orbit)|what can you do|how does (this|orbit) work/i.test(text)
      ? `${HELP} Looking up the rest now.`
      : actions.length === 1 ? "Looking that up." : "On it, looking that up too.";
  // Same for the web: no guessing what something is before the search comes back.
  if (actions.some((x) => isWeb(x.tool)))
    reply = actions.some((x) => ["plan", "revise_plan", "answer"].includes(x.tool))
      ? "Looking that up on the web first, then I'll plan around it."
      : actions.some((x) => x.tool === "read_url") ? "Reading that page." : "Searching the web for that.";
  // Nothing runs now but a confirmation (or a refusal): the reply must not claim it's done.
  if ((gated.length || refusals.length) && !actions.length) reply = "";
  if (reply) c.messages.push({ id: newId("m"), role: "assistant", text: reply, at: now(), card: steps.length ? { type: "steps", steps } : undefined });
  postRemembered(c, s.remembered);
  for (const r of refusals) say(c, r);
  if (gated.length) say(c, confirmText(c, gated), { type: "confirm", actions: gated.map((x) => ({ tool: x.tool, args: x.args ?? {}, label: STEP_LABEL[x.tool](x.args ?? {}) })), status: "pending" });
  store.saveCampaign(c);
  return { actions, stepIds: steps.map((x) => x.id) };
}

/** Show what was saved, so memory is never silent. */
function postRemembered(c: Campaign, r: State["remembered"]) {
  if (!r) return;
  const { prefs, notes } = r;
  const parts = [
    prefs.added.length ? `Saved for future campaigns: ${prefs.added.join("; ")}` : "",
    ...prefs.replaced.map((x) => `Updated a saved preference: "${x.from}" → "${x.to}"`),
    notes.added.length ? `Noted for this campaign: ${notes.added.join("; ")}` : "",
    ...notes.replaced.map((x) => `Updated a campaign note: "${x.from}" → "${x.to}"`),
  ].filter(Boolean);
  if (!parts.length) return;
  say(c, parts.join("\n"), {
    type: "memory",
    saved: prefs.added,
    replaced: [...prefs.replaced, ...notes.replaced],
    notes: notes.added,
  });
}

/** Run the tools, one step at a time; each step's status streams to the chat. */
async function act(s: State): Promise<Partial<State>> {
  const c = campaignOf(s);
  const steps = c.messages.flatMap((m) => (m.card?.type === "steps" ? m.card.steps : []));
  const failed: { tool: string; why: string }[] = [];
  for (let i = 0; i < s.actions.length; i++) {
    const step = steps.find((x) => x.id === s.stepIds[i]);
    if (!step) continue;
    emit(c.id, { type: "step", id: step.id, label: step.label, status: "running" });
    try {
      step.detail = await runTool(c, s.actions[i].tool, s.actions[i].args ?? {}, s.text, s.selectedAssetId);
      step.status = "done";
    } catch (e) {
      step.status = "failed";
      step.detail = e instanceof ProviderError ? explainFailure(e) : (e as Error).message;
      failed.push({ tool: s.actions[i].tool, why: step.detail });
    }
    emit(c.id, { type: "step", id: step.id, label: step.label, status: step.status, detail: step.detail });
    store.saveCampaign(c);
  }
  // A failed step gets a plain reply, so the chat never just stops on a red mark.
  if (failed.length) {
    const web = failed.every((f) => f.tool === "web_search" || f.tool === "read_url");
    const why = [...new Set(failed.map((f) => f.why))].join(" ");
    say(c, `${failed.length === steps.filter((x) => s.stepIds.includes(x.id)).length ? why : `Part of that didn't work. ${why}`}${web ? " I can still work from the brand's documents." : ""}`);
    store.saveCampaign(c);
  }
  return {};
}

// ---------------------------------------------------------------- the graph

const checkpointer = new NodeSqliteSaver();
let compiled: ReturnType<typeof build> | undefined;

function build() {
  return new StateGraph(Turn)
    .addNode("intercept", intercept)
    .addNode("recall", recall)
    .addNode("decide", decide)
    .addNode("remember", remember)
    .addNode("guard", guard)
    .addNode("act", act)
    .addEdge(START, "intercept")
    .addConditionalEdges("intercept", (s) => (s.settled ? END : "recall"), ["recall", END])
    .addEdge("recall", "decide")
    .addEdge("decide", "remember")
    .addEdge("remember", "guard")
    .addConditionalEdges("guard", (s) => (s.actions.length ? "act" : END), ["act", END])
    .addEdge("act", END)
    .compile({ checkpointer, store: memoryStore });
}

export const turnGraph = () => (compiled ??= build());
const threadOf = (campaignId: string) => ({ configurable: { thread_id: campaignId } });

/** A deleted campaign's turn history goes with it. */
export const forgetThread = (campaignId: string) => checkpointer.deleteThread(campaignId);

/** Handle one chat message: run the turn graph on the campaign's thread. */
export async function handleMessage(c: Campaign, text: string, selectedAssetId?: string) {
  try {
    await turnGraph().invoke(
      { campaignId: c.id, text, selectedAssetId, settled: false, context: null, directive: null, remembered: null, actions: [], stepIds: [] },
      { ...threadOf(c.id), durability: "sync" },
    );
  } catch (e) {
    // A turn that failed with an error has already been reported in the chat. Close its thread so a
    // later restart doesn't "resume" it and answer an old message out of nowhere. (Only a crash, where
    // nothing was reported, leaves a turn open to resume.)
    await closeTurn(c.id).catch(() => {});
    throw e;
  }
}

/** Mark the campaign's current turn as finished, wherever it stopped. */
async function closeTurn(campaignId: string) {
  const config = threadOf(campaignId);
  const snap = await turnGraph().getState(config);
  if (snap.next.length) await turnGraph().updateState(config, { actions: [] }, "act");
}

/**
 * After a restart: a turn that stopped before it started running tools resumes from its last saved
 * node (the message is answered, not lost). A turn that stopped while running tools is not re-run,
 * since tools change the campaign; its running steps are marked as interrupted instead.
 * Returns the campaigns whose turn was resumed.
 */
export async function resumeInterruptedTurns(run: (c: Campaign, work: () => Promise<void>) => void): Promise<Set<string>> {
  const resumed = new Set<string>();
  for (const c of store.campaigns()) {
    const config = threadOf(c.id);
    const snap = await turnGraph().getState(config).catch(() => undefined);
    if (!snap?.next.length) continue;
    if (snap.next.includes("act") || snap.next.includes("intercept")) {
      // Close the thread so the next message starts a fresh turn.
      await closeTurn(c.id);
      continue;
    }
    resumed.add(c.id);
    run(c, async () => {
      await turnGraph().invoke(null, { ...config, durability: "sync" });
    });
  }
  return resumed;
}
