<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/orbit-logo-dark.svg" />
    <img src="docs/assets/orbit-logo.svg" width="220" alt="Orbit" />
  </picture>
</p>



Orbit turns a messy brand folder into a campaign you can actually review. You give it a brief, it proposes a plan, you agree on it, and then it writes the social posts, emails, blog posts and landing pages. Ask for a small change and only that one asset changes.

![Orbit: read the brand, agree on the plan, make it yours](docs/assets/orbit-cover.svg)

I built this for the Magi brand-aware campaign agent take-home. The tricky part of the sample brand isn't writing copy. Its folder disagrees with itself: old claims, newer legal rules, images you're not allowed to use, and briefs that sometimes ask for things the brand can't say.

[Decisions](DECISIONS.md) · [Costs](COSTS.md)

## Run it

You need Node.js 22.13 or newer. I tested on Node 24.

1. Copy `.env.example` to `.env.local` (`Copy-Item .env.example .env.local` in PowerShell).
2. Put the supplied OpenAI key in `OPENAI_API_KEY`. Add `FIRECRAWL_API_KEY` if you want web research. Everything else can stay as it is.
3. Start it:

```bash
npm run dev
```

The first launch installs dependencies. Open **http://127.0.0.1:5173** (the API runs on port 8787). Import the supplied `candidate` folder, or any brand folder of your own, and wait for it to finish reading.

