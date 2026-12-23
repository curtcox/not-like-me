import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceAttemptWatermark, advanceEvidenceWatermark, advanceOperationWatermark, advanceRequestWatermark, assess,
  confirmBaseline, confirmOperation, createEventIdentity,
  registerOperation, removeDisputed, replay, replayWithSummary, rotateWithdrawalGeneration, summarize, withdrawalFilterStatus,
} from "not-like-me";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse("2026-01-05T23:30:00Z");
const ACTION = "example:report:view";
const DELETE = "example:report:delete";
const receiptsAtTime = new Map();

function event(time, overrides = {}) {
  const next = (receiptsAtTime.get(time) ?? 0) + 1;
  receiptsAtTime.set(time, next);
  const boundGeneration = Number(overrides.eventIdentity?.split(":")[1] ?? 0);
  const id = overrides.eventIdentity?.split(":").slice(2).join(":") ?? overrides.id;
  return {
    action: ACTION,
    target: "report-amber",
    time,
    timeZone: "UTC",
    deviceId: "device-fern",
    place: "region-violet",
    outcome: "accepted",
    attempt: { sequence: time * 1024 + next, generation: boundGeneration, ...(id === undefined ? {} : { id }) },
    ...overrides,
  };
}

// Construct a snapshot with an already-existing baseline for scoring and withdrawal fixtures.
function seedPriorSample(summary, original) {
  const recorded = summarize(summary, original);
  return { ...recorded, baseline: [...recorded.baseline, recorded.recent.at(-1)] };
}

function recordEvents(events, initial) {
  return events.reduce(summarize, initial);
}

function regularHistory() {
  return Array.from({ length: 5 }, (_, day) => event(START + day * DAY)).reduce(seedPriorSample, undefined);
}

function codes(result) {
  return result.reasons.map(reason => reason.code);
}

function legacyEntries(entries) {
  return entries.map(({ attempt: _attempt, baselineConfirmed: _confirmed, ...entry }) => entry);
}

test("cold history is unusual even with refusals or a high external score", () => {
  const candidate = event(START + 3 * DAY);
  const score = [{ code: "extra:model", text: "High model score.", weight: 100 }];
  const expected = {
    level: "unusual",
    reasons: [{ code: "not_enough_history", text: "not enough history", weight: 0 }],
  };
  assert.deepEqual(assess(candidate, undefined, {}, score), expected);
  const summary = recordEvents([
    event(START, { outcome: "refused" }),
    event(START + DAY, { outcome: "refused" }),
    event(START + 2 * DAY),
  ]);
  assert.deepEqual(assess(candidate, summary, {}, score), expected);
});

test("familiar activity is ordinary and optional fields do not produce novelty", () => {
  const summary = regularHistory();
  const candidate = event(START + 7 * DAY, { target: undefined, deviceId: undefined, place: undefined });
  assert.deepEqual(assess(candidate, summary, {}), { level: "ordinary", reasons: [] });
});

test("novelty includes fields and combinations, and policy can tune rare actions", () => {
  const summary = regularHistory();
  const candidate = event(START + 7 * DAY, {
    action: DELETE, target: "report-ochre", deviceId: "device-lilac", place: "region-teal",
  });
  const result = assess(candidate, summary, { actions: { [DELETE]: { sensitive: true } } });
  assert.equal(result.level, "alarming");
  for (const code of [
    "first_action", "first_target", "first_device", "first_place", "first_action_target",
    "first_action_device", "first_action_place", "first_device_place", "new_device_sensitive_action",
  ]) assert.ok(codes(result).includes(code), code);

  const rareOnKnownDevice = event(START + 7 * DAY, { action: DELETE });
  assert.equal(assess(rareOnKnownDevice, summary, {}).level, "unusual");
  assert.deepEqual(assess(rareOnKnownDevice, summary, {
    actions: {
      [DELETE]: {
        weights: { first_action: 0, first_action_target: 0, first_action_device: 0, first_action_place: 0 },
      },
    },
  }), { level: "ordinary", reasons: [] });

  const overridden = assess(candidate, summary, {
    sensitive: true,
    rateLimit: 1,
    weights: { first_action: 2, first_target: 4 },
    actions: { [DELETE]: { sensitive: false, rateLimit: 2, weights: { first_action: 0 } } },
  });
  assert.ok(!codes(overridden).some(code => ["first_action", "unusual_rate", "new_device_sensitive_action"].includes(code)));
  assert.equal(overridden.reasons.find(({ code }) => code === "first_target").weight, 4);
  assert.equal(overridden.reasons.find(({ code }) => code === "first_device").weight, 3);
});

test("local hours wrap at midnight and local weekdays are scored independently", () => {
  const summary = regularHistory();
  const saturdayMidnight = event(Date.parse("2026-01-10T00:15:00Z"));
  assert.deepEqual(codes(assess(saturdayMidnight, summary, {})), ["unusual_weekday"]);
  const weekdayAfternoon = event(Date.parse("2026-01-12T14:00:00Z"));
  assert.deepEqual(codes(assess(weekdayAfternoon, summary, {})), ["unusual_hour"]);
});

test("spring DST jumps in local time while a four-minute elapsed interval still counts as a burst", () => {
  const before = event(Date.parse("2026-03-08T06:58:00Z"), { timeZone: "America/New_York" });
  const after = event(Date.parse("2026-03-08T07:02:00Z"), { timeZone: "America/New_York" });
  const summary = seedPriorSample(undefined, before);
  assert.equal(summary.baseline[0].hour, 1);
  assert.equal(summarize(summary, after).recent.at(-1).hour, 3);
  const result = assess(after, summary, { minHistoryDays: 1, burstLimit: 2, minTimeSamples: 1, hourTolerance: 2 });
  assert.deepEqual(codes(result), ["burst"]);
});

test("fall DST repeats a local hour without creating rate or burst evidence", () => {
  const before = event(Date.parse("2026-11-01T05:01:00Z"), { timeZone: "America/New_York" });
  const after = event(Date.parse("2026-11-01T06:02:00Z"), { timeZone: "America/New_York" });
  const summary = seedPriorSample(undefined, before);
  assert.equal(summary.baseline[0].hour, 1);
  assert.equal(summarize(summary, after).recent.at(-1).hour, 1);
  const result = assess(after, summary, { minHistoryDays: 1, rateLimit: 2, burstLimit: 2, minTimeSamples: 1 });
  assert.deepEqual(codes(result), []);
});

test("rate, burst, recent refusals, and gaps use elapsed time and accepted-use history", () => {
  const prior = regularHistory();
  const time = START + 39 * DAY;
  const candidate = event(time);
  const summary = recordEvents([
    event(time - 40 * MINUTE, { outcome: "refused" }),
    event(time - 10 * MINUTE, { outcome: "refused" }),
    event(time - 4 * MINUTE, { outcome: "refused" }),
  ], prior);
  const result = assess(candidate, summary, { rateLimit: 4, burstLimit: 2 });
  for (const code of ["unusual_rate", "burst", "recent_refusals", "long_gap"]) {
    assert.ok(codes(result).includes(code), code);
  }
  assert.equal(result.level, "alarming");
});

test("a device with only a recent retained baseline sample still raises scrutiny", () => {
  const time = START + 12 * DAY;
  const fresh = event(time, { deviceId: "device-tulip" });
  const summary = seedPriorSample(regularHistory(), fresh);
  const policy = { actions: { [DELETE]: { sensitive: true } } };
  const candidate = event(time + HOUR, { action: DELETE, deviceId: fresh.deviceId });
  const immediate = codes(assess(candidate, summary, policy));
  assert.ok(immediate.includes("new_device_sensitive_action"));
  assert.ok(!immediate.includes("first_device"));
  assert.ok(!codes(assess({ ...candidate, time: time + 8 * DAY }, summary, policy))
    .includes("new_device_sensitive_action"));
});

test("refused and disputed events cannot make a new device or hour familiar", () => {
  const initial = regularHistory();
  const time = START + 8 * DAY + 7 * HOUR;
  const unfamiliar = { deviceId: "device-daisy", target: "report-copper" };
  const summary = recordEvents([
    event(time, { ...unfamiliar, outcome: "refused" }),
    event(time + MINUTE, { ...unfamiliar, outcome: "refused" }),
    event(time + 2 * MINUTE, { ...unfamiliar, outcome: "disputed" }),
  ], initial);
  assert.deepEqual(summary.baseline, initial.baseline);
  const result = codes(assess(event(time + 3 * MINUTE, unfamiliar), summary, {}));
  for (const code of ["first_device", "first_target", "unusual_hour", "recent_refusals"]) {
    assert.ok(result.includes(code), code);
  }
});

