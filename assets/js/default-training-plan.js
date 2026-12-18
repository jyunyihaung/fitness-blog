// Public, editable starter prescriptions are loaded from a static data asset.
// No private performed weights, RPE, user IDs or completed workout records.
import { createTrainingPlanRecords, validateTrainingPlanRecords, PLAN_HEADERS } from "./training-plan-model.js";
import { exercisesToPlannedRows } from "./training-plan-editor.js";
import { createBlankNormalizedPlan } from "./training-plan-view.js";

export const DEFAULT_TRAINING_PLAN_SOURCE = "builtin:week1-three-day:v1";

export function createDefaultTrainingPlanRecords(template, {
  idFactory = () => crypto.randomUUID(),
  now = new Date().toISOString(),
  status = "draft",
} = {}) {
  if (template?.version !== 1 || !Array.isArray(template.days) || template.days.length !== 3 ||
      template.days.some(day => !Array.isArray(day) || !day.length) ||
      typeof template.title !== "string" || !template.title.trim()) {
    throw new Error("預設訓練計畫格式不正確。");
  }
  const records = createTrainingPlanRecords(createBlankNormalizedPlan(1, 3), {
    title: template.title, idFactory, now,
  });
  records.plan = { ...records.plan, block_name: "Starter", source_sheet: DEFAULT_TRAINING_PLAN_SOURCE, status };
  records.sets = records.workouts.flatMap((workout, index) => {
    workout.status = "planned";
    const exercises = template.days[index].map(group => {
      if (!Number.isSafeInteger(group.count) || group.count < 1 || group.count > 100) {
        throw new Error("預設訓練計畫組數不正確。");
      }
      return {
        name: group.name, category: group.category, planKind: "exercise",
        sets: Array.from({ length: group.count }, () => ({
          repsKind: group.reps.kind, reps: group.reps.value,
          repsMin: group.reps.min, repsMax: group.reps.max, repsRpe: group.reps.rpe,
          loadKind: group.load.kind, loadRpe: group.load.rpe,
          weightKg: group.load.value, loadUnit: group.load.unit,
          notes: group.notes || "",
        })),
      };
    });
    return exercisesToPlannedRows(workout.workout_id, exercises, { idFactory, now });
  });
  return validateTrainingPlanRecords(records);
}

export async function loadDefaultTrainingPlanRecords(options) {
  const response = await fetch(new URL("../data/default-training-plan.json", import.meta.url));
  if (!response.ok) throw new Error("無法載入預設訓練計畫，請稍後重試。");
  return createDefaultTrainingPlanRecords(await response.json(), options);
}

// Used only on freshly-created sheets, alongside headers and initial settings.
export function defaultTrainingPlanInitializationData(records) {
  validateTrainingPlanRecords(records);
  return [
    ["TrainingPlans", [records.plan]],
    ["PlannedWorkouts", records.workouts],
    ["PlannedSets", records.sets],
  ].map(([title, rows]) => ({
    range: title + "!A2",
    values: rows.map(row => PLAN_HEADERS[title].map(key => String(row[key] ?? ""))),
  }));
}
