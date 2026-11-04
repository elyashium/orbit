# Decisions

The main idea behind Orbit: settle what the brand allows before anyone writes copy. The writer should spend its attention on the campaign, not on working out, every single time, whether an old sales deck outranks a legal memo.

## Compile the brand first, then retrieve

I looked at three ways to give the model the brand:

1. **Put the whole folder in one long cached prompt.** It's simple, but every call carries a lot of irrelevant material, and the model still has to decide which source wins whenever two disagree.
2. **Retrieve a few relevant chunks per request.** It's cheap, but the most relevant paragraph can be the one with a retired claim in it. Retrieval finds similar text. It doesn't know which text is allowed.
3. **Compile the brand once into a small, typed layer, then retrieve on top.** This is the one I picked.

When you import a folder, Orbit pulls out rules, claims, restrictions and where each came from. It settles conflicts and saves the result as a versioned "brand kernel". Every prompt starts with that kernel, which also makes it a good cache prefix. Channel rules and retrieved passages are added after it, only for the task at hand. Questions and briefs use keyword search plus embeddings. Claims, banned phrases and numbers are always matched exactly, because "sounds similar" isn't the same as "is approved".

The cost is a slower import, and some nuance can get lost in extraction. To make up for that, the brand kit shows everything that was extracted, links back to the source documents, and lets you override any of it. Re-importing only re-reads files that changed. It won't find every contradiction, but the ones it misses are visible and fixable.

## When documents disagree

Legal documents and current guidelines beat playbooks, and playbooks beat old material. If the brand states its own order of precedence, Orbit uses that. If not, it falls back to a sensible default and tells you it guessed. A claim that shows up in five old decks still loses to one current legal note.

Conflicting limits, retired wording and unapproved claims become explicit rules, so the writer never sees two versions and has to pick. When a brief asks for something the brand doesn't allow, the plan says so up front as a correction. That's a much cheaper moment to catch it than after five finished assets have repeated it. Exceptions for one campaign are visible, and changing a brand-wide rule asks for confirmation first.

Images get their own records: filename, status, reason and any usage limits. A photo cleared "for events only" is a permissions question, not a bad photo. Chat answers about images read those exact records. An early version tried to rebuild the image list from document text and got it wrong (more on that below). Screening uses metadata; Orbit doesn't visually inspect every image.

## A small agent with clear steps

The chat agent picks tools, and the server makes the actual changes. A campaign moves through intake, questions if needed, a proposed plan, approval, writing, and review. Approval is tied to a specific plan revision. "Looks good, but don't write yet" doesn't start writing, and neither does asking a question.

Planning questions only come up when the answer would change the plan, and each one comes with a recommended answer. That's the model's judgement, not a calibrated score. Saved preferences and past campaigns cut down on repeat questions, and you can see both.

Web research happens only when you ask for something external. A web page can't tell you whether a brand has permission to name a customer, so research is kept apart from brand facts. Quotes from research are checked against the page they came from. That proves the page says it, not that it's true.

## Edits

An edit picks one asset, sends that asset plus the context it needs, and saves a new revision. Before and after, Orbit hashes every other asset to show they didn't change. Every revision is kept, so you can undo or go back to any version. If an edit comes back identical (say the change would break a rule, or it's already there), Orbit tells you nothing changed instead of creating a revision that's identical to the last one.

## Memory

The assignment asks for "memory that keeps the right things". In practice that means three different jobs, and Orbit keeps them separate.

**Within a campaign.** The campaign is its own memory. Plan revisions, assets, answers, research and decisions are all saved as structured state, and every turn sees the current state plus the last six messages. I didn't build a rolling summary of the chat. Anything that matters is already in the state, and that's more reliable than a summary of a conversation about it.

**Across campaigns, per brand.** Three kinds of saved memory:

- *Preferences*: "keep LinkedIn posts under 80 words", "write as the founder". Orbit saves these when you say "from now on" or "always", or when you tick "remember" on a planning answer.
- *Writing samples*: posts or emails you like. The writer copies their rhythm, never their content or claims.
- *Don't-flag exceptions*: checks you've told it to stop raising.

Preferences and samples go into every prompt for that brand, right after the brand kernel. Exceptions only go to the checker. The planner also gets one-line summaries of your last four campaigns (audiences, asset mix, your answers), so it can say "same audience as last time" instead of asking again.

**What doesn't go into memory.** Brand facts live in the kernel and get rebuilt from documents. If a chat could quietly save "we're FedRAMP authorized" as a memory, memory would become a way around Legal. One-off details like launch dates stay with their campaign.