test("an accepted burst spanning midnight contributes risk without changing the baseline", () => {
  const initial = regularHistory();
  const time = Date.parse("2026-01-12T23:59:00Z");
  const burst = Array.from({ length: 200 }, (_, step) => event(time + step * 1_000));
  const summary = recordEvents(burst, initial);
  assert.deepEqual(summary.baseline, initial.baseline);
  assert.equal(summary.recent.length, 128);
  assert.equal(assess(event(time + 201_000), summary, {}).level, "unusual");
  assert.ok(codes(assess(event(time + 201_000), summary, {})).includes("burst"));
});

test("retained snapshots enforce the daily cap and expire at assessment time", () => {
  const events = Array.from({ length: 20 }, (_, index) => event(START, { action: `example:action:${index}` }));
  const observed = recordEvents(events);
  const summary = { ...observed, baseline: observed.recent.slice(0, 16) };
  assert.throws(() => assess(event(START + DAY), { ...summary, baseline: observed.recent }, {}), /daily sample count/);
  assert.equal(summary.baseline.length, 16);
  assert.equal(summary.recent.length, 20);
  const future = event(START + 60 * DAY);
  assert.deepEqual(codes(assess(future, summary, { minHistoryDays: 1 })), ["not_enough_history"]);
  const updated = summarize(summary, future);
  assert.equal(updated.baseline.length, 0);
  assert.equal(updated.recent.length, 1);
});

test("withdrawal removes evidence from both stores without retaining tags or mutating inputs", () => {
  const time = START + 7 * DAY;
  const initial = regularHistory();
  const disputed = Object.freeze(event(time, { id: "event-ivy", deviceId: "device-ivy", tags: Object.freeze(["fixture"]) }));
  const summary = seedPriorSample(initial, disputed);
  assert.equal(summary.baseline.at(-1).tags, undefined);
  for (const entry of [...summary.baseline, ...summary.recent]) Object.freeze(entry);
  Object.freeze(summary.baseline);
  Object.freeze(summary.recent);
  Object.freeze(summary);
  const later = event(time + HOUR, { deviceId: disputed.deviceId });
  assert.ok(!codes(assess(later, summary, {})).includes("first_device"));
  const withdrawn = removeDisputed(summary, { ...disputed, outcome: "disputed" });
  assert.equal(withdrawn.through, summary.through);
  assert.ok(withdrawn.baseline.every(entry => entry.id !== disputed.id));
  assert.ok(withdrawn.recent.every(entry => entry.id !== disputed.id));
  assert.ok(codes(assess(later, withdrawn, {})).includes("first_device"));
  assert.equal(summary.baseline.at(-1).id, disputed.id);
  assert.deepEqual(removeDisputed(withdrawn, disputed), withdrawn);
  assert.deepEqual(summarize(summary, { ...disputed, outcome: "disputed" }), withdrawn);

  const unnamed = event(time + HOUR, { deviceId: "device-moss" });
  const withoutId = summarize(withdrawn, unnamed);
  assert.ok(removeDisputed(withoutId, unnamed).recent.every(entry => entry.deviceId !== unnamed.deviceId));
});

test("invalid events, policies, signals, chronology, and corrupt summaries throw", () => {
  const summary = regularHistory();
  const candidate = event(START + 7 * DAY);
  for (const bad of [
    { ...candidate, time: NaN }, { ...candidate, timeZone: "Moon/Crater" }, { ...candidate, timeZone: "+00:00" },
    { ...candidate, target: "free text" }, { ...candidate, place: "1.0,2.0" },
    { ...candidate, tags: [undefined] }, { ...candidate, outcome: "unknown" }, { ...candidate, coordinates: [] },
  ]) assert.throws(() => summarize(summary, bad));
  const outOfOrder = { ...candidate, time: START, attempt: { ...candidate.attempt, sequence: candidate.attempt.sequence + 1 } };
  assert.throws(() => assess(outOfOrder, summary, {}), /chronology/);
  assert.throws(() => replay([candidate, outOfOrder], {}), /chronology/);
  for (const bad of [
    null, { minHistoryDays: 0 }, { unusualThreshold: 10 }, { alarmingThreshold: null }, { burstLimit: NaN },
    { weights: { first_action: -1 } }, { actions: { [ACTION]: { gapDays: null } } },
  ]) assert.throws(() => assess(candidate, summary, bad));
  for (const weight of [-1, NaN, Infinity]) {
    assert.throws(() => assess(candidate, summary, {}, [{ code: "extra:test", text: "Test signal.", weight }]));
  }
  for (const bad of [
    null, { ...summary, version: 11 }, { ...summary, through: NaN }, { ...summary, recent: Array(129).fill(summary.recent[0]) },
    { ...summary, baseline: [{ ...summary.baseline[0], outcome: "refused" }] },
    { ...summary, baseline: [summary.baseline[0], summary.baseline[0]] },
    { ...summary, recent: [{ ...summary.recent[0], hour: 24 }] },
    { ...summary, withdrawals: [{ at: summary.through + 1, id: "event-amber" }] },
    { ...summary, recentTruncatedThrough: summary.through + 1 },
  ]) assert.throws(() => assess(candidate, bad, {}));
  assert.deepEqual(assess(candidate, JSON.parse(JSON.stringify(summary)), {}), assess(candidate, summary, {}));
});

test("replay counts cold-start assessments and skips dispute markers", () => {
  const first = event(START, { id: "event-seed" });
  const stream = [
    first,
    event(START + DAY),
    { ...first, time: START + DAY, outcome: "disputed" },
    event(START + 2 * DAY),
  ];
  assert.deepEqual(replay(stream, { minHistoryDays: 2 }), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 },
    reasons: { not_enough_history: 3 },
  });
  assert.deepEqual(replay(stream, { minHistoryDays: 1 }), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 },
    reasons: { not_enough_history: 3 },
  });
});

test("property: adding valid signals never lowers the level or removes an existing reason", () => {
  const warm = regularHistory();
  const levels = ["ordinary", "unusual", "alarming"];
  let state = 0x9950b071;
  function draw(limit) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state >>> 8) % limit;
  }
  let raised = 0;
  for (let run = 0; run < 250; run++) {
    const summary = draw(5) === 0 ? undefined : warm;
    const candidate = event(warm.through + draw(8 * 24) * HOUR, {
      action: draw(3) ? ACTION : DELETE,
      target: draw(2) ? "report-amber" : "report-bronze",
      deviceId: draw(2) ? "device-fern" : "device-spruce",
    });
    const unusualThreshold = 1 + draw(15);
    const policy = {
      unusualThreshold,
      alarmingThreshold: unusualThreshold + 1 + draw(20),
      actions: { [DELETE]: { sensitive: Boolean(draw(2)) } },
    };
    const signal = index => ({ code: `extra:fixture:${index}`, text: "Synthetic evidence.", weight: draw(30) / 4 });
    const original = Array.from({ length: draw(4) }, (_, index) => signal(index));
    const before = assess(candidate, summary, policy, original);
    const after = assess(candidate, summary, policy, [...original, signal(original.length)]);
    assert.ok(levels.indexOf(after.level) >= levels.indexOf(before.level));
    assert.deepEqual(after.reasons.slice(0, before.reasons.length), before.reasons);
    if (after.level !== before.level) raised++;
  }
  assert.ok(raised > 0, "generated cases should include actual increases");
});

test("an unrelated accepted flood cannot make evicted refusals look ordinary", () => {
  const time = START + 7 * DAY;
  const candidate = event(time + HOUR);
  const summary = recordEvents([
    event(time, { outcome: "refused" }),
    event(time + MINUTE, { outcome: "refused" }),
  ], regularHistory());
  assert.deepEqual(codes(assess(candidate, summary, {})), ["recent_refusals"]);

  const flood = Array.from({ length: 130 }, (_, index) =>
    event(time + 2 * MINUTE + index, { action: "example:report:refresh" }));
  const flooded = recordEvents(flood, summary);
  assert.deepEqual(flooded.baseline, summary.baseline);
  const result = assess(candidate, flooded, {});
  assert.equal(result.level, "unusual");
  assert.deepEqual(codes(result), ["recent_history_truncated"]);
  const nextDay = event(time + DAY + 4 * MINUTE);
  assert.deepEqual(assess(nextDay, flooded, {}), { level: "ordinary", reasons: [] });
});

