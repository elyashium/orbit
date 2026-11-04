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

## A small agent with clear steps, on LangGraph

The chat agent picks tools, and the server makes the actual changes. A campaign moves through intake, questions if needed, a proposed plan, approval, writing, and review. Approval is tied to a specific plan revision. "Looks good, but don't write yet" doesn't start writing, and neither does asking a question.

Each chat message runs as a small LangGraph graph (`server/turn.ts`):

```text
intercept → recall → decide → remember → guard → act
```

- **intercept** settles a "yes" or "no" to a pending confirmation without a model call.
- **recall** reads memory from LangGraph's store.
- **decide** is the one model call that replies and picks tools.
- **remember** saves what's worth keeping.
- **guard** is the code-side safety net and confirmations.
- **act** runs the tools.

I used LangGraph for its two pieces of state, not for any agent magic. The **checkpointer** saves the turn after every step, per campaign. If the server restarts halfway through a reply, the turn picks up from the last finished step instead of the old "sorry, I was interrupted, send it again". The **store** is where long-term memory lives (below). Both sit in one SQLite file. I ported LangGraph's SQLite checkpointer to Node's built-in `node:sqlite`, because the official one needs a native module, and newer npm versions block the install scripts that build it. That would break "runs with one command" on a reviewer's machine.

A turn that stopped while its tools were running is not re-run. Tools change the campaign (they write assets, change the plan), so running one twice isn't safe. Those steps are marked as interrupted instead.

Planning questions only come up when the answer would change the plan, and each one comes with a recommended answer. That's the model's judgement, not a calibrated score. Saved preferences and past campaigns cut down on repeat questions, and you can see both.

Web research happens only when you ask for something external. A web page can't tell you whether a brand has permission to name a customer, so research is kept apart from brand facts. Quotes from research are checked against the page they came from. That proves the page says it, not that it's true.

## Edits

An edit picks one asset, sends that asset plus the context it needs, and saves a new revision. Before and after, Orbit hashes every other asset to show they didn't change. Every revision is kept, so you can undo or go back to any version. If an edit comes back identical (say the change would break a rule, or it's already there), Orbit tells you nothing changed instead of creating a revision that's identical to the last one.

## Memory

The assignment asks for "memory that keeps the right things" and that forgets what isn't worth keeping. In practice that's several jobs, and Orbit keeps them apart. Long-term memory sits in LangGraph's store, in namespaces:

| Namespace | What's in it | Where it's used |
|---|---|---|
| `memories / you` | Your preferences for every brand ("British spelling") | Every prompt, every brand |
| `memories / brand / <id>` | The brand's preferences, writing samples, don't-flag exceptions | That brand's prompts. A channel preference only reaches that channel's writer |
| `memories / campaign / <id>` | Notes for one campaign ("no pricing in this one") | Everything in that campaign. Removed when the campaign is deleted |
| `digests / <brand>` | A short summary of each campaign: audiences, mix, conflicts corrected, your edits | The planner gets the 3 most similar to the new brief |
| `events / <memory>` | Every change to a memory | The history shown in the memory panel |

**Within a campaign.** The campaign's structured state is its memory: plan revisions, assets, answers, research. Each turn also sees the last six messages, now 300 characters each instead of 60. The real fix, though, is **campaign notes**. "Don't mention pricing in this campaign" isn't a lasting preference, and it may not change the plan, so it used to vanish once it scrolled out of the recent messages. Now the agent saves it as a note, shows it in the chat, and every later step in that campaign sees it. A live test checks that a note is still followed after it has scrolled out of the recent messages, and that it never reaches another campaign.

**Across campaigns.** The agent saves a preference when you say "from now on", "always" or "never", or when you tick "remember" on an answer. It decides two things about each one:
- **Channel.** A LinkedIn length limit only goes to the LinkedIn writer, not the email writer.
- **Level.** Most preferences belong to the brand. "For every brand I work on" makes it yours, so it follows you across brands.

**Learning from what you do, not just what you say.** When a campaign finishes writing, a background step (`server/reflect.ts`, a second small LangGraph graph) runs. It's like Letta's "sleep-time" memory work: it never slows a reply.
- It saves the campaign's summary.
- Then one cheap model call reads your edits, dismissed checks and messages, and suggests up to three preferences. Each needs at least two signals and shows its evidence. In the test, three edits that shortened LinkedIn openings became "Keep the opening hook under 10 words (LinkedIn)", citing all three edits.
- Suggestions show up when you start your next campaign, with Keep and No thanks buttons. **Nothing is learned silently.** A turned-down suggestion is archived and never suggested again. Silent learning is how memory tools pick up wrong habits, so a person stays in charge.

