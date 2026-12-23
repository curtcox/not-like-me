import {
  attemptStatus, currentHistory, generationStatus, isRepeated, isWithdrawn, possiblyWithdrawn,
  recordAttempt, requireChronology, withdrawAttempt,
} from "./history.js";
import { admitOperation, bindOperation } from "./operations.js";
import { resolvePolicy } from "./policy.js";
import { score } from "./scoring.js";
import type {
  Assessment, AttemptReceipt, CurrentSummary, Event, ExtraSignal, OperationEvidence, OperationOrigin, Policy,
  ReplayEntry, ReplayReport, Summary, WithdrawalFilterStatus,
} from "./types.js";
import {
  check, fields, integer, prepare, prepareEvidence, validateAttempt, validateOperationOrigin, validateSignals, validateSummary,
} from "./validation.js";
import type { PreparedInput } from "./validation.js";
import { countSetBits, WITHDRAWN_ID_BITS } from "./withdrawn-ids.js";

export { createEventIdentity } from "./validation.js";

export type {
  Assessment, AttemptReceipt, ConfirmationSummary, CurrentSummary, Event, Expectations, ExtraSignal, FilteredSummary,
  FrozenSummary, GenerationalSummary, HistoryEntry, LegacySummary, Level, OperationEvidence, OperationOrigin, OperationSummary,
  Outcome, Policy, PreviousSummary, Reason, RecentEntry, ReplayEntry, ReplayReport, RequestSummary, SequencedSummary,
  Summary, WeightedReasonCode,
  Withdrawal, WithdrawalFilterStatus,
} from "./types.js";

/** Record an attempt for risk signals. Use undefined before the first event. */
export function summarize(summary: Summary | undefined, event: Event): CurrentSummary {
  validateSummary(summary);
  check(summary === undefined || summary.version >= 5, "legacy attempt watermark migration");
  return applyAttempt(summary, prepare(event)).next;
}

function applyAttempt(summary: Summary | undefined, input: PreparedInput): { next: CurrentSummary; prior?: CurrentSummary } {
  const prepared = input.event;
  const generation = generationStatus(input, summary);
  const receipt = attemptStatus(prepared, summary);
  check(receipt !== "missing", "attempt receipt");
  const suppressed = generation !== "active" || receipt === "mismatch" || receipt === "seen"
    || isRepeated(summary, prepared);
  if (!suppressed) requireChronology(prepared, summary);
  const prior = currentHistory(summary, suppressed && summary !== undefined ? summary.through : prepared.time);
  const recorded = receipt === "mismatch" && prepared.outcome !== "disputed"
    ? prior : consumeReceipt(prior, prepared.attempt?.sequence);
  if (prepared.outcome === "disputed") {
    return { next: withdrawAttempt(recorded, prepared) };
  }
  return suppressed ? { next: recorded } : { prior, next: recordAttempt(recorded, prepared) };
}

function consumeReceipt(summary: CurrentSummary, sequence: number | undefined): CurrentSummary {
  return sequence === undefined || sequence <= summary.attemptThrough ? summary : { ...summary, attemptThrough: sequence };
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
  const receipt = attemptStatus(prepared, summary);
  const suppression = status === "unverified" ? "unverified_event_generation"
    : status === "retired" ? "retired_event_generation"
      : possiblyWithdrawn(summary, prepared) ? "possible_disputed_event"
        : receipt === "seen" ? "replayed_attempt"
          : receipt !== "new" ? "unverified_attempt" : undefined;
  if (suppression === undefined) requireChronology(prepared, summary);
  const resolved = resolvePolicy(policy);
  validateSignals(extraSignals);
  const candidate = isWithdrawn(summary, prepared) ? { ...prepared, outcome: "disputed" as const } : prepared;
  const history = currentHistory(summary, suppression !== undefined && summary !== undefined ? summary.through : prepared.time);
  return score(candidate, history, resolved, extraSignals, suppression);
}

/** @deprecated Baseline confirmations are ignored. This function validates and upgrades existing summaries. */
export function confirmBaseline(summary: Summary, attempt: AttemptReceipt): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined && summary.version >= 5, "legacy attempt watermark migration");
  validateAttempt(attempt);
  return currentHistory(summary, summary.through);
}

/** Bind an operation to a sequence supplied by the original request source before recording the attempt. */
export function registerOperation(summary: Summary | undefined, origin: OperationOrigin, requestSequence: number): CurrentSummary {
  validateSummary(summary);
  validateOperationOrigin(origin);
  integer(requestSequence, 1, Number.MAX_SAFE_INTEGER, "request sequence");
  return bindOperation(currentHistory(summary, summary?.through ?? origin.time), origin, requestSequence);
}

/** Admit a retained first attempt only when the trusted operation journal independently records it. */
export function confirmOperation(
  summary: Summary,
  origin: OperationOrigin,
  requestSequence: number,
  evidence: OperationEvidence,
): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  validateOperationOrigin(origin);
  integer(requestSequence, 1, Number.MAX_SAFE_INTEGER, "request sequence");
  return admitOperation(currentHistory(summary, summary.through), origin, requestSequence, prepareEvidence(evidence));
}

