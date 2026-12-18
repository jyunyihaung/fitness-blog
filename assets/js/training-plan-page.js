import { appState } from "./app-state.js";
import { googleAuth } from "./auth-service.js";
import { createTrainingPlanRecords } from "./training-plan-model.js";
import { DEFAULT_TRAINING_PLAN_SOURCE, loadDefaultTrainingPlanRecords } from "./default-training-plan.js";
import {
  createTrainingPlan, listTrainingPlanRecords, readTrainingDayLinks, replacePlannedDayExercises,
  updatePlannedWorkout, updateTrainingPlanMetadata,
} from "./training-plan-storage.js";
import { formatPlannedReps, formatPlannedLoad, createBlankNormalizedPlan, groupTrainingPlan, parseLocalPlanJson } from "./training-plan-view.js";
import { plannedRowsToExercises } from "./training-plan-editor.js";
import { createWorkoutEditor } from "./workout-editor.js";

const page = document.querySelector("[data-training-plan-page]");
const status = page.querySelector("[data-plan-status]");
const help = page.querySelector("[data-plan-connection-help]");
const select = page.querySelector("[data-plan-select]");
const detailsForm = page.querySelector("[data-plan-details]");
const workspace = page.querySelector("[data-plan-workspace]");
const createForm = page.querySelector("[data-plan-create-form]");
const importForm = page.querySelector("[data-plan-import-form]");
const weekTabs = page.querySelector("[data-plan-week-tabs]");
const dayTabs = page.querySelector("[data-plan-day-tabs]");
const daySummary = page.querySelector("[data-plan-day-summary]");
const workoutForm = page.querySelector("[data-plan-workout-form]");
const planExercises = page.querySelector("[data-plan-exercises]");
const planEditor = createWorkoutEditor(planExercises, { planMode: true });
const newItemButton = page.querySelector("[data-plan-new-item]");
const saveExercisesButton = page.querySelector("[data-plan-save-exercises]");
const startButton = page.querySelector("[data-plan-start-workout]");
planEditor.setExerciseOptions(appState.get("exercises"));

let records = { plans: [], workouts: [], sets: [] };
let selectedPlanId = "";
let weekNumber = 1;
let dayNumber = 1;
let saving = false;

function field(form, name) {
  return form.elements.namedItem(name);
}

function showStatus(message, state = "idle") {
  status.textContent = message;
  status.dataset.state = state;
}

function showError(error, fallback = "操作失敗，請檢查 Google Sheet 的連線與資料結構。") {
  // Only display messages from our own domain/storage logic, never raw API payloads.
  const value = String(error?.message ?? "");
  const known = [
    "尚未啟用訓練計畫", "尚未完成訓練計畫", "重複", "不存在",
    "請先", "找不到", "格式不正確", "必須", "未知", "不支援", "缺少",
    "處方", "狀態不", "超出", "順序", "無法解析 JSON", "JSON 檔案過大",
    "僅支援", "訓練日", "次數", "重量", "計畫", "週數", "至少",
    "Google 授權失敗",
  ];
  showStatus(known.some((word) => value.includes(word)) ? value : fallback, "error");
}

function setBusy(next) {
  saving = next;
  page.querySelectorAll("button, input, select, textarea").forEach((control) => {
    control.disabled = next;
  });
}

function getConnection() {
  const spreadsheet = appState.get("selectedSpreadsheet");
  if (!spreadsheet?.id) throw new Error("請先選擇 Google Sheet。");
  return spreadsheet;
}

async function getCredentials() {
  const sheet = getConnection();
  const token = googleAuth.getValidAccessToken() ?? await googleAuth.getAccessToken();
  if (!token) throw new Error("Google 授權失敗，請重新連線。");
  return { spreadsheetId: sheet.id, token };
}

function textNode(tag, value, className = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.textContent = value;
  return el;
}

function current() {
  return groupTrainingPlan(records, selectedPlanId);
}

function selectedDay() {
  return current()?.weeks.find((week) => week.week === weekNumber)
    ?.workouts.find((day) => Number(day.day_number) === dayNumber) ?? null;
}

function renderSelect() {
  const previous = selectedPlanId;
  select.replaceChildren();
  select.append(new Option("請選擇計畫", ""));
  for (const plan of records.plans) {
    select.append(new Option(plan.title + " · " + ({ draft: "草稿", active: "使用中", archived: "已封存" }[plan.status] ?? plan.status), plan.plan_id));
  }
  selectedPlanId = records.plans.some((plan) => plan.plan_id === previous)
    ? previous : (records.plans[0]?.plan_id ?? "");
  select.value = selectedPlanId;
}

