import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  HealthError,
  hashImportKey,
  importKeyRouteAllowed,
  nextStrengthWorkoutName,
  normalizeDailyRecord,
  normalizeSleepRecord,
  normalizeWorkoutRecord,
  planSleepImport,
  planWorkoutUpsert,
  shapeHealthSummary,
  sleepTotalSeconds,
  torontoToEpochSeconds,
} from "../worker/silk-health.js";
import { buildHomeCommandModel, deriveFitness, deriveSleep } from "../app/home-command-model.js";

// Apple Health import (Dec 20, 2026): SILK's Sleep block gets a real
// source and the workouts gain Apple's recorded stats. These tests pin
// the deterministic rules — Toronto wall-clock conversion across the
// DST boundary, upsert-by-key semantics, workout dedupe by start time,
// partial edge days never standing in for a full day, and no model
// anywhere in the path (DR-001).

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

test("Toronto wall-clock strings resolve through the real zone offset", () => {
  // EST (UTC-5): Dec 16, 2026 17:03:37 Toronto = 22:03:37 UTC.
  assert.equal(torontoToEpochSeconds("2026-12-16 17:03:37"), Date.UTC(2026, 11, 16, 22, 3, 37) / 1000);
  // EDT (UTC-4): Oct 22, 2026 04:40:44 Toronto = 08:40:44 UTC — the
  // exact instant the HealthKit sync reports for the first sleep row.
  assert.equal(torontoToEpochSeconds("2026-10-22 04:40:44"), Date.UTC(2026, 9, 22, 8, 40, 44) / 1000);
  assert.equal(torontoToEpochSeconds("not a date"), null);
  assert.equal(torontoToEpochSeconds(""), null);
});

test("daily records keep the stored fields, null the missing ones, and carry the partial flag", () => {
  const row = normalizeDailyRecord({
    date: "2026-12-19",
    step_count: 8432,
    resting_hr_average_bpm: 58,
    record_count: 912,
    something_unknown: 42,
    partial: true,
  });
  assert.equal(row.date, "2026-12-19");
  assert.equal(row.step_count, 8432);
  assert.equal(row.resting_hr_average_bpm, 58);
  assert.equal(row.hr_max_bpm, null);
  assert.equal(row.partial, true);
  assert.equal("record_count" in row, false);
  assert.equal("something_unknown" in row, false);
  assert.throws(
    () => normalizeDailyRecord({ step_count: 10 }),
    (error) => error instanceof HealthError && error.status === 400,
  );
});

test("sleep records convert to epochs and total only the asleep stages", () => {
  const row = normalizeSleepRecord({
    id: "healthkit_ABC",
    start_datetime: "2026-12-17 03:38:53",
    end_datetime: "2026-12-17 12:52:43",
    timezone: "America/Toronto",
    sleep_awake_duration_sec: 1800,
    sleep_core_duration_sec: 18000,
    sleep_deep_duration_sec: 5400,
    sleep_rem_duration_sec: 7200,
    sleep_efficiency: 94.6,
    number_of_awakenings: 4,
  });
  assert.equal(row.source_id, "healthkit_ABC");
  assert.equal(row.start_ts, Date.UTC(2026, 11, 17, 8, 38, 53) / 1000);
  assert.equal(row.end_ts, Date.UTC(2026, 11, 17, 17, 52, 43) / 1000);
  // Awake time is not sleep: 18000 + 5400 + 7200, the 1800 awake excluded.
  assert.equal(sleepTotalSeconds(row), 30600);
  assert.equal(sleepTotalSeconds({ core_sec: null, deep_sec: null, rem_sec: null, asleep_unspecified_sec: null }), null);
  assert.throws(() => normalizeSleepRecord({ start_datetime: "2026-12-17 03:38:53", end_datetime: "2026-12-17 12:52:43" }), HealthError);
});

