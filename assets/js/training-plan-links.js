// Only stable IDs establish a link. Current prescriptions are not snapshots.
function frequencies(rows, key) {
  const counts = new Map();
  for (const row of rows) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  return counts;
}

export function linkTrainingDay({ plans, workouts, prescriptions, sessions, sets }, planId, workoutId) {
  const days = workouts.filter(row => row.workout_id === workoutId);
  if (!planId || !workoutId || plans.filter(row => row.plan_id === planId).length !== 1 ||
      days.length !== 1 || days[0].plan_id !== planId) {
    throw new Error("課表或訓練日無法唯一識別。");
  }

  const prescriptionIds = frequencies(prescriptions, "planned_set_id");
  const sessionIds = frequencies(sessions, "session_id");
  const setIds = frequencies(sets, "set_id");
  const targets = new Map();
  const bySession = new Map();
  const issues = [];
  let unlinkedSessions = 0;
  for (const row of prescriptions) {
    if (row.workout_id !== workoutId || row.item_kind === "activity") continue;
    const id = row.planned_set_id;
    if (!id || prescriptionIds.get(id) !== 1) {
      issues.push("invalid-prescription");
      continue;
    }
    targets.set(id, { prescription: row, matches: [] });
  }
  for (const session of sessions) {
    if (!session.plan_id && !session.planned_workout_id) unlinkedSessions++;
    if (session.planned_workout_id !== workoutId) continue;
    if (session.plan_id !== planId || !session.session_id || sessionIds.get(session.session_id) !== 1) {
      issues.push("invalid-session");
      continue;
    }
    bySession.set(session.session_id, { session, entries: [] });
  }
  for (const set of sets) {
    const group = bySession.get(set.session_id);
    if (!group) {
      if (targets.has(set.planned_set_id)) issues.push("orphan-link");
      continue;
    }
    if (!set.set_id || setIds.get(set.set_id) !== 1) {
      issues.push("invalid-set");
      continue;
    }
    const target = targets.get(set.planned_set_id);
    const kind = !set.planned_set_id ? "extra" : target ? "linked" : "unresolved";
    group.entries.push({ set, kind, prescription: target?.prescription });
    target?.matches.push(set);
  }
  return { sessions: [...bySession.values()], targets: [...targets.values()], issues, unlinkedSessions };
}
