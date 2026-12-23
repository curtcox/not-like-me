import type { CurrentSummary, HistoryEntry, Summary, Withdrawal } from "./types.js";
import {
  BASELINE_DAYS, check, DAILY_SAMPLES, DAY, matchesWithdrawal, RECENT_DAYS, RECENT_LIMIT,
  utcDay, WITHDRAWAL_LIMIT,
} from "./validation.js";
import type { PreparedEvent, PreparedInput } from "./validation.js";
import { mayContainId, rememberIds } from "./withdrawn-ids.js";

export function requireChronology(event: PreparedEvent, summary: Summary | undefined): void {
  check(summary === undefined || event.time >= summary.through || event.outcome === "disputed", "event chronology");
}

export function activeGeneration(summary: Summary | undefined): number {
  return summary?.version === 4 ? summary.generation : 0;
}

export function generationStatus(input: PreparedInput, summary: Summary | undefined): "active" | "retired" | "unverified" {
  const generation = input.unverifiedGeneration ?? input.event.generation ?? 0;
  const active = activeGeneration(summary);
  check(generation <= active, "future event generation");
  if (input.unverifiedGeneration !== undefined) return "unverified";
  return generation < active ? "retired" : "active";
}

export function currentHistory(summary: Summary | undefined, time: number): CurrentSummary {
  const through = Math.max(time, summary?.through ?? time);
  const withdrawalHistory = summary?.version === 1 ? undefined : summary;
  const withdrawals = withdrawalHistory?.withdrawals ?? [];
  const truncated = summary?.version === 1 && summary.recent.length === RECENT_LIMIT
    ? summary.recent[0]?.time : withdrawalHistory?.recentTruncatedThrough;
  const filtered = summary?.version === 3 || summary?.version === 4;
  const withdrawnIds = filtered ? summary.withdrawnIds
    : rememberIds(undefined, withdrawals.flatMap(entry => "id" in entry ? [entry.id] : []));
  return {
    version: 4,
    generation: activeGeneration(summary),
    through,
    baseline: summary?.baseline.filter(entry => utcDay(through) - utcDay(entry.time) < BASELINE_DAYS) ?? [],
    recent: summary?.recent.filter(entry => through - entry.time <= RECENT_DAYS * DAY) ?? [],
    withdrawals: withdrawals.filter(withdrawal =>
      "id" in withdrawal ? utcDay(through) - utcDay(withdrawal.at) < BASELINE_DAYS : withdrawal.at === through),
    ...(withdrawnIds !== undefined ? { withdrawnIds } : {}),
    ...(filtered && summary.anonymousWithdrawalOverflow && summary.through === through
      ? { anonymousWithdrawalOverflow: true } : {}),
    ...(truncated !== undefined && through - truncated <= DAY ? { recentTruncatedThrough: truncated } : {}),
  };
}

export function isWithdrawn(summary: Summary | undefined, event: PreparedEvent): boolean {
  return summary !== undefined && summary.version !== 1
    && (event.generation ?? 0) === activeGeneration(summary)
    && summary.withdrawals.some(withdrawal => matchesWithdrawal(withdrawal, event));
}

export function possiblyWithdrawn(summary: Summary | undefined, event: PreparedEvent): boolean {
  if (summary?.version !== 3 && summary?.version !== 4) return false;
  return event.id === undefined
    ? summary.anonymousWithdrawalOverflow === true && event.time === summary.through
    : mayContainId(summary.withdrawnIds, event.id);
}

export function isRepeated(summary: Summary | undefined, event: PreparedEvent): boolean {
  if (summary === undefined || event.outcome === "disputed") return false;
  if (isWithdrawn(summary, event) || possiblyWithdrawn(summary, event)) return true;
  if (event.id === undefined) return false;
  return summary.recent.some(matches) || summary.baseline.some(matches);

  function matches(entry: HistoryEntry): boolean {
    return entry.id === event.id && (entry.generation ?? 0) === (event.generation ?? 0);
  }
}

export function withdraw(summary: CurrentSummary, disputed: PreparedEvent): CurrentSummary {
  const { id, outcome: _outcome, ...event } = disputed;
  const withdrawal: Withdrawal = id === undefined ? { at: summary.through, event } : { at: summary.through, id };
  let withdrawals = summary.withdrawals;
  let anonymousWithdrawalOverflow = summary.anonymousWithdrawalOverflow;
  let withdrawnIds = summary.withdrawnIds;
  // Older ID-less copies already fail chronology. A future ID-less event has no retained copy.
  if ((event.generation ?? 0) === summary.generation
      && (id !== undefined || event.time === summary.through) && !isWithdrawn(summary, disputed)) {
    const evicted = withdrawals.length === WITHDRAWAL_LIMIT ? withdrawals[0] : undefined;
    if (evicted !== undefined && "event" in evicted) anonymousWithdrawalOverflow = true;
    if (id !== undefined) withdrawnIds = rememberIds(withdrawnIds, [id]);
    withdrawals = [...withdrawals.slice(1 - WITHDRAWAL_LIMIT), withdrawal];
  }
  return {
    ...summary,
    baseline: summary.baseline.filter(keep),
    recent: summary.recent.filter(keep),
    withdrawals,
    ...(withdrawnIds !== undefined ? { withdrawnIds } : {}),
    ...(anonymousWithdrawalOverflow ? { anonymousWithdrawalOverflow } : {}),
  };

  function keep(entry: HistoryEntry): boolean {
    return (entry.generation ?? 0) !== (event.generation ?? 0) || !matchesWithdrawal(withdrawal, entry);
  }
}

export function learn(summary: CurrentSummary, event: PreparedEvent): CurrentSummary {
  if (event.outcome === "disputed") return withdraw(summary, event);
  let baseline = summary.baseline;
  if (event.outcome === "accepted") {
    const day = utcDay(event.time);
    const dailySamples = baseline.filter(entry => utcDay(entry.time) === day).length;
    const sampledRecently = baseline.some(entry => entry.action === event.action && event.time - entry.time < DAY);
    if (dailySamples < DAILY_SAMPLES && !sampledRecently) baseline = [...baseline, event];
  }
  const dropped = summary.recent.length === RECENT_LIMIT ? summary.recent[0] : undefined;
  return {
    ...summary,
    baseline,
    recent: [...summary.recent.slice(1 - RECENT_LIMIT), event],
    ...(dropped !== undefined && summary.through - dropped.time <= DAY
      ? { recentTruncatedThrough: dropped.time } : {}),
  };
}
