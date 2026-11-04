# What a campaign costs

These numbers come from real development runs, not estimates. Every model call writes a trace with its token counts and a `costUsd` worked out from the rate table in `server/config.ts`. I haven't checked them against a provider invoice. The raw numbers (campaign IDs, models, totals) are in [docs/cost-snapshot.json](docs/cost-snapshot.json). Prompts and brand material aren't included.

## The three supplied briefs

| Run | Calls | Input tokens | Cached input | Output tokens | Cached share | Calls with a cache hit | Cost |
|---|---:|---:|---:|---:|---:|---:|---:|
| Brief 1 | 52 | 164,909 | 106,783 | 7,885 | 65.5% | 32 of 49 | $0.115* |
| Brief 2 | 39 | 114,535 | 72,751 | 5,923 | 63.6% | 23 of 38 | $0.084 |
| Brief 3 | 25 | 73,568 | 40,064 | 4,264 | 55.0% | 13 of 23 | $0.072 |

\*Brief 1 also made two Firecrawl calls. Firecrawl bills in credits, so those aren't in the dollar figure.

So a full campaign comes to roughly 7 to 12 cents. Each run covers planning, writing every asset, the brand checks and an edit or two. Brief 2 also tried alternatives and a repair. Reading the brand folder is a separate one-time cost, covered below.

Keep in mind that these runs started warm. Memories already existed and the brand prefix was already in the provider's cache, so a first-ever run would cost a bit more. Runs also vary: rerunning Brief 3 end to end with one edit (on 4 November 2026) came to $0.10 over 41 calls, because that plan had more assets.

"Cached share" means the share of input tokens the provider served from its prompt cache. "Calls with a cache hit" counts calls where at least some of the prompt was cached. Embedding and Firecrawl calls aren't counted in either column.

## Importing the brand

Reading the brand folder happens once per brand, before any campaign. I measured a cold import of the sample brand (83 documents, 122 images) on 4 November 2026, starting from an empty `.data/` with nothing cached:

| Step | Model | Calls | Input tokens | Output tokens | Cost |
|---|---|---:|---:|---:|---:|
| Pull rules, claims and restrictions from each document | Luna | 90 | 151,719 | 95,910 | $0.066 |
| Check lower-ranked claims against Legal's | Sol | 3 | 13,100 | 5,449 | $0.087 |
| Rank documents by authority | Sol | 7 | 9,870 | 2,135 | $0.046 |
| Condense the rules every prompt carries | Luna | 21 | 54,359 | 28,834 | $0.020 |
| Brand summary, palette and fonts | Sol | 1 | 3,781 | 856 | $0.018 |
| Find the brand's own conflict rules | Sol | 1 | 3,097 | 600 | $0.014 |
| Index passages for meaning search | text-embedding-3-small | 11 | 146,412 | — | $0.003 |
| Screen images against restrictions | Luna | 7 | 13,869 | 246 | $0.002 |
| **Total** | | **141** | **396,207** | **134,030** | **$0.256** |

It took about 6½ minutes. The 141 calls include 19 that failed and were retried: 8 network drops, 8 replies cut off at the output limit (retried with more room), and 3 where a model rejected a setting, which Orbit remembers so it doesn't happen again. Failed calls that used tokens are included in the cost.

Most of the cost goes to Sol, on 12 of the 141 calls. That's on purpose: those calls decide which document wins a conflict (see [DECISIONS.md](DECISIONS.md#models-and-cost)).

Re-importing is much cheaper. Every step is cached by the content it read, so only changed files are read again. After this run I fixed two import bugs (see [DECISIONS.md](DECISIONS.md#where-ai-assisted-work-went-wrong)), and recompiling only re-ran the condensing step: 18 calls, $0.04.

## A typical edit

The edit call itself, from those runs:

| Task | Input tokens | Output tokens | Cost |
|---|---:|---:|---:|
| edit.landing | 4,262 | 396 | $0.0073 |
| edit.landing | 4,255 | 376 | $0.0072 |
| edit.landing | 4,005 | 218 | $0.0061 |

So editing one asset costs well under a cent, because only that asset is sent and rewritten. A chat edit also includes a routing call and a re-check, and sometimes a repair, so the full turn costs a bit more. The Inspector shows the full turn if you want the exact number.

## How cost is worked out

Each trace records the model, input tokens, cached tokens, cache-write tokens (when the provider reports them) and output tokens. With rates per million tokens:

```text
cost = ((input - cached - written) × input_rate
        + cached × cached_rate
        + written × write_rate
        + output × output_rate) / 1,000,000
```

`server/config.ts` holds the rates and `server/llm.ts` applies them. A model with no rate in the table shows "unknown" instead of $0, so missing prices don't quietly make things look cheaper. The table is hand-maintained, so check it against your account's prices before quoting these numbers anywhere.

## Why caching works here

Every prompt starts with the same compiled brand prefix, and the task-specific material goes after it. That gives the provider a long, identical prefix to cache. Orbit also sends OpenAI's `prompt_cache_key` and staggers the first round of asset writing slightly, so the later calls can reuse the cache the first one warmed. None of this guarantees a hit, so the table above reports what the provider actually returned.

## What memory costs

Memory adds two kinds of small calls on the fast model. Both are rounding errors next to a campaign:

| Call | When | Avg input / output tokens | Avg cost |
|---|---|---:|---:|
| `memory.reconcile` | Saving a preference or campaign note, when there are earlier ones to compare it with | 148 / 24 | $0.00003 |
| `memory.reflect` | Once after a campaign finishes writing, and only if it has at least two signals (edits, dismissed checks, messages) | 273 / 31 | $0.00004 |

Averages are from 7 and 6 calls in the 4 November 2026 test runs. Campaign notes and saved preferences travel inside prompts that are already being sent, so they cost a few extra input tokens, not extra calls. Brand memory sits right after the brand summary, in a stable order, so it stays inside the cached prefix.

## Run it yourself

With the app running and the sample brand compiled:

```bash
node scripts/smoke.mjs brief-1
```

Repeat with `brief-2` and `brief-3`. Each run prints its campaign ID and totals. For the per-step breakdown, open that campaign's Inspector or call `/api/costs?campaignId=<id>`. These runs use real credits.
