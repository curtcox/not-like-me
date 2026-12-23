import type {
  AttemptReceipt, CurrentSummary, Event, ExtraSignal, HistoryEntry, OperationEvidence, OperationOrigin, OperationSummary,
  RequestSummary, Summary, Withdrawal,
} from "./types.js";
import { mayContainId, WITHDRAWN_ID_WORDS } from "./withdrawn-ids.js";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const BASELINE_DAYS = 60;
export const DAILY_SAMPLES = 16;
export const RECENT_DAYS = 7;
export const RECENT_LIMIT = 128;
export const PENDING_OPERATION_LIMIT = 128;
export const WITHDRAWAL_LIMIT = 128;

const MAX_TIME = 8_640_000_000_000_000;
const EVENT_IDENTITY_PREFIX = "v1:";
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const identityFields = ["action", "id", "target", "deviceId", "place"] as const;
const entryFields = [...identityFields, "time", "hour", "weekday", "generation", "attempt"];
const withdrawalEventFields = entryFields.filter(field => field !== "id");
const eventFields = [...identityFields, "time", "timeZone", "outcome", "tags", "generation", "originGeneration", "eventIdentity", "attempt"];

export type PreparedEvent = HistoryEntry | (Omit<HistoryEntry, "outcome"> & {
  readonly outcome: "disputed";
});

export interface PreparedInput {
  readonly event: PreparedEvent;
  readonly unverifiedGeneration?: number;
}

export interface PreparedEvidence {
  readonly sequence: number;
  readonly event: PreparedEvent & { readonly attempt: AttemptReceipt };
}

export function check(condition: unknown, field: string): asserts condition {
  if (!condition) throw new TypeError(`Invalid ${field}`);
}

export function record(value: unknown, field: string): asserts value is Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value), field);
  const prototype = Object.getPrototypeOf(value);
  check(prototype === null || Object.getPrototypeOf(prototype) === null, field);
}

export function fields(value: object, allowed: readonly string[], field: string): void {
  check(Reflect.ownKeys(value).every(key => typeof key === "string" && allowed.includes(key)), field);
}

export function token(value: unknown, field: string): asserts value is string {
  check(typeof value === "string" && value.length > 0 && value.length <= 128
    && !/[^A-Za-z0-9:_./=+-]/u.test(value), field);
}

export function integer(value: unknown, min: number, max: number, field: string): asserts value is number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max, field);
}

/** Encode the stable ID and its generation when an event first originates. */
export function createEventIdentity(generation: number, id: string): string {
  integer(generation, 0, Number.MAX_SAFE_INTEGER, "event identity generation");
  token(id, "event identity ID");
  return `${EVENT_IDENTITY_PREFIX}${generation}:${id}`;
}

function parseEventIdentity(value: unknown): { generation: number; id: string } {
  check(typeof value === "string" && value.length <= EVENT_IDENTITY_PREFIX.length + 16 + 1 + 128
    && value.startsWith(EVENT_IDENTITY_PREFIX), "event identity");
  const separator = value.indexOf(":", EVENT_IDENTITY_PREFIX.length);
  check(separator > EVENT_IDENTITY_PREFIX.length, "event identity separator");
  const generation = Number(value.slice(EVENT_IDENTITY_PREFIX.length, separator));
  const id = value.slice(separator + 1);
  check(value === createEventIdentity(generation, id), "event identity format");
  return { generation, id };
}

export function validateAttempt(value: unknown, latest = Number.MAX_SAFE_INTEGER): asserts value is AttemptReceipt {
  record(value, "attempt receipt");
  fields(value, ["sequence", "generation", "id"], "attempt receipt fields");
  integer(value.sequence, 1, latest, "attempt sequence");
  integer(value.generation, 0, Number.MAX_SAFE_INTEGER, "attempt generation");
  if (value.id !== undefined) token(value.id, "attempt receipt ID");
}

export function validateOperationOrigin(value: unknown): asserts value is OperationOrigin {
  record(value, "operation origin");
  fields(value, ["sequence", "attempt", "time"], "operation origin fields");
  validateOperationData(value);
}

function validateOperationData(value: Record<string, unknown>): asserts value is Record<string, unknown> & OperationOrigin {
  integer(value.sequence, 1, Number.MAX_SAFE_INTEGER, "operation sequence");
  validateAttempt(value.attempt);
  integer(value.time, -MAX_TIME, MAX_TIME, "operation time");
}

export function numberIn(value: unknown, min: number, max: number, field: string): asserts value is number {
  check(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max, field);
}

function identity(value: Record<string, unknown>): void {
  token(value.action, "action");
  for (const field of identityFields.slice(1)) {
    if (value[field] !== undefined) token(value[field], field);
  }
}

