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

test("walkthrough learns genuine attempts and keeps a reissued retry out of the baseline", () => {
  const steps = walkthroughSteps.map(({ id }) => evaluateScenario(walkthroughScenario(id)));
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

  // A separate genuine attempt with an independent, matching observation could teach on this day.
  const genuine = walkthroughScenario("blocked");
  genuine.history.at(-1).evidence = { sequence: before.summary.evidenceThrough + 1, event: reissued };
  assert.equal(evaluateScenario(genuine).summary.baseline.length, 6);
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
