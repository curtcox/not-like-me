import type { CurrentSummary, Summary, Withdrawal } from "./types.js";
import {
  BASELINE_DAYS, check, DAILY_SAMPLES, DAY, matchesWithdrawal, RECENT_DAYS, RECENT_LIMIT,
  utcDay, WITHDRAWAL_LIMIT,
} from "./validation.js";
import type { PreparedEvent } from "./validation.js";

export function requireChronology(event: PreparedEvent, summary: Summary | undefined): void {
  check(summary === undefined || event.time >= summary.through || event.outcome === "disputed", "event chronology");
}

export function currentHistory(summary: Summary | undefined, time: number): CurrentSummary {
  const through = Math.max(time, summary?.through ?? time);
  const truncated = summary?.version === 2
    ? summary.recentTruncatedThrough
    : summary?.recent.length === RECENT_LIMIT ? summary.recent[0]?.time : undefined;
  return {
    version: 2,
    through,
    baseline: summary?.baseline.filter(entry => utcDay(through) - utcDay(entry.time) < BASELINE_DAYS) ?? [],
    recent: summary?.recent.filter(entry => through - entry.time <= RECENT_DAYS * DAY) ?? [],
    withdrawals: summary?.version === 2 ? summary.withdrawals.filter(withdrawal =>
      "id" in withdrawal ? utcDay(through) - utcDay(withdrawal.at) < BASELINE_DAYS : withdrawal.at === through) : [],
    ...(truncated !== undefined && through - truncated <= DAY ? { recentTruncatedThrough: truncated } : {}),
  };
}

export function isWithdrawn(summary: Summary | undefined, event: PreparedEvent): boolean {
  return summary?.version === 2 && summary.withdrawals.some(withdrawal => matchesWithdrawal(withdrawal, event));
}

export function isRepeated(summary: Summary | undefined, event: PreparedEvent): boolean {
  if (summary === undefined || event.outcome === "disputed") return false;
  if (isWithdrawn(summary, event)) return true;
  if (event.id === undefined) return false;
  return summary.recent.some(entry => entry.id === event.id) || summary.baseline.some(entry => entry.id === event.id);
}

export function withdraw(summary: CurrentSummary, disputed: PreparedEvent): CurrentSummary {
  const { id, outcome: _outcome, ...event } = disputed;
  const withdrawal: Withdrawal = id === undefined ? { at: summary.through, event } : { at: summary.through, id };
  let withdrawals = summary.withdrawals;
  // Older ID-less copies already fail chronology. A future ID-less event has no retained copy.
  if ((id !== undefined || event.time === summary.through) && !isWithdrawn(summary, disputed)) {
    withdrawals = [...withdrawals.slice(1 - WITHDRAWAL_LIMIT), withdrawal];
  }
  return {
    ...summary,
    baseline: summary.baseline.filter(entry => !matchesWithdrawal(withdrawal, entry)),
    recent: summary.recent.filter(entry => !matchesWithdrawal(withdrawal, entry)),
    withdrawals,
  };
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