test("a late dispute removes both ledgers and stale accepted or refused copies add no evidence", () => {
  const time = START + 7 * DAY;
  const disputed = event(time, { id: "event-poppy", deviceId: "device-poppy" });
  const later = event(time + 2 * DAY);
  const prior = summarize(seedPriorSample(regularHistory(), disputed), later);
  const corrected = summarize(prior, { ...disputed, outcome: "disputed" });
  assert.deepEqual(corrected, removeDisputed(prior, disputed));
  assert.equal(corrected.through, later.time);
  assert.ok(corrected.baseline.every(entry => entry.id !== disputed.id));
  assert.ok(corrected.recent.every(entry => entry.id !== disputed.id));

  const stale = { ...disputed, time: later.time + DAY };
  const serialized = JSON.parse(JSON.stringify(corrected));
  assert.equal(assess(stale, serialized, {}).level, "unusual");
  assert.deepEqual(codes(assess(stale, serialized, {})), ["disputed_event"]);
  const ignored = recordEvents([stale, { ...stale, outcome: "refused" }], serialized);
  assert.deepEqual(ignored, corrected);
  assert.deepEqual(summarize(ignored, { ...stale, time: later.time + 61 * DAY }), corrected);
  assert.throws(() => assess(stale, { ...corrected, baseline: prior.baseline }, {}), /withdrawn entry/);
});

test("an ID-less withdrawal blocks a retry at the watermark without matching a different event", () => {
  const time = START + 7 * DAY;
  const original = event(time, { deviceId: "device-cobalt" });
  const summary = summarize(regularHistory(), original);
  const withdrawn = removeDisputed(summary, original);
  assert.deepEqual(summarize(withdrawn, original), withdrawn);
  assert.deepEqual(codes(assess(original, withdrawn, {})), ["disputed_event"]);
  const different = summarize(withdrawn, event(time, { deviceId: "device-ochre" }));
  assert.equal(different.recent.at(-1).deviceId, "device-ochre");
  const advanced = summarize(different, event(time + 1));
  assert.deepEqual(advanced.withdrawals, []);
  assert.deepEqual(summarize(advanced, original), advanced);
});

test("replay counts a retained ID once and excludes future copies after a dispute", () => {
  const first = event(START, { id: "event-marigold" });
  const retry = { ...first, time: START + DAY };
  const later = event(START + 2 * DAY);
  const dispute = { ...first, outcome: "disputed" };
  const report = replay([first, retry, later, dispute, { ...retry, time: START + 3 * DAY }], {
    minHistoryDays: 1,
  });
  assert.deepEqual(report, {
    levels: { ordinary: 0, unusual: 2, alarming: 0 },
    reasons: { not_enough_history: 2 },
  });
  const repeated = recordEvents([first, retry]);
  assert.equal(repeated.baseline.length, 0);
  assert.equal(repeated.recent.length, 1);
});

test("version 1 summaries remain usable and a full legacy ledger is treated conservatively", () => {
  const current = regularHistory();
  const legacy = { version: 1, through: current.through, baseline: legacyEntries(current.baseline), recent: legacyEntries(current.recent) };
  const candidate = event(START + 7 * DAY);
  assert.deepEqual(assess(candidate, legacy, {}), assess(candidate, current, {}));
  const migrated = summarize(advanceAttemptWatermark(legacy, current.attemptThrough), candidate);
  assert.equal(migrated.version, 10);
  assert.deepEqual(migrated.withdrawals, []);
  const recentEntry = summarize(undefined, event(candidate.time, {
    action: "example:report:refresh",
  })).recent[0];
  const full = { ...legacy, through: candidate.time, recent: Array(128).fill(legacyEntries([recentEntry])[0]) };
  assert.deepEqual(codes(assess(candidate, full, {})), ["recent_history_truncated"]);
});

test("withdrawal records are bounded and expire with the baseline horizon", () => {
  const time = START + 7 * DAY;
  const base = summarize(regularHistory(), event(time));
  const markers = Array.from({ length: 130 }, (_, index) =>
    event(time, { id: `event-birch-${index}`, outcome: "disputed" }));
  const summary = recordEvents(markers, base);
  assert.equal(summary.withdrawals.length, 128);
  assert.deepEqual(summary.withdrawals[0], { at: time, id: "event-birch-2" });
  assert.deepEqual(summary.withdrawals.at(-1), { at: time, id: "event-birch-129" });
  assert.deepEqual(summarize(summary, event(time + 60 * DAY)).withdrawals, []);
});

test("a retimestamped retry cannot teach the baseline after its exact withdrawal expires", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, id: "event-celadon" });
  const withdrawn = summarize(regularHistory(), { ...original, outcome: "disputed" });
  const keeper = event(time + 60 * DAY);
  const expired = summarize(withdrawn, keeper);
  assert.deepEqual(expired.withdrawals, []);
  const retry = { ...original, time: keeper.time };
  const loaded = JSON.parse(JSON.stringify(expired));
  assert.deepEqual(summarize(loaded, retry), loaded);
  assert.ok(codes(assess(retry, loaded, { minHistoryDays: 1 })).includes("possible_disputed_event"));
  const unrelated = summarize(loaded, event(keeper.time, { action: DELETE, id: "event-unrelated" }));
  assert.equal(unrelated.recent.at(-1).id, "event-unrelated");
  assert.deepEqual(unrelated.baseline, loaded.baseline);
  assert.deepEqual(replay([{ ...original, outcome: "disputed" }, keeper, retry], { minHistoryDays: 1 }), {
    levels: { ordinary: 0, unusual: 1, alarming: 0 },
    reasons: { not_enough_history: 1 },
  });
});

test("an evicted ID withdrawal blocks a retry at the same timestamp", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, id: "event-evicted-indigo" });
  const withdrawn = removeDisputed(summarize(regularHistory(), original), original);
  const others = Array.from({ length: 128 }, (_, index) =>
    event(time, { id: `event-indigo-${index}`, outcome: "disputed" }));
  const evicted = recordEvents(others, withdrawn);
  assert.ok(evicted.withdrawals.every(withdrawal => withdrawal.id !== original.id));
  assert.deepEqual(summarize(evicted, original), evicted);
  assert.deepEqual(codes(assess(original, evicted, {})), ["possible_disputed_event"]);
});

test("eviction of an ID-less withdrawal closes the timestamp to ID-less retries", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE });
  const withdrawn = removeDisputed(summarize(regularHistory(), original), original);
  const others = Array.from({ length: 128 }, (_, index) =>
    event(time, { id: `event-mint-${index}`, outcome: "disputed" }));
  const evicted = recordEvents(others, withdrawn);
  assert.ok(evicted.withdrawals.every(withdrawal => "id" in withdrawal));
  assert.deepEqual(summarize(evicted, original), evicted);
  assert.deepEqual(codes(assess(original, evicted, {})), ["possible_disputed_event"]);
  const later = event(time + 1, { action: DELETE });
  assert.equal(summarize(evicted, later).recent.at(-1).action, DELETE);
  const advanced = summarize(evicted, later);
  assert.deepEqual(summarize(advanced, original), advanced);
});

test("migration remembers a version 2 withdrawal even when its exact record expires on the first write", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, id: "event-pewter" });
  const legacy = {
    version: 2, through: time, baseline: [], recent: [],
    withdrawals: [{ at: time, id: original.id }],
  };
  const later = event(time + 60 * DAY);
  const migrated = summarize(advanceAttemptWatermark(legacy, original.attempt.sequence), later);
  assert.equal(migrated.version, 10);
  assert.deepEqual(migrated.withdrawals, []);
  assert.equal(migrated.withdrawnIds.length, 512);
  assert.deepEqual(summarize(migrated, { ...original, time: later.time }), migrated);
  assert.throws(() => summarize({ ...migrated, withdrawnIds: [1] }, later), /withdrawn ID filter size/);
  assert.throws(() => summarize({ ...migrated, withdrawnIds: Array(512).fill(-1) }, later), /withdrawn ID filter word/);
});

test("a saturated withdrawal filter reports possible matches without learning from them", () => {
  const summary = { ...regularHistory(), withdrawnIds: Array(512).fill(0xffffffff) };
  const candidate = event(START + 7 * DAY, { id: "event-new-heather" });
  const result = assess(candidate, summary, {});
  assert.equal(result.level, "unusual");
  assert.deepEqual(codes(result), ["possible_disputed_event"]);
  assert.deepEqual(summarize(summary, candidate), { ...summary, attemptThrough: candidate.attempt.sequence });
});

