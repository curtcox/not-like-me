import { sameReceipt } from "./history.js";
import type { CurrentSummary, OperationOrigin } from "./types.js";
import { check, DAILY_SAMPLES, DAY, PENDING_OPERATION_LIMIT, utcDay } from "./validation.js";

export function bindOperation(summary: CurrentSummary, origin: OperationOrigin): CurrentSummary {
  check(summary.operationThrough !== undefined, "operation watermark initialization");
  if (origin.sequence <= summary.operationThrough) return summary;
  check(origin.attempt.generation <= summary.generation, "future operation generation");

  const reserved = { ...summary, operationThrough: origin.sequence };
  if (origin.attempt.generation !== summary.generation || origin.attempt.sequence <= summary.attemptThrough
    || summary.pendingOperations.some(operation => operation.attempt.sequence === origin.attempt.sequence)) return reserved;
  check(origin.time >= summary.through, "operation chronology");

  const operation = { sequence: origin.sequence, time: origin.time, attempt: { ...origin.attempt } };
  return { ...reserved, pendingOperations: [...summary.pendingOperations.slice(1 - PENDING_OPERATION_LIMIT), operation] };
}

export function admitOperation(summary: CurrentSummary, confirmation: OperationOrigin): CurrentSummary {
  const pending = summary.pendingOperations.find(operation => operation.sequence === confirmation.sequence);
  if (pending === undefined || pending.time !== confirmation.time || !sameReceipt(pending.attempt, confirmation.attempt)) {
    return summary;
  }

  const original = summary.recent.find(entry => entry.time === pending.time && sameReceipt(entry.attempt, pending.attempt));
  if (original === undefined) return summary;

  const completed = { ...summary, pendingOperations: summary.pendingOperations.filter(operation => operation !== pending) };
  if (original.outcome !== "accepted") return completed;
  const day = utcDay(original.time);
  const dailySamples = summary.baseline.filter(entry => utcDay(entry.time) === day).length;
  const nearby = summary.baseline.some(entry => entry.action === original.action && Math.abs(original.time - entry.time) < DAY);
  if (dailySamples >= DAILY_SAMPLES || nearby) return completed;

  const baseline = [...summary.baseline, original].sort((left, right) => left.time - right.time
    || (left.attempt?.sequence ?? 0) - (right.attempt?.sequence ?? 0));
  return { ...completed, baseline };
}