test("workout records name themselves from the type and summarise the recorded stats", () => {
  const row = normalizeWorkoutRecord({
    id: "healthkit_W1",
    workout_type: "functionalStrengthTraining",
    start_datetime: "2026-12-16 17:03:37",
    end_datetime: "2026-12-16 17:31:01",
    hr_average_bpm: 134.97,
    hr_max_bpm: 180,
    energy_burned_kcal: 180.8,
  });
  assert.equal(row.name, "Strength training");
  assert.equal(row.started_at, Date.UTC(2026, 11, 16, 22, 3, 37) / 1000);
  assert.equal(row.ended_at, Date.UTC(2026, 11, 16, 22, 31, 1) / 1000);
  assert.match(row.notes, /avg HR 135 bpm/);
  assert.match(row.notes, /181 kcal/);
  const named = normalizeWorkoutRecord({
    id: "healthkit_W2",
    workout_type: "functionalStrengthTraining",
    name: "Workout A",
    start_datetime: "2026-12-16 17:03:37",
    end_datetime: "2026-12-16 17:31:01",
  });
  assert.equal(named.name, "Workout A");
});

test("workout import dedupes: by source id first, then by start second, else insert", () => {
  const incoming = { source_id: "healthkit_W1", started_at: 1000 };
  assert.deepEqual(planWorkoutUpsert([], incoming), { action: "insert" });
  assert.deepEqual(
    planWorkoutUpsert([{ id: 7, started_at: 555, source: "healthkit_W1" }], incoming),
    { action: "update", id: 7 },
  );
  // A hand-logged session at the same start second is the same workout:
  // the Apple stats attach to it instead of doubling the history.
  assert.deepEqual(
    planWorkoutUpsert([{ id: 9, started_at: 1000, source: null }], incoming),
    { action: "update", id: 9 },
  );
  assert.deepEqual(
    planWorkoutUpsert([{ id: 3, started_at: 2000, source: null }], incoming),
    { action: "insert" },
  );
});

test("the summary's latest complete day skips partial edge days", () => {
  const summary = shapeHealthSummary({
    dailyRows: [
      { date: "2026-12-20", step_count: 371, partial: 1 },
      { date: "2026-12-19", step_count: 8432, partial: 0 },
    ],
    sleepRows: [
      {
        source_id: "healthkit_S1", start_ts: 100, end_ts: 200,
        core_sec: 18000, deep_sec: 5400, rem_sec: 7200,
        asleep_unspecified_sec: null, awake_sec: 1800, efficiency: 94.6,
      },
    ],
    counts: { daily_days: 76, sleep_nights: 10, workouts_imported: 3 },
  });
  assert.equal(summary.connected, true);
  assert.equal(summary.daily.today.date, "2026-12-20");
  assert.equal(summary.daily.latest_complete.date, "2026-12-19");
  assert.equal(summary.sleep.latest.total_sec, 30600);
  assert.deepEqual(summary.counts, { daily_days: 76, sleep_nights: 10, workouts_imported: 3 });
});

test("the home Sleep block shows the latest recorded night, and the old fallback without data", () => {
  const withData = deriveSleep({
    sleep: {
      latest: {
        start_ts: Date.UTC(2026, 11, 17, 8, 38, 53) / 1000,
        total_sec: 33230, deep_sec: 7700, rem_sec: 9800, efficiency: 95.8,
      },
    },
  });
  assert.equal(withData.title, "9h 14m");
  assert.match(withData.sub, /Dec 17/);
  assert.match(withData.sub, /Deep 2h 8m/);
  assert.match(withData.sub, /96% efficiency/);
  assert.deepEqual(deriveSleep(null), {
    title: "Last night",
    sub: "Not connected yet — Apple Health isn't connected to SILK",
  });
  assert.deepEqual(deriveSleep({ sleep: { latest: null } }), deriveSleep(null));
});

