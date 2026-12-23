import { SUMMARY_VERSION } from "./types.js";
import type { CurrentSummary, HistoryEntry, OperationSummary, RequestSummary, Summary, Withdrawal, WithdrawalFilterStatus } from "./types.js";
import {
  BASELINE_DAYS, check, DAILY_SAMPLES, DAY, fields, identityFields, integer, MAX_TIME, PENDING_OPERATION_LIMIT,
  RECENT_DAYS, RECENT_LIMIT, record, token, utcDay, validateAttempt, validateIdentity, validateOperationData,
  validateOperationOrigin, WITHDRAWAL_LIMIT,
} from "./validation.js";
import type { PreparedEvent } from "./validation.js";
import { countSetBits, mayContainId, rememberIds, WITHDRAWN_ID_BITS, WITHDRAWN_ID_WORDS } from "./withdrawn-ids.js";

const watermarks = {
  attemptThrough: { since: 5, label: "attempt watermark", clearPending: false },
  operationThrough: { since: 8, label: "operation watermark", clearPending: true },
  requestThrough: { since: 9, label: "request watermark", clearPending: true },
  evidenceThrough: { since: 10, label: "evidence watermark", clearPending: false },
} as const;

const summaryFields = Object.entries({
  version: 1, through: 1, baseline: 1, recent: 1,
  withdrawals: 2, recentTruncatedThrough: 2,
  withdrawnIds: 3, anonymousWithdrawalOverflow: 3,
  generation: 4,
  attemptThrough: watermarks.attemptThrough.since,
  operationThrough: watermarks.operationThrough.since,
  pendingOperations: 8,
  requestThrough: watermarks.requestThrough.since,
  evidenceThrough: watermarks.evidenceThrough.since,
} satisfies Record<keyof CurrentSummary, Summary["version"]>);

const entryFields = [...identityFields, "time", "hour", "weekday", "generation", "attempt"];
const withdrawalEventFields = entryFields.filter(field => field !== "id");

export function activeGeneration(summary: Summary | undefined): number {
  return summary !== undefined && "generation" in summary ? summary.generation : 0;
}

export function attemptWatermark(summary: Summary | undefined): number {
  return summary !== undefined && "attemptThrough" in summary ? summary.attemptThrough : 0;
}

export function requireWritableSummary(summary: Summary | undefined): asserts summary is Extract<Summary, { attemptThrough: number }> {
  check(summary !== undefined && summary.version >= watermarks.attemptThrough.since, "legacy attempt watermark migration");
}

export function consumeReceipt(summary: CurrentSummary, sequence: number | undefined): CurrentSummary {
  return sequence === undefined || sequence <= summary.attemptThrough ? summary : { ...summary, attemptThrough: sequence };
}

export function advanceWatermark(summary: Summary, field: keyof typeof watermarks, sequence: number): CurrentSummary {
  validateSummary(summary);
  if (field === "attemptThrough") check(summary !== undefined, "summary");
  else requireWritableSummary(summary);
  const history = currentHistory(summary, summary.through);
  const { label, clearPending } = watermarks[field];
  integer(sequence, history[field] ?? 0, Number.MAX_SAFE_INTEGER, label);
  if (sequence === history[field]) return history;
  return { ...history, [field]: sequence, ...(clearPending ? { pendingOperations: [] } : {}) };
}