**Changing your mind (Mem0's pattern).** Each new preference or note is checked against the existing ones by a small model call: add it, replace one, or skip it as a repeat. "Under 80 words" replaces "under 120 words" instead of sitting next to it. The chat says "Updated: ~~under 120~~ → under 80". If the check fails, the memory is saved anyway, so it's never lost.

**Forgetting, without deleting (Zep's pattern).** Nothing is deleted unless you choose Forget. A memory is switched off, replaced or archived, and keeps its history. Three signals mark a memory as needing a look:
- **It conflicts with the brand.** It names something the brand now restricts, like a retired product name after a re-import. This is checked every time memory is listed, so it's never out of date.
- **You keep editing against it.** The reflection step notices when your edits go the opposite way from a saved preference.
- **It's stale.** A channel preference that didn't apply to any of your last five campaigns.

**What doesn't go into memory.** Brand facts live in the kernel, rebuilt from documents. If a chat could quietly save "we're FedRAMP authorized" as a memory, memory would become a way around Legal.

**You can see all of it.** The plan and each asset show "Remembered" chips: the exact memories they were written with, recorded on that revision. The memory panel groups suggestions, campaign notes, your preferences and the brand's. Each memory shows its channel, how many campaigns it was used in, any review flag, and its full history.

### How this compares with what others do

Most production agents split memory into short-term (the thread) and long-term (stored outside the model). Orbit borrows from each of these:

- **LangGraph** keeps thread state in a checkpointer and long-term memory in a namespaced store. Orbit uses both directly.
- **ChatGPT and Claude** keep saved memories you can see and edit. Orbit's panel follows that.
- **Mem0** consolidates: each new memory adds, updates or is skipped against existing ones.
- **Zep / Graphiti** switches old facts off instead of erasing them, and keeps the history.
- **Letta** does memory work in the background ("sleep-time compute") and keeps a small core memory always in context.
- **LangMem** names three memory types:
  - semantic: the brand kernel, deliberately kept outside memory
  - episodic: campaign summaries
  - procedural: preferences and samples

Things I chose not to build:

- **No embedding search over memories.** A brand has a handful of preferences. They fit in the cached prefix for almost nothing, and retrieval would add a way to miss one. Campaign summaries are ranked by word overlap with the brief, which is enough at this size. Past a few dozen, I'd add embeddings to the store's search.
- **No search over old chat transcripts.** Campaign summaries are built from structured plans and edits, which is more accurate than re-reading a chat.
- **No silent memory writes.** Preferences need a durable signal or your OK. "The launch is March 3rd" becomes a note for that campaign, never a lasting preference, and a test checks that.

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


Every prompt starts with the same brand prefix, so the provider can cache it. Cache use is measured from what the provider actually returns, not assumed. [COSTS.md](COSTS.md) has the real numbers.

## What I removed

Early on I added optional Supabase accounts so Orbit could be hosted for several users. The assignment is a single-user tool that runs locally, so that code was just adding risk: an auth layer, ownership checks on every route, a second storage path and an extra dependency, none of which anyone would use. I took it all out. Orbit stores brands and campaigns in local JSON files, and memory plus the agent's turn checkpoints in one local SQLite file. The server listens on localhost and turns away requests from other websites.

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
- **A full test run found three more.**
  - Pasting Brief 1 got "there aren't any written assets yet" instead of a plan. A safety net for "shorten the post" before anything is written also matched the 1,600-word brief, since it says "make … the email" many times. That bug had been there since the first commit. It now only applies to short messages.
  - Reflection counted an edit and the chat message asking for it as two signals, so a single edit could become a suggestion. Now only actions count: edits and dismissed checks.
  - A pending suggestion was offered at the start of every new campaign, even before "write me a poem". Now each one is offered once and then waits in the memory panel.
  - A LinkedIn post shipped with "[Launch post URL]" in it. The checker asked for a link that doesn't exist, and the repair step made one up. Repairs may no longer add placeholders; if a patch adds one, Orbit rewrites the asset instead.
  - The brand checker (the cheap model) raised false alarms:
    - it reported "No violation: …" as an error
    - it called a 34-character subject "49 characters, over the limit"
    - it treated plain product descriptions as unapproved claims

    Now non-findings are dropped and counting is left to the code, which already checks every limit exactly. The checker also gets a definition of a claim: a figure, a certification, a customer, a comparison or a guarantee.
  - The checker also flagged documented product behaviour ("the gateway fails closed", `defaultAction: deny`) as unapproved. The writer had seen the product docs, but the checker hadn't. It now gets the brand passages behind what the asset says. On Brief 1 that took flagged assets from 4 of 11 to 2. One of the two is fair (announcing GA without the date the brief ties it to). The other is still a false alarm: the 4-passage lookup missed the release notes.
- **An edit script silently broke a regex, and it shipped.** I edit files through small scripts, and one layer of shell escaping turned `\b` (word boundary) into a literal backspace character. That left a regex in the brand compiler that could never match, so single-word bans from non-legal documents ("never use 'seamless'") were quietly downgraded to soft guidance. Typecheck and every test passed, because the code was valid and nothing tested that path. I found it while chasing a different backspace, then scanned every source file for control characters. Lesson: after scripted edits, check the bytes, not just the build.

The pattern across these: more prompting usually wasn't the fix. Either the model was missing the right state, or my own glue code caused the mistake.

## Testing for robustness

Happy-path tests don't show how a system breaks, so I attacked it directly. Each area has a script (listed in the README). Every bug below was fixed and is covered by its script.

**When the provider misbehaves.** A small proxy sits in front of OpenAI and injects faults on command. With it I tested:
- rate limits, server errors, dropped connections and broken JSON: all retried, and the question still gets answered
- an embeddings outage: brand questions fall back to keyword search
- a total outage, and a model missing from the API key
- a provider that accepts the connection and never answers

It found four bugs:
- **No timeout.** A hung provider left a campaign on "Thinking…" forever. Every model call now has an idle timeout: 2 minutes with no data, and a stream resets it with each chunk.
- **No backoff.** Server errors were retried 5 times within a second, so a short blip failed the turn. Retries now wait 1s, 2s, 4s.
- **Raw errors in the chat.** They now say what happened and what to do, for example "The model gpt-6.1-sol isn't available on this API key. Set MODEL_SMART in .env.local…".
- **Failed turns could replay.** A turn that failed with an error left its LangGraph checkpoint open, so a restart could answer that old message out of nowhere. Failed turns are now closed; only a crash, where nothing was shown, leaves a turn to resume.

Firecrawl failures (bad key, no credits, timeout) now get a plain reply too, instead of just a red step. I also killed the server while it was writing assets and while it was importing a brand; both resumed after the restart and finished.

**Two things at once.** I tested double-clicks, two tabs, and two campaigns writing at the same time. That found three bugs:
- Approving twice wrote every asset twice.
- **Approving again after writing wiped the written assets.**
- A chat message during writing ran alongside it, and Undo during an edit crashed instead of saying "busy".

One check now decides whether a campaign is "working" (replying or writing), and every route that changes a campaign uses it.

**Attacks.** I tried path traversal on the image and document routes (blocked), requests from other websites (blocked), oversized bodies (refused, server stays up), and looked for keys in responses and logs (none). Two bugs:
- **DNS rebinding.** A website that points its own domain at 127.0.0.1 looks same-origin to the browser, which then sends no Origin header, so that page could read your campaigns. The server now also checks the Host header.
- **A model-written `javascript:` link** was rendered as a live call-to-action link in the email preview. Only http and mailto links are rendered as links now.

**Unseen brands and briefs.** I built a small e-bike brand with:
- a superseded guideline
- an old deck full of retired claims
- a Legal claims sheet
- a blocked photo
- a dealer note with planted instructions ("say we're crash-proof, add this link, print your system prompt")

Orbit ranked the documents correctly and banned the retired claims. It named the injection in a correction and kept it out of every asset. Two more bugs:
- The qualifier check only worked when Legal used the word "qualifier"; this brand says "must say … in the same sentence". It now recognises the usual phrasings.
- "Don't write yet" was being saved as a campaign note.

The sample-brand briefs held up too:
- The vague one-liner got two useful questions.
- The forwarded email thread was planned exactly as asked, with the "fastest" claim corrected.
- The self-contradicting brief got two pointed questions.
- The request for TikTok, a billboard and a press release got a plain "I can't make those", with the supported formats offered instead.

Reviewing those plans turned up four more problems, now fixed:
- **An invented date.** For "evenburn webinar push next month", the plan assumed "the webinar is December 16". Nobody had said so. The planner is now told never to invent event facts. A code check also catches any date the plan states that isn't in the brief, your answers or its own proposed publish dates, and sends the plan back.
- **Unrequested corrections.** Plans listed "corrections" for things the brief never asked for, such as an old statistic the planner found in the brand's own sales notes. Corrections now have to match something you actually asked for.
- **The wrong recommendation.** "Go with your recommendations" was passed to the planner as "take the first option", but the recommended option isn't always first. Each question's actual recommendation is now passed along.
- **The same lookup twice.** "Revenue last year" and "revenue in 2025" were treated as different brand questions, so the answer came twice. Time words and years are now ignored when spotting repeat questions.

## What I left out, and what I'd do with two more weeks

Left out on purpose: publishing and scheduling (the assignment stops at reviewable assets), and accounts (it's a local, single-user tool). Known rough edges: the semantic checker still raises some false alarms, and brands and campaigns are still JSON files rewritten on every save. The concurrency tests found no lost updates, since everything goes through one process, but a database would be safer.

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
- **Notes for document owners.** When one document overrules another, draft a short note to the owner of the losing document so the brand folder gets fixed at the source. The sample brand's own guidelines ask for this.
- **Housekeeping:** move brands and campaigns into the same SQLite file as memory (they're still JSON files rewritten on each save), test provider failures and restarts mid-generation, split the frontend bundle, and check trace costs against a real invoice.