/** Seed the operation watermark at cutover or retire pending operations through a trusted sequence. */
export function advanceOperationWatermark(summary: Summary, sequence: number): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined && summary.version >= 5, "legacy attempt watermark migration");
  const history = currentHistory(summary, summary.through);
  integer(sequence, history.operationThrough ?? 0, Number.MAX_SAFE_INTEGER, "operation watermark");
  if (sequence === history.operationThrough) return history;
  return { ...history, operationThrough: sequence, pendingOperations: [] };
}

/** Seed or raise the original request watermark using the request source's own sequence. */
export function advanceRequestWatermark(summary: Summary, sequence: number): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined && summary.version >= 5, "legacy attempt watermark migration");
  const history = currentHistory(summary, summary.through);
  integer(sequence, history.requestThrough ?? 0, Number.MAX_SAFE_INTEGER, "request watermark");
  if (sequence === history.requestThrough) return history;
  return { ...history, requestThrough: sequence, pendingOperations: [] };
}

/** Seed or raise the evidence watermark from a trusted operation journal at cutover. */
export function advanceEvidenceWatermark(summary: Summary, sequence: number): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined && summary.version >= 5, "legacy attempt watermark migration");
  const history = currentHistory(summary, summary.through);
  integer(sequence, history.evidenceThrough ?? 0, Number.MAX_SAFE_INTEGER, "evidence watermark");
  return { ...history, evidenceThrough: sequence };
}

/** Withdraw matching retained evidence without advancing the summary's watermark. */
export function removeDisputed(summary: Summary, event: Event): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  check(summary.version >= 5, "legacy attempt watermark migration");
  const input = prepare(event);
  const prepared = input.event;
  const generation = generationStatus(input, summary);
  check(generation !== "unverified" || prepared.attempt !== undefined, "dispute event identity");
  attemptStatus(prepared, summary);
  const history = consumeReceipt(currentHistory(summary, summary.through), prepared.attempt?.sequence);
  return withdrawAttempt(history, prepared);
}

/** Seed or advance the learning watermark from the caller's authoritative attempt log. */
export function advanceAttemptWatermark(summary: Summary, sequence: number): CurrentSummary {
  validateSummary(summary);
  check(summary !== undefined, "summary");
  const history = currentHistory(summary, summary.through);
  integer(sequence, history.attemptThrough, Number.MAX_SAFE_INTEGER, "attempt watermark");
  return consumeReceipt(history, sequence);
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
  check(summary.version >= 5, "legacy attempt watermark migration");
  const {
    generation, through, baseline, recent, recentTruncatedThrough, attemptThrough, operationThrough, requestThrough, evidenceThrough,
  } = currentHistory(summary, summary.through);
  check(generation < Number.MAX_SAFE_INTEGER, "generation limit");
  return {
    version: 10,
    generation: generation + 1,
    through,
    attemptThrough,
    baseline,
    recent,
    withdrawals: [],
    ...(operationThrough === undefined ? {} : { operationThrough }),
    ...(requestThrough === undefined ? {} : { requestThrough }),
    ...(evidenceThrough === undefined ? {} : { evidenceThrough }),
    pendingOperations: [],
    ...(recentTruncatedThrough === undefined ? {} : { recentTruncatedThrough }),
  };
}

/** Tally historical scrutiny in input order. Legacy confirmation markers have no effect. */
export function replay(events: readonly ReplayEntry[], policy: Policy): ReplayReport {
  check(Array.isArray(events as unknown), "replay events");
  const resolved = resolvePolicy(policy);
  const levels = { ordinary: 0, unusual: 0, alarming: 0 };
  const reasons: Record<string, number> = {};
  let summary: CurrentSummary | undefined;
  for (const event of events) {
    if (event !== null && typeof event === "object" && "type" in event) {
      if (event.type === "register_operation" || event.type === "confirm_operation") {
        const operationFields = ["type", "operation", "requestSequence"];
        if (event.type === "confirm_operation") operationFields.push("evidence");
        fields(event, operationFields, "replay operation fields");
        if (event.requestSequence === undefined) {
          check(event.type !== "confirm_operation" || event.evidence === undefined, "request sequence");
          validateOperationOrigin(event.operation);
        } else if (event.type === "register_operation") {
          summary = registerOperation(summary, event.operation, event.requestSequence);
        } else if (event.evidence !== undefined) {
          check(summary !== undefined, "replay operation confirmation");
          summary = confirmOperation(summary, event.operation, event.requestSequence, event.evidence);
        } else {
          // Older confirmation records carry no journal observation.
          validateOperationOrigin(event.operation);
          integer(event.requestSequence, 1, Number.MAX_SAFE_INTEGER, "request sequence");
        }
        continue;
      }
      if (event.type === "confirm_baseline") {
        fields(event, ["type", "attempt"], "replay confirmation fields");
        check(summary !== undefined, "replay confirmation");
        validateAttempt(event.attempt);
        continue;
      }
      fields(event, ["type"], "replay marker fields");
      check(event.type === "rotate_withdrawal_generation" && summary !== undefined, "replay rotation");
      summary = rotateWithdrawalGeneration(summary);
      continue;
    }
    const input = prepare(event);
    const { prior, next } = applyAttempt(summary, input);
    if (prior !== undefined) {
      const result = score(input.event, prior, resolved, []);
      levels[result.level]++;
      for (const { code } of result.reasons) reasons[code] = (reasons[code] ?? 0) + 1;
    }
    summary = next;
  }
  return { levels, reasons };
}
