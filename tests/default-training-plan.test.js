import { afterEach, describe, expect, it, vi } from "vitest";
import template from "../assets/data/default-training-plan.json";
import {
  createDefaultTrainingPlanRecords, DEFAULT_TRAINING_PLAN_SOURCE, defaultTrainingPlanInitializationData,
  loadDefaultTrainingPlanRecords,
} from "../assets/js/default-training-plan.js";
import { HEADERS, createTrainingSpreadsheet } from "../assets/js/google-sheets.js";
import { PLAN_HEADERS, validateTrainingPlanRecords } from "../assets/js/training-plan-model.js";
import { plannedRowsToExercises } from "../assets/js/training-plan-editor.js";

afterEach(() => vi.unstubAllGlobals());

describe("public starter training plan", () => {
  it("has only Week 1 and all three days, with grouped individual prescriptions", () => {
    let id = 0;
    const records = createDefaultTrainingPlanRecords(template, { idFactory: () => "id-" + ++id });
    expect(validateTrainingPlanRecords(records)).toBe(records);
    expect(records.plan).toMatchObject({ source_sheet: DEFAULT_TRAINING_PLAN_SOURCE, week_count: 1, day_count: 3, status: "draft" });
    const days = records.workouts.map(w => records.sets.filter(s => s.workout_id === w.workout_id));
    expect(days.map(day => day.length)).toEqual([13, 18, 8]);
    expect(records.workouts.every(w => w.status === "planned")).toBe(true);
    expect(days.map(day => plannedRowsToExercises(day).length)).toEqual([7, 9, 5]);
    expect(days[0][0]).toMatchObject({ exercise_name: "3-1-0 Squat", exercise_category: "squat", reps_value: "3", load_rpe: "4" });
    expect(days[0][7]).toMatchObject({ exercise_name: "RDL", reps_kind: "range", reps_min: "8", reps_max: "10", load_rpe: "7" });
    expect(days[1][6]).toMatchObject({ exercise_name: "2 CT pause press", exercise_category: "bench", reps_value: "3", load_rpe: "4" });
    expect(days[2][0]).toMatchObject({ exercise_name: "Squat", reps_value: "3", load_rpe: "4" });
    expect(records.sets.every(s => s.load_value === "" && !s.coach_notes.includes("原紀錄"))).toBe(true);
    expect(new Set(records.sets.map(s => s.planned_set_id)).size).toBe(39);
    expect(defaultTrainingPlanInitializationData(records).map(r => r.values.length)).toEqual([1, 3, 39]);
  });

  it("rejects invalid templates and does not invent later weeks", () => {
    expect(() => createDefaultTrainingPlanRecords({ ...template, days: [] })).toThrow("格式不正確");
    expect(() => createDefaultTrainingPlanRecords({ ...template, days: [[{ ...template.days[0][0], count: 0 }], ...template.days.slice(1)] })).toThrow("組數不正確");
  });

  it("initializes a new Google Sheet with a single active editable plan and no actual records", async () => {
    const calls = [];
    const sheets = Object.keys({ ...HEADERS, ...PLAN_HEADERS }).map(title => ({ properties: { title } }));
    const json = data => ({ ok: true, status: 200, json: async () => data });
    vi.stubGlobal("fetch", vi.fn(async (input, options = {}) => {
      const url = new URL(input);
      const body = options.body ? JSON.parse(options.body) : null;
      calls.push({ url, method: options.method ?? "GET", body });
      if (url.pathname.endsWith("/default-training-plan.json")) return json(template);
      if (options.method === "POST" && url.pathname.endsWith("/spreadsheets")) return json({ spreadsheetId: "new-sheet" });
      if (options.method === "POST" && url.pathname.endsWith("/values:batchUpdate")) return json({});
      if (url.pathname.endsWith("/values:batchGet")) return json({ valueRanges: url.searchParams.getAll("ranges").map(range => ({
        values: range === "Schema!A:B" ? [HEADERS.Schema, ["app_id", "powerlifting-training-tracker"], ["schema_version", "1"]] : [HEADERS[range.split("!")[0]]],
      })) });
      return json({ properties: { title: "Training DB" }, sheets });
    }));
    await expect(createTrainingSpreadsheet("test-token")).resolves.toEqual({ id: "new-sheet", name: "Training DB" });
    const initialization = calls.find(c => c.url.pathname.endsWith("/values:batchUpdate")).body.data;
    const rows = title => initialization.find(entry => entry.range === title + "!A2")?.values;
    expect(rows("TrainingPlans")).toHaveLength(1);
    expect(rows("TrainingPlans")[0][PLAN_HEADERS.TrainingPlans.indexOf("status")]).toBe("active");
    expect(rows("PlannedWorkouts")).toHaveLength(3);
    expect(rows("PlannedSets")).toHaveLength(39);
    expect(rows("Sessions")).toBeUndefined();
    expect(rows("Sets")).toBeUndefined();
  });

  it("does not create a new Google Sheet if the template cannot be loaded", async () => {
    const failed = vi.fn(async () => ({ ok: false, status: 404 }));
    vi.stubGlobal("fetch", failed);
    await expect(loadDefaultTrainingPlanRecords()).rejects.toThrow("無法載入預設訓練計畫");
    failed.mockClear();
    await expect(createTrainingSpreadsheet("test-token")).rejects.toThrow("無法載入預設訓練計畫");
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