function renderTabs(container, data, selected, label) {
  container.replaceChildren();
  for (const entry of data) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button compact-button";
    button.textContent = entry.text;
    button.dataset[label] = String(entry.value);
    button.setAttribute("aria-pressed", String(entry.value === selected));
    if (entry.value === selected) button.classList.add("primary");
    container.append(button);
  }
}

function renderLinks(output, result) {
  const { sessions, targets, issues } = result;
  output.replaceChildren(textNode("p", sessions.length
    ? "本日關聯訓練共 " + sessions.length + " 次。"
    : "找不到可確認的本日訓練紀錄。"));
  output.append(textNode("p", "依目前已儲存的課表比對，訓練當時的處方可能不同。"));
  if (result.snapshotReadFailed) output.append(textNode("p", "無法讀取快照，請確認連線與快照工作表後重試。"));
  if (issues.length) output.append(textNode("p", "有 " + issues.length + " 筆識別碼缺漏、重複或不一致，已排除。"));
  const labels = { linked: "已對應", extra: "額外組（無處方 ID）", unresolved: "找不到對應處方" };
  for (const { session, entries, slots } of sessions) {
    output.append(textNode("h4", session.training_date + " · " + (session.title || "訓練紀錄")));
    if (!entries.length) output.append(textNode("p", "沒有可識別的組數。"));
    const list = document.createElement("ul");
    for (const { set, kind, prescription } of entries) {
      const original = prescription && prescription.exercise_name !== set.exercise_name
        ? "（目前課表為 " + prescription.exercise_name + "）" : "";
      const weight = set.weight_kg ? set.weight_kg + " kg" : "重量未填";
      const reps = set.reps ? set.reps + " 次" : "次數未填";
      list.append(textNode("li", labels[kind] + " · " + set.exercise_name + original +
        " · " + weight + " × " + reps + (set.rpe ? " · RPE " + set.rpe : "")));
    }
    output.append(list);
    if (!slots) {
      if (result.snapshotReadFailed && session.plan_revision) continue;
      output.append(textNode("p", session.plan_revision
        ? "快照不完整或組序異常，無法確認當時處方。" : "此紀錄沒有課表快照。"));
      continue;
    }
    const details = document.createElement("details");
    details.append(textNode("summary", "查看訓練開始時的課表（" + slots.length + " 組）"));
    const history = document.createElement("ol");
    for (const { row, actual } of slots) {
      const notes = row.set_notes || row.coach_notes;
      const performance = actual
        ? "實際 " + (actual.weight_kg || "—") + " kg × " + (actual.reps || "—") + " 次" +
          (actual.rpe ? " · RPE " + actual.rpe : "")
        : "未記錄";
      history.append(textNode("li", row.exercise_name + " · " + formatPlannedReps(row) +
        " · " + formatPlannedLoad(row) + " ｜ " + performance + (notes ? " ｜ " + notes : "")));
    }
    details.append(history);
    output.append(details);
  }
  if (targets.some(({ prescription, matches }) => matches.length &&
      (matches.length > 1 || Number(prescription.target_sets) > 1))) {
    output.append(textNode("p", "部分處方包含多組或多筆紀錄，無法確認各組是否重複。"));
  }
  const missing = targets.filter(target => !target.matches.length);
  if (missing.length) output.append(textNode("p", "未找到紀錄的處方：" +
    missing.map(target => target.prescription.exercise_name).join("、")));
}

function addHistoryLookup(day) {
  const button = textNode("button", "查看本日訓練紀錄", "button compact-button");
  button.type = "button";
  const output = document.createElement("div");
  output.dataset.planHistory = "";
  output.setAttribute("aria-live", "polite");
  daySummary.append(button, output);
  button.addEventListener("click", async () => {
    if (button.disabled || saving) return;
    button.disabled = true;
    output.textContent = "正在讀取訓練紀錄…";
    try {
      const { spreadsheetId, token } = await getCredentials();
      if (!output.isConnected || spreadsheetId !== getConnection().id) return;
      const result = await readTrainingDayLinks(spreadsheetId, token, day.plan_id, day.workout_id);
      if (output.isConnected && spreadsheetId === getConnection().id) renderLinks(output, result);
    } catch {
      output.textContent = "無法比對訓練紀錄，請確認連線、課表 ID 及設定中的訓練計畫資料表。";
    } finally {
      button.disabled = saving;
    }
  });
}

