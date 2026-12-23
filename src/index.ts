import { currentHistory, isRepeated, isWithdrawn, learn, possiblyWithdrawn, requireChronology, withdraw } from "./history.js";
import { resolvePolicy } from "./policy.js";
import { score } from "./scoring.js";
import type { Assessment, CurrentSummary, Event, ExtraSignal, Policy, ReplayReport, Summary } from "./types.js";
import { check, prepare, validateSignals, validateSummary } from "./validation.js";

export type {
  Assessment, CurrentSummary, Event, Expectations, ExtraSignal, HistoryEntry, LegacySummary, Level, Outcome,
  Policy, PreviousSummary, Reason, ReplayReport, Summary, WeightedReasonCode, Withdrawal,
} from "./types.js";

/** Return a new bounded summary. Use undefined before the first event. */
export function summarize(summary: Summary | undefined, event: Event): CurrentSummary {
  validateSummary(summary);
  const prepared = prepare(event);
  requireChronology(prepared, summary);
  if (summary !== undefined && isRepeated(summary, prepared)) return currentHistory(summary, summary.through);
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
  const candidate = isWithdrawn(summary, prepared) ? { ...prepared, outcome: "disputed" as const } : prepared;
  return score(candidate, currentHistory(summary, prepared.time), resolved, extraSignals, possiblyWithdrawn(summary, prepared));
}

/** Withdraw matching retained evidence without advancing the summary's watermark. */
export function removeDisputed(summary: Summary, event: Event): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  const prepared = prepare(event);
  return withdraw(currentHistory(summary, summary.through), prepared);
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
    if (isRepeated(summary, prepared)) continue;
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