test("the home Fitness block gains steps from the latest complete day only", () => {
  const workouts = {
    active: null,
    recent_sessions: [{ name: "Workout B", started_at: Date.UTC(2026, 11, 19, 17, 49) / 1000, ended_at: Date.UTC(2026, 11, 19, 18, 0) / 1000 }],
  };
  const health = { daily: { latest_complete: { date: "2026-12-19", step_count: 8432, partial: false } } };
  const fitness = deriveFitness(workouts, health);
  assert.equal(fitness.title, "Workout A");
  // Same day as the last session: the day label is not repeated.
  assert.equal(fitness.sub, "Next up · last was Workout B · Dec 19 · 8,432 steps");
  const otherDay = deriveFitness(workouts, { daily: { latest_complete: { date: "2026-12-18", step_count: 1200, partial: false } } });
  assert.match(otherDay.sub, /1,200 steps Dec 18/);
  // No health at all: the pre-import behaviour, byte for byte.
  assert.equal(deriveFitness(workouts, null).sub, "Next up · last was Workout B · Dec 19");
});

test("the full home model wires health through the bootstrap", () => {
  const bootstrap = {
    settings: { owner_name: "Jaedenn" },
    today: { items: [], deadlines: [], focus_minutes: 0 },
    workouts: { active: null, recent_sessions: [] },
    study: {},
    projects: [],
    approvals: [],
    weather: {},
    health: {
      connected: true,
      sleep: { latest: { start_ts: Date.UTC(2026, 11, 17, 8, 38, 53) / 1000, total_sec: 33230, deep_sec: 7700, rem_sec: 9800, efficiency: 95.8 } },
      daily: { latest_complete: { date: "2026-12-19", step_count: 8432, partial: false } },
    },
  };
  const model = buildHomeCommandModel({ now: Date.UTC(2026, 11, 20, 9, 0) , bootstrap, calendarEvents: [] });
  assert.equal(model.sleep.title, "9h 14m");
  assert.match(model.sleep.sub, /Dec 17/);
});

test("sleep import dedupe is revision-aware: the night is its end time, not its HealthKit id", () => {
  const stored = [
    { source_id: "healthkit_OLD", end_ts: 2000 },
    { source_id: "healthkit_OTHER", end_ts: 5000 },
  ];
  // The Dec 21, 2026 duplicate, as a rule: Apple Health re-measured
  // the Dec 19→20 night, shifted the start 22 minutes, kept the end,
  // and handed it back under a fresh id. That is a revision of the
  // stored row — update it in place, keep the original source_id.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_NEW", end_ts: 2000 }),
    { action: "update", source_id: "healthkit_OLD" },
  );
  // The same night re-sent under its stored id still matches by end.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_OLD", end_ts: 2000 }),
    { action: "update", source_id: "healthkit_OLD" },
  );
  // A stored id with a genuinely moved end upserts by id.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_OLD", end_ts: 9000 }),
    { action: "upsert", source_id: "healthkit_OLD" },
  );
  // A night nobody has seen inserts.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_FRESH", end_ts: 12000 }),
    { action: "insert" },
  );
  assert.deepEqual(planSleepImport([], { source_id: "healthkit_FRESH", end_ts: 12000 }), { action: "insert" });
});

