import type { HistoryEntry, Summary } from "./types.js";
import {
  BASELINE_DAYS, check, DAILY_SAMPLES, DAY, RECENT_DAYS, RECENT_LIMIT, utcDay,
} from "./validation.js";
import type { PreparedEvent } from "./validation.js";

export function requireChronology(event: PreparedEvent, summary: Summary | undefined): void {
  check(summary === undefined || event.time >= summary.through, "event chronology");
}

export function currentHistory(summary: Summary | undefined, time: number): Summary {
  return {
    version: 1,
    through: time,
    baseline: summary?.baseline.filter(entry => utcDay(time) - utcDay(entry.time) < BASELINE_DAYS) ?? [],
    recent: summary?.recent.filter(entry => time - entry.time <= RECENT_DAYS * DAY) ?? [],
  };
}

export function withdraw(summary: Summary, disputed: PreparedEvent): Summary {
  const keep = (entry: HistoryEntry): boolean => {
    if (disputed.id !== undefined) return entry.id !== disputed.id;
    return entry.id !== undefined
      || entry.time !== disputed.time
      || entry.action !== disputed.action
      || entry.target !== disputed.target
      || entry.deviceId !== disputed.deviceId
      || entry.place !== disputed.place
      || entry.hour !== disputed.hour
      || entry.weekday !== disputed.weekday;
  };
  return {
    ...summary,
    baseline: summary.baseline.filter(keep),
    recent: summary.recent.filter(keep),
  };
}

export function learn(summary: Summary, event: PreparedEvent): Summary {
  if (event.outcome === "disputed") return withdraw(summary, event);
  let baseline = summary.baseline;
  if (event.outcome === "accepted") {
    const day = utcDay(event.time);
    const dailySamples = baseline.filter(entry => utcDay(entry.time) === day).length;
    const sampledRecently = baseline.some(entry => entry.action === event.action && event.time - entry.time < DAY);
    if (dailySamples < DAILY_SAMPLES && !sampledRecently) baseline = [...baseline, event];
  }
  return {
    ...summary,
    baseline,
    recent: [...summary.recent.slice(1 - RECENT_LIMIT), event],
  };
}
