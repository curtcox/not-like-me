import { evaluateScenario, sampleScenario, scenarioNames } from "./scenarios.mjs";
import { createDrafts, exportScenario, importScenario, MAX_FILE_BYTES, readScenarioLink, shareScenario } from "./transfer.mjs";

const byId = id => document.getElementById(id);
const form = byId("candidate");
const history = byId("history");
const policy = byId("policy");
const signals = byId("signals");
const assessment = byId("assessment");
const replayPanel = byId("replay");
const error = byId("input-error");
const status = byId("transfer-status");
const shareField = byId("share-field");
const shareFieldInput = byId("share-url");
const draftDialog = byId("draft-dialog");
const draftList = byId("draft-list");
const presetButtons = new Map();
const anchorIds = new Set(["top", "playground", "guide", "api", "sharing"]);

let current;
let selectedPreset;
let updateTimer;
let draftValues = [];
let storage;
try { storage = window.localStorage; } catch { /* File and link transfer still work. */ }
const drafts = createDrafts(storage);

const levelNotes = {
  ordinary: "Keep the application’s existing verification.",
  unusual: "Add verification according to your policy.",
  alarming: "Consider stronger verification or manual review.",
};
const titles = { ordinary: "Ordinary", unusual: "Unusual", alarming: "Alarming" };

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function readJSON(input, name) {
  try {
    return JSON.parse(input.value);
  } catch {
    throw new Error(`${name} must be valid JSON.`);
  }
}

function readScenario() {
  const data = Object.fromEntries(new FormData(form));
  const timestamp = data.time.trim();
  const time = Date.parse(timestamp);
  if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp) || !Number.isFinite(time)) {
    throw new Error("Enter an ISO 8601 timestamp with Z or a UTC offset.");
  }
  const candidate = { ...current.candidate, action: data.action.trim(), timeZone: data.timeZone.trim(), time, outcome: data.outcome };
  for (const key of ["target", "deviceId", "place"]) {
    const value = data[key].trim();
    if (value) candidate[key] = value;
    else delete candidate[key];
  }
  return {
    version: 1, candidate, history: readJSON(history, "History"),
    policy: readJSON(policy, "Policy"), extraSignals: readJSON(signals, "Extra signals"),
  };
}

function renderDecision({ level, reasons }, fallback = false) {
  assessment.replaceChildren(
    node("strong", titles[level], `decision ${level}`),
    node("p", fallback ? "Invalid inputs are treated as unusual." : levelNotes[level], "decision-note"),
  );
  byId("result-count").textContent = fallback ? "Input error"
    : reasons.length ? `${reasons.reduce((total, reason) => total + reason.weight, 0)} total weight` : "0 total weight";
  if (!reasons.length) {
    if (!fallback) assessment.append(node("p", "No scrutiny signals fired.", "decision-note"));
    return;
  }
  const list = node("ul", undefined, "reasons");
  for (const { code, text, weight } of reasons) {
    const row = node("li");
    const description = node("div");
    description.append(node("code", code), node("p", text));
    row.append(description, node("span", weight ? `+${weight}` : "0", "weight"));
    list.append(row);
  }
  assessment.append(list);
}

function table(caption, rows) {
  const result = node("table", undefined, "replay-table");
  result.append(node("caption", caption));
  const body = node("tbody");
  for (const [label, count] of rows) {
    const row = node("tr");
    const heading = node("th", label);
    heading.scope = "row";
    row.append(heading, node("td", count));
    body.append(row);
  }
  result.append(body);
  return result;
}

function renderEvaluation({ result, summary, report }) {
  error.hidden = true;
  renderDecision(result);
  const baseline = summary?.baseline ?? [];
  byId("samples").textContent = baseline.length;
  byId("recent").textContent = summary?.recent.length ?? 0;
  byId("history-days").textContent = new Set(baseline.map(entry => Math.floor(entry.time / 86_400_000))).size;
  byId("history-count").textContent = `· ${current.history.length} records`;
  replayPanel.replaceChildren(table("Levels", Object.entries(report.levels).map(([level, count]) => [titles[level], count])));
  const reasons = Object.entries(report.reasons).sort(([left, a], [right, b]) => b - a || left.localeCompare(right));
  if (reasons.length) replayPanel.append(table("Reasons", reasons));
  else replayPanel.append(node("p", "No replay reasons fired."));
}

function renderError(problem) {
  renderDecision({ level: "unusual", reasons: [] }, true);
  error.textContent = problem.message;
  error.hidden = false;
  for (const id of ["samples", "recent", "history-days"]) byId(id).textContent = "—";
  byId("history-count").textContent = "";
  replayPanel.replaceChildren();
}

function selectPreset(key) {
  selectedPreset = key;
  for (const [name, button] of presetButtons) button.setAttribute("aria-pressed", String(name === key));
}