test("rotation restores intake from a saturated legacy filter and retires stale retries", () => {
  const current = regularHistory();
  const time = START + 7 * DAY;
  const older = { version: 3, through: current.through, baseline: legacyEntries(current.baseline), recent: legacyEntries(current.recent),
    withdrawals: [], withdrawnIds: Array(512).fill(0xffffffff) };
  assert.deepEqual(withdrawalFilterStatus(older), {
    generation: 0, bitsSet: 16_384, bitCount: 16_384, saturated: true,
  });

  const stale = event(time, { action: DELETE, id: "event-lavender" });
  assert.deepEqual(codes(assess(stale, older, {})), ["possible_disputed_event"]);
  const rotated = JSON.parse(JSON.stringify(rotateWithdrawalGeneration(advanceAttemptWatermark(older, stale.attempt.sequence))));
  assert.deepEqual(withdrawalFilterStatus(rotated), {
    generation: 1, bitsSet: 0, bitCount: 16_384, saturated: false,
  });
  assert.deepEqual(rotated.baseline, older.baseline);
  assert.deepEqual(rotated.recent, older.recent);
  assert.equal(rotated.through, current.through);
  assert.deepEqual(codes(assess(stale, rotated, {})), ["retired_event_generation"]);
  assert.deepEqual(summarize(rotated, { ...stale, time: time + 65 * DAY }), rotated);
  assert.deepEqual(summarize(rotated, { ...stale, id: undefined }), rotated);

  const fresh = event(time, { action: DELETE, eventIdentity: createEventIdentity(rotated.generation, "event-seaglass") });
  const observed = summarize(rotated, fresh);
  assert.deepEqual(observed.baseline, rotated.baseline);
  assert.equal(observed.recent.at(-1).id, "event-seaglass");
  assert.equal(observed.recent.at(-1).generation, 1);
  const disputed = summarize(observed, { ...fresh, outcome: "disputed" });
  assert.equal(withdrawalFilterStatus(disputed).bitsSet, 4);
  const twiceRotated = rotateWithdrawalGeneration(disputed);
  assert.deepEqual(summarize(twiceRotated, { ...fresh, time: time + DAY }), twiceRotated);
  assert.equal(summarize(twiceRotated, event(time, { action: DELETE, eventIdentity: createEventIdentity(2, "event-ochre") })).recent.at(-1).id,
    "event-ochre");
});

test("rotation keeps withdrawals scoped to the generation even when IDs overlap", () => {
  const time = START + 7 * DAY;
  const old = event(time, { action: DELETE, id: "event-garnet" });
  const summary = rotateWithdrawalGeneration(seedPriorSample(regularHistory(), old));
  const fresh = event(time + DAY, { action: DELETE, id: old.id, eventIdentity: createEventIdentity(1, old.id) });
  const learned = seedPriorSample(summary, fresh);
  assert.ok(learned.baseline.some(entry => entry.id === old.id && entry.generation === undefined));
  assert.ok(learned.baseline.some(entry => entry.id === fresh.id && entry.generation === 1));

  const oldDispute = { ...old, time: time + 90 * DAY, outcome: "disputed" };
  const afterOld = summarize(learned, oldDispute);
  assert.equal(afterOld.through, learned.through);
  assert.ok(afterOld.baseline.every(entry => entry.id !== old.id || entry.generation === 1));
  assert.ok(afterOld.recent.every(entry => entry.id !== old.id || entry.generation === 1));
  assert.deepEqual(afterOld.withdrawals, []);
  assert.equal(withdrawalFilterStatus(afterOld).bitsSet, 0);
  assert.deepEqual(removeDisputed(learned, old), afterOld);

  const afterFresh = removeDisputed(learned, fresh);
  assert.ok(afterFresh.baseline.some(entry => entry.id === old.id && entry.generation === undefined));
  assert.ok(afterFresh.baseline.every(entry => entry.id !== fresh.id || entry.generation === undefined));
  assert.deepEqual(codes(assess(fresh, afterFresh, {})), ["disputed_event"]);
});

test("future generations cannot bypass suppression and corrupt generation values throw", () => {
  const time = START + 7 * DAY;
  const seeded = regularHistory();
  const current = rotateWithdrawalGeneration(seeded);
  const future = event(time, { eventIdentity: createEventIdentity(2, "event-future") });
  const invalid = event(time, { generation: -1 });
  assert.throws(() => summarize(undefined, future), /future event generation/);
  assert.throws(() => summarize(current, future), /future event generation/);
  assert.throws(() => assess(future, current, {}), /future event generation/);
  assert.throws(() => removeDisputed(current, future), /future event generation/);
  assert.throws(() => summarize(current, invalid), /event generation/);
  assert.throws(() => withdrawalFilterStatus({ ...current, generation: 1.5 }), /summary generation/);
  assert.throws(() => rotateWithdrawalGeneration({ ...current, generation: Number.MAX_SAFE_INTEGER }), /generation limit/);
  assert.throws(() => assess(event(time), {
    ...current,
    baseline: [{ ...current.baseline[0], generation: 2 }],
  }, {}), /summary entry generation/);
});

test("replay applies rotation markers in input order and ignores retired retries", () => {
  const initial = event(START, { id: "event-replay-fern" });
  const original = event(START + DAY, { action: DELETE, id: "event-replay-heather" });
  const fresh = event(START + 2 * DAY, { eventIdentity: createEventIdentity(1, "event-replay-lilac") });
  const rotation = { type: "rotate_withdrawal_generation" };
  const stream = [initial, { ...original, outcome: "disputed" }, rotation, original, fresh,
    { ...original, time: START + 90 * DAY }];
  assert.deepEqual(replay(stream, { minHistoryDays: 1 }), {
    levels: { ordinary: 0, unusual: 2, alarming: 0 },
    reasons: { not_enough_history: 2 },
  });
  assert.throws(() => replay([initial, fresh], {}), /future event generation/);
  assert.throws(() => replay([rotation], {}), /replay rotation/);
  assert.throws(() => replay([initial, { ...rotation, generation: 2 }], {}), /replay marker fields/);
});

test("a current generation stamp alone cannot teach history after rotation", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, id: "event-restamp-lavender" });
  const disputed = summarize(regularHistory(), { ...original, outcome: "disputed" });
  const rotated = rotateWithdrawalGeneration(disputed);
  const retry = { ...original, generation: rotated.generation, time: time + DAY };
  assert.deepEqual(summarize(rotated, retry), rotated);
  assert.deepEqual(codes(assess(retry, rotated, {})), ["unverified_event_generation"]);
});

test("a bound identity blocks restamped retries even when the raw ID or origin stamp is overwritten", () => {
  const first = rotateWithdrawalGeneration(regularHistory());
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, eventIdentity: createEventIdentity(1, "event-restamp-pewter") });
  const firstWithDispute = summarize(first, { ...original, outcome: "disputed" });
  const rotated = rotateWithdrawalGeneration(firstWithDispute);

  for (const id of ["unrelated-event-id", undefined]) {
    const retry = { ...original, id, time: time + 61 * DAY, generation: rotated.generation,
      originGeneration: rotated.generation };
    assert.equal(assess(retry, rotated, {}).level, "unusual");
    assert.deepEqual(codes(assess(retry, rotated, {})), ["retired_event_generation"]);
    assert.deepEqual(summarize(rotated, retry), rotated);
    assert.deepEqual(summarize(rotated, { ...retry, outcome: "refused" }), rotated);
  }

  const fresh = event(time + DAY, { action: DELETE, eventIdentity: createEventIdentity(rotated.generation, "event-restamp-fresh") });
  const observed = summarize(rotated, fresh);
  assert.equal(observed.recent.at(-1).id, "event-restamp-fresh");
  assert.equal(observed.recent.at(-1).generation, 2);
  assert.throws(() => summarize(rotated, { ...fresh, originGeneration: NaN }), /origin generation/);
});

test("a dispute uses its recorded origin even when the incoming stamp was overwritten", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, id: "event-restamp-coral", eventIdentity: createEventIdentity(0, "event-restamp-coral") });
  const rotated = rotateWithdrawalGeneration(seedPriorSample(regularHistory(), original));
  const fresh = event(time + DAY, { action: DELETE, eventIdentity: createEventIdentity(1, original.id) });
  const learned = seedPriorSample(rotated, fresh);
  const dispute = { ...original, outcome: "disputed", generation: 1, originGeneration: 1, time: time + 61 * DAY };

  const corrected = summarize(learned, dispute);
  assert.deepEqual(corrected, removeDisputed(learned, dispute));
  assert.equal(corrected.through, learned.through);
  assert.deepEqual(corrected.baseline.filter(entry => entry.id === original.id).map(entry => entry.generation), [1]);
  assert.deepEqual(corrected.recent.filter(entry => entry.id === original.id).map(entry => entry.generation), [1]);
  assert.deepEqual(summarize(learned, { ...dispute, eventIdentity: undefined }), corrected);
  assert.deepEqual(removeDisputed(learned, { ...dispute, eventIdentity: undefined }), corrected);
});

test("replay skips restamped retries and preserves the original scope of disputes", () => {
  const initial = event(START, { action: DELETE, eventIdentity: createEventIdentity(0, "event-restamp-moss") });
  const rotation = { type: "rotate_withdrawal_generation" };
  const restamped = { ...initial, time: START + DAY, generation: 1, originGeneration: 1 };
  const fresh = event(START + 2 * DAY, { action: DELETE, eventIdentity: createEventIdentity(1, "event-restamp-moss") });
  const final = event(START + 3 * DAY, { action: DELETE, eventIdentity: createEventIdentity(1, "event-restamp-amaranth") });
  const oldDispute = { ...restamped, outcome: "disputed", time: START + 61 * DAY };
  assert.deepEqual(replay([initial, rotation, restamped, { ...restamped, eventIdentity: undefined }, fresh,
    oldDispute, final], { minHistoryDays: 1 }), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 },
    reasons: { not_enough_history: 3 },
  });
  assert.throws(() => replay([initial, rotation, { ...oldDispute, eventIdentity: undefined, attempt: undefined }], {}),
    /attempt receipt/);
});