export function currentHistory(summary: Summary | undefined, time: number): CurrentSummary {
  const through = Math.max(time, summary?.through ?? time);
  const withdrawalHistory = summary?.version === 1 ? undefined : summary;
  const withdrawals = withdrawalHistory?.withdrawals ?? [];
  const truncated = summary?.version === 1 && summary.recent.length === RECENT_LIMIT
    ? summary.recent[0]?.time : withdrawalHistory?.recentTruncatedThrough;
  const filtered = summary !== undefined && summary.version !== 1 && summary.version !== 2;
  const withdrawnIds = filtered ? summary.withdrawnIds
    : rememberIds(undefined, withdrawals.flatMap(entry => "id" in entry ? [entry.id] : []));
  const recent = summary?.version === 6 ? summary.recent.map(({ baselineConfirmed: _confirmation, ...entry }) => entry)
    : summary?.recent ?? [];
  const operationThrough = summary === undefined ? 0 : "operationThrough" in summary ? summary.operationThrough : undefined;
  const requestThrough = summary === undefined ? 0 : "requestThrough" in summary ? summary.requestThrough : undefined;
  const evidenceThrough = summary === undefined ? 0 : summary.version === SUMMARY_VERSION ? summary.evidenceThrough : undefined;
  return {
    version: SUMMARY_VERSION,
    generation: activeGeneration(summary),
    attemptThrough: attemptWatermark(summary),
    through,
    baseline: summary?.baseline.filter(entry => utcDay(through) - utcDay(entry.time) < BASELINE_DAYS) ?? [],
    recent: recent.filter(entry => through - entry.time <= RECENT_DAYS * DAY),
    ...(operationThrough === undefined ? {} : { operationThrough }),
    ...(requestThrough === undefined ? {} : { requestThrough }),
    ...(evidenceThrough === undefined ? {} : { evidenceThrough }),
    pendingOperations: summary?.version === 9 || summary?.version === 10
      ? summary.pendingOperations.filter(operation => through - operation.time <= RECENT_DAYS * DAY) : [],
    withdrawals: withdrawals.filter(withdrawal =>
      "id" in withdrawal ? utcDay(through) - utcDay(withdrawal.at) < BASELINE_DAYS : withdrawal.at === through),
    ...(withdrawnIds !== undefined ? { withdrawnIds } : {}),
    ...(filtered && summary.anonymousWithdrawalOverflow && summary.through === through
      ? { anonymousWithdrawalOverflow: true } : {}),
    ...(truncated !== undefined && through - truncated <= DAY ? { recentTruncatedThrough: truncated } : {}),
  };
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
  requireWritableSummary(summary);
  const { withdrawnIds: _ids, anonymousWithdrawalOverflow: _overflow, ...history } = currentHistory(summary, summary.through);
  check(history.generation < Number.MAX_SAFE_INTEGER, "generation limit");
  return { ...history, generation: history.generation + 1, withdrawals: [], pendingOperations: [] };
}

function validateEntryData(value: Record<string, unknown>, generation: number, attemptThrough: number): void {
  validateIdentity(value);
  integer(value.time, -MAX_TIME, MAX_TIME, "summary entry time");
  integer(value.hour, 0, 23, "summary entry hour");
  integer(value.weekday, 0, 6, "summary entry weekday");
  if (value.generation !== undefined) integer(value.generation, 0, generation, "summary entry generation");
  if (value.attempt !== undefined) {
    validateAttempt(value.attempt, attemptThrough);
    check(value.attempt.generation === (value.generation ?? 0) && value.attempt.id === value.id,
      "summary entry attempt identity");
  }
}

function validateEntry(value: unknown, generation: number, attemptThrough: number, recent = false): asserts value is HistoryEntry {
  record(value, "summary entry");
  fields(value, recent ? [...entryFields, "outcome", "baselineConfirmed"] : [...entryFields, "outcome"], "summary entry fields");
  validateEntryData(value, generation, attemptThrough);
  check(value.outcome === "accepted" || value.outcome === "refused", "summary entry outcome");
  if (value.baselineConfirmed !== undefined) {
    check(value.baselineConfirmed === true && value.outcome === "accepted" && value.attempt !== undefined, "baseline confirmation flag");
  }
}

export function matchesWithdrawal(withdrawal: Withdrawal, event: PreparedEvent): boolean {
  if ("id" in withdrawal) return event.id === withdrawal.id;
  const original = withdrawal.event;
  if (original.attempt !== undefined) return event.attempt?.sequence === original.attempt.sequence;
  return event.id === undefined && event.time === original.time && event.action === original.action
    && event.target === original.target && event.deviceId === original.deviceId && event.place === original.place
    && event.hour === original.hour && event.weekday === original.weekday;
}

