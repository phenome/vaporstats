# VaporStats

VaporStats presents collected game-market and player-activity data through its website.

## Language

**Internal website API**:
An HTTP endpoint used by VaporStats pages to load site data or by its own monitoring to read operational status. It is not a supported interface for third-party integrations or bulk extraction.
_Avoid_: Public API, developer API

## Glossary

**Observation**: One timestamped player/price measurement before aggregation.

**Deal**:
A Steam price currently discounted from its regular price. A known expiration bounds when the deal is current; an unknown expiration does not make the discount permanent.
_Avoid_: Offer, current offer

**Observed Deal Period**:
A period bounded by the first observed discounted price and the first later observed non-discounted price. Its end remains unknown until a later price observation establishes it.

**Rollup**: A durable aggregate derived from observations for a defined UTC period.

**Database snapshot**: A local, complete SQLite recovery copy, distinct from collected observations and rollups. Managed daily snapshots are compressed and use `vaporstats-YYYY-MM-DD.sqlite.zst`; calendar-period retention keeps recovery points without creating separate weekly, monthly, or yearly copies. See [ADR 0013](docs/adr/0013-local-database-snapshot-retention.md).

**Release plan**: A sourced statement of an intended future lifecycle milestone and its expected date or window. It is not evidence that the event occurred.

**Announced**: A game has been publicly revealed. This does not by itself establish a Steam listing, wishlist availability, or a scheduled release date.

**Steam listing**: A game has a public Steam store page. A listing is distinct from wishlist availability, Available on Steam, and any release milestone.

**Catalog admission**: The creation of a durable Steam application identity in VaporStats. Admission makes an application eligible for relevant collection workflows; it does not assert that player, price, or reception observations are present or fresh.

**Wishlist availability**: Steam permits users to add a game to their wishlist. This is distinct from a listing, Available on Steam, and any release milestone.

**Available on Steam**: A sourced Steam availability event. Use original_steam_release_date when Steam supplies it; otherwise retain steam_release_date as a Steam-specific date without calling it first-ever. This is distinct from a listing, wishlist availability, and the Main Released date.

**Main Released date**: The release date Steam presents as a game's primary release date. It is neutral: it does not by itself establish Available on Steam, full release, Left Early Access, or version 1.0.

**Release milestone**: An evidenced event in a game's release lifecycle, such as entering Early Access, Left Early Access, or version 1.0. A generic release date or current state alone does not establish a specific milestone.

**Full release**: A game's release outside Early Access, distinct from Left Early Access and a particular version number such as 1.0.

**Left Early Access**: An evidenced transition out of Early Access. It may be confirmed without a date, and it is not a version 1.0 claim.

**Version 1.0**: A milestone supported by explicit version 1.0 evidence. It is never inferred from the Main Released date, full release, or leaving Early Access.

**Early Access state**: Whether a game is currently in Early Access; this state is distinct from release milestones and dates. An explicit developer store description may establish the state or an undated exit, but not a transition date.

**Imprecise date**: A release date whose source omits part of the calendar detail; omitted components remain unknown rather than being invented.

**Release provenance**: The first-party release field that supplied the Main Released date.

**Activity timestamp**: A timestamp for news, updates, feeds, or transport and cache metadata; it describes activity or delivery, not a release milestone.

**Community icon**:
Steam's 1:1 square application icon, identified by its community icon hash and served from Steam's community CDN. Distinct from store capsule and header art.
_Avoid_: App icon, client icon, avatar

**Low-Quality Image Placeholder (LQIP)**:
A compact, precomputed inline base64 data URL generated from existing header artwork via Bun's native image processing, serving as an interim asset for the Sticky Game Header until a title's Community icon is ingested.
_Avoid_: Blurhash, thumbnail preview, image stub

**Sticky Game Header**:
A persistent, single-line sub-header docked immediately below the primary site navigation that displays core game identity and action links when scrolling past the main game details card.
_Avoid_: Floating bar, sticky title, mini navbar

**Period Peak**:
The highest recorded player count within a specific observation window (e.g. 24 hours, 7 days, 30 days). Distinct from All-Time Peak.

