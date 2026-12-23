import type { Expectations, Policy, WeightedReasonCode } from "./types.js";
import { BASELINE_DAYS, check, fields, integer, numberIn, record, token } from "./validation.js";

const defaultWeights: Readonly<Record<WeightedReasonCode, number>> = {
  first_action: 3,
  first_target: 1,
  first_device: 3,
  first_place: 1,
  first_action_target: 1,
  first_action_device: 1,
  first_action_place: 1,
  first_device_place: 1,
  unusual_hour: 2,
  unusual_weekday: 2,
  unusual_rate: 3,
  burst: 3,
  long_gap: 3,
  recent_refusals: 3,
  new_device_sensitive_action: 5,
};

const defaults: Required<Expectations> = {
  sensitive: false,
  minTimeSamples: 4,
  hourTolerance: 1,
  minTimeShare: 0.1,
  rateLimit: 8,
  burstLimit: 4,
  gapDays: 30,
  refusalLimit: 2,
  weights: defaultWeights,
};

type Thresholds = {
  readonly minHistoryDays: number;
  readonly unusualThreshold: number;
  readonly alarmingThreshold: number;
};

export type ResolvedPolicy = Thresholds & {
  readonly expectations: (action: string) => Required<Expectations> & {
    readonly weights: Readonly<Record<WeightedReasonCode, number>>;
  };
};

const expectationFields = Object.keys(defaults);
const policyFields = [...expectationFields, "minHistoryDays", "unusualThreshold", "alarmingThreshold", "actions"];

function validateExpectations(input: Expectations): void {
  if (input.sensitive !== undefined) check(typeof input.sensitive === "boolean", "sensitive flag");
  if (input.minTimeSamples !== undefined) integer(input.minTimeSamples, 1, BASELINE_DAYS, "minimum time samples");
  if (input.hourTolerance !== undefined) integer(input.hourTolerance, 0, 12, "hour tolerance");
  if (input.minTimeShare !== undefined) numberIn(input.minTimeShare, 0, 1, "minimum time share");
  if (input.gapDays !== undefined) numberIn(input.gapDays, 0, BASELINE_DAYS, "gap days");
  for (const key of ["rateLimit", "burstLimit", "refusalLimit"] as const) {
    if (input[key] !== undefined) integer(input[key], 1, 129, key);
  }
  if (input.weights !== undefined) {
    record(input.weights, "weights");
    fields(input.weights, Object.keys(defaultWeights), "weight codes");
    for (const weight of Object.values(input.weights)) numberIn(weight, 0, 10_000, "reason weight");
  }
}

export function resolvePolicy(policy: Policy): ResolvedPolicy {
  record(policy as unknown, "policy");
  fields(policy, policyFields, "policy fields");
  validateExpectations(policy);
  if (policy.actions !== undefined) {
    record(policy.actions, "action expectations");
    for (const action of Reflect.ownKeys(policy.actions)) {
      token(action, "policy action");
      const overrides = policy.actions[action];
      record(overrides, "action expectations");
      fields(overrides, expectationFields, "action expectation fields");
      validateExpectations(overrides);
    }
  }
  const minHistoryDays = policy.minHistoryDays === undefined ? 5 : policy.minHistoryDays;
  const unusualThreshold = policy.unusualThreshold === undefined ? 3 : policy.unusualThreshold;
  const alarmingThreshold = policy.alarmingThreshold === undefined ? 10 : policy.alarmingThreshold;
  integer(minHistoryDays, 1, BASELINE_DAYS, "minimum history days");
  numberIn(unusualThreshold, Number.MIN_VALUE, 1_000_000, "unusual threshold");
  numberIn(alarmingThreshold, Number.MIN_VALUE, 1_000_000, "alarming threshold");
  check(alarmingThreshold > unusualThreshold, "threshold order");

  return {
    minHistoryDays,
    unusualThreshold,
    alarmingThreshold,
    expectations(action) {
      const overrides = policy.actions && Object.hasOwn(policy.actions, action) ? policy.actions[action] : undefined;
      return {
        sensitive: overrides?.sensitive ?? policy.sensitive ?? defaults.sensitive,
        minTimeSamples: overrides?.minTimeSamples ?? policy.minTimeSamples ?? defaults.minTimeSamples,
        hourTolerance: overrides?.hourTolerance ?? policy.hourTolerance ?? defaults.hourTolerance,
        minTimeShare: overrides?.minTimeShare ?? policy.minTimeShare ?? defaults.minTimeShare,
        rateLimit: overrides?.rateLimit ?? policy.rateLimit ?? defaults.rateLimit,
        burstLimit: overrides?.burstLimit ?? policy.burstLimit ?? defaults.burstLimit,
        gapDays: overrides?.gapDays ?? policy.gapDays ?? defaults.gapDays,
        refusalLimit: overrides?.refusalLimit ?? policy.refusalLimit ?? defaults.refusalLimit,
        weights: { ...defaultWeights, ...policy.weights, ...overrides?.weights },
      };
    },
  };
}
