import { createGoalRecords, parseGoals, validateGoals } from "./goals.js";
import { navigate } from "./router.js";
import { googleAuth } from "./auth-service.js";
import { appState } from "./app-state.js";
import { deleteGoal, readRanges, upsertGoals, validateSpreadsheet } from "./google-sheets.js";
import { reportAppError, safeErrorMessage } from "./app-error.js";

const connectPanel = document.querySelector("[data-goal-connect]");
const connectionMessage = document.querySelector("[data-goal-connection-message]");
const loadButton = document.querySelector("[data-load-goals]");
const form = document.querySelector("[data-goals-form]");
const statusOutput = document.querySelector("[data-goal-status]");
const validationOutput = document.querySelector("[data-goal-validation]");

function setStatus(message, state = "idle") {
  statusOutput.textContent = message;
  statusOutput.dataset.state = state;
}

function describeError(error) {
  return safeErrorMessage(error, "無法處理訓練目標，請稍後重試。");
}

function readFormGoals() {
  return Array.from(form.querySelectorAll("[data-goal]")).map((editor) => ({
    id: editor.querySelector("[data-goal-id]").value,
    lift: editor.dataset.lift,
    currentWeightKg: editor.querySelector("[data-current-weight]").value,
    targetWeightKg: editor.querySelector("[data-target-weight]").value,
    targetDate: editor.querySelector("[data-target-date]").value,
    notes: editor.querySelector("[data-goal-notes]").value,
  }));
}

function populateGoals(goals) {
  form.querySelectorAll("[data-goal]").forEach((editor) => {
    editor.querySelectorAll("input, textarea").forEach((input) => { input.value = ""; });
    editor.querySelector("[data-delete-goal]").hidden = true;
  });
  goals.forEach((goal) => {
    const editor = form.querySelector(`[data-goal][data-lift="${goal.lift}"]`);
    if (!editor) return;
    editor.querySelector("[data-goal-id]").value = goal.id;
    editor.querySelector("[data-current-weight]").value = goal.currentWeightKg || "";
    editor.querySelector("[data-target-weight]").value = goal.targetWeightKg || "";
    editor.querySelector("[data-target-date]").value = goal.targetDate;
    editor.querySelector("[data-goal-notes]").value = goal.notes;
    editor.querySelector("[data-delete-goal]").hidden = false;
  });
}