**All-Time Peak**:
The highest recorded player count for an application across all retained raw observations and durable rollups.

**Period Low**:
The lowest non-null recorded player count or price within a specific observation window.

**All-Time Low**:
The lowest recorded price for an application across its entire tracked pricing history.

**Chart Transition State**:
An active revalidation state during which existing period data remains visible with muted presentation while next-period data is fetched, preventing layout collapse.

**Tracking tier**:
A classification assigned to a tracked game (`fast`, `hourly`, `daily`) that governs its observation sampling frequency.
_Avoid_: Priority queue, poll interval, refresh tier

**Fast tier**:
The highest-frequency sampling tier, tracking the top 50 games on a 15-minute cadence.
_Avoid_: High priority, 10m tier, hot games

**Hourly tier**:
The secondary sampling tier, tracking games ranked 51–250 on a 60-minute cadence distributed across 4 quarter-hour slots.
_Avoid_: Medium tier, standard tier

**Daily tier**:
The baseline catalog sampling tier, tracking games ranked 251–1,000 once every 24 hours distributed across 96 quarter-hour slots.
_Avoid_: Low tier, cold tier, background tier

**Current Player Score**:
A 0–100 estimate of current Steam reviewer approval, informed by actual current and compatible historical player evidence. A small sample changes its evidence strength, not its observed approval. It is distinct from lifetime approval, a critic quality grade, and catalog rank.
_Avoid_: Living Game Score, meta score, composite rating

**Lifetime Approval**:
The proportion of positive Steam reviews in the compatible filtered lifetime review population. It describes lifetime reception, not the current post-update estimate.

**Confidence score**:
The conservative lifetime-approval measure used to order Top Rated All Time: the lower endpoint of a 95% Wilson interval. It is distinct from observed Lifetime Approval, Current Player Score, and a probability that a game is good.

**Reception Alignment**:
A direct comparison of a game's Current Player Score against published public critic aggregates (Metacritic score or OpenCritic tier). Disagreement describes reception differences and does not establish reviewer bias.

**Recent Reception**:
A comparison of Steam reviewer approval in the latest four completed weeks with the preceding eight weeks. It is distinct from Current Player Score, catalog rank, and evidence that a patch caused reception to change.

**Historical Player Evidence**:
Player reception preceding the current evidence window, distinct from the reviews within that window. It supplies context for estimating current approval rather than a separate critic contribution.

**Major Update Event**:
A Steam event classified by its publisher as a Major Update. It is a source-selected communication category, not independent proof of patch significance or build deployment.

**Score Anchor**:
The major-update event boundary used to separate current player evidence from earlier reception. It is distinct from the first complete evidence bucket available after that boundary.

**Sentiment History**:
The retained evolution of player reception across a game’s lifetime, including evidence no longer influencing its Current Player Score. Recorded scores and later reconstructions are distinct historical claims.

**Recorded Player Score**:
A Current Player Score retained as an immutable historical record from the evidence available at its observation time. Later source corrections do not change it.

**Reconstructed Player Score**:
An estimate for an earlier period calculated later from subsequently available evidence. It does not replace a Recorded Player Score.

**Review Population**:
The set of Steam reviews represented by an aggregate, distinguished by source, language, purchase origin, and filtering. Unknown filtering does not establish compatibility with another population.

**Reception collection eligibility**:
Whether the next scheduled collection should consider a catalog entity, based on current activity signals and freshness. Several signals make one entity eligible; they do not create separate jobs.

**Reception scoring eligibility**:
Whether an entity's own compatible Steam review population supports calculating a Current Player Score. At least 50 lifetime reviews are required; this is independent of player tracking and ranking eligibility.

**Unassessed reception**:
No successful Steam review summary has been collected for the entity.

**Insufficient reception evidence**:
A compatible Steam review summary was collected, but fewer than 50 lifetime reviews exist. The Current Player Score is undefined; this is successful collection, not a provider failure.

**Reception collection failure**:
An attempted provider request, score calculation, or persistence operation failed before reception collection completed successfully.

