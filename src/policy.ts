import type { Expectations, Policy, WeightedReasonCode } from "./types.js";
import { BASELINE_DAYS, check, fields, integer, numberIn, RECENT_LIMIT, record, token } from "./validation.js";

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

type ScalarExpectations = Required<Omit<Expectations, "weights">>;
type Thresholds = Required<Pick<Policy, "minHistoryDays" | "unusualThreshold" | "alarmingThreshold">>;

interface Field<T> {
  readonly defaultValue: T;
  readonly validate: (value: unknown) => void;
}

type FieldDefinitions<T> = { readonly [Key in keyof T]: Field<T[Key]> };

function numericField(defaultValue: number, min: number, max: number, label: string, validate = integer): Field<number> {
  return { defaultValue, validate: value => validate(value, min, max, label) };
}

const expectationDefinitions = {
  sensitive: { defaultValue: false, validate: value => check(typeof value === "boolean", "sensitive flag") },
  minTimeSamples: numericField(4, 1, BASELINE_DAYS, "minimum time samples"),
  hourTolerance: numericField(1, 0, 12, "hour tolerance"),
  minTimeShare: numericField(0.1, 0, 1, "minimum time share", numberIn),
  rateLimit: numericField(8, 1, RECENT_LIMIT + 1, "rateLimit"),
  burstLimit: numericField(4, 1, RECENT_LIMIT + 1, "burstLimit"),
  gapDays: numericField(30, 0, BASELINE_DAYS, "gap days"),
  refusalLimit: numericField(2, 1, RECENT_LIMIT + 1, "refusalLimit"),
} satisfies FieldDefinitions<ScalarExpectations>;

const thresholdDefinitions = {
  minHistoryDays: numericField(5, 1, BASELINE_DAYS, "minimum history days"),
  unusualThreshold: numericField(3, Number.MIN_VALUE, 1_000_000, "unusual threshold", numberIn),
  alarmingThreshold: numericField(10, Number.MIN_VALUE, 1_000_000, "alarming threshold", numberIn),
} satisfies FieldDefinitions<Thresholds>;

export type ResolvedPolicy = Thresholds & {
  readonly expectations: (action: string) => ScalarExpectations & {
    readonly weights: Readonly<Record<WeightedReasonCode, number>>;
  };
};

const expectationFields = [...Object.keys(expectationDefinitions), "weights"];
const policyFields = [...expectationFields, ...Object.keys(thresholdDefinitions), "actions"];

function validateExpectations(input: Expectations): void {
  for (const key of Object.keys(expectationDefinitions) as (keyof ScalarExpectations)[]) {
    const value = input[key];
    if (value !== undefined) expectationDefinitions[key].validate(value);
  }
  if (input.weights !== undefined) {
    record(input.weights, "weights");
    fields(input.weights, Object.keys(defaultWeights), "weight codes");
    for (const weight of Object.values(input.weights)) numberIn(weight, 0, 10_000, "reason weight");
  }
}

function resolveFields<T extends object>(definitions: FieldDefinitions<T>, policy: Partial<T>, overrides?: Partial<T>): T {
  const result = {} as T;
  for (const key of Object.keys(definitions) as (keyof T)[]) {
    result[key] = overrides?.[key] ?? policy[key] ?? definitions[key].defaultValue;
  }
  return result;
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
  // Validate the supplied thresholds before applying defaults so null remains invalid.
  for (const key of Object.keys(thresholdDefinitions) as (keyof Thresholds)[]) {
    const value = policy[key];
    if (value !== undefined) thresholdDefinitions[key].validate(value);
  }
  const thresholds = resolveFields<Thresholds>(thresholdDefinitions, policy);
  check(thresholds.alarmingThreshold > thresholds.unusualThreshold, "threshold order");

  return {
    ...thresholds,
    expectations(action) {
      const overrides = policy.actions && Object.hasOwn(policy.actions, action) ? policy.actions[action] : undefined;
      return {
        ...resolveFields<ScalarExpectations>(expectationDefinitions, policy, overrides),
        weights: { ...defaultWeights, ...policy.weights, ...overrides?.weights },
      };
    },
  };
}