function displayScenario(scenario, key) {
  const evaluated = evaluateScenario(scenario);
  window.clearTimeout(updateTimer);
  current = scenario;
  selectPreset(key);
  const { candidate } = scenario;
  for (const name of ["action", "target", "deviceId", "place", "timeZone", "time", "outcome"]) {
    form.elements.namedItem(name).value = name === "time" ? new Date(candidate.time).toISOString() : candidate[name] ?? "";
  }
  history.value = JSON.stringify(scenario.history, null, 2);
  policy.value = JSON.stringify(scenario.policy, null, 2);
  signals.value = JSON.stringify(scenario.extraSignals, null, 2);
  shareField.hidden = true;
  renderEvaluation(evaluated);
}

function refresh() {
  window.clearTimeout(updateTimer);
  const scenario = readScenario();
  const evaluated = evaluateScenario(scenario);
  current = scenario;
  renderEvaluation(evaluated);
  return scenario;
}

function tryRefresh() {
  try { refresh(); } catch (problem) { renderError(problem); }
}

function clearShareFragment() {
  if (location.hash && !anchorIds.has(location.hash.slice(1))) {
    const url = new URL(location.href);
    url.hash = "";
    window.history.replaceState(null, "", url);
  }
}

function useSample(key) {
  displayScenario(sampleScenario(key), key);
  status.textContent = "";
  clearShareFragment();
}

for (const [name, label] of Object.entries(scenarioNames)) {
  const button = node("button", label);
  button.type = "button";
  button.addEventListener("click", () => useSample(name));
  presetButtons.set(name, button);
  byId("presets").append(button);
}

function onEdit() {
  if (selectedPreset) selectPreset(undefined);
  shareField.hidden = true;
  status.textContent = "";
  window.clearTimeout(updateTimer);
  updateTimer = window.setTimeout(tryRefresh, 150);
}

form.addEventListener("input", onEdit);
for (const editor of [history, policy, signals]) editor.addEventListener("input", onEdit);
form.addEventListener("submit", event => {
  event.preventDefault();
  tryRefresh();
});

function transfer(id, operation) {
  byId(id).addEventListener("click", async () => {
    status.textContent = "";
    try {
      await operation();
    } catch (problem) {
      status.textContent = problem.message;
    }
  });
}

transfer("copy-link", async () => {
  const link = shareScenario(refresh(), location.href);
  if (link.length > 12_000) throw new Error("This link is too long for reliable sharing. Download JSON instead.");
  shareField.hidden = false;
  shareFieldInput.value = link;
  window.history.replaceState(null, "", link);
  try {
    await navigator.clipboard.writeText(link);
    status.textContent = "Scenario link copied.";
  } catch {
    shareFieldInput.focus();
    shareFieldInput.select();
    status.textContent = "Copy the selected scenario link.";
  }
});

transfer("download", () => {
  const file = new Blob([exportScenario(refresh())], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = node("a");
  link.href = url;
  link.download = "not-like-me-scenario.json";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  status.textContent = "Scenario JSON downloaded.";
});

transfer("save-draft", () => {
  const scenario = refresh();
  drafts.opened();
  if (!drafts.attempt(scenario, true)) throw new Error("Browser storage could not save this draft. Download JSON to keep it.");
  status.textContent = "Draft saved in this browser.";
});

transfer("resume-draft", () => {
  draftValues = drafts.list();
  if (!draftValues.length) throw new Error("No saved drafts in this browser.");
  draftList.replaceChildren(...draftValues.map((scenario, index) => {
    const option = node("option", `${index === 0 ? "Latest" : `Previous ${index}`} · ${scenario.candidate.action ?? "action"}`);
    option.value = String(index);
    return option;
  }));
  draftDialog.showModal();
});

transfer("restore-draft", () => {
  displayScenario(draftValues[Number(draftList.value)]);
  clearShareFragment();
  draftDialog.close();
  status.textContent = "Draft resumed.";
});

byId("import-button").addEventListener("click", () => byId("import").click());
byId("import").addEventListener("change", async event => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    if (file.size > MAX_FILE_BYTES) throw new Error("This file is too large for the demo.");
    displayScenario(importScenario(await file.text()));
    clearShareFragment();
    status.textContent = "Scenario imported.";
  } catch (problem) {
    status.textContent = problem.message;
  } finally {
    event.target.value = "";
  }
});

function loadLink() {
  if (!location.hash || anchorIds.has(location.hash.slice(1))) return;
  try {
    displayScenario(readScenarioLink(location.href));
    status.textContent = "Scenario loaded from the link.";
  } catch (problem) {
    renderError(problem);
  }
}

for (const link of document.querySelectorAll('a[href^="#"]')) {
  link.addEventListener("click", event => {
    const target = byId(link.hash.slice(1));
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView();
  });
}

displayScenario(sampleScenario("ordinary"), "ordinary");
window.addEventListener("hashchange", loadLink);
loadLink();