**Reception-active game**:
A scoring-eligible game prioritized for fresher collection because of recent release, lifecycle, Major Update, most-played-chart, or Steam review activity.

**Score Evidence Strength**:
The support available for a Current Player Score, including its review sample and historical context. It is distinct from the score itself and from leaderboard eligibility; a score of 100 does not imply strong evidence or certainty.

**Catalog Rank**:
An ordinal rank assigned to an eligible playable game on global or category leaderboards, gated by minimum evidence thresholds (e.g. 50 reviews for category boards, 250 reviews for global boards).

**Top Rated Now**:
Standings of full-release games ordered by Current Player Score, with eligibility based on actual reviews in a rolling 90-day window independent of the patch-sensitive scoring window. A Score Anchor does not reset eligibility, and historical-support weighting does not add qualifying reviews.

**Top Rated All Time**:
Standings of full-release games ordered by Confidence score, with raw Lifetime Approval presented separately. It is distinct from Current Player Score and uses actual lifetime review volume for eligibility. See [ADR 0014](docs/adr/0014-observed-evidence-and-lifetime-confidence.md).

**Catalog Facet**:
A source-identified genre, Steam feature, or community tag. The three classifications remain distinct even when their labels are identical.

**Media Observation**:
An independently checkable claim about a game, attributable to a particular outlet article. Its scope includes any build, release state, edition, or platform qualification that changes the claim’s meaning; a broader claim requires evidence supporting that broader scope.

**Discovery Trait**:
A characteristic of a game supported by attributed media coverage, organized within a descriptive category. It describes what the game offers rather than assigning a quality score.

**Media Discovery Tag**:
A shared, normalized label for a coverage-supported game characteristic, used to find games with that characteristic. A game matches the label only when its **Media Observations** support the wording as displayed, including any material qualification. Its wording is independent of the game summary, and it is distinct from a Steam Catalog Facet.

**Gameplay tag**:
A Steam community tag (a Catalog Facet) that the project classifies as describing genre, viewpoint or mechanics. Only gameplay tags count toward Gameplay & systems matches, weighted by their share of the game's votes and their rarity across Steam. It is distinct from a **Media Discovery Tag**, which comes from coverage. See [ADR 0023](docs/adr/0023-gameplay-matches-from-steam-community-tags.md).

**Monthly Score Comparison**:
An earlier score comparison for the games eligible in a selected catalog group now. It may use a Reconstructed Player Score when no Recorded Player Score exists; missing historical evidence remains missing, and the comparison does not assert that the same games were eligible then.

**Published Reception**:
A disposable, complete set of derived reception values evaluated together for catalog standings and Monthly Score Comparisons. Its evaluation time describes eligibility assessment, not a new review response or a Recorded Player Score. Source observations and evidence timestamps remain authoritative. See [ADR 0015](docs/adr/0015-published-reception-read-model.md), alongside the eligibility rules in [ADR 0008](docs/adr/0008-independent-reception-ranking-eligibility.md), historical preference in [ADR 0009](docs/adr/0009-retrospective-player-score-history.md), and formula/provenance rules in [ADR 0014](docs/adr/0014-observed-evidence-and-lifetime-confidence.md).

**Score Event Reader**:
A temporary in-card view docked within the game reception container that renders an extracted readable representation of a selected Steam event or patch announcement, with a close control that restores the primary reception view.
_Avoid_: News modal, news popup, article sheet, milestone drawer

**Linked Range Synchronization**:
The coordinated update of the observation window across Player History and Score History driven by the shared `range` URL search parameter, while Price History retains an independent `pricerange` parameter.
_Avoid_: Global zoom, shared timescale, unified period selector

## Media discovery

