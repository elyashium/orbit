# What a campaign costs

These are recorded development runs, not forecasts. The amounts come from `costUsd` in the local trace ledger, using the application's rate table. They have not been reconciled against a provider invoice. Model IDs and campaign IDs are retained in [the numeric snapshot](docs/cost-snapshot.json); prompts and private input material are intentionally not committed with it.

## Three supplied briefs

| Run | Calls | Input tokens | Cached input | Output tokens | Token cache share | Requests with cache / eligible | Recorded USD | Unknown costs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Brief 1 | 52 | 164,909 | 106,783 | 7,885 | 65.5% | 32/49 | $0.11460 | 2 |
| Brief 2 | 39 | 114,535 | 72,751 | 5,923 | 63.6% | 23/38 | $0.08446 | 0 |
| Brief 3 | 25 | 73,568 | 40,064 | 4,264 | 55.0% | 13/23 | $0.07169 | 0 |

These are complete recorded test sessions, not matched benchmarks. They include planning, generation, checks and edits; Brief 2 also exercised alternatives and repair. Import is separate. Existing memory and warm prefixes were present, so these numbers should not be presented as cold-start costs. Brief 1 includes two Firecrawl records whose dollar costs are unknown; Briefs 2 and 3 have no Firecrawl calls. The Brief 1 dollar figure is therefore a known-cost subtotal.

Input totals include embeddings where attributed to the campaign. Cache share and request hits exclude embedding and Firecrawl tasks. A request hit means the provider reported at least one cached token; it does not mean the entire prompt was cached.

## A typical edit

Observed edit-model calls from those sessions:

| Task | Input tokens | Output tokens | Recorded USD |
|---|---:|---:|---:|
| edit.landing | 4262 | 396 | $0.00731 |
| edit.landing | 4255 | 376 | $0.00720 |
| edit.landing | 4005 | 218 | $0.00610 |

These are the edit calls themselves. A conversational edit also incurs routing and review, and may trigger repair. The Inspector's full turn trace is the right way to quote an all-in edit cost; the table should not be mistaken for that total. Sibling assets are not regenerated.

## Accounting and caching

The ledger records the selected model, input, cached input, cache-write tokens when returned, output and calculated cost. With rates per million tokens:

```text
cost = ((input - cached - written) × input_rate
        + cached × cached_rate
        + written × write_rate
        + output × output_rate) / 1,000,000
```

`server/config.ts` contains the rate table; `server/llm.ts` applies it. Unsupported model rates produce an unknown cost, not a verified zero. The table is configuration, not a live price feed: check the supplied account's rates before quoting these estimates externally. Failed requests without usage cannot establish the provider's actual charge.

A stable brand prefix precedes task-specific context. The OpenAI cache key is enabled automatically for its endpoint, and the first generation wave is staggered to encourage prefix reuse. Neither mechanism guarantees a hit. Cache-write charges, where reported, are included rather than counted as savings.

## Reproduce the measurement

Run `node scripts/smoke.mjs brief-1`, then repeat for `brief-2` and `brief-3` with the app running and the sample brand compiled. Each run prints its campaign ID and totals. Open its Inspector, or request `/api/costs?campaignId=ID`, to inspect the breakdown. Live runs consume credits.

A clean import benchmark and controlled cold-versus-warm comparison are still outstanding. Firecrawl usage is tracked separately in credits; no dollar conversion is claimed without the account's plan rate. Historical runs on other endpoints are not evidence of OpenAI billing.