test("an overwritten origin generation without a bound identity cannot teach the baseline", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, id: "event-relabelled-cedar", originGeneration: 0 });
  const withdrawn = summarize(regularHistory(), { ...original, outcome: "disputed" });
  const rotated = rotateWithdrawalGeneration(withdrawn);
  const retry = { ...original, time: time + DAY, originGeneration: rotated.generation };
  assert.deepEqual(summarize(rotated, retry), rotated);
  assert.deepEqual(codes(assess(retry, rotated, {})), ["unverified_event_generation"]);
});

test("bound IDs drive deduplication and withdrawals when legacy IDs disagree", () => {
  const time = START + 7 * DAY;
  const rotated = rotateWithdrawalGeneration(regularHistory());
  const eventIdentity = createEventIdentity(1, "example:identity:juniper");
  const original = event(time, { action: DELETE, id: "event-unrelated", eventIdentity });
  const observed = summarize(rotated, original);
  assert.equal(observed.recent.at(-1).id, "example:identity:juniper");
  assert.equal(observed.recent.at(-1).generation, 1);
  const migrated = JSON.parse(JSON.stringify(observed));
  const retry = { ...original, time: time + DAY, id: "different-legacy-id", originGeneration: 0, generation: 0 };
  assert.deepEqual(summarize(migrated, retry), migrated);
  const withdrawn = removeDisputed(observed, retry);
  assert.ok(withdrawn.recent.every(entry => entry.id !== "example:identity:juniper"));
  assert.deepEqual(codes(assess(retry, withdrawn, {})), ["disputed_event"]);
});

test("event identities must use a canonical format and cannot claim a future generation", () => {
  const time = START + 7 * DAY;
  const rotated = rotateWithdrawalGeneration(regularHistory());
  assert.throws(() => createEventIdentity(-1, "event-rose"), /event identity generation/);
  assert.throws(() => createEventIdentity(1, "invalid ID"), /event identity ID/);
  for (const identity of [
    "v2:1:event-rose", "v1:01:event-rose", "v1:1:", "v1:1:event-rose\n",
    "v1:9007199254740992:event-rose", "v1:0x1:event-rose", null,
  ]) {
    assert.throws(() => summarize(rotated, event(time, { eventIdentity: identity })), /event identity/);
  }
  const future = event(time, { eventIdentity: createEventIdentity(2, "event-rose"), originGeneration: 1, generation: 1 });
  assert.throws(() => summarize(rotated, future), /future event generation/);
});

test("reissuing an ID cannot make a withdrawn attempt teach again after expiry", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, eventIdentity: createEventIdentity(0, "event-walnut") });
  const initial = summarize(regularHistory(), original);
  const withdrawn = removeDisputed(initial, original);
  const advanced = summarize(withdrawn, event(time + 90 * DAY));
  assert.deepEqual(advanced.withdrawals, []);

  const reissued = { ...original, time: advanced.through + DAY, eventIdentity: createEventIdentity(0, "event-ash") };
  const loaded = JSON.parse(JSON.stringify(advanced));
  assert.deepEqual(codes(assess(reissued, loaded, { minHistoryDays: 1 })), ["not_enough_history", "replayed_attempt"]);
  assert.deepEqual(summarize(loaded, reissued), loaded);
  assert.deepEqual(summarize(loaded, { ...reissued, outcome: "refused" }), loaded);
  const fresh = summarize(loaded, event(reissued.time, { action: DELETE, eventIdentity: reissued.eventIdentity }));
  assert.equal(fresh.recent.at(-1).id, "event-ash");
  assert.deepEqual(fresh.baseline, loaded.baseline);
});

test("a pending original receipt cannot learn under an identity reissued after rotation", () => {
  const summary = regularHistory();
  const time = START + 7 * DAY;
  const pending = event(time, { action: DELETE, eventIdentity: createEventIdentity(0, "event-willow") });
  assert.ok(pending.attempt.sequence > summary.attemptThrough);
  const rotated = rotateWithdrawalGeneration(summary);
  const reissued = { ...pending, eventIdentity: createEventIdentity(1, "event-cypress") };
  const result = summarize(rotated, reissued);
  assert.deepEqual(codes(assess(reissued, rotated, {})), ["unverified_attempt"]);
  assert.deepEqual(result, rotated);
  const fresh = event(time, { action: DELETE, eventIdentity: createEventIdentity(1, "event-pine") });
  assert.equal(summarize(result, fresh).recent.at(-1).id, "event-pine");
});

test("a reissued dispute removes the original by receipt and replay skips reissued retries", () => {
  const original = event(START, { action: DELETE, eventIdentity: createEventIdentity(0, "event-maple") });
  const summary = summarize(undefined, original);
  const reissued = { ...original, time: START + DAY, eventIdentity: createEventIdentity(0, "event-aspen") };
  const dispute = { ...reissued, outcome: "disputed" };
  const withdrawn = summarize(summary, dispute);
  assert.deepEqual(withdrawn, removeDisputed(summary, dispute));
  assert.deepEqual(withdrawn.baseline, []);
  assert.deepEqual(withdrawn.recent, []);
  assert.deepEqual(withdrawn.withdrawals, [{ at: START, id: "event-maple" }]);
  assert.deepEqual(summarize(withdrawn, reissued), withdrawn);
  assert.deepEqual(replay([original, reissued, dispute, reissued], {}), {
    levels: { ordinary: 0, unusual: 1, alarming: 0 }, reasons: { not_enough_history: 1 },
  });
});

test("missing receipts fail closed and legacy writes require a trusted migration watermark", () => {
  const current = regularHistory();
  const legacy = {
    version: 4, generation: 0, through: current.through, withdrawals: [],
    baseline: legacyEntries(current.baseline), recent: legacyEntries(current.recent),
  };
  const candidate = event(START + 7 * DAY, { action: DELETE });
  assert.throws(() => summarize(legacy, candidate), /migration/);
  assert.throws(() => rotateWithdrawalGeneration(legacy), /migration/);

  const migrated = advanceAttemptWatermark(legacy, candidate.attempt.sequence);
  assert.deepEqual(summarize(migrated, candidate), migrated);
  assert.throws(() => advanceAttemptWatermark(migrated, candidate.attempt.sequence - 1), /attempt watermark/);
  const unverified = { ...candidate, attempt: undefined };
  assert.deepEqual(codes(assess(unverified, migrated, {})), ["unverified_attempt"]);
  assert.throws(() => summarize(migrated, unverified), /attempt receipt/);
  assert.throws(() => summarize(migrated, { ...candidate, attempt: { sequence: 0, generation: 0 } }), /attempt sequence/);
});

test("a receipt remains bound to its first ID even before the attempt has been observed", () => {
  const summary = regularHistory();
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, eventIdentity: createEventIdentity(0, "event-poplar") });
  const reissued = { ...original, eventIdentity: createEventIdentity(0, "event-basswood") };
  assert.deepEqual(codes(assess(reissued, summary, {})), ["unverified_attempt"]);
  assert.deepEqual(summarize(summary, reissued), summary);

  const recorded = summarize(summary, original);
  assert.equal(recorded.recent.at(-1).id, "event-poplar");
  assert.throws(() => removeDisputed(recorded, { ...reissued, attempt: { ...original.attempt, id: "event-basswood" } }),
    /dispute attempt receipt/);
});

test("intake cannot teach from a retry with a newly issued identity and receipt", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, eventIdentity: createEventIdentity(0, "event-spruce") });
  const withdrawn = summarize(regularHistory(), { ...original, outcome: "disputed" });
  const rotated = rotateWithdrawalGeneration(withdrawn);
  const retry = event(time + DAY, { action: DELETE, eventIdentity: createEventIdentity(1, "event-spruce-copy") });
  const observed = summarize(rotated, retry);
  assert.deepEqual(observed.baseline, rotated.baseline);
  assert.equal(observed.recent.at(-1).id, "event-spruce-copy");
  assert.throws(() => summarize(rotated, { ...retry, baselineConfirmed: true }), /event fields/);
});

