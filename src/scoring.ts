import type { Assessment, CurrentSummary, ExtraSignal, Reason, WeightedReasonCode } from "./types.js";
import { DAY, HOUR, RECENT_DAYS, utcDay } from "./validation.js";
import type { PreparedEvent } from "./validation.js";
import type { ResolvedPolicy } from "./policy.js";

const MINUTE = 60_000;

function hourDistance(left: number, right: number): number {
  const difference = Math.abs(left - right);
  return Math.min(difference, 24 - difference);
}

export function score(
  event: PreparedEvent,
  history: CurrentSummary,
  policy: ResolvedPolicy,
  extraSignals: readonly ExtraSignal[],
  suppression?: "possible_disputed_event" | "retired_event_generation" | "unverified_event_generation"
    | "unverified_attempt" | "replayed_attempt",
): Assessment {
  const reasons: Reason[] = [];
  const baselineDays = new Set(history.baseline.map(entry => utcDay(entry.time))).size;
  if (baselineDays < policy.minHistoryDays) {
    reasons.push({ code: "not_enough_history", text: "not enough history", weight: 0 });
  }
  if (suppression === "unverified_event_generation") {
    reasons.push({ code: "unverified_event_generation", text: "This event is missing an identity bound to its generation.", weight: 0 });
  } else if (event.outcome === "disputed") {
    reasons.push({ code: "disputed_event", text: "This event is disputed.", weight: 0 });
  } else if (suppression === "possible_disputed_event") {
    reasons.push({ code: "possible_disputed_event", text: "This event may match an earlier withdrawal.", weight: 0 });
  } else if (suppression === "retired_event_generation") {
    reasons.push({ code: "retired_event_generation", text: "This event belongs to a retired generation.", weight: 0 });
  } else if (suppression === "unverified_attempt") {
    reasons.push({ code: "unverified_attempt", text: "This event lacks a matching original attempt receipt.", weight: 0 });
  } else if (suppression === "replayed_attempt") {
    reasons.push({ code: "replayed_attempt", text: "This attempt sequence has already passed the learning watermark.", weight: 0 });
  }
  if (reasons.length > 0) return { level: "unusual", reasons };

  const { baseline, recent } = history;
  const expected = policy.expectations(event.action);
  const actionSamples = baseline.filter(entry => entry.action === event.action);

  function add(code: WeightedReasonCode, text: string): void {
    const weight = expected.weights[code];
    if (weight > 0) reasons.push({ code, text, weight });
  }

  if (actionSamples.length === 0) add("first_action", "This action is new in the retained baseline.");
  if (event.target !== undefined) {
    if (!baseline.some(entry => entry.target === event.target)) {
      add("first_target", "This target is new in the retained baseline.");
    }
    if (!actionSamples.some(entry => entry.target === event.target)) {
      add("first_action_target", "This action and target combination is new in the retained baseline.");
    }
  }

  const deviceSamples = event.deviceId === undefined ? [] : baseline.filter(entry => entry.deviceId === event.deviceId);
  if (event.deviceId !== undefined) {
    if (deviceSamples.length === 0) add("first_device", "This device is new in the retained baseline.");
    if (!actionSamples.some(entry => entry.deviceId === event.deviceId)) {
      add("first_action_device", "This action and device combination is new in the retained baseline.");
    }
    if (expected.sensitive && !deviceSamples.some(entry => event.time - entry.time > RECENT_DAYS * DAY)) {
      const followed = recent.some(entry => entry.deviceId === event.deviceId);
      const text = followed
        ? "A sensitive action followed recent activity from a device with no older baseline sample."
        : "A sensitive action uses a device with no established history.";
      add("new_device_sensitive_action", text);
    }
  }

  if (event.place !== undefined) {
    if (!baseline.some(entry => entry.place === event.place)) {
      add("first_place", "This place is new in the retained baseline.");
    }
    if (!actionSamples.some(entry => entry.place === event.place)) {
      add("first_action_place", "This action and place combination is new in the retained baseline.");
    }
    if (event.deviceId !== undefined && !deviceSamples.some(entry => entry.place === event.place)) {
      add("first_device_place", "This device and place combination is new in the retained baseline.");
    }
  }

  if (actionSamples.length >= expected.minTimeSamples) {
    const nearbyHours = actionSamples.filter(entry => hourDistance(event.hour, entry.hour) <= expected.hourTolerance).length;
    const sameWeekdays = actionSamples.filter(entry => entry.weekday === event.weekday).length;
    if (nearbyHours / actionSamples.length < expected.minTimeShare) {
      add("unusual_hour", `${nearbyHours} of ${actionSamples.length} action samples were near this local hour.`);
    }
    if (sameWeekdays / actionSamples.length < expected.minTimeShare) {
      add("unusual_weekday", `${sameWeekdays} of ${actionSamples.length} action samples were on this local weekday.`);
    }
  }

  const recentAction = recent.filter(entry => entry.action === event.action);
  const hourlyAttempts = 1 + recentAction.filter(entry => event.time - entry.time <= HOUR).length;
  const burstAttempts = 1 + recentAction.filter(entry => event.time - entry.time <= 5 * MINUTE).length;
  if (hourlyAttempts >= expected.rateLimit) add("unusual_rate", `${hourlyAttempts} attempts for this action within one hour.`);
  if (burstAttempts >= expected.burstLimit) add("burst", `${burstAttempts} attempts for this action within five minutes.`);

  const lastUse = Math.max(
    actionSamples.at(-1)?.time ?? -Infinity,
    recentAction.filter(entry => entry.outcome === "accepted").at(-1)?.time ?? -Infinity,
  );
  const gap = event.time - lastUse;
  if (Number.isFinite(lastUse) && gap > expected.gapDays * DAY) {
    add("long_gap", `${Math.floor(gap / DAY)} full days since the last retained accepted use of this action.`);
  }
  const refusals = recent.filter(entry => entry.outcome === "refused" && event.time - entry.time <= DAY).length;
  if (refusals >= expected.refusalLimit) add("recent_refusals", `${refusals} refusals in the prior 24 hours.`);

  if (history.recentTruncatedThrough !== undefined) {
    reasons.push({ code: "recent_history_truncated", text: "The recent ledger may be missing attempts from the prior 24 hours.", weight: 0 });
  }
  for (const { code, text, weight } of extraSignals) reasons.push({ code, text, weight });
  const total = reasons.reduce((sum, reason) => sum + reason.weight, 0);
  if (total >= policy.alarmingThreshold) return { level: "alarming", reasons };
  if (total >= policy.unusualThreshold || history.recentTruncatedThrough !== undefined) return { level: "unusual", reasons };
  return { level: "ordinary", reasons };
}
