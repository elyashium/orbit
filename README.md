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

There's no account, no database and no migration. Orbit is a single-user app on your machine, and everything it saves goes into `.data/`.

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
| Memory | Saves your writing preferences across campaigns. You can see, edit, switch off or delete each one |
| Research | Web search and page reading through Firecrawl, kept separate from what the brand documents say |
| Inspector | Every model call with its payload, tokens, cache hits and cost |

It reads Markdown, text, PDF, DOCX and HTML, plus JSON or CSV image metadata. Nothing in the app is specific to the sample brand: no brand names, rules or file paths drive its behaviour. Sample names appear only in tests and a few code comments that explain past bugs.

## How it works

React and Vite on the front, Express on the back, TypeScript throughout, and JSON files for storage.

```text
Brand folder → extract + settle conflicts → versioned brand kernel
Brief + memory + evidence → proposed plan → approval → write + check
Chat edit → one asset revision → check the other assets are unchanged
Every model call → trace → Inspector + cost ledger
```

The short version: Orbit compiles the brand once into a small set of rules and claims, and every prompt starts with that. Retrieval then adds the passages a task needs. [DECISIONS.md](DECISIONS.md) explains why.

## Memory

There are three kinds of memory, and each is kept apart on purpose:

- **Within a campaign:** the campaign itself is the memory. The plan, assets, revisions, answers and research are saved as structured state, and each turn sees that state plus the last few messages. Orbit never tries to re-read a long chat.
- **Across campaigns:** durable preferences ("keep LinkedIn posts under 80 words"), writing samples you like, and checks you've said not to raise again. These go into every new campaign for that brand. The planner also sees short summaries of your last few campaigns so it doesn't ask the same questions twice.
- **Brand knowledge:** this never goes into memory. It lives in the brand kernel, which is rebuilt from your documents.

When you change your mind about a preference, Orbit replaces the old one instead of keeping both. The old one is switched off, not deleted, so you can see what happened and undo it. One-off details like a launch date stay in the campaign. More on this, and how it compares with tools like ChatGPT memory and Mem0, in [DECISIONS.md](DECISIONS.md#memory).

## Checks

```bash
npm run typecheck
npm run build
npx tsx scripts/test-response-rendering.tsx
npx tsx scripts/test-recovery.ts
npx tsx scripts/test-speech.ts
```

With the sample brand compiled, also run `npx tsx scripts/test-guardrails.ts` and `npx tsx scripts/test-markdown.tsx`.

With `npm run dev` running (these make real model calls and cost a few cents):

- `node scripts/smoke.mjs brief-3` covers planning, approval, writing and one isolated edit.
- `node scripts/test-edge-conversations.mjs` covers tricky conversations.
- `node scripts/test-weird-questions.mjs` covers odd and adversarial messages: prompt injection in a brief, requests for the system prompt, invented facts, Hinglish, emoji-only messages, impersonating another brand, defaming a competitor, impossible dates, banned headlines, scheduling and images, cost questions, and memory updates.
- `node scripts/test-image-questions-live.mjs` checks the image answers.

The logo and cover are editable SVGs in [docs/assets](docs/assets).
