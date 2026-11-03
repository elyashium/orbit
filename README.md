<p align="center"><img src="docs/assets/orbit-logo.svg" width="220" alt="Orbit" /></p>

# Good campaigns start before the first draft.

Orbit turns a messy brand folder into a campaign you can actually review. Give it a brief, agree on the plan, and work through social posts, emails, blogs and landing pages beside the conversation. Ask for a smaller edit, and only that asset changes.

![Orbit: read the brand, agree on the plan, make it yours](docs/assets/orbit-cover.svg)

Built for the **Magi Brand-Aware Campaign Agent** take-home. The interesting part is the disagreement: old claims, current rules, restricted images and a brief that sometimes asks for the wrong thing.

[Design decisions](DECISIONS.md) · [Measured costs](COSTS.md) · [Recording walkthrough](DEMO_SCRIPT.md)

## Run locally

Requires **Node.js 22.13+**; development was tested on Node 24.

1. Copy `.env.example` to `.env.local` (`Copy-Item .env.example .env.local` in PowerShell).
2. Set `OPENAI_API_KEY` to the supplied key. Leave the Supabase and Sarvam settings empty for the take-home. Set `FIRECRAWL_API_KEY` to enable external research.
3. Run:

```bash
npm run dev
```

Dependencies install on first launch. Open **http://127.0.0.1:5173**; the API runs on port 8787. Import the supplied `candidate` folder, or your own brand folder, and let compilation finish. No account, database service or migration is needed in local mode. Local data and traces live in `.data/`.

The supplied brand pack is not committed. Place it in `candidate/` locally to run the sample-brand tests, or import another folder through the app. `.gitignore` also excludes credentials, local conversations, trace payloads, build output and exploratory notes.

Keep `LLM_BASE_URL=https://api.openai.com/v1` for evaluation. Model roles are configurable through `MODEL_FAST`, `MODEL_SMART` and `MODEL_WRITER`; the checked-in defaults are `gpt-6-luna`, `gpt-6.1-sol` and `gpt-6.1-terra`. These are the app's configured model IDs, not a promise of access on every API account. If your supplied key uses different OpenAI models, set those three variables before starting. Never commit `.env.local`.

## Try this first

Import a brand, then paste a supplied brief. Orbit proposes a plan, with corrections where the brief conflicts with brand rules. Change the mix in chat before approving it.

After generation, select a post and ask, “Make the first sentence shorter. Change nothing else.” The edit card reports which revision changed and verifies the other assets stayed untouched. Open the Inspector to see the prompt, retrieved material, model, usage and recorded cost behind that work.

For a useful stress test, ask “Which images are blocked, and what can we change?” The answer uses the same live image records as the brand kit, including your overrides. Suggested fixes appear as cards; a suggestion does not silently change permission.

## What is here

| Part | What it does |
|---|---|
| Brand kit | Compiles rules and claims, resolves conflicting sources, screens image metadata, exposes editable overrides |
| Planning | Questions with recommended answers, adjustable asset mix, explicit approval before writing |
| Workspace | Channel-specific previews, streamed progress, Markdown tables, actionable guidance cards |
| Editing | Targeted asset revisions, sibling fingerprints, undo and version history |
| Memory | Visible preferences across campaigns; edit, disable or forget them |
| Research | Firecrawl searches and page reads for external topics, kept separate from brand authority |
| Inspector | Exact request/response payloads, model, tokens, cache usage and estimated cost |

Brand ingestion accepts Markdown, text, PDF, DOCX and HTML, with JSON/CSV image metadata. The application builds context from the imported folder; sample-brand names in regression fixtures are not application routing rules.

## Under the hood

React + TypeScript + Vite on the frontend; Express and TypeScript on the backend. Local JSON persistence keeps setup small. A compiled brand kernel supplies governing rules, while keyword and optional embedding retrieval supply relevant evidence. Image verdicts are a separate structured context source. See [DECISIONS.md](DECISIONS.md) for why those distinctions matter.

```text
Brand folder → extraction + conflict resolution → versioned brand kernel
Brief + memory + evidence → proposed plan → approval → write + check
Chat edit → one asset revision → sibling-integrity check
Every model call → trace → Inspector + cost ledger
```

## Checks

```bash
npm run typecheck
npm run build
npx tsx scripts/test-response-rendering.tsx
npx tsx scripts/test-recovery.ts
```

With the sample brand compiled, run `npx tsx scripts/test-guardrails.ts` and `npx tsx scripts/test-markdown.tsx`. With the API running, `node scripts/smoke.mjs brief-3` exercises planning, approval, generation and an isolated edit. Live tests consume API credits and create test campaigns. `scripts/test-edge-conversations.mjs` covers conversational traps; `scripts/test-image-questions-live.mjs` checks the image-answer regression.

## Where it still needs work

Semantic reviewers can flag valid wording. Image screening uses metadata, not a comprehensive visual audit. A restricted image may need permission rather than retouching. Generated copy still needs a human review; Orbit does not publish or schedule it. The frontend build currently warns about bundle size.

Optional Supabase accounts and Sarvam transcription exist as experiments beyond the brief. Neither is needed for evaluation; leave both disabled to keep the submission local and OpenAI-only. This README and DECISIONS describe the current build; historical planning drafts stay local.

The Orbit wordmark and cover are editable SVGs in [docs/assets](docs/assets). They are repository artwork, not screenshots or claims about generated campaign quality.