export function prepare(event: Event): PreparedInput {
  record(event, "event");
  fields(event, eventFields, "event fields");
  identity(event);
  integer(event.time, -MAX_TIME, MAX_TIME, "event time");
  if (event.generation !== undefined) integer(event.generation, 0, Number.MAX_SAFE_INTEGER, "event generation");
  if (event.originGeneration !== undefined) integer(event.originGeneration, 0, Number.MAX_SAFE_INTEGER, "origin generation");
  const bound = event.eventIdentity === undefined ? undefined : parseEventIdentity(event.eventIdentity);
  if (event.attempt !== undefined) validateAttempt(event.attempt);
  check(event.outcome === "accepted" || event.outcome === "refused" || event.outcome === "disputed", "outcome");
  if (event.tags !== undefined) {
    check(Array.isArray(event.tags) && event.tags.length <= 32, "tags");
    for (const tag of event.tags) token(tag, "tag");
  }
  token(event.timeZone, "time zone");
  check(/^[A-Za-z]/u.test(event.timeZone), "IANA time zone");

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: event.timeZone,
    weekday: "short",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(event.time);
  const hour = Number(parts.find(part => part.type === "hour")?.value);
  const weekday = weekdays.indexOf(parts.find(part => part.type === "weekday")?.value ?? "");
  integer(hour, 0, 23, "local hour");
  integer(weekday, 0, 6, "local weekday");

  const id = bound?.id ?? event.id;
  const prepared: PreparedEvent = {
    action: event.action,
    time: event.time,
    outcome: event.outcome,
    hour,
    weekday,
    ...(bound === undefined ? {} : { generation: bound.generation }),
    ...(event.target === undefined ? {} : { target: event.target }),
    ...(event.deviceId === undefined ? {} : { deviceId: event.deviceId }),
    ...(event.place === undefined ? {} : { place: event.place }),
    ...(id === undefined ? {} : { id }),
    ...(event.attempt === undefined ? {} : { attempt: { ...event.attempt } }),
  };
  const stamp = Math.max(event.generation ?? 0, event.originGeneration ?? 0);
  if (bound === undefined && stamp > 0) return { event: prepared, unverifiedGeneration: stamp };
  return { event: prepared };
}

export function prepareEvidence(evidence: OperationEvidence): PreparedEvidence {
  record(evidence as unknown, "operation evidence");
  fields(evidence, ["sequence", "event"], "operation evidence fields");
  integer(evidence.sequence, 1, Number.MAX_SAFE_INTEGER, "evidence sequence");
  const { event, unverifiedGeneration } = prepare(evidence.event);
  const attempt = event.attempt;
  check(attempt !== undefined && unverifiedGeneration === undefined && attempt.generation === (event.generation ?? 0)
    && attempt.id === event.id, "evidence attempt identity");
  return { sequence: evidence.sequence, event: { ...event, attempt } };
}

function validateEntryData(value: Record<string, unknown>, generation: number, attemptThrough: number): void {
  identity(value);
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

export function utcDay(time: number): number {
  return Math.floor(time / DAY);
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
  check([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].includes(summary.version), "summary version");
  const commonFields = ["version", "through", "baseline", "recent"];
  if (summary.version !== 1) commonFields.push("withdrawals", "recentTruncatedThrough");
  if (summary.version >= 3) commonFields.push("withdrawnIds", "anonymousWithdrawalOverflow");
  if (summary.version >= 4) commonFields.push("generation");
  if (summary.version >= 5) commonFields.push("attemptThrough");
  if (summary.version >= 8) commonFields.push("operationThrough", "pendingOperations");
  if (summary.version >= 9) commonFields.push("requestThrough");
  if (summary.version === 10) commonFields.push("evidenceThrough");
  fields(summary, commonFields, "summary fields");
  const generation = "generation" in summary ? summary.generation : 0;
  const attemptThrough = "attemptThrough" in summary ? summary.attemptThrough : 0;
  integer(generation, 0, Number.MAX_SAFE_INTEGER, "summary generation");
  integer(attemptThrough, 0, Number.MAX_SAFE_INTEGER, "attempt watermark");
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
  if (summary.version === 8 || summary.version === 9 || summary.version === 10) validatePendingOperations(summary);
  if (summary.version === 10 && summary.evidenceThrough !== undefined) {
    integer(summary.evidenceThrough, 0, Number.MAX_SAFE_INTEGER, "evidence watermark");
  }
}

function validatePendingOperations(summary: OperationSummary | RequestSummary | CurrentSummary): void {
  const through = summary.operationThrough;
  const requestThrough = summary.version !== 8 ? summary.requestThrough : undefined;
  if (through !== undefined) integer(through, 0, Number.MAX_SAFE_INTEGER, "operation watermark");
  if (requestThrough !== undefined) integer(requestThrough, 0, Number.MAX_SAFE_INTEGER, "request watermark");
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

export function validateSignals(signals: readonly ExtraSignal[]): void {
  check(Array.isArray(signals) && signals.length <= 64, "extra signals");
  const codes = new Set<string>();
  for (const signal of signals) {
    record(signal, "extra signal");
    fields(signal, ["code", "text", "weight"], "extra signal fields");
    token(signal.code, "extra signal code");
    check(signal.code.startsWith("extra:") && signal.code.length > 6 && !codes.has(signal.code), "extra signal code");
    check(typeof signal.text === "string" && signal.text.trim().length > 0 && signal.text.length <= 512, "extra signal text");
    numberIn(signal.weight, 0, 10_000, "extra signal weight");
    codes.add(signal.code);
  }
}