function validateWithdrawals(summary: Exclude<Summary, { version: 1 }>, generation: number, attemptThrough: number): void {
  check(Array.isArray(summary.withdrawals) && summary.withdrawals.length <= WITHDRAWAL_LIMIT, "withdrawal count");
  const ids = new Set<string>();
  const anonymous: Withdrawal[] = [];
  let previousTime = -Infinity;
  for (const withdrawal of summary.withdrawals) {
    record(withdrawal as unknown, "withdrawal");
    integer(withdrawal.at, -MAX_TIME, summary.through, "withdrawal time");
    check(withdrawal.at >= previousTime && utcDay(summary.through) - utcDay(withdrawal.at) < BASELINE_DAYS,
      "withdrawal age or order");
    previousTime = withdrawal.at;
    if (Object.hasOwn(withdrawal, "id") && "id" in withdrawal) {
      fields(withdrawal, ["at", "id"], "withdrawal fields");
      token(withdrawal.id, "withdrawn ID");
      check(!ids.has(withdrawal.id), "duplicate withdrawn ID");
      if (summary.version !== 2) check(mayContainId(summary.withdrawnIds, withdrawal.id), "withdrawn ID filter coverage");
      ids.add(withdrawal.id);
    } else {
      check("event" in withdrawal, "withdrawal selector");
      fields(withdrawal, ["at", "event"], "withdrawal fields");
      record(withdrawal.event, "withdrawal event");
      fields(withdrawal.event, withdrawalEventFields, "withdrawal event fields");
      validateEntryData(withdrawal.event, generation, attemptThrough);
      check((withdrawal.event.generation ?? 0) === generation, "withdrawal event generation");
      check(withdrawal.at === summary.through && withdrawal.event.time === withdrawal.at, "withdrawal event time");
      anonymous.push(withdrawal);
    }
  }
  if (ids.size === 0 && anonymous.length === 0) return;
  for (const entry of [...summary.baseline, ...summary.recent]) {
    if ((entry.generation ?? 0) !== generation) continue;
    check(entry.id === undefined ? !anonymous.some(withdrawal => matchesWithdrawal(withdrawal, entry)) : !ids.has(entry.id),
      "withdrawn entry in history");
  }
}