function renderDay() {
  const day = selectedDay();
  daySummary.replaceChildren();
  workoutForm.hidden = !day;
  newItemButton.disabled = !day;
  saveExercisesButton.disabled = !day;
  startButton.disabled = !day || !day.items.some((row) => row.item_kind !== "activity") || current()?.status === "archived";
  if (!day) {
    planEditor.load([]);
    daySummary.append(textNode("p", "本週沒有提供這一天的課表。", "empty-state"));
    return;
  }
  const provided = day.items.length > 0;
  daySummary.append(textNode("p", (provided ? "已有處方" : "尚未提供") +
    (day.planned_date ? " · " + day.planned_date : "") +
    " · " + day.items.length + " 筆處方", "section-lede"));
  field(workoutForm, "title").value = day.title;
  field(workoutForm, "planned_date").value = day.planned_date ?? "";
  field(workoutForm, "notes").value = day.notes ?? "";
  if (day.notes) daySummary.append(textNode("p", day.notes, "plan-day-notes"));
  if (!records.snapshotsEnabled) daySummary.append(textNode("p",
    "尚未啟用課表快照。請先備份，再到設定按「啟用訓練計畫資料表」。目前仍可儲存實際訓練。"));
  addHistoryLookup(day);
  planEditor.load(plannedRowsToExercises(day.items));
}

function renderPlan() {
  const plan = current();
  detailsForm.hidden = !plan;
  workspace.hidden = !plan;
  if (!plan) return;
  field(detailsForm, "title").value = plan.title;
  field(detailsForm, "status").value = plan.status;
  field(detailsForm, "notes").value = plan.notes ?? "";
  if (weekNumber > plan.weeks.length || !plan.weeks.some((week) => week.week === weekNumber)) weekNumber = 1;
  renderTabs(weekTabs, plan.weeks.map((week) => ({
    value: week.week, text: "Week " + week.week +
      (week.workouts.every((day) => day.status === "not_provided") ? " (未提供)" : ""),
  })), weekNumber, "planWeek");
  const days = plan.weeks.find((w) => w.week === weekNumber)?.workouts ?? [];
  if (!days.some((day) => Number(day.day_number) === dayNumber)) dayNumber = Number(days[0]?.day_number ?? 1);
  renderTabs(dayTabs, days.map((day) => ({
    value: Number(day.day_number), text: "Day " + day.day_number,
  })), dayNumber, "planDay");
  renderDay();
}

async function reload(preferredPlanId = selectedPlanId) {
  const { spreadsheetId, token } = await getCredentials();
  records = await listTrainingPlanRecords(spreadsheetId, token);
  selectedPlanId = preferredPlanId;
  renderSelect();
  renderPlan();
  help.hidden = true;
  showStatus("已載入 " + records.plans.length + " 份訓練計畫。", "success");
}

async function operation(handler) {
  if (saving) return;
  setBusy(true);
  try {
    await handler();
  } catch (error) {
    const message = String(error?.message ?? "");
    help.hidden = !message.includes("尚未啟用") && !message.includes("尚未完成") && !message.includes("缺少欄位");
    showError(error);
  } finally {
    setBusy(false);
    newItemButton.disabled = !selectedDay();
    saveExercisesButton.disabled = !selectedDay();
    startButton.disabled = !selectedDay()?.items?.some((row) => row.item_kind !== "activity") || current()?.status === "archived";
  }
}

page.querySelector("[data-plan-refresh]").addEventListener("click", () => {
  operation(async () => { await reload(); });
});

select.addEventListener("change", () => {
  selectedPlanId = select.value;
  weekNumber = 1;
  dayNumber = 1;
  renderPlan();
});

weekTabs.addEventListener("click", (event) => {
  const button = event.target.closest("[data-plan-week]");
  if (!button) return;
  weekNumber = Number(button.dataset.planWeek);
  dayNumber = 1;
  renderPlan();
});

dayTabs.addEventListener("click", (event) => {
  const button = event.target.closest("[data-plan-day]");
  if (!button) return;
  dayNumber = Number(button.dataset.planDay);
  renderPlan();
});

// Existing workbooks are never seeded on a read or refresh. An explicit
// action adds one starter, or selects the already-added copy without writing.
page.querySelector("[data-plan-create-default]").addEventListener("click", () => {
  operation(async () => {
    const { spreadsheetId, token } = await getCredentials();
    const existing = await listTrainingPlanRecords(spreadsheetId, token);
    const starter = existing.plans.find(plan => plan.source_sheet === DEFAULT_TRAINING_PLAN_SOURCE);
    let planId = starter?.plan_id;
    if (!starter) {
      const next = await loadDefaultTrainingPlanRecords({
        status: existing.plans.length ? "draft" : "active",
      });
      if (getConnection().id !== spreadsheetId) throw new Error("Google Sheet 已切換，請重新操作。");
      await createTrainingPlan(spreadsheetId, token, next);
      planId = next.plan.plan_id;
    }
    if (getConnection().id !== spreadsheetId) return;
    weekNumber = 1;
    dayNumber = 1;
    await reload(planId);
    showStatus(starter ? "已選擇既有預設課表。" : "已建立 Week 1 三日預設課表。", "success");
  });
});

createForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!createForm.reportValidity()) return;
  operation(async () => {
    const normalized = createBlankNormalizedPlan(field(createForm, "weekCount").value,
      field(createForm, "dayCount").value);
    const title = field(createForm, "title").value.trim();
    const plan = createTrainingPlanRecords(normalized, { title });
    const { spreadsheetId, token } = await getCredentials();
    await createTrainingPlan(spreadsheetId, token, plan);
    weekNumber = 1;
    dayNumber = 1;
    await reload(plan.plan.plan_id);
    showStatus("已建立空白訓練計畫。", "success");
  });
});

importForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const file = field(importForm, "planFile").files?.[0];
  if (!file) return showStatus("請先選擇 Phase 0 的 JSON 檔案。", "error");
  if (file.size > 1024 * 1024) return showStatus("JSON 檔案過大（上限 1 MB）。", "error");
  operation(async () => {
    const { spreadsheetId, token } = await getCredentials();
    const normalized = parseLocalPlanJson(await file.text());
    // Preserve unknown/review-required prescriptions for coach confirmation.
    const plan = createTrainingPlanRecords(normalized, { title: field(createForm, "title").value.trim() });
    await createTrainingPlan(spreadsheetId, token, plan);
    field(importForm, "planFile").value = "";
    weekNumber = 1;
    dayNumber = 1;
    await reload(plan.plan.plan_id);
    showStatus("已匯入課表。請檢查「待確認」的動作。", "success");
  });
});

detailsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!detailsForm.reportValidity() || !selectedPlanId) return;
  operation(async () => {
    const { spreadsheetId, token } = await getCredentials();
    await updateTrainingPlanMetadata(spreadsheetId, token, selectedPlanId, {
      title: field(detailsForm, "title").value.trim(),
      status: field(detailsForm, "status").value,
      notes: field(detailsForm, "notes").value.trim(),
    });
    await reload();
    showStatus("計畫資訊已儲存。", "success");
  });
});

workoutForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!workoutForm.reportValidity()) return;
  const workoutId = selectedDay()?.workout_id;
  if (!workoutId) return;
  operation(async () => {
    const { spreadsheetId, token } = await getCredentials();
    await updatePlannedWorkout(spreadsheetId, token, workoutId, {
      title: field(workoutForm, "title").value.trim(),
      planned_date: field(workoutForm, "planned_date").value,
      notes: field(workoutForm, "notes").value.trim(),
    });
    await reload();
    showStatus("訓練日資訊已儲存。", "success");
  });
});

startButton.addEventListener("click", () => {
  const plan = current();
  const workout = selectedDay();
  if (!plan || !workout || !workout.items?.length || saving) return;
  // Publish only the currently selected plan/day; no credentials or raw Sheet
  // data is stored in localStorage or included in route query parameters.
  window.dispatchEvent(new CustomEvent("fitness:training-plan-start", {
    detail: { plan, workout, snapshotsEnabled: records.snapshotsEnabled, spreadsheetId: getConnection().id },
  }));
});

window.addEventListener("fitness:training-plan-exit", () => {
  renderPlan();
});

newItemButton.addEventListener("click", () => {
  const exercise = planEditor.addExercise();
  exercise.querySelector("[data-exercise-name]").focus();
});

saveExercisesButton.addEventListener("click", () => {
  const day = selectedDay();
  if (!day) return;
  operation(async () => {
    const { spreadsheetId, token } = await getCredentials();
    const exercises = planEditor.read();
    const result = await replacePlannedDayExercises(spreadsheetId, token, day.workout_id, exercises);
    await reload();
    showStatus("已儲存 " + result.exerciseCount + " 個動作、" + result.setCount + " 組處方。", "success");
  });
});

window.addEventListener("fitness:route-change", (event) => {
  if (event.detail.route !== "/training-plan" || page.dataset.trainingActive === "true") return;
  if (googleAuth.getValidAccessToken() && appState.get("selectedSpreadsheet")?.id) {
    operation(async () => { await reload(); });
  } else {
    showStatus("請先連線 Google Sheet，再按「重新整理」載入訓練課表。");
  }
});
window.addEventListener("fitness:state-change", (event) => {
  if (event.detail.key === "exercises") planEditor.setExerciseOptions(event.detail.value);
  if (event.detail.key !== "selectedSpreadsheet") return;
  records = { plans: [], workouts: [], sets: [] };
  selectedPlanId = "";
  renderSelect();
  renderPlan();
});
renderSelect();
renderPlan();
