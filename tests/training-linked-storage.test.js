import { SNAPSHOT_HEADERS, revisionOf } from "../assets/js/training-snapshot.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEADERS, appendLinkedWorkoutRecord, deleteWorkoutRecord, replaceWorkoutRecord } from "../assets/js/google-sheets.js";

const SHEET = "linked-training-test";
const TOKEN = "synthetic-token";
const record = (id = "session-one") => ({
  session: {
    session_id: id, plan_id: "plan-a", planned_workout_id: "day-1",
    training_date: "2026-10-22", title: "Week 1 Day 1", schema_version: "1",
    started_at: "2026-10-22T06:00:00Z", ended_at: "2026-10-22T07:00:00Z",
  },
  sets: [{
    set_id: "actual-set", session_id: id, exercise_name: "Squat", exercise_category: "squat",
    set_order: "1", weight_kg: "60", reps: "4", rpe: "6", is_warmup: "false",
    set_type: "working", notes: "", planned_set_id: "planned-set",
  }],
});

function fakeWorkbook({ includeLinks = true } = {}) {
  const headings = includeLinks
    ? {
      Sessions: [...HEADERS.Sessions, "plan_id", "planned_workout_id"],
      Sets: [...HEADERS.Sets, "planned_set_id"],
    }
    : { Sessions: [...HEADERS.Sessions], Sets: [...HEADERS.Sets] };
  const tables = new Map(Object.entries(headings).map(([name, cols], i) => [name, {
    id: i, rows: [cols],
  }]));
  const writes = [];
  const handler = vi.fn(async (url, options = {}) => {
    const path = new URL(url).pathname;
    const get = (value) => ({ ok: true, status: 200, json: async () => value });
    if ((options.method ?? "GET") === "GET" && path.endsWith("/" + SHEET)) {
      return get({ sheets: [...tables.entries()].map(([title, sheet]) =>
        ({ properties: { title, sheetId: sheet.id } })) });
    }
    if (path.endsWith("/values:batchGet")) {
      const ranges = new URL(url).searchParams.getAll("ranges");
      return get({ valueRanges: ranges.map((range) => ({
        values: range.endsWith("!1:1")
          ? tables.get(range.split("!")[0]).rows.slice(0, 1)
          : tables.get(range.split("!")[0]).rows,
      })) });
    }
    if (path.endsWith(":batchUpdate") && options.method === "POST") {
      const requests = JSON.parse(options.body).requests;
      writes.push(requests);
      for (const request of requests) {
        if (request.deleteDimension) {
          const range = request.deleteDimension.range;
          const table = [...tables.values()].find((t) => t.id === range.sheetId);
          table.rows.splice(range.startIndex, range.endIndex - range.startIndex);
        } else if (request.updateCells) {
          const update = request.updateCells;
          const table = [...tables.values()].find((t) => t.id === update.range.sheetId);
          table.rows[update.range.startRowIndex] = update.rows[0].values.map(v => v.userEnteredValue.stringValue);
        } else if (request.appendCells) {
          const table = [...tables.values()].find((t) => t.id === request.appendCells.sheetId);
          for (const row of request.appendCells.rows) {
            table.rows.push(row.values.map(v => v.userEnteredValue.stringValue));
          }
        }
      }
      return get({});
    }
    throw new Error("Unexpected Sheets request " + path);
  });
  return { tables, writes, handler };
}

afterEach(() => vi.unstubAllGlobals());

