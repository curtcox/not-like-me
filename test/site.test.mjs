import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateScenario, sampleScenario, walkthroughDocument, walkthroughScenario, walkthroughSteps,
} from "../site-dist/scenarios.mjs";
import { createDrafts, exportScenario, importScenario, readScenarioLink, shareScenario } from "../site-dist/transfer.mjs";

const siteUrl = "https://example.github.io/not-like-me/";

test("site presets use the built library and expose all three levels", () => {
  const expected = { ordinary: "ordinary", device: "alarming", refusals: "alarming", cold: "unusual", retry: "unusual" };
  for (const [key, level] of Object.entries(expected)) {
    const { result } = evaluateScenario(sampleScenario(key));
    assert.equal(result.level, level, key);
  }
  const retry = evaluateScenario(sampleScenario("retry"));
  assert.equal(retry.summary.baseline.length, 5);
  assert.ok(retry.summary.baseline.every(sample => sample.action === "example:report:view"));
  assert.ok(retry.result.reasons.some(reason => reason.code === "first_action"));
  assert.equal(retry.report.levels.alarming, 1);
});

test("Fragment Kit share URLs and JSON preserve custom data, policies, and signals", () => {
  const scenario = sampleScenario("ordinary");
  scenario.candidate.target = "report-mint";
  scenario.policy = { weights: { first_target: 0 }, unusualThreshold: 4, alarmingThreshold: 9 };
  scenario.extraSignals = [{ code: "extra:example", text: "Résumé — synthetic", weight: 5 }];
  const url = shareScenario(scenario, siteUrl);
  assert.equal(new URL(url).pathname, "/not-like-me/");
  assert.match(new URL(url).hash, /^#v1\./);
  assert.deepEqual(readScenarioLink(url), scenario);
  assert.deepEqual(importScenario(exportScenario(scenario)), scenario);
  assert.equal(evaluateScenario(readScenarioLink(url)).result.level, "unusual");
});

test("walkthrough learns genuine attempts and blocks a reissued retry with its original journal row", () => {
  const steps = ["cold", "observe", "confirm", "warm", "retry", "blocked"]
    .map(id => evaluateScenario(walkthroughScenario(id)));
  assert.deepEqual(steps.map(({ result, summary }) => [
    result.level, summary?.baseline.length ?? 0, summary?.recent.length ?? 0,
  ]), [
    ["unusual", 0, 0],
    ["unusual", 0, 1],
    ["unusual", 1, 1],
    ["ordinary", 5, 5],
    ["unusual", 5, 6],
    ["unusual", 5, 6],
  ]);
  const before = steps[4];
  const after = steps[5];
  const scenario = walkthroughScenario("blocked");
  const [registration, original, confirmation] = scenario.history.slice(0, 3);
  const [newRegistration, reissued, rejected] = scenario.history.slice(-3);
  assert.notEqual(reissued.id, original.id);
  assert.notDeepEqual(reissued.attempt, original.attempt);
  assert.notEqual(newRegistration.operation.sequence, registration.operation.sequence);
  assert.notEqual(newRegistration.requestSequence, registration.requestSequence);
  assert.deepEqual(rejected.evidence, confirmation.evidence);
  assert.ok(rejected.evidence.sequence < before.summary.evidenceThrough);
  assert.ok(before.summary.pendingOperations.some(operation => operation.sequence === newRegistration.operation.sequence));
  assert.deepEqual(after, before);
  assert.ok(after.result.reasons.some(reason => reason.code === "first_device"));
  assert.ok(after.summary.baseline.every(sample => sample.deviceId !== reissued.deviceId));

  rejected.evidence = { ...rejected.evidence, sequence: before.summary.evidenceThrough + 1 };
  assert.deepEqual(evaluateScenario(scenario), before);
});

test("a fresh matching journal row teaches the baseline when the journal misclassifies the retry as new", () => {
  const blocked = walkthroughScenario("blocked");
  const link = shareScenario(walkthroughDocument("journal-error"), siteUrl);
  const mistaken = walkthroughScenario(readScenarioLink(link).walkthrough);
  const before = evaluateScenario(blocked);
  const after = evaluateScenario(mistaken);
  const reissued = mistaken.history.at(-2);
  const { evidence, ...confirmation } = mistaken.history.at(-1);

  assert.deepEqual(mistaken.history.slice(0, -1), blocked.history.slice(0, -1));
  assert.deepEqual({ ...confirmation, evidence: blocked.history.at(-1).evidence }, blocked.history.at(-1));
  assert.deepEqual(mistaken.candidate, blocked.candidate);
  assert.deepEqual(evidence.event, reissued);
  assert.ok(evidence.sequence > before.summary.evidenceThrough);
  assert.equal(after.summary.evidenceThrough, evidence.sequence);
  assert.deepEqual(after.summary.recent, before.summary.recent);
  assert.deepEqual(after.summary.pendingOperations, []);
  assert.deepEqual(after.summary.baseline, [...before.summary.baseline, before.summary.recent.at(-1)]);
  assert.equal(after.summary.baseline.at(-1).deviceId, mistaken.candidate.deviceId);
  assert.equal(before.result.level, "unusual");
  assert.ok(before.result.reasons.some(reason => reason.code === "first_device"));
  assert.deepEqual(after.result, { level: "ordinary", reasons: [] });
});

test("the original request sequence blocks the same retry even with a fresh matching journal row", () => {
  const mistaken = walkthroughScenario("journal-error");
  const guarded = walkthroughScenario("stable-request");
  const { summary: warm } = evaluateScenario(walkthroughScenario("warm"));
  const { summary, result } = evaluateScenario(guarded);
  const [registration, observation, confirmation] = guarded.history.slice(-3);
  const requestSequence = guarded.history[0].requestSequence;
  const [reissuedRegistration, reissuedObservation, reissuedConfirmation] = mistaken.history.slice(-3);

  assert.deepEqual(registration, { ...reissuedRegistration, requestSequence });
  assert.deepEqual(observation, reissuedObservation);
  assert.deepEqual(confirmation, { ...reissuedConfirmation, requestSequence });
  assert.deepEqual(guarded.candidate, mistaken.candidate);
  assert.ok(confirmation.evidence.sequence > warm.evidenceThrough);
  assert.deepEqual(summary.baseline, warm.baseline);
  assert.equal(summary.recent.at(-1).attempt.id, observation.attempt.id);
  assert.deepEqual(summary.pendingOperations, []);
  assert.equal(summary.requestThrough, warm.requestThrough);
  assert.equal(summary.operationThrough, warm.operationThrough);
  assert.equal(summary.evidenceThrough, warm.evidenceThrough);
  assert.equal(result.level, "unusual");
  assert.ok(result.reasons.some(reason => reason.code === "first_device"));
});

test("a genuine request still teaches after the guarded retry, including for a new user", () => {
  const guarded = walkthroughScenario("stable-request");
  const shared = readScenarioLink(shareScenario(walkthroughDocument("genuine-next"), siteUrl));
  const next = walkthroughScenario(shared.walkthrough);
  const [registration, observation, confirmation] = next.history.slice(-3);
  const { summary: before } = evaluateScenario(guarded);
  const { summary: after, result } = evaluateScenario(next);

  assert.deepEqual(next.history.slice(0, -3), guarded.history);
  assert.deepEqual(next.candidate, guarded.candidate);
  assert.ok(registration.requestSequence > before.requestThrough);
  assert.equal(after.requestThrough, registration.requestSequence);
  assert.equal(after.evidenceThrough, confirmation.evidence.sequence);
  assert.deepEqual(after.baseline, [...before.baseline, after.recent.at(-1)]);
  assert.equal(after.baseline.at(-1).attempt.id, observation.attempt.id);
  assert.deepEqual(result, { level: "ordinary", reasons: [] });

  const first = { ...next, history: next.history.slice(-3) };
  const learned = evaluateScenario(first);
  assert.equal(learned.summary.baseline.length, 1);
  assert.equal(learned.summary.baseline[0].attempt.id, observation.attempt.id);
  assert.ok(learned.result.reasons.some(reason => reason.code === "not_enough_history"));
});

test("a fresh sequence from the trusted request store lets the retry teach when the journal also matches", () => {
  const guarded = walkthroughScenario("stable-request");
  const shared = readScenarioLink(shareScenario(walkthroughDocument("request-store-error"), siteUrl));
  const mistaken = walkthroughScenario(shared.walkthrough);
  const [registration, observation, confirmation] = mistaken.history.slice(-3);
  const [guardedRegistration, guardedObservation, guardedConfirmation] = guarded.history.slice(-3);
  const before = evaluateScenario(guarded);
  const after = evaluateScenario(mistaken);

  assert.deepEqual(mistaken.history.slice(0, -3), guarded.history.slice(0, -3));
  assert.deepEqual(mistaken.candidate, guarded.candidate);
  assert.deepEqual(registration, { ...guardedRegistration, requestSequence: confirmation.requestSequence });
  assert.deepEqual(observation, guardedObservation);
  assert.deepEqual(confirmation, { ...guardedConfirmation, requestSequence: registration.requestSequence });
  assert.ok(registration.requestSequence > before.summary.requestThrough);
  assert.equal(after.summary.requestThrough, registration.requestSequence);
  assert.equal(after.summary.evidenceThrough, confirmation.evidence.sequence);
  assert.deepEqual(after.summary.recent, before.summary.recent);
  assert.equal(before.summary.baseline.length, 5);
  assert.deepEqual(after.summary.baseline, [...before.summary.baseline, before.summary.recent.at(-1)]);
  assert.equal(after.summary.baseline.at(-1).attempt.id, observation.attempt.id);
  assert.equal(before.result.level, "unusual");
  assert.deepEqual(after.result, { level: "ordinary", reasons: [] });
});

test("a fresh request-store sequence alone cannot make an original journal row teach again", () => {
  const mistaken = walkthroughScenario("request-store-error");
  const last = mistaken.history.at(-1);
  last.evidence = mistaken.history[2].evidence;

  const { result, summary } = evaluateScenario(mistaken);
  const { summary: warm } = evaluateScenario(walkthroughScenario("warm"));
  assert.equal(summary.requestThrough, last.requestSequence);
  assert.equal(summary.evidenceThrough, warm.evidenceThrough);
  assert.deepEqual(summary.baseline, warm.baseline);
  assert.equal(result.level, "unusual");
  assert.ok(result.reasons.some(reason => reason.code === "first_device"));
});

test("Fragment Kit links, files, and drafts preserve compact walkthrough steps", () => {
  for (const { id } of walkthroughSteps) {
    const step = walkthroughDocument(id);
    const url = shareScenario(step, siteUrl);
    assert.match(new URL(url).hash, /^#v1\./);
    assert.ok(new URL(url).hash.length < 256);
    assert.deepEqual(readScenarioLink(url), step);
    assert.deepEqual(importScenario(exportScenario(step)), step);
  }
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value) };
  const blocked = walkthroughDocument("blocked");
  assert.equal(createDrafts(storage).attempt(blocked, true), true);
  assert.deepEqual(createDrafts(storage).list(), [blocked]);
  assert.throws(() => shareScenario({ version: 1, walkthrough: "unknown" }, siteUrl), /unknown walkthrough step/i);
  assert.throws(() => exportScenario({ ...blocked, history: [] }), /invalid walkthrough document/i);
});

test("Fragment Kit drafts restore local snapshots and retain previous ones", () => {
  const contents = new Map();
  const storage = { getItem: key => contents.get(key), setItem: (key, value) => contents.set(key, value) };
  const first = sampleScenario("ordinary");
  const latest = sampleScenario("cold");
  const drafts = createDrafts(storage);
  assert.equal(drafts.attempt(first, true), true);
  drafts.opened();
  assert.equal(drafts.attempt(latest, true), true);
  assert.deepEqual(createDrafts(storage).list(), [latest, first]);
});

test("the demo rejects malformed links, foreign documents, and out-of-bounds data", () => {
  assert.throws(() => readScenarioLink(siteUrl + "#v1.invalid"), /shared source/i);
  assert.throws(() => readScenarioLink(siteUrl + "#guide"), /scenario link/);
  const foreign = JSON.parse(exportScenario(sampleScenario("ordinary")));
  foreign.type = "some-other-app";
  assert.throws(() => importScenario(JSON.stringify(foreign)), /some-other-app/);
  const oversized = sampleScenario("cold");
  oversized.extraSignals = [{ code: "extra:example", text: "x".repeat(65536), weight: 5 }];
  assert.throws(() => shareScenario(oversized, siteUrl), /64 KiB/);
});