test("the legacy confirmation API validates receipts without changing history", () => {
  const original = event(START, { id: "event-birch-confirmed" });
  const refused = event(START + DAY, { outcome: "refused", id: "event-hawthorn-refused" });
  const observed = summarize(summarize(undefined, original), refused);
  assert.equal(observed.baseline.length, 0);
  assert.deepEqual(confirmBaseline(observed, refused.attempt), observed);
  assert.deepEqual(confirmBaseline(observed, { ...original.attempt, id: "other-event" }), observed);

  assert.deepEqual(confirmBaseline(observed, original.attempt), observed);
  const serialized = JSON.parse(JSON.stringify(observed));
  assert.deepEqual(confirmBaseline(serialized, original.attempt), serialized);
  const pool = removeDisputed(observed, original);
  assert.deepEqual(pool.baseline, []);
  assert.deepEqual(confirmBaseline(pool, original.attempt), pool);
  const rotated = rotateWithdrawalGeneration(observed);
  assert.deepEqual(confirmBaseline(rotated, original.attempt), rotated);
  assert.throws(() => confirmBaseline(observed, { ...original.attempt, sequence: -1 }), /attempt sequence/);
  assert.throws(() => confirmBaseline({ ...observed, recent: [{ ...observed.recent[0], baselineConfirmed: true }] },
    original.attempt), /summary entry fields/);
});

test("version 6 migration retains existing baseline samples and discards confirmation flags", () => {
  const prior = regularHistory();
  const attempt = event(START + 39 * DAY);
  const observed = summarize(prior, attempt);
  const { operationThrough: _watermark, requestThrough: _request, evidenceThrough: _evidence, pendingOperations: _pending,
    ...existing } = observed;
  const legacy = { ...existing, version: 6, recent: [{ ...observed.recent[0], baselineConfirmed: true }] };
  const candidate = event(START + 40 * DAY);
  assert.ok(codes(assess(candidate, legacy, {})).includes("long_gap"));
  const migrated = confirmBaseline(legacy, attempt.attempt);
  assert.deepEqual(advanceEvidenceWatermark(advanceRequestWatermark(advanceOperationWatermark(migrated, 0), 0), 0), observed);
  assert.deepEqual(migrated.baseline, prior.baseline);
  assert.equal(migrated.recent[0].baselineConfirmed, undefined);
});

test("a purported acceptance and its confirmation cannot clear the long-gap signal", () => {
  const prior = regularHistory();
  const unconfirmed = event(START + 39 * DAY);
  const candidate = event(START + 40 * DAY);
  const observed = summarize(prior, unconfirmed);
  assert.ok(codes(assess(candidate, observed, {})).includes("long_gap"));
  assert.ok(codes(assess(candidate, confirmBaseline(observed, unconfirmed.attempt), {})).includes("long_gap"));
});

test("replay ignores mistaken confirmations and leaves a new history cold", () => {
  const first = event(START, { id: "event-original-alder" });
  const second = event(START + DAY, { id: "event-reissued-alder" });
  const third = event(START + 2 * DAY, { id: "event-later-fir" });
  const policy = { minHistoryDays: 1 };
  assert.deepEqual(replay([first, second, third], policy), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 },
    reasons: { not_enough_history: 3 },
  });
  assert.deepEqual(replay([first, { ...first, outcome: "disputed" }, second,
    { type: "confirm_baseline", attempt: second.attempt }, third], policy), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 },
    reasons: { not_enough_history: 3 },
  });
  assert.throws(() => replay([first, { type: "confirm_baseline", attempt: first.attempt, confirmed: true }], policy),
    /replay confirmation fields/);
});

test("a stale retry with a new identity and receipt cannot teach even when confirmed as new", () => {
  const time = START + 7 * DAY;
  const original = event(time, { action: DELETE, eventIdentity: createEventIdentity(0, "event-sycamore") });
  const withdrawn = summarize(regularHistory(), { ...original, outcome: "disputed" });
  const rotated = rotateWithdrawalGeneration(withdrawn);
  const retry = event(time + DAY, { action: DELETE, eventIdentity: createEventIdentity(1, "event-sycamore-copy") });
  const observed = summarize(rotated, retry);
  assert.equal(observed.recent.at(-1).id, "event-sycamore-copy");
  assert.deepEqual(confirmBaseline(observed, retry.attempt), observed);
});

test("mistaken confirmations cannot repopulate an expired baseline", () => {
  const prior = regularHistory();
  const retry = event(START + 65 * DAY, { id: "event-reissued-willow" });
  const expired = summarize(prior, retry);
  assert.deepEqual(expired.baseline, []);
  const confirmed = confirmBaseline(expired, retry.attempt);
  assert.deepEqual(confirmed.baseline, []);
  const next = event(retry.time + DAY);
  assert.deepEqual(assess(next, confirmed, { minHistoryDays: 1 }), {
    level: "unusual", reasons: [{ code: "not_enough_history", text: "not enough history", weight: 0 }],
  });
});

function operation(sequence, attempt) {
  return { sequence, time: attempt.time, attempt: attempt.attempt };
}

function registerOriginal(summary, origin) {
  return registerOperation(summary, origin, origin.sequence);
}

function journal(event, sequence = event.attempt.sequence) {
  return { sequence, event };
}

function confirmOriginal(summary, origin, evidence) {
  return confirmOperation(summary, origin, origin.sequence, evidence);
}

test("genuinely new registered operations warm a new user's baseline", () => {
  let summary;
  for (let day = 0; day < 5; day++) {
    const first = event(START + day * DAY, { id: `event-first-${day}` });
    const origin = operation(20 + day, first);
    const request = 101 + day;
    const registered = registerOperation(summary, origin, request);
    const observed = summarize(registered, first);
    assert.equal(observed.baseline.length, day);
    const evidence = journal(first, 501 + day);
    summary = confirmOperation(observed, origin, request, evidence);
    assert.equal(summary.baseline.length, day + 1);
    assert.deepEqual(confirmOperation(summary, origin, request, evidence), summary);
  }
  const next = event(START + 7 * DAY);
  assert.deepEqual(assess(next, JSON.parse(JSON.stringify(summary)), {}), { level: "ordinary", reasons: [] });
});

test("re-registering and confirming a reminted retry cannot replace a pending original", () => {
  const first = event(START, { id: "event-genuine-birch" });
  const origin = operation(1, first);
  const observed = summarize(registerOriginal(undefined, origin), first);
  const retry = event(START + DAY, { id: "event-reminted-birch" });
  const wrong = operation(origin.sequence, retry);
  assert.deepEqual(registerOriginal(observed, wrong), observed);
  const withRetry = summarize(observed, retry);
  assert.deepEqual(confirmOriginal(withRetry, wrong, journal(retry)), withRetry);
  const completed = confirmOriginal(withRetry, origin, journal(first));
  assert.deepEqual(completed.baseline.map(entry => entry.id), [first.id]);
  assert.deepEqual(confirmOriginal(completed, wrong, journal(retry)), completed);
  assert.equal(completed.pendingOperations.length, 0);
});

test("a disputed operation stays consumed after rotation and expiry", () => {
  const first = event(START, { id: "event-disputed-oak" });
  const origin = operation(1, first);
  const completed = confirmOriginal(summarize(registerOriginal(undefined, origin), first), origin, journal(first));
  const removed = rotateWithdrawalGeneration(removeDisputed(completed, first));
  const retry = event(START + 61 * DAY, { eventIdentity: createEventIdentity(1, "event-reminted-oak") });
  const observed = summarize(removed, retry);
  const wrong = operation(origin.sequence, retry);
  assert.equal(observed.operationThrough, origin.sequence);
  assert.deepEqual(registerOriginal(observed, wrong), observed);
  assert.deepEqual(confirmOriginal(observed, wrong, journal(retry)), observed);
  assert.deepEqual(observed.baseline, []);
});

test("a dispute before the first outcome cancels the original binding", () => {
  const first = event(START, { id: "event-unfinished-fir" });
  const origin = operation(1, first);
  const registered = registerOriginal(undefined, origin);
  const disputed = summarize(registered, { ...first, outcome: "disputed" });
  assert.equal(disputed.operationThrough, 1);
  assert.deepEqual(disputed.pendingOperations, []);
  const retry = event(START + DAY, { id: "event-unfinished-fir-copy" });
  const reminted = operation(1, retry);
  const observed = summarize(registerOriginal(disputed, reminted), retry);
  assert.deepEqual(confirmOriginal(observed, reminted, journal(retry)), observed);
  assert.deepEqual(confirmOriginal(observed, origin, journal(first)).baseline, []);
});