function showValidation(errors) {
  validationOutput.replaceChildren();
  validationOutput.hidden = errors.length === 0;
  if (errors.length === 0) return;
  const heading = document.createElement("strong");
  heading.textContent = "請修正以下內容：";
  const list = document.createElement("ul");
  errors.forEach((message) => {
    const item = document.createElement("li");
    item.textContent = message;
    list.append(item);
  });
  validationOutput.append(heading, list);
  validationOutput.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function initialize() {
  let spreadsheet;
  const clientId = window.FitnessConfig?.googleSheets?.oauthClientId?.trim();
  let busy = false;
  let ready = false;
  let selection = 0;

  function setBusy(next) {
    busy = next;
    loadButton.disabled = busy || !ready;
    form.querySelectorAll("button").forEach(button => { button.disabled = busy; });
  }

  function updateConnection() {
    loadButton.textContent = spreadsheet?.id ? "連線並載入目標" : "前往 Dashboard 選擇試算表";
    connectionMessage.textContent = spreadsheet?.id
      ? `已選擇：${spreadsheet.name || "Google Sheet"}`
      : "尚未連接 Google Sheet。請先回到 Dashboard 選擇或建立試算表。";
    setBusy(busy);
  }

  setBusy(false);
  if (!clientId) {
    connectionMessage.textContent = "網站尚未完成 Google OAuth 設定。";
    return;
  }

  const oauth = googleAuth.configure(clientId);
  connectionMessage.textContent = "正在準備 Google 授權…";
  try {
    await oauth.initialize();
  } catch (error) {
    connectionMessage.textContent = describeError(error) + " 請重新整理頁面後再試。";
    return;
  }

  // A sheet may be selected during or after OAuth setup, without a page reload.
  spreadsheet = appState.get("selectedSpreadsheet");
  ready = true;
  updateConnection();
  window.addEventListener("fitness:state-change", (event) => {
    if (event.detail.key !== "selectedSpreadsheet") return;
    const next = event.detail.value;
    if (next?.id !== spreadsheet?.id) {
      selection++;
      populateGoals([]);
      showValidation([]);
      setStatus("");
      form.hidden = true;
      connectPanel.hidden = false;
    }
    spreadsheet = next;
    updateConnection();
  });

  loadButton.addEventListener("click", async () => {
    if (busy) return;
    if (!spreadsheet?.id) return navigate("/dashboard");
    const version = selection;
    const sheetId = spreadsheet.id;
    setBusy(true);
    connectionMessage.textContent = "正在載入訓練目標…";
    try {
      const token = await oauth.getAccessToken();
      if (selection !== version) return;
      await validateSpreadsheet(sheetId, token);
      if (selection !== version) return;
      const [rows] = await readRanges(sheetId, token, ["Goals"]);
      if (selection !== version) return;
      populateGoals(parseGoals(rows));
      connectPanel.hidden = true;
      form.hidden = false;
      setStatus("訓練目標已載入。若尚未設定，可填寫任一項目標重量。");
    } catch (error) {
      if (selection !== version) return;
      if (error?.status === 401) oauth.clear();
      connectionMessage.textContent = describeError(error);
    } finally {
      setBusy(false);
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || form.hidden || !spreadsheet?.id) return;
    const version = selection;
    const sheetId = spreadsheet.id;
    const goals = readFormGoals();
    const errors = validateGoals(goals);
    showValidation(errors);
    if (errors.length > 0) return;

    setBusy(true);
    setStatus("正在儲存訓練目標…");
    try {
      const token = oauth.getValidAccessToken() ?? await oauth.requestAccessToken();
      if (selection !== version) return;
      const records = createGoalRecords(goals);
      await upsertGoals(sheetId, token, records);
      if (selection !== version) return;
      records.forEach((record) => {
        const editor = form.querySelector(`[data-goal][data-lift="${record.lift}"]`);
        editor.querySelector("[data-goal-id]").value = record.goal_id;
      });
      window.dispatchEvent(new CustomEvent("fitness:data-changed", { detail: { source: "goals" } }));
      setStatus("訓練目標已儲存到 Google Sheet。", "success");
    } catch (error) {
      if (selection !== version) return;
      if (error?.status === 401) oauth.clear();
      reportAppError("save-goals", error);
      setStatus(describeError(error), "error");
    } finally {
      setBusy(false);
    }
  });

  form.querySelectorAll("[data-delete-goal]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (busy || form.hidden || !spreadsheet?.id) return;
      const version = selection;
      const sheetId = spreadsheet.id;
      const editor = button.closest("[data-goal]");
      const goalId = editor.querySelector("[data-goal-id]").value;
      if (!goalId || !window.confirm("確定刪除此訓練目標？此操作無法復原。")) return;
      setBusy(true);
      setStatus("正在刪除訓練目標…");
      try {
        const token = oauth.getValidAccessToken() ?? await oauth.requestAccessToken();
        if (selection !== version) return;
        await deleteGoal(sheetId, token, goalId);
        if (selection !== version) return;
        editor.querySelectorAll("input, textarea").forEach((input) => { input.value = ""; });
        button.hidden = true;
        window.dispatchEvent(new CustomEvent("fitness:data-changed", { detail: { source: "goals" } }));
        setStatus("訓練目標已刪除。", "success");
      } catch (error) {
        if (selection !== version) return;
        if (error?.status === 401) oauth.clear();
        reportAppError("delete-goal", error);
        setStatus(describeError(error), "error");
      } finally {
        setBusy(false);
      }
    });
  });
}

initialize();
