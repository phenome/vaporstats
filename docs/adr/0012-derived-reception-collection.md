# Derive reception collection independently from player tracking

VaporStats derives each scheduled reception candidate set from catalog eligibility, persisted activity signals, freshness, and prior evidence rather than treating player tracking rows or durable jobs as the queue. Every admitted eligible entity receives a cheap Steam review-summary assessment; compatible populations with at least 50 lifetime reviews may produce Current Player Scores, while smaller populations remain successful but insufficient evidence until a later catalog activity signal. Multiple signals collapse into one candidate, ordinary failures remain naturally eligible and wait their turn again from the time they failed, and a successful collection clears the entity’s minimal failure streak.

SQLite remains authoritative for reception evidence, checkpoints, and the four-field failure streak required for fair ordering. Server-only Markdown snapshots expose the current queue and active failures, while a bounded JSONL tail records the latest 50 cron summaries. This rejects a generic job framework, traffic-driven scheduling, and title-specific retry policy: the existing cron performs bounded work, rate limits stop the pass, and later crons reconsider eligible failures.

## Sharing a pass

Scored games come due faster than collection can refresh them: about 2,400 active games every day and 2,500 inactive ones every week, against about 1,050 games a day. A strict order therefore starves whichever group comes second. Each pass keeps 7 of its 11 places for games with a score and 4 for games without one, and either group takes the places the other leaves empty.

Among scored games, a new activity signal goes first; the rest are ordered by how many refresh intervals they have waited, so active games are refreshed about seven times as often as inactive ones and both keep moving. Among games without a score, active released games go first, then other released games, then unreleased games, which have no reviews to score yet.

## Detecting a stopped collection

Ordinary failures stay eligible for later crons, so a retired or changed Steam endpoint fails every request without stopping the scheduler. `/api/status/review-collection` reports whether each review source still produces stored evidence. Every pass requests totals, so totals are stale after 24 hours without one. Histograms are requested only for games with enough reviews, and a queue of new games can hold none for days, so they are stale only when at least five games needed one in the last 24 hours and none was stored. One game is enough when fewer than 500 games were assessed: a rate limit ends the pass without recording a failure, so a single game can hold back the whole queue. The `Review collection alert` workflow reads the status every 6 hours, opens one issue per stale source and a different one when the status cannot be read, and closes each on recovery.