test("expiry and capacity cannot make a pending operation sequence available for re-registration", () => {
  const first = event(START, { id: "event-pending-elm" });
  const original = operation(1, first);
  let summary = registerOriginal(undefined, original);
  for (let sequence = 2; sequence <= 129; sequence++) {
    const candidate = event(START, { id: `event-pending-${sequence}` });
    summary = registerOriginal(summary, operation(sequence, candidate));
  }
  assert.equal(summary.pendingOperations.length, 128);
  assert.ok(summary.pendingOperations.every(item => item.sequence !== original.sequence));
  assert.deepEqual(registerOriginal(summary, original), summary);

  const latest = event(START + 8 * DAY, { id: "event-expired-linden" });
  const expired = summarize(summary, latest);
  assert.equal(expired.operationThrough, 129);
  assert.deepEqual(expired.pendingOperations, []);
  assert.deepEqual(registerOriginal(expired, operation(129, latest)), expired);
  assert.deepEqual(confirmOriginal(expired, original, journal(first)), expired);
});

test("only original accepted outcomes can enter the baseline, even if confirmations arrive late", () => {
  const first = event(START, { id: "event-oak" });
  const near = event(START + HOUR, { id: "event-cypress" });
  const refused = event(START + 2 * HOUR, { id: "event-pine-refused", outcome: "refused" });
  let summary;
  for (const [index, item] of [first, near, refused].entries()) {
    summary = summarize(registerOriginal(summary, operation(index + 1, item)), item);
  }
  summary = confirmOriginal(summary, operation(3, refused), journal(refused, 1));
  summary = confirmOriginal(summary, operation(2, near), journal(near, 2));
  summary = confirmOriginal(summary, operation(1, first), journal(first, 3));
  assert.deepEqual(summary.baseline.map(entry => entry.id), [near.id]);
  assert.deepEqual(summary.pendingOperations, []);
});

test("legacy summaries require a trusted operation cutover watermark before registering", () => {
  const current = regularHistory();
  const { operationThrough: _watermark, requestThrough: _request, evidenceThrough: _evidence, pendingOperations: _pending,
    ...previous } = current;
  const legacy = { ...previous, version: 7 };
  const origin = event(START + 7 * DAY, { id: "event-cutover-rowan", action: DELETE });
  assert.throws(() => registerOriginal(legacy, operation(6, origin)), /operation watermark initialization/);
  const migrated = advanceEvidenceWatermark(advanceRequestWatermark(advanceOperationWatermark(legacy, 5), 5), 0);
  assert.deepEqual(registerOriginal(migrated, operation(5, origin)), migrated);
  assert.throws(() => advanceOperationWatermark(migrated, 4), /operation watermark/);

  const accepted = summarize(registerOriginal(migrated, operation(6, origin)), origin);
  assert.equal(confirmOriginal(accepted, operation(6, origin), journal(origin)).baseline.at(-1).id, origin.id);
  assert.throws(() => confirmOriginal({ ...accepted, operationThrough: 5 }, operation(6, origin), journal(origin)),
    /pending operation sequence/);
});

test("replay learns from registered original attempts and ignores mistaken retry confirmations", () => {
  const original = event(START, { id: "event-replay-original" });
  const retry = event(START + DAY, { id: "event-replay-reminted", action: DELETE });
  const next = event(START + 2 * DAY);
  const origin = operation(1, original);
  const wrong = operation(1, retry);
  const stream = [
    { type: "register_operation", operation: origin, requestSequence: 1 }, original,
    { type: "register_operation", operation: wrong, requestSequence: 1 }, retry,
    { type: "confirm_operation", operation: wrong, requestSequence: 1, evidence: journal(retry) },
  ];
  const policy = { minHistoryDays: 1 };
  assert.deepEqual(replay([...stream, next], policy), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 }, reasons: { not_enough_history: 3 },
  });
  assert.deepEqual(replay([...stream, { type: "confirm_operation", operation: origin, requestSequence: 1,
    evidence: journal(original) }, next], policy), {
    levels: { ordinary: 1, unusual: 2, alarming: 0 }, reasons: { not_enough_history: 2 },
  });
});

test("recreating the idempotency record for the same request cannot teach the baseline", () => {
  const first = event(START, { id: "event-original-maple" });
  const original = operation(1, first);
  const registered = registerOperation(undefined, original, 11);
  const learned = confirmOperation(summarize(registered, first), original, 11, journal(first));
  const retry = event(START + 2 * DAY, { id: "event-reminted-maple" });
  const replacement = operation(2, retry);
  const observed = summarize(registerOperation(learned, replacement, 11), retry);
  assert.deepEqual(confirmOperation(observed, replacement, 11, journal(retry)).baseline, learned.baseline);
});

test("a reminted idempotency record cannot displace an original pending request", () => {
  const first = event(START, { action: DELETE, id: "event-original-spruce" });
  const origin = operation(51, first);
  const observed = summarize(registerOperation(undefined, origin, 500), first);
  const retry = event(START + DAY, { action: DELETE, id: "event-reminted-spruce" });
  const replacement = operation(52, retry);
  assert.deepEqual(registerOperation(observed, replacement, 500), observed);
  const withRetry = summarize(observed, retry);

  assert.deepEqual(confirmOperation(withRetry, replacement, 500, journal(retry)), withRetry);
  assert.deepEqual(confirmOperation(withRetry, origin, 501, journal(first)), withRetry);
  const confirmed = confirmOperation(withRetry, origin, 500, journal(first));
  assert.deepEqual(confirmed.baseline.map(entry => entry.id), [first.id]);
});

test("a consumed request stays blocked after dispute, generation rotation, and expiry", () => {
  const first = event(START, { id: "event-original-alder" });
  const origin = operation(21, first);
  const observed = summarize(registerOperation(undefined, origin, 75), first);
  const learned = confirmOperation(observed, origin, 75, journal(first));
  const retired = rotateWithdrawalGeneration(removeDisputed(learned, first));
  const retry = event(START + 61 * DAY, { eventIdentity: createEventIdentity(1, "event-reminted-alder") });
  const replacement = operation(22, retry);
  const resumed = JSON.parse(JSON.stringify(retired));
  const withRetry = summarize(registerOperation(resumed, replacement, 75), retry);
  assert.equal(withRetry.requestThrough, 75);
  assert.deepEqual(confirmOperation(withRetry, replacement, 75, journal(retry)).baseline, []);

  const next = event(retry.time + DAY, { eventIdentity: createEventIdentity(1, "event-new-willow") });
  const nextOrigin = operation(23, next);
  const nextObserved = summarize(registerOperation(withRetry, nextOrigin, 76), next);
  assert.deepEqual(confirmOperation(nextObserved, nextOrigin, 76, journal(next)).baseline.map(entry => entry.id), ["event-new-willow"]);
});

test("version 8 bindings cannot be confirmed without original request provenance", () => {
  const first = event(START, { id: "event-before-cutover" });
  const origin = operation(5, first);
  const current = summarize(registerOperation(undefined, origin, 80), first);
  const { requestThrough: _watermark, evidenceThrough: _evidence, pendingOperations, ...existing } = current;
  const legacy = {
    ...existing, version: 8,
    pendingOperations: pendingOperations.map(({ requestSequence: _request, ...pending }) => pending),
  };
  const next = event(START + DAY, { id: "event-after-cutover" });
  const replacement = operation(6, next);
  assert.throws(() => registerOperation(legacy, replacement, 81), /request watermark initialization/);
  const migrated = advanceEvidenceWatermark(advanceRequestWatermark(legacy, 80), 0);
  assert.equal(migrated.version, 10);
  assert.equal(migrated.operationThrough, 5);
  assert.deepEqual(migrated.pendingOperations, []);
  assert.deepEqual(confirmOperation(migrated, origin, 80, journal(first)), migrated);
  assert.deepEqual(registerOperation(migrated, replacement, 80), migrated);
  assert.throws(() => advanceRequestWatermark(migrated, 79), /request watermark/);
  assert.throws(() => registerOperation(migrated, replacement), /request sequence/);

  const registered = registerOperation(migrated, replacement, 81);
  assert.throws(() => confirmOperation({ ...registered, requestThrough: 80 }, replacement, 81, journal(next)), /pending request sequence/);
  const recorded = summarize(registered, next);
  assert.equal(confirmOperation(recorded, replacement, 81, journal(next)).baseline.at(-1).id, next.id);
});

test("replay blocks reminted idempotency records and treats legacy operation markers as risk-only history", () => {
  const first = event(START, { id: "event-replay-first" });
  const retry = event(START + DAY, { id: "event-replay-reminted", action: DELETE });
  const candidate = event(START + 2 * DAY, { action: DELETE });
  const original = operation(31, first);
  const replacement = operation(32, retry);
  const policy = { minHistoryDays: 1 };
  const origination = [
    { type: "register_operation", operation: original, requestSequence: 6 }, first,
    { type: "confirm_operation", operation: original, requestSequence: 6, evidence: journal(first) },
  ];
  const retried = [
    { type: "register_operation", operation: replacement, requestSequence: 6 }, retry,
    { type: "confirm_operation", operation: replacement, requestSequence: 6, evidence: journal(retry) }, candidate,
  ];
  const report = replay([...origination, ...retried], policy);
  assert.equal(report.levels.ordinary, 0);
  assert.equal(report.reasons.first_action, 2);

  const legacy = [...origination, ...retried].map(entry => {
    const { requestSequence: _sequence, evidence: _evidence, ...record } = entry;
    return record;
  });
  assert.deepEqual(replay(legacy, policy), {
    levels: { ordinary: 0, unusual: 3, alarming: 0 },
    reasons: { not_enough_history: 3 },
  });
});

