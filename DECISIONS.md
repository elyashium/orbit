# Decisions

Orbit is built around one choice: settle brand rules before asking a writer to produce copy. The writer should spend its context on the campaign, not decide whether an old sales deck outranks Legal on every turn.

## A compiled brand layer, with retrieval alongside it

I considered three approaches: put the whole folder in a long cached prompt; retrieve a few relevant chunks per request; or compile a smaller, typed brand layer first. The first is simple but repeats a lot of irrelevant material. The second is cheap, but a highly relevant paragraph can still contain a retired claim. Neither makes authority explicit enough.

Orbit extracts rules, claims, restrictions and source references, resolves conflicts, and stores a versioned kernel. A stable prefix carries the shared brand context. Channel rules and retrieved passages add what the particular task needs. Questions and briefs can use keyword plus embedding retrieval; deterministic checks stay exact. Similar wording does not mean equivalent permission.

This costs more at import and can lose nuance during extraction. The kit therefore exposes what was extracted, source documents and marketer overrides. Updates reuse unchanged work. It is not a proof that every contradiction has been found.

## Authority beats repetition

Legal and current guidelines outrank lower-authority playbooks and historical material. The compiler uses the brand's stated precedence where it finds one, with a default hierarchy otherwise. Conflicting limits, deprecated wording and uncleared claims become explicit constraints rather than competing snippets in the writer's prompt.

The plan shows corrections when a brief asks for something the brand does not support. This is a better moment to surface a conflict than after five finished assets have copied it. Campaign-specific overrides are visible, and changing brand-wide rules requires confirmation.

Images need their own context. Screening records contain a filename, status, reason and source restrictions. An events-only photograph is a permission problem, not necessarily a bad photograph. Chat now reads those exact records rather than trying to reconstruct the image catalog from prose. Screening is metadata-based; a complete visual inspection remains future work.

## A small agent with explicit transitions

The director selects tools; the server owns the mutations. The flow is intake, clarification if needed, a proposed plan, approval, generation and review. Approval checks the current plan revision. Asking a question or saying “looks good, but do not write yet” must not start generation.

Questions should expose a meaningful choice and offer a recommendation. This remains model judgment, not a calibrated certainty score. Saved preferences and prior campaign context reduce repetition, but can also bias a new plan; they are inspectable.

Web research is for requested external context. It does not establish whether a fictional brand has customer permission. Research facts are kept separately, with sources and quote checks. A quote match proves the page contains the text, not that the source is correct.

## Edits and memory

An edit resolves one asset, sends its content and relevant context to the model, and records a new revision. Sibling fingerprints check that unrelated assets stayed unchanged. History makes changes reviewable and reversible. This is a local workflow, not a claim of production-grade distributed concurrency control.

Memory stores durable preferences, writing samples and accepted exceptions. Campaign dates and one-off requests belong in the campaign. The user can inspect, edit, disable or delete memories. Extraction is still fallible; it needs evaluation across more brands and longer histories. Brand knowledge belongs in the kernel rather than being silently accumulated as chat memory.

## Models and economics

The configuration separates fast extraction/checking, higher-judgment planning/routing, and writing/editing. The current IDs are recorded in README and each trace. Roles can be changed without changing orchestration. For the take-home, use the supplied OpenAI key and endpoint; optional non-OpenAI transcription stays disabled.

Stable brand prefixes make cache reuse possible. Per-call evidence and instructions follow them. Caching is measured from returned usage, not assumed from identical prompts. COSTS reports actual recorded runs and distinguishes the application's cost calculation from a provider invoice.

## Where AI-assisted work went wrong

Three failures changed the implementation:

- A keyword safety net treated “dinner last week” as a news request. It even searched when the user asked to use brand documents only. The fix removed the date-keyword trigger and put research intent back in the director, with live regression conversations.
- Restriction extraction turned “The SOC 2 report must not be emailed” into a ban on “The SOC.” It also caught a banned short phrase inside its fully qualified approved sentence. Tests now distinguish document handling, restricted names and approved wording.
- Chat answered that no specific images were flagged while the kit displayed ten blocked files. Retrieval was working against the wrong source: prose instead of the live catalog. Structured image context fixed the disconnect, and a live test checks every blocked filename.

These were useful reminders that more prompting is not always the answer. Sometimes the model lacks the relevant state; sometimes deterministic glue creates the error.

## What I left out, and two more weeks

There is no publishing integration, scheduler or comprehensive image-vision audit. Semantic checking still produces false positives, and the local persistence model needs more concurrency testing. Optional hosted accounts are beyond the assignment's evaluation path. The current build should be judged as a working local product, not an audited enterprise deployment.

**Week one:** build a small held-out set of unrelated brands; label contradiction, permission and edit-isolation cases; move deterministic checks into CI; test provider failures and restart recovery under real interrupted generation. Measure reviewer false positives before adding more rules.

**Week two:** add targeted visual review for shortlisted images, improve source navigation from guidance cards, profile and split the frontend bundle, and reconcile trace costs with the supplied account. Finish with a clean-machine run and the recorded walkthrough. Better evidence and fewer surprises would be more valuable than another dozen features.
