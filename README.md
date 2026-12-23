# not-like-me

Compare a proposed action with a user's recent behaviour and get an advisory level with weighted reasons. Use the result only to add verification. The library never grants access or approves an action. Keep the application's authorization and existing verification in place at every level, including `ordinary`.

The TypeScript library ships as ES modules for Node, Cloudflare Workers, and modern browsers. It has zero runtime dependencies. All time comes from the caller. The library retains no state, reads no clock, and makes no network calls.

**[Open the interactive guide and playground](https://curtcox.github.io/not-like-me/)** to assess fictional actions, edit the history and policy, and replay the results. Save a draft in your browser or transfer the complete scenario with a share link or JSON file. The demo uses [Fragment Kit](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments) for scenario storage and transfer. Use made-up data in anything you share.

**[Follow the baseline walkthrough](https://curtcox.github.io/not-like-me/#walkthrough)** to see how a preserved original request sequence blocks a retry with reissued metadata and a mistaken journal row, while genuine new requests still teach the baseline. The final step shows what happens when the trusted request store also treats the retry as new. Use **Copy step link** to reopen the same step in another browser.

## At a glance

| Question | Answer |
| --- | --- |
| **Who?** | Developers who have per-user action history and an existing verification flow. |
| **What?** | An advisory assessment of `ordinary`, `unusual`, or `alarming` with weighted reasons. Use it to add verification only. |
| **When?** | Assess before proceeding with a sensitive action such as `example:report:delete`. Replay historical attempts before enabling a policy. |
| **Where?** | In Node, Cloudflare Workers, or a modern browser. Your app owns the per-user summaries and supplies timestamps and time zones. |
| **Why?** | An unusual device, hour, or burst can warrant more verification even when the app's existing authorization rules allow the action. |
| **How?** | Assess the proposal, add verification for its level, then record the outcome. Confirm genuinely new accepted attempts with evidence from your independent operation journal to build the baseline. Treat errors and cold starts as `unusual`. |

## Use it

Clone the repository, run `npm ci` and `npm run build`, then depend on the checkout with a local file dependency or import the compiled modules. Browser code without a bundler can import `dist/index.js` over HTTP alongside the other emitted modules. The package is private to prevent accidental npm publication.

```ts
import { assess, confirmOperation, registerOperation, summarize } from "not-like-me";
import type { Event, Level, Policy } from "not-like-me";

const earlier = {
  action: "example:report:view",
  target: "report-amber",
  id: "event-violet",
  attempt: { sequence: 101, generation: 0, id: "event-violet" },
  time: Date.parse("2026-01-05T15:30:00Z"),
  timeZone: "America/New_York",
  deviceId: "device-fern",
  place: "region-indigo",
  outcome: "accepted",
} satisfies Event;
// The original request carries this value independently of the idempotency record.
const requestSequence = 17;
// Loaded from the application's first-write idempotency record.
const original = { sequence: 1, attempt: earlier.attempt, time: earlier.time };
const registered = registerOperation(undefined, original, requestSequence);
const observed = summarize(registered, earlier);
// Represents the original observation loaded from a trusted operation journal.
const evidence = { sequence: 501, event: earlier };
const summary = confirmOperation(observed, original, requestSequence, evidence);

const attempt: Event = {
  ...earlier,
  action: "example:report:delete",
  id: "event-lilac",
  attempt: { sequence: 102, generation: 0, id: "event-lilac" },
  time: Date.parse("2026-01-06T15:30:00Z"),
};
const policy: Policy = {
  actions: {
    "example:report:delete": {
      sensitive: true,
      weights: { first_action_target: 0 },
    },
  },
};

let level: Level;
try {
  const result = assess(attempt, summary, policy);
  level = result.level;
  // result.reasons contains { code, text, weight } entries.
} catch {
  level = "unusual";
}
// Add the application's verification for level alongside its existing checks.
```

Assess before recording the attempt. The candidate's accepted or refused outcome has no effect on its score. Once the actual outcome is known, use `summarize(summary, { ...attempt, outcome })` and persist the returned summary. Intake records recent risk evidence. Keep one summary per user and serialize updates for that user. A fresh user starts with `undefined`. Pass new attempts in increasing receipt sequence and chronological timestamp order. Dispute markers may refer back to an earlier attempt.

### Attempt receipts

At actual origination, record an `attempt` receipt in the application's trusted attempt log. It contains a positive, strictly increasing per-user `sequence`, the original `generation`, and the original stable `id` if one was assigned. Keep the sequence increasing across rotations. Allocate the receipt only when creating a new operation record and reuse that record on retries and disputes. In particular, issuing a new `eventIdentity` must leave the original receipt intact.

The library compares the event identity with the receipt and remembers the highest consumed sequence in `summary.attemptThrough`. An identity mismatch yields `unverified_attempt`. A receipt at or below the watermark adds no new attempt evidence, even after the original row or withdrawal disappears. A dispute with a receipt can withdraw its original row even if the event identity was reissued.

### Learning from new operations

Give each genuine request a positive, increasing per-user `requestSequence` before the backend creates any operation or idempotency record. For example, a trusted request producer can reserve the sequence when it creates the original request and persist it in the request envelope. Retries resend that original value. Read it from the validated request envelope, independent of the backend operation record. Serialize request registration per user. An out-of-order request with a sequence at or below the watermark cannot teach the baseline.

Keep a durable backend idempotency record for each operation. On first creation, atomically assign its own increasing per-user operation `sequence` and persist the original attempt receipt and timestamp. Keep both sequences increasing across withdrawal-generation rotations.

1. Call `registerOperation(summary, original, requestSequence)` before recording the first attempt. This binds both sequences to that attempt. An already consumed request sequence cannot register a replacement backend record, even if that record has a fresh operation sequence.
2. Record the attempt and its actual outcome with `summarize`. Intake by itself adds only recent risk evidence.
3. After the operation succeeds, load its original observation from a trusted operation journal and call `confirmOperation(summary, original, requestSequence, evidence)`. The evidence contains the original event and an increasing per-user journal `sequence`. The journal is independent of the request producer and idempotency-record creation. Its source assigns a position to the underlying operation and returns the same row on retries.

Confirmation compares the journal observation with the retained original receipt, outcome, timestamp, and scoring fields. It consumes a matching journal position at most once, including when the sampling limits skip the observation. Positions at or below the journal watermark stay blocked across expiry, disputes, and rotation. Process journal confirmations in increasing position order and serialize all summary updates per user. Up to 128 pending bindings are retained and expire after seven days against the summary's timestamp watermark or on rotation. A fresh summary can move beyond cold start as enough genuine samples accumulate.

If a retry gets a new request sequence, idempotency record, event identity, and receipt, its original journal row still cannot confirm the reminted attempt. If the trusted journal creates a second operation with a new position and matching reminted evidence, the library receives the same inputs as it would for a genuinely new operation. The application owns the journal's authority and must protect its first observation.

To tolerate both a producer reissuing metadata and a mistaken journal record, allocate the `requestSequence` at a trusted boundary before either system handles the request. For example, persist it alongside the original intent in a per-user request store and carry a reference to that record in a validated retry envelope. Resolve the reference on each delivery and supply the stored sequence to both `registerOperation` and `confirmOperation`. A retry keeps the original sequence even if every downstream identifier changes. Only allocate a higher sequence when the trusted boundary establishes a new request. If a retry reference is missing, expired, or unknown, skip baseline admission unless that boundary can recover the original record. If every trusted source presents the retry as a new request, the library has no evidence to distinguish it from a genuine one.

## Public API

| Function | Result |
| --- | --- |
| `createEventIdentity(generation, id)` | Encodes a generation and stable ID. Create once when the event originates and persist the result. |
| `registerOperation(summary, original, requestSequence)` | Reserves the request and operation sequences and binds them to the original receipt and timestamp. Use `undefined` for a genuinely new user. |
| `summarize(summary, event)` | A new, bounded summary with the recent attempt recorded or disputed evidence withdrawn. |
| `confirmOperation(summary, original, requestSequence, evidence)` | Admits a retained accepted first attempt when it matches a new journal position and the sampling rules allow. |
| `confirmBaseline(summary, attemptReceipt)` | Deprecated compatibility function. Validates inputs and upgrades the summary without adding baseline evidence. |
| `assess(event, summary, policy, extraSignals?)` | `{ level, reasons }`, with level `ordinary`, `unusual`, or `alarming`. A disputed candidate is always `unusual`. |
| `removeDisputed(summary, event)` | A new summary with matching evidence withdrawn. Supports older disputed events without moving the timestamp watermark. |
| `advanceAttemptWatermark(summary, sequence)` | Migrates a legacy summary or raises the receipt watermark using a sequence from the application's attempt log. |
| `advanceOperationWatermark(summary, sequence)` | Initializes or raises the operation watermark from the application's idempotency records. Raising it discards pending bindings. |
| `advanceRequestWatermark(summary, sequence)` | Initializes or raises the request watermark from the trusted request source. Raising it discards pending bindings. |
| `advanceEvidenceWatermark(summary, sequence)` | Initializes or raises the evidence watermark from the trusted operation journal. |
| `withdrawalFilterStatus(summary)` | `{ generation, bitsSet, bitCount, saturated }` for monitoring withdrawal filter occupancy. |
| `rotateWithdrawalGeneration(summary)` | A new summary that opens the next generation for new attempts and retires previous generations. |
| `replay(events, policy)` | `{ levels, reasons }` counting each level and reason code. Scores each attempt against its prior history. |
| `replayWithSummary(events, policy)` | `{ report, summary }` from the same replay pass. The summary is `undefined` if replay produced no retained history. |

Use `{}` for the default policy. Events require `action`, `time` (integer Unix milliseconds), `timeZone` (IANA name such as `UTC`), and `outcome` (`accepted`, `refused`, or `disputed`). Recording and replay also require the original `attempt` receipt. Optional fields include `target`, `deviceId`, `place` (a coarse region label), `eventIdentity`, and up to 32 `tags`. Generation-zero events can still use a legacy `id` or omit the ID. Categorical fields are case-sensitive tokens of 1–128 ASCII letters, digits, or characters from `:_./=+-`. Use opaque or caller-hashed identifiers for private values. Coordinates and free text have no fields in the summary. Tags and raw zone names are discarded.

**Bad input or a corrupt summary throws. Callers must treat an error as `unusual` and add that level's verification.** Store the summary as JSON and pass it back without editing it. Versions 1–9 remain readable. Writes emit version 10 and carry forward existing baseline samples. Version 8 pending bindings are discarded because they lack a request sequence. Use `removeDisputed` to withdraw known affected samples.

At cutover, use the highest sequence already issued by each source. Versions 1–4 require `advanceAttemptWatermark` before mutation. Versions 1–7 also require `advanceOperationWatermark` before registering operations. Versions 1–8 require `advanceRequestWatermark` before registration. Versions 1–9 require `advanceEvidenceWatermark` before confirmation. If introducing a sequence at cutover, initialize its watermark at zero and issue values only for genuinely new items in that source.

Give events unique IDs within each user's history and reuse the same ID for retries. A retry of a retained ID adds no evidence. Withdrawal removes all rows matching the ID. Without an ID, withdrawal removes every retained ID-less row matching the timestamp, action, target, device, place, and derived local hour and weekday. To withdraw an older event, pass the original event to `removeDisputed` or pass it with `outcome: "disputed"` to `summarize`. Either form preserves the existing timestamp watermark for an older event.

The summary keeps up to 128 exact withdrawal records in its active generation. Exact ID records expire after 60 UTC dates, while a 16,384-bit Bloom filter continues to recognize withdrawn IDs in that generation. A retry with the same ID adds no evidence even when submitted with a newer timestamp. Exact matches assess as `unusual` with `disputed_event`. Bloom filter matches assess as `unusual` with `possible_disputed_event` and stay out of both ledgers. The filter can match unrelated IDs, and once every bit is set it matches every ID.

Exact ID-less withdrawal records expire when the watermark advances because attempts at older timestamps already fail chronology. If the exact record cap evicts an ID-less withdrawal, the summary excludes all ID-less attempts at that timestamp and reports `possible_disputed_event` when they are assessed. Use stable IDs when retries can arrive with changed timestamps or fields. Keep disputes in the application's source history for rebuilding summaries or restoring withdrawals missing from older versions.

### Recovering from a full filter

Monitor `withdrawalFilterStatus(summary)` and use `rotateWithdrawalGeneration(summary)` to start a fresh filter before false positives interfere with recording recent attempts. Rotation preserves the retained baseline, recent attempts, and sequence watermarks. It discards pending bindings and retires earlier generations. An older dispute can still remove retained evidence from its own generation. An origin ahead of the active generation throws.

On a newly originated attempt, assign a unique opaque ID and persist `eventIdentity: createEventIdentity(summary.generation, "event-amber")`. Use trusted application data and serialize assignment with rotation. Copy the persisted identity unchanged for retries and disputes. The embedded ID and generation take precedence over the legacy `id`, `generation`, and `originGeneration` fields. The encoding binds the two values and relies on the application to protect the identity from replacement. Generating a new identity for a stale retry makes it appear to be a different event.

A bound identity is required to record an attempt in a positive generation. A positive legacy stamp in either `generation` or `originGeneration` alone yields `unusual` with `unverified_event_generation` and adds no evidence. Migrate legacy positive-generation records using their original persisted ID and generation. An older event that was stored before receipts can still be withdrawn with `removeDisputed` if its original identity or ID-less fields match retained legacy evidence.

`replay` starts with an empty baseline and counts assessments in processing order. Include `{ type: "register_operation", operation: original, requestSequence }` before the first attempt, `{ type: "confirm_operation", operation: original, requestSequence, evidence }` at confirmation, and `{ type: "rotate_withdrawal_generation" }` at each rotation. Legacy confirmation markers without journal evidence and registration markers without a request sequence are validated and ignored. Disputes and control records do not increment counts. Replay skips suppressed attempts, and a later dispute leaves earlier tally entries intact.

## Scoring and policy

The baseline holds the most recent 60 UTC dates, up to 16 accepted samples per date and one sample per action in any rolling 24 hours. The recent ledger holds the latest 128 attempts within seven elapsed days. If its capacity limit evicts evidence from the prior 24 hours, the level stays at least `unusual` with `recent_history_truncated` when there is sufficient baseline history. A refusal contributes to risk signals only. Cold history stays `unusual` with the reason `not enough history`, even with extra signals.

The rules look for first appearances of an action, target, device, or place and of action–target, action–device, action–place, and device–place pairs. “First” means absent from the retained baseline. Hour comparisons wrap at midnight and weekday comparisons use the event's local calendar. Local buckets use the host's IANA time-zone data. Rate, burst, and gap checks use elapsed time, including across daylight-saving transitions.

| Policy field | Default |
| --- | --- |
| `minHistoryDays` | 5 UTC dates with accepted baseline samples |
| `unusualThreshold`, `alarmingThreshold` | 3 and 10, compared inclusively against the sum of reason weights |
| `minTimeSamples`, `hourTolerance`, `minTimeShare` | At least 4 samples of this action before testing local time. A share below 10% within one hour on the circular clock or on the same weekday triggers the corresponding reason. |
| `rateLimit`, `burstLimit` | At least 8 attempts of the same action in one hour or 4 in five minutes, counting the candidate |
| `gapDays` | More than 30 elapsed days from the latest retained baseline sample for the same action |
| `refusalLimit` | At least 2 refusals across actions in the previous 24 hours |
| `sensitive` | False. If enabled, add scrutiny when a supplied device has no accepted baseline sample older than 7 elapsed days. |
| `weights` | Override individual reason weights by code. A zero weight disables the rule. |

Use `policy.actions[action]` to override scoring fields or individual weights for a specific action. The history minimum and level thresholds apply to all actions. An infrequent action can warrant its own expectations without being alarming every time.

Callers can pass up to 64 extra signals with unique `extra:`-prefixed codes, descriptive text, and nonnegative weights up to 10,000. For example, a caller can map a model's score to an `extra:model` weight. With sufficient history, these signals can only increase the score. The core uses counts, rules, and sample proportions.

## Threat model

An attacker who imitates established behaviour may receive an `ordinary` result. Coercion during normal hours may also look ordinary. The library sees the event attributes the app supplies. It cannot verify device ownership, establish the authenticity of an identifier or coarse place, or determine who is acting. Use app-controlled timestamps, outcomes, and per-user summary storage. Structural validation detects malformed summaries. A plausible forged summary requires protection at the storage boundary.

A flood can crowd out older recent attempts. When attempts are evicted, the library can flag missing evidence, and specific rate or refusal reasons may disappear. Baseline age limits can eventually leave only the cold-start rule. The library cannot retroactively identify a stale retry already present in a legacy baseline if its recorded evidence matched that of a genuine operation.

## Development

Run `npm ci` and `npm run check`. This is the command used by CI and the GitHub Pages build. It checks architecture boundaries and source duplication, builds the playground, and runs the test suite with made-up data. Use `npm run check:architecture` for the static checks alone or `npm test` for the build and test suite. Preview the site with the following commands, then open [the local playground](http://localhost:4173/).

```sh
npm run build:site
python3 -m http.server 4173 --directory site-dist
```

See the [design](docs/design.md), [Tasklines checklist](TASKS.md), and [MIT license](LICENSE).