Everything saved is visible in "What Orbit remembers", with where it came from. You can edit it, switch it off or delete it.

### How this compares with what others do

Most production agents now split memory the same way: short-term memory (the current thread's context) and long-term memory (stored outside the model and pulled in when needed). The long-term side comes in a few common forms:

- **Explicit, user-visible memories.** ChatGPT's saved memories and Claude's memory work this way: the assistant saves facts and preferences, and you can view and delete them. Orbit's memory panel follows this pattern.
- **Extract, then consolidate.** Mem0 is the best-known example. Each new memory is compared with similar existing ones, then added, used to update an old one, used to delete one, or dropped. Without this step, memory fills up with contradictions.
- **Invalidate instead of delete.** Temporal knowledge graphs like Zep's Graphiti mark old facts as no longer valid instead of erasing them, so you can still see the history.
- **Agent-managed tiers.** MemGPT/Letta keeps a small core memory always in context (the agent edits it itself) and a larger archive it searches.
- **Search over past conversations.** ChatGPT and Claude can both pull in relevant bits of earlier chats.
- **Memory types.** LangChain's LangMem names three: semantic (facts), episodic (past experiences) and procedural (how to behave).

Here's where Orbit lands. Preferences and samples are procedural memory, past-campaign summaries are episodic, and the brand kernel holds the semantic facts. It's kept out of memory on purpose, because brand facts need a source and an owner.

Until this round, Orbit only removed exact duplicates. So "keep LinkedIn posts under 120 words" followed later by "under 80 words" left two active, contradictory preferences. Now each new preference goes through a small fast-model check against the existing ones: add it, replace an old one, or skip it as a repeat. A replaced preference is switched off and linked to the new one, not deleted (the Zep idea). The chat says "Updated: ~~under 120 words~~ → under 80 words", and you can switch the old one back on. If the check fails, the preference is saved anyway; it's never lost.

Things I chose not to build, and why:

- **No embedding search over memories.** A brand has a handful of preferences. They fit in the cached prefix for almost nothing, and retrieval would add a way to miss one. Past about 30 preferences, I'd retrieve the relevant ones by channel and topic.
- **No search over old chat transcripts.** Past campaigns are summarized from their structured plans, which is more accurate than re-reading a chat.
- **No silent memory writes from every message.** Memories are saved only for durable signals ("from now on", "always", "never") or when you explicitly tick "remember". A test checks that "the launch is March 3rd" doesn't become a memory.

## Models and cost

Every call names a role, not a model. Each role maps to one model in `.env.example`, and the model actually used is recorded in every trace. You can swap a role's model without touching the code.

| Role | Model | Price per 1M tokens (in / out) | Used for |
|---|---|---|---|
| fast | `gpt-6-luna` | $0.10 / $0.50 | Pulling rules out of each document, screening images, merging lists, brand checks on every asset, picking images, reading research pages, memory checks |
| smart | `gpt-6.1-sol` | $2 / $10 | Ranking documents by authority, finding the brand's own conflict rules, settling claims, the brand summary, planning, the chat agent, brand questions |
| writer | `gpt-6.1-terra` | $1 / $5 | Writing assets, edits, repairs and alternatives |
| embeddings | `text-embedding-3-small` (512 dims) | $0.02 | Searching brand passages by meaning |

Why each one:

- **Luna for the bulk work.** Importing a brand means hundreds of small, narrow jobs: read this chunk, return these fields as JSON. Checks also run on every asset and after every edit. Luna is 10× cheaper than Terra and 20× cheaper than Sol, and these jobs don't need much judgement. Its slips also get contained: every extracted rule carries a quote from its source, a word limit or banned phrase is only enforced if it actually appears in that quote, and the checks themselves run in code where they can.
- **Sol for the few calls where a mistake spreads.** If a document's authority is ranked wrong, a retired claim can beat a legal note in every asset that follows. A bad plan wastes every asset written from it, and the chat agent decides whether a message is an edit, a question or an approval. These are a handful of calls per campaign, so paying for the best judgement costs little in total.
- **Terra for writing.** Writing produces the most output tokens, so output price matters most here, and Terra costs half what Sol does. It's also the model in the lineup meant for writing. Brand voice comes mostly from the cached brand prefix and the writing samples, not from extra model size.
- **One model for everything** would either be cheap with weaker plans and conflict handling (Luna), or cost several times more for no gain on extraction and checks (Sol).

For the take-home, use the supplied OpenAI key and endpoint.

Every prompt starts with the same brand prefix, so the provider can cache it. Cache use is measured from what the provider actually returns, not assumed. [COSTS.md](COSTS.md) has the real numbers.

## What I removed

Early on I added optional Supabase accounts so Orbit could be hosted for several users. The assignment is a single-user tool that runs locally, so that code was just adding risk: an auth layer, ownership checks on every route, a second storage path and an extra dependency, none of which anyone would use. I took it all out. Orbit now stores everything in local JSON files. The server listens on localhost and turns away requests from other websites.

## Where AI-assisted work went wrong

A few bugs that changed how I built things:

- **A keyword safety net treated "dinner last week" as a request for news.** It even searched the web when the user had said to use brand documents only. The fix was to drop the date-keyword trigger and let the agent decide when research is needed. Live test conversations check this now.
- **Restriction extraction turned "The SOC 2 report must not be emailed" into a ban on the phrase "The SOC".** It also flagged a banned short phrase inside the full approved sentence that contained it. Tests now tell apart document-handling rules, restricted names and approved wording.
- **Chat said no images were flagged while the brand kit showed ten blocked files.** Retrieval was searching document text instead of the live image records. Giving chat the actual records fixed it, and a live test checks every blocked filename.
- **Dictation broke on the sample brand.** The speech service rejects key terms containing commas, and the brand's name in its own brief is "Wickhold, Inc.". Terms are now split on commas and semicolons, and if the service still rejects them, Orbit retries without key terms instead of failing.
- **Odd-question testing found three more.** A two-part question got answered three times, because a code safety net added its own lookup on top of the model's. An edit that changed nothing was reported as "updated". And asking "what do you remember about me?" got "nothing", because the chat agent couldn't see saved memory. All three are fixed and covered by `scripts/test-weird-questions.mjs`.
- **A cold import from scratch found three more.** Earlier runs had reused cached results, which hid these bugs:
  - The import dropped every brand restriction from the summary that starts each prompt. Merging 80 restrictions made the cheap model run on until it hit its output limit, the third try returned an empty list, and the code accepted it. Now an empty or failed merge keeps the original items.
  - The old 2024 guidelines were treated as current. The model had correctly called them superseded, but my code only accepts that with evidence, and it only looked for evidence in a few retrieved passages. The 2026 guidelines say "replace the 2024 guidelines in full" in their opening line, which retrieval missed. The check now also reads each document's opening.
  - A figure could lose its required qualifier without anything catching it. Writers were told to keep qualifiers, but no code checked it. There's now a check that a qualified claim and its qualifier sit in the same sentence.

The pattern across these: more prompting usually wasn't the fix. Either the model was missing the right state, or my own glue code caused the mistake.

## What I left out, and what I'd do with two more weeks

Left out on purpose: publishing and scheduling (the assignment stops at reviewable assets), and accounts (it's a local, single-user tool). Known rough edges: the semantic checker still flags some valid wording, and local JSON storage hasn't been tested under heavy concurrent use.

These were in my plan but didn't make the cut. With two more weeks, this is what I'd build:

**Week one: trust the output more.**

- **Look at the images.** Image choice uses metadata only right now. I'd have a vision model check the two or three shortlisted images per asset for things metadata hides: out-of-date text on the image, a product screenshot showing an "early access" badge, a person who has left the company.
- **Grade the brand rules against the brand's own examples.** Brand folders often include "do this / not this" examples. Running every extracted rule against them would show which rules miss bad examples or wrongly flag good ones, before any campaign is written.
- **One test command and CI.** Fold the separate check scripts into `npm test`. Add a test that fails if the sample brand's names ever show up in runtime code, and a set of unrelated test brands with labelled cases for contradictions, permissions and edit isolation.
- **Measure false alarms.** Count how often the checker flags wording that's actually fine, and fix that before adding more rules.

**Week two: make it nicer to work in.**

- **Rule highlights inside the previews.** Underline the exact words that break a rule, show the rule and its source when you hover, and offer one-click fixes where the fix is certain (like swapping a retired product name).
- **A timeline view of the plan.** Campaigns happen in order: the customer email goes out a day before the prospect email, and some assets have embargo dates. A date axis shows this better than a list.
- **Previews in the brand's own colours and fonts.** The colours and fonts are already pulled from the brand docs. Using them in previews would make assets look like the brand instead of like Orbit.
- **Learn from edits.** If you shorten the opening of every LinkedIn post, Orbit should suggest saving that as a preference. It would show which edits it's based on and only save it if you agree.
- **Notes for document owners.** When one document overrules another, draft a short note to the owner of the losing document so the brand folder gets fixed at the source. The sample brand's own guidelines ask for this.
- **Housekeeping:** test provider failures and restarts mid-generation, split the frontend bundle, and check trace costs against a real invoice.