describe("Linked actual workout Sheets append (Phase 3)", () => {
  it("appends one session and set, and safely deduplicates a retry with the same ID", async () => {
    const state = fakeWorkbook();
    vi.stubGlobal("fetch", state.handler);
    const first = await appendLinkedWorkoutRecord(SHEET, TOKEN, record());
    expect(first).toEqual({ sessionId: "session-one", alreadyExists: false });
    expect(state.writes).toHaveLength(1);
    const sessions = state.tables.get("Sessions").rows;
    const actualSets = state.tables.get("Sets").rows;
    expect(sessions).toHaveLength(2);
    expect(actualSets).toHaveLength(2);
    expect(sessions[1][sessions[0].indexOf("plan_id")]).toBe("plan-a");
    expect(sessions[1][sessions[0].indexOf("planned_workout_id")]).toBe("day-1");
    expect(actualSets[1][actualSets[0].indexOf("planned_set_id")]).toBe("planned-set");
    const retry = await appendLinkedWorkoutRecord(SHEET, TOKEN, record());
    expect(retry).toEqual({ sessionId: "session-one", alreadyExists: true });
    expect(state.writes).toHaveLength(1);
  });

  it("rejects missing linkage headers without modifying original Sessions/Sets", async () => {
    const state = fakeWorkbook({ includeLinks: false });
    vi.stubGlobal("fetch", state.handler);
    await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, record()))
      .rejects.toThrow("關聯欄位");
    expect(state.writes).toHaveLength(0);
    expect(state.tables.get("Sessions").rows).toHaveLength(1);
  });

  it("fails closed on mismatched set IDs and reused session ID from another plan", async () => {
    const state = fakeWorkbook();
    vi.stubGlobal("fetch", state.handler);
    const wrongSet = record();
    wrongSet.sets[0].session_id = "another";
    await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, wrongSet))
      .rejects.toThrow("不一致");
    await appendLinkedWorkoutRecord(SHEET, TOKEN, record());
    const wrongPlan = record();
    wrongPlan.session.plan_id = "other";
    await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, wrongPlan))
      .rejects.toThrow("其他課表");
    expect(state.writes).toHaveLength(1);
  });
});


describe("Editing linked actual sets", () => {
  it("retains identity and stored linkage across rename/reorder/delete, with reordered headers", async () => {
    const state = fakeWorkbook();
    for (const table of state.tables.values()) table.rows[0].reverse();
    vi.stubGlobal("fetch", state.handler);
    const original = record();
    original.sets[0].created_at = "original-created-at";
    original.sets.push({ ...original.sets[0], set_id: "removed-set", planned_set_id: "removed-source" });
    await appendLinkedWorkoutRecord(SHEET, TOKEN, original);
    const edited = record();
    edited.sets = [
      { ...edited.sets[0], set_id: "new-extra", planned_set_id: "invented-source" },
      { ...edited.sets[0], exercise_name: "Renamed Squat", weight_kg: "65", planned_set_id: "changed-source" },
    ];
    await replaceWorkoutRecord(SHEET, TOKEN, "session-one", edited);
    const rows = state.tables.get("Sets").rows;
    const asObject = row => Object.fromEntries(rows[0].map((h, i) => [h, row[i]]));
    expect(rows.slice(1).map(asObject)).toEqual([
      expect.objectContaining({ set_id: "new-extra", planned_set_id: "" }),
      expect.objectContaining({ set_id: "actual-set", planned_set_id: "planned-set",
        exercise_name: "Renamed Squat", weight_kg: "65", created_at: "original-created-at" }),
    ]);
    const sessions = state.tables.get("Sessions").rows;
    expect(sessions[1][sessions[0].indexOf("plan_id")]).toBe("plan-a");
    expect(sessions[1][sessions[0].indexOf("planned_workout_id")]).toBe("day-1");
  });

  it("edits legacy unlinked records without requiring linkage headers", async () => {
    const state = fakeWorkbook({ includeLinks: false });
    vi.stubGlobal("fetch", state.handler);
    const insert = (title, value) => {
      const table = state.tables.get(title);
      table.rows.push(table.rows[0].map(h => value[h] || ""));
    };
    insert("Sessions", record().session);
    insert("Sets", record().sets[0]);
    await replaceWorkoutRecord(SHEET, TOKEN, "session-one", record());
    expect(state.tables.get("Sets").rows).toHaveLength(2);
  });

  it("rejects duplicate set IDs and IDs belonging to another session before writing", async () => {
    const state = fakeWorkbook();
    vi.stubGlobal("fetch", state.handler);
    await appendLinkedWorkoutRecord(SHEET, TOKEN, record());
    const duplicate = record();
    duplicate.sets.push({ ...duplicate.sets[0] });
    await expect(replaceWorkoutRecord(SHEET, TOKEN, "session-one", duplicate)).rejects.toThrow("ID");
    const foreign = record("session-two");
    foreign.sets[0].set_id = "foreign-set";
    await appendLinkedWorkoutRecord(SHEET, TOKEN, foreign);
    const edited = record();
    edited.sets[0].set_id = "foreign-set";
    await expect(replaceWorkoutRecord(SHEET, TOKEN, "session-one", edited)).rejects.toThrow("ID");
    expect(state.writes).toHaveLength(2);
  });
});