test("sleep-correction guard: a stored night ending later than its re-send is never reverted or duplicated", () => {
  // The Dec 21, 2026 correction, as a rule: the Dec 20→21 night was
  // extended by hand to a 12:30 PM end (epoch 1797874200) after the
  // watch fell off at 10:50 AM (epoch 1797868217); the 1h 40m gap
  // sits in the stored row's unspecified-sleep minutes. The phone
  // keeps re-sending the watch's shorter version under the same
  // start for days — the correction must win under either id.
  const start = 1797846617;
  const stored = [
    { source_id: "healthkit_897B", start_ts: start, end_ts: 1797874200, asleep_unspecified_sec: 6100, in_bed_sec: 27600 },
    { source_id: "healthkit_OTHER", start_ts: 1000, end_ts: 5000, asleep_unspecified_sec: null, in_bed_sec: null },
  ];
  // Same id, shorter end: the pre-guard upsert-by-id path overwrote
  // the correction back to the watch version.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_897B", start_ts: start, end_ts: 1797868217 }),
    { action: "update", source_id: "healthkit_897B", preserve_end: true },
  );
  // Fresh id (HealthKit ids are unstable across pulls), same start,
  // shorter end: the pre-guard rules inserted a duplicate night.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_FRESHID", start_ts: start, end_ts: 1797868217 }),
    { action: "update", source_id: "healthkit_897B", preserve_end: true },
  );
  // A genuinely newer, longer version of the same start DOES update
  // the row and move its end — no preserve flag, no duplicate.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_FRESHID", start_ts: start, end_ts: 1797877800 }),
    { action: "update", source_id: "healthkit_897B" },
  );
  // A normal revision — same end, shifted start — still lands on the
  // stored row by end, exactly as it did before the guard.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_FRESHID", start_ts: start + 1320, end_ts: 1797874200 }),
    { action: "update", source_id: "healthkit_897B" },
  );
  // A truly new night — new start, new end — inserts cleanly.
  assert.deepEqual(
    planSleepImport(stored, { source_id: "healthkit_NEWNIGHT", start_ts: 1797933017, end_ts: 1797959017 }),
    { action: "insert" },
  );
});

test("strength sessions alternate Workout A/B after the most recent logged session", () => {
  assert.equal(nextStrengthWorkoutName("Workout A"), "Workout B");
  assert.equal(nextStrengthWorkoutName("Workout B"), "Workout A");
  // No rotation is started by anything else — the session keeps its
  // type name, exactly as the courier behaved.
  assert.equal(nextStrengthWorkoutName("Run"), null);
  assert.equal(nextStrengthWorkoutName("Strength training"), null);
  assert.equal(nextStrengthWorkoutName(""), null);
});

test("the import key is scoped to the import POST and the summary GET, nothing else", () => {
  assert.equal(importKeyRouteAllowed("POST", "/api/health/import"), true);
  assert.equal(importKeyRouteAllowed("GET", "/api/health/summary"), true);
  assert.equal(importKeyRouteAllowed("GET", "/api/health/import"), false);
  assert.equal(importKeyRouteAllowed("POST", "/api/health/summary"), false);
  assert.equal(importKeyRouteAllowed("POST", "/api/health/anything-else"), false);
  assert.equal(importKeyRouteAllowed("GET", "/api/today"), false);
  assert.equal(importKeyRouteAllowed("POST", "/api/note-capture/import"), false);
});

test("import keys hash with SHA-256 so only hashes are ever stored or compared", async () => {
  const hash = await hashImportKey("test-key");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, await hashImportKey("test-key"));
  assert.notEqual(hash, await hashImportKey("other-key"));
});

test("health routes are owner-gated, registered, and carry no model in the path", async () => {
  const index = await read("../worker/index.ts");
  assert.match(index, /handleSilkHealth/);
  assert.match(index, /\/api\/health\//);
  assert.match(index, /Unlock SILK before using Apple Health data\./);
  const core = await read("../worker/silk-core.js");
  assert.match(core, /getHealthSummary/);
  const health = await read("../worker/silk-health.js");
  assert.doesNotMatch(health, /callAI|OPENAI|openai|chat\/completions|env\.AI/);
  assert.match(health, /ON CONFLICT\(date\) DO UPDATE/);
  assert.match(health, /ON CONFLICT\(source_id\) DO UPDATE/);
  // The import key (#167): index lets it through the health gate only,
  // and the health module scopes it to the two routes and stores
  // hashes, never raw keys.
  assert.match(index, /healthImportKeyAuthorizes/);
  assert.match(health, /importKeyRouteAllowed/);
  assert.match(health, /silk_import_keys/);
  assert.match(health, /SHA-256/);
  // The sleep-correction guard (#168): the import resolves the
  // plan's preserve_end flag against the stored row's own values.
  assert.match(health, /preserve_end/);
  assert.match(health, /keepStored/);
});