test("reissuing a request sequence cannot turn the original journal record into a new operation", () => {
  const first = event(START, { id: "event-journal-ginkgo" });
  const original = operation(1, first);
  const evidence = { sequence: 101, event: first };
  const observed = summarize(registerOperation(undefined, original, 1), first);
  const learned = confirmOperation(observed, original, 1, evidence);
  const retry = event(START + 2 * DAY, { id: "event-journal-ginkgo-copy" });
  const replacement = operation(2, retry);
  const withRetry = summarize(registerOperation(learned, replacement, 2), retry);
  assert.deepEqual(confirmOperation(withRetry, replacement, 2, evidence).baseline, learned.baseline);
});

test("an unused journal observation cannot confirm a reminted pending request", () => {
  const original = event(START, { id: "event-original-cedar" });
  const origin = operation(1, original);
  const initial = summarize(registerOperation(undefined, origin, 1), original);
  const retry = event(START + DAY, { id: "event-reminted-cedar" });
  const replacement = operation(2, retry);
  const observed = summarize(registerOperation(initial, replacement, 2), retry);
  const evidence = journal(original, 51);

  assert.deepEqual(confirmOperation(observed, replacement, 2, evidence), observed);
  const confirmed = confirmOperation(observed, origin, 1, evidence);
  assert.deepEqual(confirmed.baseline.map(entry => entry.id), [original.id]);
  assert.equal(confirmed.evidenceThrough, 51);
});

test("a consumed journal position stays closed after withdrawal, rotation, and expiry", () => {
  const original = event(START, { id: "event-original-oak" });
  const origin = operation(1, original);
  const confirmed = confirmOperation(summarize(registerOperation(undefined, origin, 1), original),
    origin, 1, journal(original, 71));
  const withdrawn = rotateWithdrawalGeneration(removeDisputed(confirmed, original));
  const retry = event(START + 61 * DAY, { eventIdentity: createEventIdentity(1, "event-reminted-oak") });
  const replacement = operation(2, retry);
  const observed = summarize(registerOperation(JSON.parse(JSON.stringify(withdrawn)), replacement, 2), retry);
  assert.equal(observed.evidenceThrough, 71);
  assert.deepEqual(confirmOperation(observed, replacement, 2, journal(retry, 71)), observed);

  const next = event(START + 62 * DAY, { eventIdentity: createEventIdentity(1, "event-new-fir") });
  const nextOrigin = operation(3, next);
  const nextObserved = summarize(registerOperation(observed, nextOrigin, 3), next);
  assert.deepEqual(confirmOperation(nextObserved, nextOrigin, 3, journal(next, 72)).baseline.map(entry => entry.id),
    ["event-new-fir"]);
});

test("journal observations must match the retained behavior and outcome, not just the receipt", () => {
  const first = event(START, { id: "event-journal-hazel" });
  const origin = operation(1, first);
  const observed = summarize(registerOperation(undefined, origin, 1), first);
  for (const different of [
    { action: DELETE }, { target: "report-unrelated" }, { deviceId: "device-unrelated" },
    { place: "region-unrelated" }, { timeZone: "America/New_York" }, { outcome: "refused" },
  ]) {
    assert.deepEqual(confirmOperation(observed, origin, 1, journal({ ...first, ...different }, 1)), observed);
  }
  assert.throws(() => confirmOperation(observed, origin, 1), /operation evidence/);
  assert.equal(confirmOperation(observed, origin, 1, journal(first, 1)).baseline.at(-1).id, first.id);
});

test("version 9 cutover requires a trusted journal watermark before admitting matching observations", () => {
  const first = event(START, { id: "event-journal-before-cutover" });
  const origin = operation(1, first);
  const observed = summarize(registerOperation(undefined, origin, 1), first);
  const { evidenceThrough: _evidence, ...previous } = observed;
  const legacy = { ...previous, version: 9 };
  assert.throws(() => confirmOperation(legacy, origin, 1, journal(first, 8)), /evidence watermark initialization/);
  const migrated = advanceEvidenceWatermark(legacy, 8);
  assert.equal(migrated.version, 10);
  assert.deepEqual(confirmOperation(migrated, origin, 1, journal(first, 8)), migrated);
  assert.throws(() => advanceEvidenceWatermark(migrated, 7), /evidence watermark/);

  const next = event(START + DAY, { id: "event-journal-after-cutover" });
  const nextOrigin = operation(2, next);
  const nextObserved = summarize(registerOperation(migrated, nextOrigin, 2), next);
  assert.equal(confirmOperation(nextObserved, nextOrigin, 2, journal(next, 9)).baseline.at(-1).id, next.id);
});

test("replay ignores confirmations without evidence and blocks freshly numbered retries", () => {
  const first = event(START, { id: "event-journal-replay-first" });
  const retry = event(START + DAY, { id: "event-journal-replay-reminted", action: DELETE });
  const next = event(START + 2 * DAY, { action: DELETE });
  const original = operation(1, first);
  const replacement = operation(2, retry);
  const evidence = journal(first, 1);
  const beginning = [{ type: "register_operation", operation: original, requestSequence: 1 }, first];
  const tail = [
    { type: "register_operation", operation: replacement, requestSequence: 2 }, retry,
    { type: "confirm_operation", operation: replacement, requestSequence: 2, evidence }, next,
  ];
  const policy = { minHistoryDays: 1 };
  assert.deepEqual(replay([
    ...beginning, { type: "confirm_operation", operation: original, requestSequence: 1 }, ...tail,
  ], policy), { levels: { ordinary: 0, unusual: 3, alarming: 0 }, reasons: { not_enough_history: 3 } });
  const verified = replay([
    ...beginning, { type: "confirm_operation", operation: original, requestSequence: 1, evidence }, ...tail,
  ], policy);
  assert.equal(verified.reasons.not_enough_history, 1);
  assert.equal(verified.reasons.first_action, 2);
  assert.equal(verified.levels.ordinary, 0);
});

test("replay returns the report and retained summary from the same stream", () => {
  const first = event(START, { id: "event-replay-retained" });
  const origin = operation(4, first);
  const evidence = journal(first, 12);
  const dispute = { ...first, outcome: "disputed" };
  const fresh = event(START + DAY, { eventIdentity: createEventIdentity(1, "event-replay-fresh") });
  const events = [
    { type: "register_operation", operation: origin },
    { type: "register_operation", operation: origin, requestSequence: 8 },
    first,
    { type: "confirm_baseline", attempt: first.attempt },
    { type: "confirm_operation", operation: origin, requestSequence: 8 },
    { type: "confirm_operation", operation: origin, requestSequence: 8, evidence },
    dispute,
    { type: "rotate_withdrawal_generation" },
    fresh,
  ];
  const registered = registerOperation(undefined, origin, 8);
  const confirmed = confirmOperation(summarize(registered, first), origin, 8, evidence);
  const rotated = rotateWithdrawalGeneration(summarize(confirmed, dispute));
  const { report, summary } = replayWithSummary(events, {});
  assert.deepEqual(report, replay(events, {}));
  assert.deepEqual(summary, summarize(rotated, fresh));
  assert.deepEqual(summary.recent.map(({ id }) => id), ["event-replay-fresh"]);
  assert.deepEqual(replayWithSummary([], {}), { report: replay([], {}), summary: undefined });
});

test("rotation preserves summary state beyond fields scoped to a generation", () => {
  const first = event(START, { id: "event-rotation-state" });
  const disputed = event(START, { id: "event-rotation-disputed", outcome: "disputed" });
  const before = summarize(seedPriorSample(undefined, first), disputed);
  const next = event(START + DAY, { id: "event-pending-state" });
  const pending = registerOperation(advanceEvidenceWatermark(before, 14), operation(3, next), 9);
  const original = { ...pending, recentTruncatedThrough: START, anonymousWithdrawalOverflow: true };
  const { generation, pendingOperations, withdrawals, withdrawnIds, anonymousWithdrawalOverflow, ...preserved } = original;
  const actual = rotateWithdrawalGeneration(original);
  assert.deepEqual(actual, { ...preserved, generation: generation + 1, pendingOperations: [], withdrawals: [] });
  assert.equal(pendingOperations.length, 1);
  assert.deepEqual(withdrawals, [{ at: START, id: disputed.id }]);
});