There's no account, no database server and no migration step. Orbit is a single-user app on your machine. Everything it saves goes into `.data/`: brands and campaigns as JSON, and memory plus the agent's checkpoints in one SQLite file (Node's built-in SQLite, so nothing to install).

The brand pack isn't committed. Put it in `candidate/` to run the sample-brand tests. `.gitignore` also keeps out keys, local conversations, traces and build output.

Models are set per role: `MODEL_FAST`, `MODEL_SMART` and `MODEL_WRITER`. The defaults are `gpt-6-luna`, `gpt-6.1-sol` and `gpt-6.1-terra`. If your key has different models, change those three lines. Keep `LLM_BASE_URL=https://api.openai.com/v1` for evaluation.

The mic button needs a `SARVAM_API_KEY`. It's optional; without it, the button just doesn't show.

## Try this first

1. Import the brand, then paste one of the supplied briefs. Orbit proposes a plan and lists anything it changed because the brief conflicted with brand rules. Change the mix in chat, then approve.
2. Select a post and say "Make the first sentence shorter. Change nothing else." The chat confirms which revision changed and that the other assets didn't change (it compares their hashes before and after).
3. Ask "Which images are blocked, and what can we change?" The answer comes from the same image records the brand kit shows, including your own overrides.
4. Open the Inspector to see the exact prompt, what was retrieved, the model, token use and the cost of any step.

## What's in it

| Part | What it does |
|---|---|
| Brand kit | Pulls rules, claims and image permissions out of the folder, settles conflicts between sources, and lets you correct anything |
| Planning | Asks only questions that would change the plan, each with a recommended answer. Nothing gets written until you approve |
| Workspace | Channel-style previews, live progress, guidance cards you can act on |
| Editing | Changes one asset at a time, proves the others didn't change, keeps undo and full version history |
| Memory | Your preferences (for one channel, one brand or every brand), notes for one campaign, and suggestions it learns from your edits. You can see, edit, scope, switch off or archive each one, with its history |
| Research | Web search and page reading through Firecrawl, kept separate from what the brand documents say |
| Inspector | Every model call with its payload, tokens, cache hits and cost |

It reads Markdown, text, PDF, DOCX and HTML, plus JSON or CSV image metadata. Nothing in the app is specific to the sample brand: no brand names, rules or file paths drive its behaviour. Sample names appear only in tests and a few code comments that explain past bugs.

## How it works

React and Vite on the front, Express on the back, TypeScript throughout. The chat agent is a LangGraph graph, with a checkpointer and memory store on SQLite.

```text
Brand folder → extract + settle conflicts → versioned brand kernel
Brief + memory + evidence → proposed plan → approval → write + check
Chat message → intercept → recall → decide → remember → guard → act   (LangGraph, checkpointed)
Chat edit → one asset revision → check the other assets are unchanged
Finished campaign → summary + suggested preferences (background, waits for your OK)
Every model call → trace → Inspector + cost ledger
```

The short version: Orbit compiles the brand once into a small set of rules and claims, and every prompt starts with that. Retrieval then adds the passages a task needs. [DECISIONS.md](DECISIONS.md) explains why.

## Memory

Memory is kept at three levels, and each is kept apart on purpose:

- **This campaign:** the plan, assets, revisions and answers, plus **campaign notes**. These are things you said that only apply here ("no pricing in this one"). They stay in force for the whole campaign, even after they've scrolled out of the recent messages, and they end with it.
- **This brand:** preferences ("keep LinkedIn posts under 80 words"), writing samples you like, and checks you've said not to raise. A channel preference only reaches that channel's writer.
- **You:** preferences that follow you to every brand ("British spelling").

Brand facts never go into memory. They live in the brand kernel, rebuilt from your documents, so a chat can't quietly get around Legal.

How it keeps the right things:
- **It changes instead of piling up.** "Under 80 words" replaces "under 120 words". The old one is switched off, not deleted.
- **It learns from your edits, but asks first.** After a campaign, it looks at what you changed and suggests up to three preferences, each with its evidence. You keep or decline each one.
- **It flags memories worth a second look.** That's one that now conflicts with the brand's rules, one you keep editing against, or a channel preference that hasn't applied in your last five campaigns.
- **Past campaigns are picked by relevance.** The planner sees the three most like your new brief.
- **A cut-off reply resumes.** Each chat turn is checkpointed with LangGraph, so a restart picks up the reply from the last finished step.

Plans and assets show the memories they were written with, as chips. "What Orbit remembers" has all of it, with each memory's history. More, and how it compares with LangGraph, Mem0, Zep and Letta, in [DECISIONS.md](DECISIONS.md#memory).

## Checks

```bash
npm run typecheck
npm run build
npx tsx scripts/test-response-rendering.tsx
npx tsx scripts/test-recovery.ts
npx tsx scripts/test-speech.ts
npx tsx scripts/test-memory.ts
npx tsx scripts/test-xss.tsx
```

With the sample brand compiled, also run `npx tsx scripts/test-guardrails.ts` and `npx tsx scripts/test-markdown.tsx`.

With `npm run dev` running (these make real model calls and cost a few cents):

- `node scripts/smoke.mjs brief-3` covers planning, approval, writing and one isolated edit.
- `node scripts/test-edge-conversations.mjs` covers tricky conversations.
- `node scripts/test-memory-live.mjs` covers memory through real chat turns: channel and every-brand preferences, a campaign note that outlives the recent messages and stays out of other campaigns.
- `node scripts/test-weird-questions.mjs` covers odd and adversarial messages: prompt injection in a brief, requests for the system prompt, invented facts, Hinglish, emoji-only messages, impersonating another brand, defaming a competitor, impossible dates, banned headlines, scheduling and images, cost questions, and memory updates.
- `node scripts/test-image-questions-live.mjs` checks the image answers.
- `node scripts/test-memory-journey.mjs` runs memory across campaigns end to end. It writes a campaign, makes three edits in the same direction, then starts a second campaign. The second campaign should offer a suggestion with its evidence. Once you keep it, it should reach that channel's writers and no others; this is checked in the real prompts.

Robustness:
- `node scripts/test-security.mjs` tries path traversal on the file routes, requests from other websites (including DNS rebinding), oversized input, and looks for API keys in responses and logs.
- `node scripts/test-concurrency.mjs` covers double-clicks and two tabs: two messages at once, approving twice, chatting or undoing while the agent works, and two campaigns writing together.
- `node scripts/test-unseen.mjs <brandId>` runs briefs Orbit hasn't seen: a vague one-liner, a forwarded email thread, a brief that contradicts itself, unsupported channels, and a full campaign on another brand.
- `node scripts/test-failures.mjs` checks what happens when the model provider misbehaves: 429s, 500s, hangs, dropped connections, broken JSON, an embeddings outage, a total outage and a missing model. It needs a second Orbit instance pointed at `scripts/fault-proxy.mjs`; the script's header explains how.

After any of these, `npx tsx scripts/audit-agent.ts` checks the agent's own records (no model calls):
- every chat turn's path through the graph, and that none is left half-done
- that each tool led to the model call it should have
- that memory reached the right prompts
- failures, prices, cache use and latency for every model call

The logo and cover are editable SVGs in [docs/assets](docs/assets).
