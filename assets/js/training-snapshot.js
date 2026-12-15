export const SNAPSHOT_TABLE = "SessionPlanSets";
export const SNAPSHOT_LINKS = { Sessions: ["plan_revision"], Sets: ["planned_set_index"] };
// Freeze the v1 field order independently of future PlannedSets migrations.
const fields = [
  "planned_set_index", "planned_set_id", "workout_id", "exercise_order", "exercise_name",
  "item_kind", "target_sets", "reps_kind", "reps_value", "reps_min", "reps_max", "reps_rpe",
  "reps_raw", "load_kind", "load_value", "load_unit", "load_operator", "load_rpe", "load_raw",
  "target_metric", "target_minimum", "coach_notes", "exercise_group_id", "set_order", "set_type",
  "is_warmup", "set_notes", "exercise_category",
];
export const SNAPSHOT_HEADERS = ["session_id", ...fields];

export function slotKey(row) {
  return JSON.stringify([row.planned_set_id, row.planned_set_index]);
}

// Never include actual performance, session identity or edit timestamps in the revision.
export async function revisionOf(rows) {
  const data = rows.map(row => fields.map(key => String(row[key] ?? "").trim()));
  const bytes = new TextEncoder().encode(JSON.stringify(data.map(row => JSON.stringify(row)).sort()));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return "v1-" + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export function captureSlots(items) {
  const ids = new Set();
  return Object.freeze(items.filter(row => row.item_kind !== "activity").flatMap(row => {
    const count = row.exercise_group_id ? 1 : Number(row.target_sets || 1);
    if (!row.planned_set_id || ids.has(row.planned_set_id) || !Number.isSafeInteger(count) || count < 1) {
      throw new Error("課表組數或處方 ID 無效，請先檢查課表。");
    }
    ids.add(row.planned_set_id);
    const source = Object.fromEntries(fields.map(key => [key, String(row[key] ?? "").trim()]));
    return Array.from({ length: count }, (_, i) =>
      Object.freeze({ ...source, planned_set_index: String(i + 1) }));
  }));
}

export function matchSlots(session, slots, sets) {
  const lookup = new Map();
  for (const row of slots) {
    const key = slotKey(row);
    if (row.session_id !== session.session_id || row.workout_id !== session.planned_workout_id ||
        !row.planned_set_id || !/^[1-9]\d*$/.test(row.planned_set_index) || lookup.has(key)) return null;
    lookup.set(key, { row, actual: null });
  }
  for (const set of sets) {
    if (!set.planned_set_id && !set.planned_set_index) continue;
    const slot = lookup.get(slotKey(set));
    if (!slot || slot.actual || set.session_id !== session.session_id) return null;
    slot.actual = set;
  }
  return lookup.size ? [...lookup.values()].sort((a, b) =>
    Number(a.row.exercise_order) - Number(b.row.exercise_order) ||
    Number(a.row.planned_set_index) - Number(b.row.planned_set_index)) : null;
}
