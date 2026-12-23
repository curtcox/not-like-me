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

export const walkthroughSteps = Object.freeze([
  {
    id: "cold", label: "Cold start", title: "Start with an empty baseline",
    text: "A proposed report view is unusual because this user has too little history. Assessing the proposal adds no evidence.",
    call: "assess(candidate, undefined, policy)",
  },
  {
    id: "observe", label: "Observe", title: "Record a genuine first attempt",
    text: "Register the original operation and request before recording its accepted attempt. The recent ledger gets one attempt. The baseline still has zero samples.",
    call: "summary = registerOperation(summary, original, requestSequence)\nsummary = summarize(summary, acceptedAttempt)",
  },
  {
    id: "confirm", label: "Confirm", title: "Learn from the original journal row",
    text: "The journal observation matches the registered attempt. Confirmation adds one baseline sample. A single date still gives unusual under the default policy.",
    call: "summary = confirmOperation(summary, original, requestSequence, originalEvidence)",
  },
  {
    id: "warm", label: "Build history", title: "Confirm five days of genuine views",
    text: "Four more original operations teach the baseline. The same report view on the familiar device now assesses as ordinary. Existing authorization still applies.",
    call: "assess(familiarView, summary, policy)",
  },
  {
    id: "retry", label: "Remint retry", title: "Record a retry with fresh metadata",
    text: "The retry arrives with a new ID, receipt, operation, and request sequence, and it claims a different device. Intake can record it as recent activity. The baseline still has five samples.",
    call: "summary = registerOperation(summary, remintedOperation, newRequestSequence)\nsummary = summarize(summary, remintedAttempt)",
  },
  {
    id: "blocked", label: "Block learning", title: "Reject the retry’s confirmation",
    text: "The original journal row is already consumed. Its receipt, timestamp, and device also belong to the original attempt. Confirmation leaves the baseline unchanged, so the proposed view from the new device still needs extra scrutiny.",
    call: "summary = confirmOperation(summary, remintedOperation, newRequestSequence, originalEvidence)",
  },
  {
    id: "journal-error", label: "Journal error", title: "See what happens when the journal treats the retry as new",
    text: "The trusted journal mistakenly creates a fresh row that matches the reissued attempt. The library sees the same inputs it would get for a genuinely new operation, so it adds the retry to the baseline. The same proposed view now assesses as ordinary. The app must preserve the original journal row across retries and keep its existing verification in place.",
    call: "summary = confirmOperation(summary, remintedOperation, newRequestSequence, mistakenEvidence)",
  },
  {
    id: "stable-request", label: "Preserve request", title: "Use the original request sequence to block learning",
    text: "Rewind to the same retry and the same mistaken journal row. This time the app resolves the request sequence from its original request record, stored separately from the producer and journal. The sequence is already used, so registration creates no pending operation. The journal row cannot teach the baseline, and the proposed view stays unusual.",
    call: "summary = registerOperation(summary, remintedOperation, originalRequestSequence)\nsummary = summarize(summary, remintedAttempt)\nsummary = confirmOperation(summary, remintedOperation, originalRequestSequence, mistakenEvidence)",
  },
  {
    id: "genuine-next", label: "Learn genuine action", title: "Confirm a genuinely new request",
    text: "The original request store allocates a higher sequence for a genuinely new view on the same device. The matching journal row confirms this attempt and adds a baseline sample. The proposed view now assesses as ordinary. This safeguard depends on the app resolving the same original request across retries.",
    call: "summary = registerOperation(summary, genuineOperation, genuineRequestSequence)\nsummary = summarize(summary, genuineAttempt)\nsummary = confirmOperation(summary, genuineOperation, genuineRequestSequence, genuineEvidence)",
  },
  {
    id: "request-store-error", label: "Request store error", title: "See what happens when the request store also treats the retry as new",
    text: "Rewind to the same retry with the same mistaken journal row. The trusted request store now assigns the retry a fresh sequence, so registration succeeds. The library receives the same inputs it would for a genuine request and learns the retry as its sixth baseline sample. The proposed view now assesses as ordinary. The app’s existing verification still applies.",
    call: "summary = registerOperation(summary, remintedOperation, mistakenRequestSequence)\nsummary = summarize(summary, remintedAttempt)\nsummary = confirmOperation(summary, remintedOperation, mistakenRequestSequence, mistakenEvidence)",
  },
]);

export function walkthroughDocument(step) {
  if (!walkthroughSteps.some(({ id }) => id === step)) throw new Error("Unknown walkthrough step.");
  return { version: 1, walkthrough: step };
}

export function walkthroughScenario(step) {
  walkthroughDocument(step);
  const genuine = baseline();
  const reminted = makeEvent(6, MONDAY, { deviceId: "device-iris" });
  const [registration, observation, mistakenConfirmation] = confirmed(reminted);
  const rejected = { ...mistakenConfirmation, evidence: genuine[2].evidence };
  const retryHistory = [...genuine, registration, observation];
  const misclassifiedHistory = [...retryHistory, mistakenConfirmation];
  const requestSequence = genuine[0].requestSequence;
  const guardedHistory = [
    ...genuine,
    { ...registration, requestSequence },
    observation,
    { ...mistakenConfirmation, requestSequence },
  ];
  const next = makeEvent(7, "2026-01-12T17:30:00Z", { deviceId: reminted.deviceId });
  const historyByStep = {
    cold: [],
    observe: genuine.slice(0, 2),
    confirm: genuine.slice(0, 3),
    warm: genuine,
    retry: retryHistory,
    blocked: [...retryHistory, rejected],
    "journal-error": misclassifiedHistory,
    "stable-request": guardedHistory,
    "genuine-next": [...guardedHistory, ...confirmed(next)],
    "request-store-error": misclassifiedHistory,
  };
  const records = historyByStep[step];
  const probe = records.includes(observation);
  const candidate = probe
    ? makeEvent(20, "2026-01-13T15:30:00Z", { deviceId: reminted.deviceId })
    : makeEvent(20, MONDAY);
  return { version: 1, history: records, candidate, policy: {}, extraSignals: [] };
}

export function validateSharedDocument(value) {
  if (value && typeof value === "object" && Object.hasOwn(value, "walkthrough")) {
    if (value.version !== 1 || Object.keys(value).length !== 2) throw new Error("Invalid walkthrough document.");
    return walkthroughDocument(value.walkthrough);
  }
  return validateScenario(value);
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
