# Action scrutiny design

The library returns an advisory level and a list of weighted reasons. The result type and README say that callers may use it only to add verification. The core uses no clock, network, persistent storage, runtime dependencies, or trained models. Node, browsers, and Cloudflare Workers share the same TypeScript implementation.

## API and data

`summarize(summary, event)` returns a new, versioned summary. `assess(event, summary, policy, extraSignals?)` scores an event against prior history. `replay(events, policy)` assesses each event before learning from it and counts levels and reason codes. Events use integer Unix milliseconds and an IANA time zone. Inputs arrive in chronological order, with ties processed in input order. Invalid input or a corrupt summary throws. Callers map errors to `unusual` and add their usual verification for that level.

Events carry an action and outcome, optional target, device, coarse place, tags, and an optional event ID for precise withdrawal. Categorical fields accept bounded tokens, including caller-provided hashes. Use opaque identifiers for private values. The summary stores only the tokens needed for scoring, numeric timestamps, local time buckets, and bounded bookkeeping. It discards tags and has no fields for coordinates or free text.

## History and scoring

- Keep two bounded stores. A recent ledger records attempts for rate, burst, refusals, and device sequence checks. A separate baseline retains up to 60 UTC days of accepted samples, capped per day and limited to one sample per action in any rolling 24 hours. A burst has limited influence on the baseline even if it fills the recent ledger. Refused events inform risk only. Disputed events are excluded from learning and scoring.
- `removeDisputed(summary, event)` removes retained copies from both stores using the event ID when supplied and matching event fields otherwise. `summarize` also accepts a disputed event as a withdrawal. Removing evidence can leave the summary sparse. Callers can rebuild by replaying their corrected history if they need to recover samples previously skipped or evicted.
- Check whether the action, target, device, place, or selected combinations have appeared in the retained baseline. Use `Intl.DateTimeFormat` to derive local weekdays and hours, and compare hours on a circular 24-hour scale. Use elapsed UTC time for rates and gaps so a daylight-saving transition cannot create a burst or hide a gap. Local buckets depend on the host's time-zone data.
- Use baseline counts and simple thresholds for hour and weekday rarity, short-window rates, time since the previous accepted use, recent refusals, and a sensitive action from a recently introduced device. Per-action policy can adjust expectations for rare actions and tune relevant thresholds. Each reason describes the observed evidence. Nonnegative reason weights and ordered thresholds produce the level. Caller-supplied signals can raise the level when history is sufficient. With insufficient history the result is always `unusual`, with the reason `not enough history`.

The README will cover bounded-history trade-offs, an attacker who imitates established behaviour, and coercion during normal hours. Tests will cover midnight, both daylight-saving transitions, cold start, poisoning, withdrawal, replay, and the property that adding a signal never lowers the level. CI will build and test the library on Node. All examples and fixtures will be made up.
