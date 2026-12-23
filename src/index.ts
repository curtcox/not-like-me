import {
  currentHistory, generationStatus, isRepeated, isWithdrawn, learn, possiblyWithdrawn, requireChronology, withdraw,
} from "./history.js";
import { resolvePolicy } from "./policy.js";
import { score } from "./scoring.js";
import type {
  Assessment, CurrentSummary, Event, ExtraSignal, Policy, ReplayEntry, ReplayReport, Summary, WithdrawalFilterStatus,
} from "./types.js";
import { check, fields, prepare, validateSignals, validateSummary } from "./validation.js";
import { countSetBits, WITHDRAWN_ID_BITS } from "./withdrawn-ids.js";

export { createEventIdentity } from "./validation.js";

export type {
  Assessment, CurrentSummary, Event, Expectations, ExtraSignal, FilteredSummary, HistoryEntry, LegacySummary, Level,
  Outcome, Policy, PreviousSummary, Reason, ReplayEntry, ReplayReport, Summary, WeightedReasonCode, Withdrawal,
  WithdrawalFilterStatus,
} from "./types.js";

/** Return a new bounded summary. Use undefined before the first event. */
export function summarize(summary: Summary | undefined, event: Event): CurrentSummary {
  validateSummary(summary);
  const input = prepare(event);
  const prepared = input.event;
  const status = generationStatus(input, summary);
  if (summary !== undefined && status !== "active") {
    check(status !== "unverified" || prepared.outcome !== "disputed", "dispute event identity");
    const history = currentHistory(summary, summary.through);
    return prepared.outcome === "disputed" ? withdraw(history, prepared) : history;
  }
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
  const input = prepare(event);
  const prepared = input.event;
  const status = generationStatus(input, summary);
  if (status === "active") requireChronology(prepared, summary);
  const resolved = resolvePolicy(policy);
  validateSignals(extraSignals);
  const candidate = isWithdrawn(summary, prepared) ? { ...prepared, outcome: "disputed" as const } : prepared;
  const history = currentHistory(summary, status !== "active" && summary !== undefined ? summary.through : prepared.time);
  if (status === "unverified") return score(candidate, history, resolved, extraSignals, "unverified_event_generation");
  if (status === "retired") return score(candidate, history, resolved, extraSignals, "retired_event_generation");
  const suppression = possiblyWithdrawn(summary, prepared) ? "possible_disputed_event" : undefined;
  return score(candidate, history, resolved, extraSignals, suppression);
}

/** Withdraw matching retained evidence without advancing the summary's watermark. */
export function removeDisputed(summary: Summary, event: Event): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  const input = prepare(event);
  check(generationStatus(input, summary) !== "unverified", "dispute event identity");
  return withdraw(currentHistory(summary, summary.through), input.event);
}

/** Inspect occupancy so callers can rotate before saturation. */
export function withdrawalFilterStatus(summary: Summary): WithdrawalFilterStatus {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  const history = currentHistory(summary, summary.through);
  const bitsSet = countSetBits(history.withdrawnIds);
  return { generation: history.generation, bitsSet, bitCount: WITHDRAWN_ID_BITS, saturated: bitsSet === WITHDRAWN_ID_BITS };
}

/** Open a fresh generation for new attempts. Retried attempts keep their original generation. */
export function rotateWithdrawalGeneration(summary: Summary): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  const { generation, through, baseline, recent, recentTruncatedThrough } = currentHistory(summary, summary.through);
  check(generation < Number.MAX_SAFE_INTEGER, "generation limit");
  return {
    version: 4,
    generation: generation + 1,
    through,
    baseline,
    recent,
    withdrawals: [],
    ...(recentTruncatedThrough === undefined ? {} : { recentTruncatedThrough }),
  };
}

/** Tally historical scrutiny before learning from each event in input order. */
export function replay(events: readonly ReplayEntry[], policy: Policy): ReplayReport {
  check(Array.isArray(events as unknown), "replay events");
  const resolved = resolvePolicy(policy);
  const levels = { ordinary: 0, unusual: 0, alarming: 0 };
  const reasons: Record<string, number> = {};
  let summary: CurrentSummary | undefined;
  for (const event of events) {
    if (event !== null && typeof event === "object" && "type" in event) {
      fields(event, ["type"], "replay marker fields");
      check(event.type === "rotate_withdrawal_generation" && summary !== undefined, "replay rotation");
      summary = rotateWithdrawalGeneration(summary);
      continue;
    }
    const input = prepare(event);
    const prepared = input.event;
    const status = generationStatus(input, summary);
    if (status !== "active" && summary !== undefined) {
      check(status !== "unverified" || prepared.outcome !== "disputed", "dispute event identity");
      if (prepared.outcome === "disputed") summary = withdraw(summary, prepared);
      continue;
    }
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
