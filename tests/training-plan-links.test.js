import { afterEach, expect, test, vi } from "vitest";
import { linkTrainingDay } from "../assets/js/training-plan-links.js";
import { readTrainingDayLinks } from "../assets/js/training-plan-storage.js";

function fixture() {
  return {
    plans: [{ plan_id: "p" }],
    workouts: [{ plan_id: "p", workout_id: "w" }],
    prescriptions: [
      { workout_id: "w", planned_set_id: "a", exercise_name: "Squat", target_sets: "3" },
      { workout_id: "w", planned_set_id: "b" },
      { workout_id: "w", planned_set_id: "steps", item_kind: "activity" },
      { workout_id: "other", planned_set_id: "c" },
    ],
    sessions: [
      { session_id: "1", plan_id: "p", planned_workout_id: "w" },
      { session_id: "2", plan_id: "p", planned_workout_id: "w" },
      { session_id: "old" },
    ],
    sets: [
      { session_id: "1", set_id: "x", planned_set_id: "a", exercise_name: "Changed", reps: "7" },
      { session_id: "1", set_id: "y", exercise_name: "Squat" },
      { session_id: "2", set_id: "z", planned_set_id: "a" },
      { session_id: "old", set_id: "legacy", exercise_name: "Squat" },
    ],
  };
}
const lookup = data => linkTrainingDay(data, "p", "w");

test("keeps sessions and repeated legacy links separate, never guesses from names", () => {
  const data = fixture();
  const before = structuredClone(data);
  const result = lookup(data);
  expect(result.unlinkedSessions).toBe(1);
  expect(result.sessions.map(group => group.entries.map(entry => entry.kind)))
    .toEqual([["linked", "extra"], ["linked"]]);
  expect(result.targets.map(target => target.matches.length)).toEqual([2, 0]);
  expect(result.targets[0].matches[0].reps).toBe("7");
  expect(data).toEqual(before);
});

test("deleted, foreign and activity prescriptions stay unresolved", () => {
  const data = fixture();
  for (const id of ["deleted", "c", "steps"]) {
    data.sets.push({ session_id: "2", set_id: id, planned_set_id: id });
  }
  expect(lookup(data).sessions[1].entries.map(entry => entry.kind))
    .toEqual(["linked", "unresolved", "unresolved", "unresolved"]);
});

test.each(["plans", "workouts"])("ambiguous %s fail closed", key => {
  const data = fixture();
  data[key].push(data[key][0]);
  expect(() => lookup(data)).toThrow();
});

test("duplicate IDs, missing parents and plan mismatches do not establish links", () => {
  const data = fixture();
  data.sessions[1].plan_id = "foreign";
  data.sets.push({ set_id: "orphan", session_id: "missing", planned_set_id: "a" });
  data.sets.push(data.sets[0]);
  const result = lookup(data);
  expect(result.issues).toContain("invalid-session");
  expect(result.issues).toContain("invalid-set");
  expect(result.issues).toContain("orphan-link");
  expect(result.targets[0].matches).toEqual([]);
  data.prescriptions.push(data.prescriptions[0]);
  data.sessions.push(data.sessions[0]);
  expect(lookup(data).sessions).toEqual([]);
  expect(lookup(data).issues).toContain("invalid-prescription");
});

afterEach(() => vi.unstubAllGlobals());

test("one GET handles shuffled headers, blank RPE and zero kg, rejects missing/duplicate headers", async () => {
  const tables = [
    [["plan_id"], ["p"]],
    [["plan_id", "workout_id"], ["p", "w"]],
    [["exercise_name", "item_kind", "planned_set_id", "workout_id"], ["Dip", "exercise", "a", "w"]],
    [["training_date", "planned_workout_id", "session_id", "plan_id"], ["2026-01-01", "w", "1", "p"]],
    [["session_id", "exercise_name", "set_id", "reps", "weight_kg", "planned_set_id", "rpe"],
      ["1", "Dip", "s", 5, 0, "a"]],
  ];
  const fetch = vi.fn(async () => Response.json({ valueRanges: tables.map(values => ({ values })) }));
  vi.stubGlobal("fetch", fetch);
  const read = () => readTrainingDayLinks("sheet", "token", "p", "w");
  expect((await read()).targets[0].matches[0]).toMatchObject({ weight_kg: "0", rpe: "" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1]?.method ?? "GET").toBe("GET");
  tables[4][0].pop();
  await expect(read()).rejects.toThrow("缺少欄位");
  tables[4][0].push("set_id");
  await expect(read()).rejects.toThrow("重複");
});
