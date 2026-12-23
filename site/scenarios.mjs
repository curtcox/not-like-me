import {
  assess, confirmOperation, registerOperation, replay, rotateWithdrawalGeneration, summarize,
} from "./lib/index.js";

export const MAX_BYTES = 64 * 1024;
const VIEW = "example:report:view";
const DELETE = "example:report:delete";
const MONDAY = "2026-01-12T15:30:00Z";

function makeEvent(sequence, time, overrides = {}) {
  const id = `attempt-${sequence}`;
  return {
    action: VIEW, target: "report-amber", deviceId: "device-fern", place: "region-indigo",
    timeZone: "America/New_York", time: Date.parse(time), outcome: "accepted",
    id, attempt: { sequence, generation: 0, id }, ...overrides,
  };
}

function confirmed(event) {
  const { time, attempt } = event;
  const operation = { sequence: 100 + attempt.sequence, time, attempt };
  const requestSequence = 200 + attempt.sequence;
  return [
    { type: "register_operation", operation, requestSequence },
    event,
    { type: "confirm_operation", operation, requestSequence, evidence: { sequence: 300 + attempt.sequence, event } },
  ];
}

function baseline(action = VIEW, days = 5) {
  return Array.from({ length: days }, (_, i) =>
    makeEvent(i + 1, `2026-01-0${i + 5}T15:30:00Z`, { action })).flatMap(confirmed);
}

const deletePolicy = { actions: { [DELETE]: { sensitive: true } } };
const examples = {
  ordinary: () => ({
    history: baseline(),
    candidate: makeEvent(20, MONDAY),
    policy: {},
    extraSignals: [],
  }),
  device: () => ({
    history: baseline(DELETE),
    candidate: makeEvent(20, MONDAY, { action: DELETE, deviceId: "device-iris", place: "region-ochre" }),
    policy: deletePolicy,
    extraSignals: [],
  }),
  refusals: () => ({
    history: [
      ...baseline(DELETE),
      makeEvent(6, "2026-01-11T05:00:00Z", { action: DELETE, outcome: "refused" }),
      makeEvent(7, "2026-01-11T05:03:00Z", { action: DELETE, outcome: "refused" }),
      makeEvent(8, "2026-01-11T05:04:00Z", { action: DELETE, outcome: "refused" }),
    ],
    candidate: makeEvent(20, "2026-01-11T05:05:00Z", { action: DELETE }),
    policy: deletePolicy,
    extraSignals: [],
  }),
  cold: () => ({
    history: baseline(VIEW, 1),
    candidate: makeEvent(20, MONDAY),
    policy: {},
    extraSignals: [],
  }),
  retry: () => {
    const first = makeEvent(6, MONDAY, { action: DELETE });
    const [registration, event, confirmation] = confirmed(first);
    const duplicate = makeEvent(7, "2026-01-13T15:30:00Z", { action: DELETE });
    const [newRegistration] = confirmed(duplicate);
    return {
      history: [
        ...baseline(),
        registration, event, confirmation,
        { ...event, outcome: "disputed" },
        newRegistration, duplicate,
        { ...confirmation, operation: newRegistration.operation, requestSequence: newRegistration.requestSequence },
      ],
      candidate: makeEvent(20, "2026-01-14T15:30:00Z", { action: DELETE }),
      policy: deletePolicy,
      extraSignals: [],
    };
  },
};

export const scenarioNames = Object.freeze({
  ordinary: "Familiar action",
  device: "New device",
  refusals: "Overnight burst",
  cold: "Cold start",
  retry: "Disputed retry",
});

export function sampleScenario(key) {
  if (!Object.hasOwn(examples, key)) throw new Error("Unknown sample scenario.");
  return { version: 1, ...examples[key]() };
}

export function validateScenario(scenario) {
  if (!scenario || typeof scenario !== "object" || Array.isArray(scenario)
    || scenario.version !== 1 || Object.keys(scenario).length !== 5
    || !Array.isArray(scenario.history) || scenario.history.length > 128
    || !scenario.candidate || typeof scenario.candidate !== "object" || Array.isArray(scenario.candidate)
    || !scenario.policy || typeof scenario.policy !== "object" || Array.isArray(scenario.policy)
    || !Array.isArray(scenario.extraSignals)) {
    throw new Error("Use a version 1 scenario with a proposed event, up to 128 history records, a policy object, and extra signals.");
  }
  if (new TextEncoder().encode(JSON.stringify(scenario)).length > MAX_BYTES) {
    throw new Error("A scenario can be up to 64 KiB.");
  }
  return scenario;
}

export function evaluateScenario(scenario) {
  const { history, candidate, policy, extraSignals } = validateScenario(scenario);
  const report = replay(history, policy);
  let summary;
  for (const entry of history) {
    if (entry.type === "register_operation") {
      if (entry.requestSequence !== undefined) {
        summary = registerOperation(summary, entry.operation, entry.requestSequence);
      }
    } else if (entry.type === "confirm_operation") {
      if (entry.requestSequence !== undefined && entry.evidence !== undefined) {
        summary = confirmOperation(summary, entry.operation, entry.requestSequence, entry.evidence);
      }
    } else if (entry.type === "rotate_withdrawal_generation") {
      summary = rotateWithdrawalGeneration(summary);
    } else if (entry.type === undefined) {
      summary = summarize(summary, entry);
    }
  }
  return { result: assess(candidate, summary, policy, extraSignals), summary, report };
}