Terms for media discovery, which runs as automatic media ingestion for enrolled games. The source rules are the experiment specification ([#51](https://github.com/phenome/vaporstats/issues/51)) and its shared-limits slice ([#66](https://github.com/phenome/vaporstats/issues/66)); automatic operation is specified in [#71](https://github.com/phenome/vaporstats/issues/71) and recorded in [ADR 0019](docs/adr/0019-automatic-daily-media-run.md).

**Outlet**:
One of the six selected English-language gaming publications: IGN, Eurogamer, GameSpot, PC Gamer, Kotaku, and GamesRadar+. An access shortfall is reported, never filled by replacing an outlet.
_Avoid_: Source, site, publisher, provider

**Search provider**:
The service that finds candidate article URLs on an outlet's domain (Tavily, free-only). It is never an outlet: its responses say nothing about an outlet's access, and its failures never count against one.
_Avoid_: Search outlet, discovery source

**Outlet denial**:
An access refusal (HTTP 401 or 403) an outlet returns to its own article fetch. It is permanent across every assessment pass and stage, keeps its original reason, and nothing may bypass it or retrieve the outlet's articles indirectly. An extraction of an article on a denied outlet is refused as `outlet_denied` rather than waiting, so its game's Overview and embeddings are rebuilt from the other articles (2026-11-18, [#80](https://github.com/phenome/vaporstats/issues/80)).
_Avoid_: Block, ban, outlet failure

**Outlet day stop**:
An outlet closed for the rest of a UTC day because it reached its daily attempt cap (30 attempts shared by every pass, stage, and run, counting the searches, fetches, redirects, and failures it served; 30 is the project's own default and the `MEDIA_OUTLET_DAILY_ATTEMPTS` setting replaces it) or returned a rate limit (HTTP 429) to an article fetch. It reopens on the next UTC day and is distinct from an Outlet denial. Within the cap, Preview pass occurrences have a daily share of their own (see Preview pass occurrence); a preview query that meets it is held like an Outlet day stop for that outlet's previews only, with the reason `preview_daily_share`, and the outlet stays open to every other pass and stage. An attempt a restart interrupted still counts: a discovery fetch so interrupted is never sent again, while a processing fetch is sent again, once per restart, because article text is never retained. For the same reason, each automatic resend of an uncertain extraction fetches its article again, and that fetch counts too (2026-11-18, [#80](https://github.com/phenome/vaporstats/issues/80)).
_Avoid_: Outlet throttle, outlet cooldown

**Provider stop**:
A run's stop with a `tavily_*` reason after a Search provider failure. Causes include any non-2xx HTTP response (including Tavily's HTTP 432 plan or key limit), a network error, exhausted free credits, and a missing key. The outlet keeps its daily attempt allowance and access state. The unserved query remains due for a later Daily media run.
_Avoid_: Outlet denial, outlet rate limit, search denial

**Media watchlist**:
The single list of playable root games selected for media discovery. A watch covers the root and its eligible DLC and expansions, including children added later. Each entity has its own evidence and follows the rules for its own release status. A watch can enroll a released root for review coverage regardless of when it released. Unwatching ends preview searches and keeps evidence and review coverage.
_Avoid_: Preview list, DLC watch

**Preview pass occurrence**:
One scheduled round of discovery for a watched entity before release. Each outlet can receive one query per occurrence. A newly due occurrence supersedes pending queries and inherits the oldest pending due time. In the Daily media run, due preview queries precede assessment queries, within two shares. Daily: preview-pass discovery attempts on an outlet (searches, fetches, redirects, and failures) may use 10% of its daily attempt cap per UTC day, rounded down and at least 1 (20 of 200, 3 of 30); a preview query that meets it waits for the next UTC day and never holds the outlet's assessment queries. Processing fetches of admitted preview articles count toward the daily share but are never held by it. Monthly: preview searches may use 10% of the Search provider's plan limit for the UTC month (100 of 1,000), needing only a remaining credit. Beyond that share, previews are deferred until the next UTC month when the remaining free credits, minus those reserved for assessment queries due by the month's end, are fewer than the pending preview queries. A deferral recorded for the month holds nothing while previews are within their share. See [ADR 0022](docs/adr/0022-preview-admission-and-preview-share.md).
_Avoid_: Preview retry, preview assessment

**Preview admission**:
What a Preview pass occurrence accepts: any usable coverage whose subject is the exact entity, unless it is a review (left for the released-game flow), patch or update notes or a roadmap, a guide or walkthrough, a roundup, list, ranking, comparison, or other multi-game piece, review-related news, or developer-authored. No preview or announcement wording is needed. It is a preview when its title says "preview", it shows explicit hands-on evidence, or it carries its outlet's own preview marker, even beside an announcement word; an announcement when its title has an announcement word and none of those; and a preview otherwise. It is hands-on only on explicit hands-on evidence, never on an outlet's preview marker. Its subject rules are the preview pass's own: a root whose name has a subtitle (such as "Warlock: Dungeons & Dragons") also has a short name ("Warlock") that identifies it only when the article body names it in full, the word does not head another title (as in "Dune: Spice Wars" or "Marvel's Spider-Man 2"), and no other loaded root shares it; and when the title or lead names more than one enrolled game family, the subject is the family named first in the title and most often in the body, or the article is rejected when those disagree or tie or when the title joins the two names as a co-title ("X & Y", "X, Y", "X vs Y"). Assessment passes never use short names or this multi-family rule. See [ADR 0022](docs/adr/0022-preview-admission-and-preview-share.md).
_Avoid_: Preview qualification, hands-on requirement

**Preview ceiling**:
The lifetime limit of 15 articles admitted through preview occurrences for an exact entity, including retired articles. The assessment ceiling applies independently.
_Avoid_: Shared article budget

**Assessment pass**:
One of two review discovery rounds over the same outlets for each enrolled entity, which the Daily media run searches when they are due: the **initial** pass collects each outlet's earliest qualifying assessment found, and the **later** pass collects later assessments from the outlets with an accepted initial article for the entity. Each pass issues at most one query per entity and outlet, with no reformulation. An entity's one later pass is due once every outlet's initial query has completed or met an Outlet denial, and, except for the experiment games, once its Main Released date is at least 90 days old. When a watched entity becomes released without a precise date, assessment scheduling uses the first UTC date it was observed as released. A later article needs a URL new to the entity; a dated one must be published after that outlet's dated initial articles, and an undated one keeps its unknown date. An undated initial article imposes no constraint, and the order between it and a later article stays unknown. A later article keeps its own URL and dates but is that outlet's follow-up, not an additional outlet endorsement. The 15-article assessment ceiling per exact entity is shared across its initial and later passes. Per-outlet attempt caps, query bounds, Outlet denials, and Outlet day stops also apply to Preview pass occurrences; neither a new run nor a new pass renews them. An article qualifies for an assessment pass only when its title names the entity by a full alias and neither its title nor its lead names another enrolled game family; short names and the multi-family rule of Preview admission do not apply. No total across entities applies. See [ADR 0020](docs/adr/0020-later-assessment-pass.md).
_Avoid_: Phase, round, stage

**Authorized affected set**:
The corrections and reprocessing mechanism: the media sources, by source id, that a correction set is explicitly authorized to refetch and reprocess in addition to sources new to processing. Regular work never needs it: accepted sources of enrolled entities enter the Paid-work queue without an authorization. It is fixed when the run is authorized, may be empty, and must belong to the run's eligible games. Sources outside it keep their outputs without a fetch or paid work. Within it, paid re-extraction happens only when an article's cleaned content changes; a metadata, cleanup, model, or configuration version change alone keeps the active output. A game with at least one source in the set receives Overview and embedding work when its Overview or embedding is missing, failed, or refused, even when none of its content changed; a game outside the set receives that work only when the run changed its contributions. For that work, a definite refusal, such as input over the token cap, is final for the run that made it, while a transient failure, such as a token count that throws, stays in the Paid-work queue and is retried with backoff. Optional improvements and catalog-wide rewrites never run outside it.
_Avoid_: Backfill scope, whole catalog

**Media enrollment**:
The durable record that an exact entity takes part in automatic media ingestion: the entity, the reason it was first enrolled under (`experiment`, `new_release`, or `watchlist`), and its enrollment time. An entity has one enrollment, and it is never removed automatically. An enrolled root's discovery targets are the root and its eligible DLC and expansions, each with its own ceiling and queries. A first watch enrolls the root with reason `watchlist` and preserves any earlier enrollment reason. The three games of the media experiment (Cyberpunk 2077, Baldur's Gate 3, and Hades II) are enrolled with reason `experiment` by the first Daily media run, and their existing progress and outputs carry over unchanged.
_Avoid_: Subscription, tracked game

**Enrollment start date**:
The UTC date of the first Daily media run while automatic media ingestion is enabled. The application records it durably at that moment, never in a migration, and never moves it. Newly released games are measured against it, so games released before it are not enrolled automatically.

**Newly released game**:
An eligible, playable root game already in the Steam catalog, with released status and a precise [Main Released date](docs/adr/0003-steam-release-date-semantics.md) between the Enrollment start date and the current UTC date, inclusive. Accessory listings are excluded. The Daily media run enrolls the game the first time its catalog data meets these conditions. Its initial assessment is due seven days after Main Released. A date correction before the initial pass moves that due date.

**Daily media run**:
The once-per-UTC-day start of media discovery, in the first ingestion tick at or after 06:00 UTC, sharing the daily credit check's durable checkpoint. In order, it records the Enrollment start date and enrollments, runs the daily credit checks, then starts one scheduled discovery run. Due Preview pass occurrences precede Assessment passes, within the previews' daily share of each outlet and monthly share of search credits, so assessment queries on an outlet still run on a day its preview share is used. Each group runs oldest due time first and then by entity. After downtime it catches up once on that UTC day, and a missed earlier day is never made up. A scheduled discovery run interrupted by a restart resumes in a later tick on the same UTC day; ticks never start searches outside the Daily media run. It happens only while the `MEDIA_AUTOMATIC_INGESTION` server switch is `true`; while it is off, ticks only poll work already submitted to a provider, and queued work and due passes are kept.
_Avoid_: Daily cycle, media cron, collection pass

**Paid-work queue**:
The durable set of extraction, Overview synthesis, and embedding items waiting for a paid provider, kept in the paid-job ledger. Extraction and synthesis items wait for OpenRouter, embedding items for Gemini. Each item records its entity, stage, input identity, enqueue time, attempt count, next attempt time, provider, and status. Each tick, every active provider takes items in rounds across entities, ordered by each entity's last turn and then its oldest waiting item, so no entity holds another back and every entity with ready work takes a turn within a bounded number of ticks; a tick stops taking items at its bound on items or elapsed time. A waiting item holds no article text. A game's embedding work waits while its Overview rebuild is queued or waiting, so no embedding is submitted for an Overview about to be replaced (2026-11-18, [#80](https://github.com/phenome/vaporstats/issues/80)). Spending is limited only by the provider's own credit limit; recorded cost is for reporting. See [ADR 0017](docs/adr/0017-provider-credit-pauses.md) and [ADR 0018](docs/adr/0018-openrouter-text-generation.md).
_Avoid_: Budget, reservation, job queue service

**Startup recheck**:
The check that every paused provider gets on the first ingestion tick after the application starts, so a deployed fix for a configuration pause takes effect without waiting for 06:00 UTC. It is the check the daily credit check runs: OpenRouter's current-key check, and for Gemini, which has no credit endpoint, lifting every pause but a missing key's so its next submission probes credit. A pause whose cause is gone lifts; otherwise it stays. It runs no Daily media run and never records or moves the daily checkpoint, and each item's client-error count is unchanged. When the daily credit check is due on that tick, the daily check covers it. Added 2026-11-18.
_Avoid_: Daily check, restart reset

**Credit pause**:
A paid provider's stop after it reports exhausted credit or quota, such as Gemini's depleted Prepay credits or an exceeded spending cap, or OpenRouter's exhausted key limit, account credits, guardrail budget, or workspace budget. Every queued item for that provider stays queued, with no attempt counted and nothing failed, until the daily credit check at or after 06:00 UTC lifts the pause: for OpenRouter only when its current-key check finds credit, for Gemini by probing with the next submission. The first ingestion tick after the application starts also runs that check for every paused provider (see Startup recheck). It is a paid-provider state: distinct from a Provider stop, which stops a discovery run on a Search provider failure, and from an Outlet denial or Outlet day stop, which concern an outlet's own access.
_Avoid_: Budget stop, allowance refusal, Provider stop

**Uncertain item**:
A Paid-work queue item whose request reached, or may have reached, its provider without a recorded answer: a request that timed out or lost its connection after it was sent, one whose provider accepted it and then failed or timed out, one found in flight after a restart, or a Gemini batch the provider accepted and then ended as failed with a generic error. It returns to the Paid-work queue and is resent automatically under the transient backoff and Credit pauses. Its third uncertain outcome for one input identity without a definite outcome (a success, a refusal or a stale answer) between them ends it as `uncertain_exhausted`; a transient failure, a Credit pause or a configuration pause between them does not end the streak. A new input identity starts a fresh streak, but an item's sixth uncertain outcome across all its input identities also ends it as `uncertain_exhausted`. From then on only a correction set resends it. Every attempt keeps its own provider identifiers, usage and cost, and reported cost sums all of them. It is reported in the uncertain count while it waits to be resent or has ended `uncertain_exhausted`. A request that failed before it was fully sent is transient instead. Amended 2026-11-18 by [#80](https://github.com/phenome/vaporstats/issues/80): uncertain items were previously never resent automatically.
_Avoid_: Failed item, lost item

**Unrecognized client error**:
A 4xx response that a paid provider's classifier does not recognize. It is a configuration problem on the project side: it pauses that provider with reason `unrecognized_client_error` until the next daily credit check or Startup recheck, keeps the queue intact, and never refuses an item. The item that triggered it also counts a failure and backs off like a transient failure, and the daily Gemini probe skips items in backoff, so other entities' items go first once the pause lifts. The third such pause one item triggers for one input identity ends it as `client_error_exhausted`, which is not a refusal: only a correction set resends it, and it triggers no more pauses. Refusal is limited to the documented item-specific classes: content and moderation refusals, input over the cap, invalid output, and a documented invalid-request shape tied to the item. Added 2026-11-18 by [#80](https://github.com/phenome/vaporstats/issues/80).
_Avoid_: Refusal, invalid request

**Cut-off answer**:
An OpenRouter answer that ended at its output cap, with finish reason `length` or a native `max_tokens`, so its output is incomplete. The cap is the project's configuration, so the answer is never judged as the item's output and never refuses the item: it pauses OpenRouter with reason `output_truncated` until the next daily credit check or Startup recheck, records the answer's usage and cost, and backs the item off like an Unrecognized client error. The two share one per-item count, so the third of either, mixed, for one input identity ends the item as `client_error_exhausted`. Reasoning tokens count against the output cap, so each text request sets its reasoning effort and a cap that leaves room for its whole answer ([ADR 0018](docs/adr/0018-openrouter-text-generation.md), amended 2026-11-18).
_Avoid_: Invalid output, truncation refusal

**Item error**:
An unexpected exception while one Paid-work queue item is taken or polled, or while one discovery candidate is fetched and checked: one that no classifier anticipates, such as a defect in handling an article. It is caught at that item's boundary, so the tick's other items and candidates still progress. A waiting item records `item_error` with the bounded reason and backs off like a transient failure; it shares the per-item count of Unrecognized client errors and Cut-off answers, so the third of any of them, mixed, for one input identity ends it as `client_error_exhausted`. It pauses no provider. An item in flight or submitted may have reached its provider, so it becomes an Uncertain item instead. A candidate records `candidate_error` with the reason on its outlet attempt and is skipped; its query moves past it, so it is never fetched again. Added 2026-11-18 after an article with no root element ended every ingestion tick.
_Avoid_: Crash, failed item

**Media error**:
An exception that reaches the media boundary of an ingestion tick from the Daily media run, discovery, the Paid-work queue or a credit check. It is logged as a `media_error` event and reported as `mediaError` on a completed tick, with the media work recorded before it; every non-media part of the tick still runs and reports. Added 2026-11-18.
