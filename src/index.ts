import { currentHistory, learn, requireChronology, withdraw } from "./history.js";
import { resolvePolicy } from "./policy.js";
import { score } from "./scoring.js";
import type { Assessment, Event, ExtraSignal, Policy, ReplayReport, Summary } from "./types.js";
import { check, prepare, validateSignals, validateSummary } from "./validation.js";

export type {
  Assessment, Event, Expectations, ExtraSignal, HistoryEntry, Level, Outcome,
  Policy, Reason, ReplayReport, Summary, WeightedReasonCode,
} from "./types.js";

/** Return a new bounded summary. Use undefined before the first event. */
export function summarize(summary: Summary | undefined, event: Event): Summary {
  validateSummary(summary);
  const prepared = prepare(event);
  requireChronology(prepared, summary);
  return learn(currentHistory(summary, prepared.time), prepared);
}

/** Assess prior history. The result can only be used to add verification. */
export function assess(
  event: Event,
  summary: Summary | undefined,
  policy: Policy,
  extraSignals: readonly ExtraSignal[] = [],
): Assessment {
  validateSummary(summary);
  const prepared = prepare(event);
  requireChronology(prepared, summary);
  const resolved = resolvePolicy(policy);
  validateSignals(extraSignals);
  return score(prepared, currentHistory(summary, prepared.time), resolved, extraSignals);
}

/** Withdraw matching retained evidence without advancing the summary's watermark. */
export function removeDisputed(summary: Summary, event: Event): Summary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  const prepared = prepare(event);
  return withdraw(summary, prepared);
}

/** Tally historical scrutiny before learning from each event in input order. */
export function replay(events: readonly Event[], policy: Policy): ReplayReport {
  check(Array.isArray(events), "replay events");
  const resolved = resolvePolicy(policy);
  const levels = { ordinary: 0, unusual: 0, alarming: 0 };
  const reasons: Record<string, number> = {};
  let summary: Summary | undefined;
  for (const event of events) {
    const prepared = prepare(event);
    requireChronology(prepared, summary);
    const history = currentHistory(summary, prepared.time);
    if (prepared.outcome !== "disputed") {
      const result = score(prepared, history, resolved, []);
      levels[result.level]++;
      for (const { code } of result.reasons) reasons[code] = (reasons[code] ?? 0) + 1;
    }
    summary = learn(history, prepared);
  }
  return { levels, reasons };
}