describe("Uncertain linked workout saves", () => {
  it("deduplicates a committed request whose response was lost", async () => {
    const state = fakeWorkbook();
    let loseResponse = true;
    vi.stubGlobal("fetch", async (url, options) => {
      const response = await state.handler(url, options);
      if (options?.method === "POST" && loseResponse) {
        loseResponse = false;
        throw new TypeError("synthetic connection lost");
      }
      return response;
    });
    const frozen = record();
    await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, frozen)).rejects.toThrow("connection lost");
    await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, frozen))
      .resolves.toEqual({ sessionId: "session-one", alreadyExists: true });
    expect(state.writes).toHaveLength(1);
  });

  it.each(["weight", "missing-set", "duplicate-set", "session-notes"])(
    "rejects a retry with different stored content: %s", async (change) => {
      const state = fakeWorkbook();
      vi.stubGlobal("fetch", state.handler);
      await appendLinkedWorkoutRecord(SHEET, TOKEN, record());
      const table = state.tables.get("Sets");
      if (change === "weight") table.rows[1][table.rows[0].indexOf("weight_kg")] = "70";
      if (change === "missing-set") table.rows.pop();
      if (change === "duplicate-set") table.rows.push([...table.rows[1]]);
      if (change === "session-notes") {
        const sessions = state.tables.get("Sessions");
        sessions.rows[1][sessions.rows[0].indexOf("notes")] = "Changed remotely";
      }
      await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, record()))
        .rejects.toMatchObject({ code: "linked_record_conflict" });
      expect(state.writes).toHaveLength(1);
    });

  it("exposes an actionable schema error without including upstream content", async () => {
    const state = fakeWorkbook({ includeLinks: false });
    vi.stubGlobal("fetch", state.handler);
    await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, record()))
      .rejects.toMatchObject({ code: "linked_schema_missing", message: expect.stringContaining("設定") });
    expect(state.writes).toHaveLength(0);
  });
});

it("atomically stores, reconciles, preserves on edit and deletes only the matching snapshot", async () => {
  const { tables, handler, writes } = fakeWorkbook();
  vi.stubGlobal("fetch", handler);
  const payload = record();
  payload.sets[0].planned_set_index = "2";
  payload.snapshots = ["1", "2"].map(index => ({
    session_id: "session-one", workout_id: "day-1", planned_set_id: "planned-set",
    planned_set_index: index, load_kind: "rpe_target", load_rpe: "7",
  }));
  await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, payload)).rejects.toMatchObject({ code: "linked_schema_missing" });
  expect(writes).toHaveLength(0);
  tables.get("Sessions").rows[0].push("plan_revision");
  tables.get("Sets").rows[0].push("planned_set_index");
  const headers = [...SNAPSHOT_HEADERS].reverse();
  const rows = [headers, headers.map(key => key === "session_id" ? "other" : "")];
  tables.set("SessionPlanSets", { id: 9, rows });
  await appendLinkedWorkoutRecord(SHEET, TOKEN, payload);
  expect(writes[0]).toHaveLength(3);
  const hash = await revisionOf(payload.snapshots);
  expect(tables.get("Sessions").rows[1].at(-1)).toBe(hash);
  expect(await revisionOf([...payload.snapshots].reverse().map(s => ({ ...s, session_id: "other" })))).toBe(hash);
  expect((await appendLinkedWorkoutRecord(SHEET, TOKEN, payload)).alreadyExists).toBe(true);
  rows[2][headers.indexOf("load_rpe")] = "8";
  await expect(appendLinkedWorkoutRecord(SHEET, TOKEN, payload)).rejects.toMatchObject({ code: "linked_record_conflict" });
  expect(writes).toHaveLength(1);
  rows[2][headers.indexOf("load_rpe")] = "7";
  const edited = record();
  edited.sets[0].weight_kg = "70";
  await replaceWorkoutRecord(SHEET, TOKEN, "session-one", edited);
  expect(tables.get("Sets").rows[1].at(-1)).toBe("2");
  expect(tables.get("Sessions").rows[1].at(-1)).toBe(hash);
  expect(rows).toHaveLength(4);
  await deleteWorkoutRecord(SHEET, TOKEN, "session-one");
  expect(rows).toHaveLength(2);
  expect(rows[1][headers.indexOf("session_id")]).toBe("other");
});
