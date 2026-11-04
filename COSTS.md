# What a campaign costs

These numbers come from real development runs, not estimates. Every model call writes a trace with its token counts and a `costUsd` worked out from the rate table in `server/config.ts`. I haven't checked them against a provider invoice. The raw numbers (campaign IDs, models, totals) are in [docs/cost-snapshot.json](docs/cost-snapshot.json). Prompts and brand material aren't included.

## The three supplied briefs

| Run | Calls | Input tokens | Cached input | Output tokens | Cached share | Calls with a cache hit | Cost |
|---|---:|---:|---:|---:|---:|---:|---:|
| Brief 1 | 52 | 164,909 | 106,783 | 7,885 | 65.5% | 32 of 49 | $0.115* |
| Brief 2 | 39 | 114,535 | 72,751 | 5,923 | 63.6% | 23 of 38 | $0.084 |
| Brief 3 | 25 | 73,568 | 40,064 | 4,264 | 55.0% | 13 of 23 | $0.072 |

\*Brief 1 also made two Firecrawl calls. Firecrawl bills in credits, so those aren't in the dollar figure.

So a full campaign comes to roughly 7 to 12 cents. Each run covers planning, writing every asset, the brand checks and an edit or two. Brief 2 also tried alternatives and a repair. Reading the brand folder is a separate one-time cost and isn't included.

Keep in mind that these runs started warm. Memories already existed and the brand prefix was already in the provider's cache, so a first-ever run would cost a bit more. Runs also vary: rerunning Brief 3 end to end with one edit (on 4 November 2026) came to $0.10 over 41 calls, because that plan had more assets.

"Cached share" means the share of input tokens the provider served from its prompt cache. "Calls with a cache hit" counts calls where at least some of the prompt was cached. Embedding and Firecrawl calls aren't counted in either column.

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

Saving a preference to memory adds one small call on the fast model, and only when there are earlier preferences to compare it with.

## Run it yourself

With the app running and the sample brand compiled:

```bash
node scripts/smoke.mjs brief-1
```

Repeat with `brief-2` and `brief-3`. Each run prints its campaign ID and totals. For the per-step breakdown, open that campaign's Inspector or call `/api/costs?campaignId=<id>`. These runs use real credits.