export function validateSummary(summary: Summary | undefined): void {
  if (summary === undefined) return;
  record(summary as unknown, "summary");
  integer(summary.version, 1, SUMMARY_VERSION, "summary version");
  fields(summary, summaryFields.filter(([, introduced]) => introduced <= summary.version).map(([field]) => field), "summary fields");
  const generation = activeGeneration(summary);
  const attemptThrough = attemptWatermark(summary);
  integer(generation, 0, Number.MAX_SAFE_INTEGER, "summary generation");
  integer(attemptThrough, 0, Number.MAX_SAFE_INTEGER, watermarks.attemptThrough.label);
  integer(summary.through, -MAX_TIME, MAX_TIME, "summary watermark");
  check(Array.isArray(summary.baseline) && summary.baseline.length <= BASELINE_DAYS * DAILY_SAMPLES, "baseline size");
  check(Array.isArray(summary.recent) && summary.recent.length <= RECENT_LIMIT, "recent size");

  let priorTime = -Infinity;
  let priorAttempt = 0;
  let priorDay = -Infinity;
  let samplesToday = 0;
  const lastByAction = new Map<string, number>();
  for (const entry of summary.baseline) {
    validateEntry(entry, generation, attemptThrough);
    if (entry.attempt !== undefined) {
      check(entry.attempt.sequence > priorAttempt, "baseline attempt order");
      priorAttempt = entry.attempt.sequence;
    }
    const day = utcDay(entry.time);
    check(entry.outcome === "accepted" && entry.time >= priorTime && entry.time <= summary.through
      && utcDay(summary.through) - day < BASELINE_DAYS, "baseline entry");
    if (day !== priorDay) samplesToday = 0;
    check(++samplesToday <= DAILY_SAMPLES, "daily sample count");
    check(entry.time - (lastByAction.get(entry.action) ?? -Infinity) >= DAY, "baseline action spacing");
    lastByAction.set(entry.action, entry.time);
    priorTime = entry.time;
    priorDay = day;
  }

  priorTime = -Infinity;
  priorAttempt = 0;
  for (const entry of summary.recent) {
    validateEntry(entry, generation, attemptThrough, summary.version === 6);
    if (entry.attempt !== undefined) {
      check(entry.attempt.sequence > priorAttempt, "recent attempt order");
      priorAttempt = entry.attempt.sequence;
    }
    check(entry.time >= priorTime && entry.time <= summary.through
      && summary.through - entry.time <= RECENT_DAYS * DAY, "recent entry");
    priorTime = entry.time;
  }
  if (summary.version !== 1 && summary.version !== 2) {
    check(summary.anonymousWithdrawalOverflow === undefined || summary.anonymousWithdrawalOverflow === true,
      "anonymous withdrawal overflow");
    if (summary.withdrawnIds !== undefined) {
      check(Array.isArray(summary.withdrawnIds) && summary.withdrawnIds.length === WITHDRAWN_ID_WORDS, "withdrawn ID filter size");
      for (const word of summary.withdrawnIds) integer(word, 0, 0xffffffff, "withdrawn ID filter word");
    }
  }
  if (summary.version !== 1) {
    if (summary.recentTruncatedThrough !== undefined) {
      integer(summary.recentTruncatedThrough, Math.max(-MAX_TIME, summary.through - DAY),
        summary.recent[0]?.time ?? summary.through, "recent truncation time");
    }
    validateWithdrawals(summary, generation, attemptThrough);
  }
  if (summary.version === 8 || summary.version === 9 || summary.version === SUMMARY_VERSION) validatePendingOperations(summary);
  if (summary.version === SUMMARY_VERSION && summary.evidenceThrough !== undefined) {
    integer(summary.evidenceThrough, 0, Number.MAX_SAFE_INTEGER, watermarks.evidenceThrough.label);
  }
}

function validatePendingOperations(summary: OperationSummary | RequestSummary | CurrentSummary): void {
  const through = summary.operationThrough;
  const requestThrough = summary.version !== 8 ? summary.requestThrough : undefined;
  if (through !== undefined) integer(through, 0, Number.MAX_SAFE_INTEGER, watermarks.operationThrough.label);
  if (requestThrough !== undefined) integer(requestThrough, 0, Number.MAX_SAFE_INTEGER, watermarks.requestThrough.label);
  check(Array.isArray(summary.pendingOperations) && summary.pendingOperations.length <= PENDING_OPERATION_LIMIT,
    "pending operations size");
  let previous = 0;
  let previousRequest = 0;
  const attempts = new Set<number>();
  for (const pending of summary.pendingOperations) {
    if (summary.version !== 8) {
      record(pending, "pending operation");
      fields(pending, ["sequence", "attempt", "time", "requestSequence"], "pending operation fields");
      validateOperationData(pending);
      check(requestThrough !== undefined, "request watermark initialization");
      integer(pending.requestSequence, previousRequest + 1, requestThrough, "pending request sequence");
      previousRequest = pending.requestSequence;
    } else {
      validateOperationOrigin(pending);
    }
    check(through !== undefined && pending.sequence > previous && pending.sequence <= through,
      "pending operation sequence");
    check(pending.attempt.generation === summary.generation && summary.through - pending.time <= RECENT_DAYS * DAY,
      "pending operation generation or age");
    check(!attempts.has(pending.attempt.sequence), "duplicate pending attempt");
    attempts.add(pending.attempt.sequence);
    previous = pending.sequence;
  }
}
