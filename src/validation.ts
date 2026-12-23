import type {
  AttemptReceipt, Event, ExtraSignal, HistoryEntry, OperationEvidence, OperationOrigin,
} from "./types.js";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const BASELINE_DAYS = 60;
export const DAILY_SAMPLES = 16;
export const RECENT_DAYS = 7;
export const RECENT_LIMIT = 128;
export const PENDING_OPERATION_LIMIT = 128;
export const WITHDRAWAL_LIMIT = 128;

export const MAX_TIME = 8_640_000_000_000_000;
const EVENT_IDENTITY_PREFIX = "v1:";
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const identityFields = ["action", "id", "target", "deviceId", "place"] as const;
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

export function validateOperationData(value: Record<string, unknown>): asserts value is Record<string, unknown> & OperationOrigin {
  integer(value.sequence, 1, Number.MAX_SAFE_INTEGER, "operation sequence");
  validateAttempt(value.attempt);
  integer(value.time, -MAX_TIME, MAX_TIME, "operation time");
}

export function numberIn(value: unknown, min: number, max: number, field: string): asserts value is number {
  check(typeof value === "number" && Number.isFinite(value) && value >= min && value <= max, field);
}

export function validateIdentity(value: Record<string, unknown>): void {
  token(value.action, "action");
  for (const field of identityFields.slice(1)) {
    if (value[field] !== undefined) token(value[field], field);
  }
}

export function prepare(event: Event): PreparedInput {
  record(event, "event");
  fields(event, eventFields, "event fields");
  validateIdentity(event);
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

export function utcDay(time: number): number {
  return Math.floor(time / DAY);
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
