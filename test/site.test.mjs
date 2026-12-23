import assert from "node:assert/strict";
import test from "node:test";
import { evaluateScenario, sampleScenario } from "../site-dist/scenarios.mjs";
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
