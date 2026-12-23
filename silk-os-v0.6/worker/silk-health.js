// Apple Health import (owner direction Dec 20, 2026): SILK gets a real
// health source. EV exports Apple Health data from the owner's iPhone
// (daily metrics, sleep sessions, workouts) and posts it here; SILK
// stores it in its own tables and the home Sleep/Fitness blocks read
// it back. Per DR-001 there is no LLM anywhere in this path: the
// import is a deterministic upsert of recorded measurements, nothing
// is generated or inferred. Re-running an import is safe — daily rows
// upsert by date, workouts dedupe against workout_sessions by start
// timestamp, and a sleep session whose end time matches a stored
// night is a REVISION of that night (Apple Health re-measures a
// night and hands it back under a fresh id with a shifted start), so
// it updates the stored row in place instead of doubling it.
//
// Import key (owner direction Dec 21, 2026): the health routes also
// accept a scoped import key — `Authorization: Bearer <key>` — so the
// courier sync can post through SILK's own front door instead of the
// database back door. The key authorizes ONLY POST /api/health/import
// and GET /api/health/summary; the owner session keeps working
// exactly as before, and the key opens nothing else in SILK. The key
// itself is a Worker secret (SILK_IMPORT_KEY); as a fallback the
// worker also accepts any key whose SHA-256 hash is seeded in the
// silk_import_keys table. The raw key is never stored in the repo.

const DAILY_TABLE = "health_daily";
const SLEEP_TABLE = "health_sleep";
const WORKOUT_TABLE = "workout_sessions";
const KEYS_TABLE = "silk_import_keys";
const TORONTO = "America/Toronto";

// The daily-metric fields SILK stores, in table order. Anything else in
// an export record is ignored; a missing field stores NULL, never 0.
export const DAILY_FIELDS = [
  "step_count",
  "distance_walking_running_meters",
  "active_energy_burned_kcal",
  "basal_energy_burned_kcal",
  "resting_hr_average_bpm",
  "hr_average_bpm",
  "hr_max_bpm",
  "heart_rate_min",
  "heart_rate_variability_ms",
  "oxygen_saturation_average",
  "respiratory_rate_average",
  "flights_climbed",
  "apple_exercise_time_sum",
  "apple_stand_time_sum",
  "vo2_max",
  "walking_speed_average",
  "walking_heart_rate_average_average",
];

const WORKOUT_TYPE_NAMES = {
  functionalStrengthTraining: "Strength training",
  traditionalStrengthTraining: "Strength training",
  running: "Run",
  walking: "Walk",
  cycling: "Ride",
  swimming: "Swim",
  yoga: "Yoga",
  highIntensityIntervalTraining: "HIIT",
  coreTraining: "Core training",
  elliptical: "Elliptical",
  rowing: "Rowing",
};

let schemaPromise = null;

// The import key is scoped to exactly these two routes. Any other
// method/path combination — even under /api/health/ — is not key
// business and falls back to the owner-session gate.
export function importKeyRouteAllowed(method, path) {
  return (method === "POST" && path === "/api/health/import")
    || (method === "GET" && path === "/api/health/summary");
}

export function extractImportKey(request) {
  const header = request.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
}

export async function hashImportKey(key) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(key || "")));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hashesEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// True when the request carries the import key and targets one of the
// two key-authorized health routes. Compares SHA-256 hashes so the
// raw key never sits in a comparison against stored material: the
// Worker secret is hashed on the fly, and the D1 fallback table only
// ever holds hashes.
export async function healthImportKeyAuthorizes(request, env) {
  try {
    const url = new URL(request.url);
    if (!importKeyRouteAllowed(request.method, url.pathname)) return false;
    const presented = extractImportKey(request);
    if (!presented) return false;
    const presentedHash = await hashImportKey(presented);
    const secret = typeof env?.SILK_IMPORT_KEY === "string" ? env.SILK_IMPORT_KEY : "";
    if (secret && hashesEqual(presentedHash, await hashImportKey(secret))) return true;
    if (env?.DB) {
      await ensureSchema(env.DB);
      const row = await env.DB.prepare(`SELECT key_hash FROM ${KEYS_TABLE} WHERE key_hash = ?1`)
        .bind(presentedHash).first();
      if (row) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function handleSilkHealth(request, env) {
  await ensureSchema(env.DB);
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "POST" && path === "/api/health/import") {
    const body = await readBody(request);
    const result = await importHealth(env.DB, body);
    await logAction(env.DB, "health.imported", "Apple Health", result);
    return json({ imported: result });
  }

  if (request.method === "GET" && path === "/api/health/summary") {
    return json({ health: await getHealthSummary(env.DB) });
  }

  return json({ error: "Health route not found." }, 404);
}

export async function importHealth(db, payload) {
  await ensureSchema(db);
  const dailyIn = Array.isArray(payload?.daily) ? payload.daily : [];
  const sleepIn = Array.isArray(payload?.sleep) ? payload.sleep : [];
  const workoutsIn = Array.isArray(payload?.workouts) ? payload.workouts : [];
  const now = Math.floor(Date.now() / 1000);

  let dailyUpserted = 0;
  const dailyStatements = dailyIn.map((raw) => {
    const row = normalizeDailyRecord(raw);
    dailyUpserted += 1;
    const values = DAILY_FIELDS.map((field) => row[field]);
    return db.prepare(`
      INSERT INTO ${DAILY_TABLE} (date, ${DAILY_FIELDS.join(", ")}, partial, imported_at)
      VALUES (?1, ${DAILY_FIELDS.map((_, i) => `?${i + 2}`).join(", ")}, ?${DAILY_FIELDS.length + 2}, ?${DAILY_FIELDS.length + 3})
      ON CONFLICT(date) DO UPDATE SET
        ${DAILY_FIELDS.map((field) => `${field}=excluded.${field}`).join(", ")},
        partial=excluded.partial, imported_at=excluded.imported_at
    `).bind(row.date, ...values, row.partial ? 1 : 0, now);
  });
  await runBatch(db, dailyStatements);

  // Sleep dedupe is revision-aware (Dec 21, 2026): HealthKit session
  // ids are NOT stable across exports, and a re-measured night comes
  // back under a new id with a shifted start but the same end time.
  // An incoming session whose end_ts matches a stored row updates
  // that row in place, keeping the row's original source_id; only a
  // genuinely new night inserts. The import therefore dedupes itself
  // — the courier no longer reads production state before sending.
  // The sleep-correction guard (#168) adds start-time matching on
  // top: a stored row that ends later than the incoming version of
  // the same start is a manual correction and is never reverted or
  // duplicated by a re-send — see planSleepImport.
  const existingSleep = (await db.prepare(`
    SELECT source_id, start_ts, end_ts, asleep_unspecified_sec, in_bed_sec FROM ${SLEEP_TABLE}
  `).all()).results || [];
  const sleepState = existingSleep.map((row) => ({
    source_id: String(row.source_id),
    start_ts: Number(row.start_ts),
    end_ts: Number(row.end_ts),
    asleep_unspecified_sec: row.asleep_unspecified_sec === null || row.asleep_unspecified_sec === undefined
      ? null : Number(row.asleep_unspecified_sec),
    in_bed_sec: row.in_bed_sec === null || row.in_bed_sec === undefined
      ? null : Number(row.in_bed_sec),
  }));
  let sleepUpserted = 0;
  let sleepInserted = 0;
  let sleepUpdated = 0;
  for (const raw of sleepIn) {
    const row = normalizeSleepRecord(raw);
    sleepUpserted += 1;
    const plan = planSleepImport(sleepState, row);
    if (plan.action === "update") {
      // Revision of a stored night: refresh every measured field but
      // keep the stored row's original source_id. Under the
      // sleep-correction guard (preserve_end) the stored row ends
      // later than the incoming version — a manual correction — so
      // the stored end, unspecified-sleep minutes and in-bed span
      // (all derived from that corrected end) win over the incoming
      // values; the measured stage fields still refresh.
      const storedEntry = sleepState.find((entry) => entry.source_id === plan.source_id);
      const keepStored = Boolean(plan.preserve_end && storedEntry);
      const effectiveEnd = keepStored ? storedEntry.end_ts : row.end_ts;
      const effectiveUnspecified = keepStored ? storedEntry.asleep_unspecified_sec : row.asleep_unspecified_sec;
      const effectiveInBed = keepStored ? storedEntry.in_bed_sec : row.in_bed_sec;
      await db.prepare(`
        UPDATE ${SLEEP_TABLE}
        SET start_ts=?2, end_ts=?3, timezone=?4, awake_sec=?5, core_sec=?6, deep_sec=?7, rem_sec=?8,
            asleep_unspecified_sec=?9, in_bed_sec=?10, efficiency=?11, awakenings=?12,
            quality_score=?13, imported_at=?14
        WHERE source_id=?1
      `).bind(
        plan.source_id, row.start_ts, effectiveEnd, row.timezone, row.awake_sec, row.core_sec,
        row.deep_sec, row.rem_sec, effectiveUnspecified, effectiveInBed,
        row.efficiency, row.awakenings, row.quality_score, now,
      ).run();
      if (storedEntry) {
        storedEntry.start_ts = row.start_ts;
        storedEntry.end_ts = effectiveEnd;
        storedEntry.asleep_unspecified_sec = effectiveUnspecified;
        storedEntry.in_bed_sec = effectiveInBed;
      }
      sleepUpdated += 1;
    } else {
      await db.prepare(`
        INSERT INTO ${SLEEP_TABLE}
          (source_id, start_ts, end_ts, timezone, awake_sec, core_sec, deep_sec, rem_sec,
           asleep_unspecified_sec, in_bed_sec, efficiency, awakenings, quality_score, imported_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
        ON CONFLICT(source_id) DO UPDATE SET
          start_ts=excluded.start_ts, end_ts=excluded.end_ts, timezone=excluded.timezone,
          awake_sec=excluded.awake_sec, core_sec=excluded.core_sec, deep_sec=excluded.deep_sec,
          rem_sec=excluded.rem_sec, asleep_unspecified_sec=excluded.asleep_unspecified_sec,
          in_bed_sec=excluded.in_bed_sec, efficiency=excluded.efficiency,
          awakenings=excluded.awakenings, quality_score=excluded.quality_score,
          imported_at=excluded.imported_at
      `).bind(
        row.source_id, row.start_ts, row.end_ts, row.timezone, row.awake_sec, row.core_sec,
        row.deep_sec, row.rem_sec, row.asleep_unspecified_sec, row.in_bed_sec, row.efficiency,
        row.awakenings, row.quality_score, now,
      ).run();
      const stale = sleepState.findIndex((entry) => entry.source_id === row.source_id);
      if (stale >= 0) sleepState.splice(stale, 1);
      sleepState.push({
        source_id: row.source_id,
        start_ts: row.start_ts,
        end_ts: row.end_ts,
        asleep_unspecified_sec: row.asleep_unspecified_sec,
        in_bed_sec: row.in_bed_sec,
      });
      if (plan.action === "insert") sleepInserted += 1;
      else sleepUpdated += 1;
    }
  }

  const existing = (await db.prepare(`
    SELECT id, name, started_at, source FROM ${WORKOUT_TABLE}
  `).all()).results || [];
  // Strength sessions join the Workout A/B rotation server-side (the
  // rule the courier used to apply while hand-writing SQL): a newly
  // inserted strength session with no name of its own takes the next
  // letter after the most recently logged session. Sessions already
  // stored are never renamed — the update path below touches stats
  // and provenance only.
  let lastWorkoutName = "";
  let lastWorkoutStart = -Infinity;
  for (const row of existing) {
    if (Number(row?.started_at) > lastWorkoutStart) {
      lastWorkoutStart = Number(row.started_at);
      lastWorkoutName = typeof row?.name === "string" ? row.name : "";
    }
  }
  let workoutsInserted = 0;
  let workoutsUpdated = 0;
  const workoutsInsertedNames = [];
  for (const raw of workoutsIn) {
    let workout = normalizeWorkoutRecord(raw);
    const plan = planWorkoutUpsert(existing, workout);
    if (plan.action === "insert") {
      const isStrength = raw?.workout_type === "functionalStrengthTraining"
        || raw?.workout_type === "traditionalStrengthTraining";
      const hasOwnName = typeof raw?.name === "string" && raw.name.trim() !== "";
      if (isStrength && !hasOwnName) {
        const nextName = nextStrengthWorkoutName(lastWorkoutName);
        if (nextName) workout = normalizeWorkoutRecord({ ...raw, name: nextName });
      }
      const result = await db.prepare(`
        INSERT INTO ${WORKOUT_TABLE} (name, started_at, ended_at, notes, source, hr_average_bpm, hr_max_bpm, energy_kcal)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      `).bind(
        workout.name, workout.started_at, workout.ended_at, workout.notes,
        workout.source_id, workout.hr_average_bpm, workout.hr_max_bpm, workout.energy_kcal,
      ).run();
      existing.push({
        id: Number(result?.meta?.last_row_id || 0),
        name: workout.name,
        started_at: workout.started_at,
        source: workout.source_id,
      });
      lastWorkoutName = workout.name;
      workoutsInserted += 1;
      workoutsInsertedNames.push(workout.name);
    } else {
      // Refresh the Apple stats and provenance only. An existing name
      // and any hand-written notes stay exactly as they are.
      await db.prepare(`
        UPDATE ${WORKOUT_TABLE}
        SET ended_at=?2, source=?3, hr_average_bpm=?4, hr_max_bpm=?5, energy_kcal=?6
        WHERE id=?1
      `).bind(
        plan.id, workout.ended_at, workout.source_id,
        workout.hr_average_bpm, workout.hr_max_bpm, workout.energy_kcal,
      ).run();
      workoutsUpdated += 1;
    }
  }

  return {
    daily_upserted: dailyUpserted,
    sleep_upserted: sleepUpserted,
    sleep_inserted: sleepInserted,
    sleep_updated: sleepUpdated,
    workouts_inserted: workoutsInserted,
    workouts_updated: workoutsUpdated,
    workouts_inserted_names: workoutsInsertedNames,
  };
}

export async function getHealthSummary(db) {
  // Schema creation is best-effort here: if it fails but the tables
  // already exist (the normal case), the reads below still serve the
  // real summary instead of reporting "not connected" over live data.
  // The failure is logged with its message so the exact statement can
  // be identified from the Worker logs (Dec 23, 2026 follow-through:
  // ensureSchema threw on every bootstrap for two days, silently
  // zeroing this summary, and the old log line carried no message).
  try {
    await ensureSchema(db);
  } catch (error) {
    console.error("SILK health schema check failed", {
      name: error?.name || "Error",
      message: String(error?.message || error).slice(0, 240),
    });
  }
  try {
    const dailyRows = (await db.prepare(`
      SELECT date, ${DAILY_FIELDS.join(", ")}, partial
      FROM ${DAILY_TABLE} ORDER BY date DESC LIMIT 31
    `).all()).results || [];
    const sleepRows = (await db.prepare(`
      SELECT source_id, start_ts, end_ts, timezone, awake_sec, core_sec, deep_sec, rem_sec,
             asleep_unspecified_sec, in_bed_sec, efficiency, awakenings, quality_score
      FROM ${SLEEP_TABLE} ORDER BY end_ts DESC LIMIT 14
    `).all()).results || [];
    const counts = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM ${DAILY_TABLE}) AS daily_days,
        (SELECT COUNT(*) FROM ${SLEEP_TABLE}) AS sleep_nights,
        (SELECT COUNT(*) FROM ${WORKOUT_TABLE} WHERE source IS NOT NULL AND source LIKE 'healthkit_%') AS workouts_imported
    `).first();
    return shapeHealthSummary({ dailyRows, sleepRows, counts });
  } catch (error) {
    console.error("Could not build SILK health summary", {
      name: error?.name || "Error",
      message: String(error?.message || error).slice(0, 240),
    });
    return { connected: false, sleep: { latest: null, recent: [] }, daily: { today: null, latest_complete: null, recent: [] }, counts: { daily_days: 0, sleep_nights: 0, workouts_imported: 0 } };
  }
}

export function shapeHealthSummary({ dailyRows = [], sleepRows = [], counts = null } = {}) {
  const daily = dailyRows.map(normalizeDailyRow);
  const sleep = sleepRows.map(normalizeSleepRow);
  const latestComplete = daily.find((row) => !row.partial) || null;
  return {
    connected: daily.length > 0 || sleep.length > 0,
    sleep: {
      latest: sleep[0] || null,
      recent: sleep,
    },
    daily: {
      today: daily[0] || null,
      latest_complete: latestComplete,
      recent: daily,
    },
    counts: {
      daily_days: Number(counts?.daily_days ?? daily.length),
      sleep_nights: Number(counts?.sleep_nights ?? sleep.length),
      workouts_imported: Number(counts?.workouts_imported ?? 0),
    },
  };
}

export function normalizeDailyRecord(raw) {
  const date = typeof raw?.date === "string" ? raw.date.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new HealthError(400, "A daily health record needs a date (YYYY-MM-DD).");
  }
  const row = { date, partial: Boolean(raw?.partial) };
  for (const field of DAILY_FIELDS) row[field] = numberOrNull(raw?.[field]);
  return row;
}

export function normalizeSleepRecord(raw) {
  const sourceId = typeof raw?.id === "string" ? raw.id.trim() : "";
  if (!sourceId) throw new HealthError(400, "A sleep record needs its HealthKit id.");
  const start = torontoToEpochSeconds(raw?.start_datetime);
  const end = torontoToEpochSeconds(raw?.end_datetime);
  if (start === null || end === null || end <= start) {
    throw new HealthError(400, "A sleep record needs a start and end time.");
  }
  return {
    source_id: sourceId,
    start_ts: start,
    end_ts: end,
    timezone: typeof raw?.timezone === "string" && raw.timezone ? raw.timezone : TORONTO,
    awake_sec: numberOrNull(raw?.sleep_awake_duration_sec),
    core_sec: numberOrNull(raw?.sleep_core_duration_sec),
    deep_sec: numberOrNull(raw?.sleep_deep_duration_sec),
    rem_sec: numberOrNull(raw?.sleep_rem_duration_sec),
    asleep_unspecified_sec: numberOrNull(raw?.sleep_asleep_unspecified_duration_sec),
    in_bed_sec: numberOrNull(raw?.sleep_in_bed_duration_sec),
    efficiency: numberOrNull(raw?.sleep_efficiency),
    awakenings: numberOrNull(raw?.number_of_awakenings),
    quality_score: numberOrNull(raw?.quality_score),
  };
}

export function normalizeWorkoutRecord(raw) {
  const sourceId = typeof raw?.id === "string" ? raw.id.trim() : "";
  if (!sourceId) throw new HealthError(400, "A workout record needs its HealthKit id.");
  const start = torontoToEpochSeconds(raw?.start_datetime);
  const end = torontoToEpochSeconds(raw?.end_datetime);
  if (start === null || end === null || end <= start) {
    throw new HealthError(400, "A workout record needs a start and end time.");
  }
  const typeName = WORKOUT_TYPE_NAMES[raw?.workout_type] || "Workout";
  const name = clean(raw?.name, 100) || typeName;
  const hrAvg = numberOrNull(raw?.hr_average_bpm);
  const hrMax = numberOrNull(raw?.hr_max_bpm);
  const kcal = numberOrNull(raw?.energy_burned_kcal);
  const minutes = Math.max(1, Math.round((end - start) / 60));
  const parts = [`Imported from Apple Health — ${typeName}, ${minutes} min`];
  if (hrAvg !== null) parts.push(`avg HR ${Math.round(hrAvg)} bpm`);
  if (hrMax !== null) parts.push(`max ${Math.round(hrMax)} bpm`);
  if (kcal !== null) parts.push(`${Math.round(kcal)} kcal`);
  return {
    source_id: sourceId,
    name,
    started_at: start,
    ended_at: end,
    hr_average_bpm: hrAvg,
    hr_max_bpm: hrMax,
    energy_kcal: kcal,
    notes: `${parts.join(", ")}.`,
  };
}

// Dedupe rule for sleep imports (revision-aware, Dec 21, 2026): a
// stored night is identified by its END time, not its HealthKit id —
// ids change between exports and Apple Health revises a night by
// shifting its start while the end stays put. An incoming session
// whose end matches a stored row is a revision of that night and
// updates the row in place, keeping the row's original source_id.
// A session re-sent under its stored id (same id, moved end) still
// upserts by id. Anything else is a new night.
//
// Sleep-correction guard (Dec 21, 2026, #168): a night can also be
// matched by its START time. When the stored row for that start ends
// LATER than the incoming version, the stored row is a manual
// correction (Jaedenn's watch fell off at 10:50 AM; he directed the
// record extended to his real 12:30 PM wake) and the phone will keep
// re-sending the shorter watch version for days. The correction
// wins: the update refreshes the measured stage fields but preserves
// the stored end and the stored unspecified-sleep minutes
// (preserve_end), under either id. When the incoming version for the
// same start ends later instead, it is genuinely newer and longer —
// the row updates and its end moves, as a normal revision should.
export function planSleepImport(existingRows, row) {
  const rows = Array.isArray(existingRows) ? existingRows : [];
  const byEnd = rows.find((entry) => Number(entry?.end_ts) === Number(row?.end_ts));
  if (byEnd) return { action: "update", source_id: String(byEnd.source_id) };
  const byStart = rows.find((entry) => Number(entry?.start_ts) === Number(row?.start_ts));
  if (byStart) {
    if (Number(byStart.end_ts) > Number(row?.end_ts)) {
      return { action: "update", source_id: String(byStart.source_id), preserve_end: true };
    }
    return { action: "update", source_id: String(byStart.source_id) };
  }
  const bySource = rows.find((entry) => entry?.source_id && entry.source_id === row?.source_id);
  if (bySource) return { action: "upsert", source_id: String(bySource.source_id) };
  return { action: "insert" };
}

// The Workout A/B rotation: the next strength session after the most
// recent logged one alternates letters. Anything else (a run, a
// hand-named session, no history) starts no rotation and the session
// keeps its type name.
export function nextStrengthWorkoutName(lastWorkoutName) {
  if (lastWorkoutName === "Workout A") return "Workout B";
  if (lastWorkoutName === "Workout B") return "Workout A";
  return null;
}

// Dedupe rule for workout imports: a session already carrying this
// HealthKit id is refreshed in place; a session that merely starts at
// the same second is the same workout logged by hand, so the Apple
// stats attach to it instead of doubling the history; anything else
// is a new session.
export function planWorkoutUpsert(existingRows, workout) {
  const rows = Array.isArray(existingRows) ? existingRows : [];
  const bySource = rows.find((row) => row?.source && row.source === workout.source_id);
  if (bySource) return { action: "update", id: Number(bySource.id) };
  const byStart = rows.find((row) => Number(row?.started_at) === Number(workout.started_at));
  if (byStart) return { action: "update", id: Number(byStart.id) };
  return { action: "insert" };
}

export function sleepTotalSeconds(row) {
  if (!row) return null;
  const parts = [row.core_sec, row.deep_sec, row.rem_sec, row.asleep_unspecified_sec]
    .map((value) => (typeof value === "number" && Number.isFinite(value) ? value : null))
    .filter((value) => value !== null);
  if (!parts.length) return null;
  return Math.round(parts.reduce((sum, value) => sum + value, 0));
}

// HealthKit datetimes in the export are Toronto wall-clock strings
// ("2026-12-16 17:03:37"). Resolve them through the zone's real offset
// (EST vs EDT) instead of assuming one.
export function torontoToEpochSeconds(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(value || ""));
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
  let epoch = wallAsUtc;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = wallAsUtc - zoneOffsetSeconds(epoch, TORONTO);
    if (next === epoch) break;
    epoch = next;
  }
  return epoch;
}

function zoneOffsetSeconds(epochSeconds, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(epochSeconds * 1000));
  const part = Object.fromEntries(parts.map((entry) => [entry.type, entry.value]));
  const asUtc = Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day), Number(part.hour), Number(part.minute), Number(part.second)) / 1000;
  return asUtc - epochSeconds;
}

function normalizeDailyRow(row) {
  const shaped = { date: String(row.date), partial: Boolean(Number(row.partial || 0)) };
  for (const field of DAILY_FIELDS) shaped[field] = numberOrNull(row[field]);
  return shaped;
}

function normalizeSleepRow(row) {
  const shaped = {
    source_id: String(row.source_id || ""),
    start_ts: Number(row.start_ts || 0),
    end_ts: Number(row.end_ts || 0),
    awake_sec: numberOrNull(row.awake_sec),
    core_sec: numberOrNull(row.core_sec),
    deep_sec: numberOrNull(row.deep_sec),
    rem_sec: numberOrNull(row.rem_sec),
    asleep_unspecified_sec: numberOrNull(row.asleep_unspecified_sec),
    in_bed_sec: numberOrNull(row.in_bed_sec),
    efficiency: numberOrNull(row.efficiency),
    awakenings: numberOrNull(row.awakenings),
    quality_score: numberOrNull(row.quality_score),
  };
  shaped.total_sec = sleepTotalSeconds(shaped);
  return shaped;
}

async function runBatch(db, statements) {
  const CHUNK = 40;
  for (let i = 0; i < statements.length; i += CHUNK) {
    const chunk = statements.slice(i, i + CHUNK);
    if (chunk.length) await db.batch(chunk);
  }
}

async function ensureSchema(db) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS ${DAILY_TABLE} (
          date TEXT PRIMARY KEY,
          ${DAILY_FIELDS.map((field) => `${field} REAL`).join(",\n          ")},
          partial INTEGER NOT NULL DEFAULT 0,
          imported_at INTEGER NOT NULL DEFAULT (unixepoch())
        )
      `).run();
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS ${SLEEP_TABLE} (
          source_id TEXT PRIMARY KEY,
          start_ts INTEGER NOT NULL,
          end_ts INTEGER NOT NULL,
          timezone TEXT NOT NULL DEFAULT '${TORONTO}',
          awake_sec REAL,
          core_sec REAL,
          deep_sec REAL,
          rem_sec REAL,
          asleep_unspecified_sec REAL,
          in_bed_sec REAL,
          efficiency REAL,
          awakenings REAL,
          quality_score REAL,
          imported_at INTEGER NOT NULL DEFAULT (unixepoch())
        )
      `).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_health_sleep_end ON ${SLEEP_TABLE}(end_ts DESC)`).run();
      // Import-key fallback store: SHA-256 hashes only, never raw
      // keys. Seeded out of band (a key's hash is inserted once); the
      // primary key source is the SILK_IMPORT_KEY Worker secret.
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS ${KEYS_TABLE} (
          key_hash TEXT PRIMARY KEY,
          label TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL DEFAULT (unixepoch())
        )
      `).run();
      // workout_sessions belongs to silk-core; create it in its base
      // shape if an import lands before core init, then add the Apple
      // enrichment columns if they are not there yet.
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS ${WORKOUT_TABLE} (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT,
          started_at INTEGER NOT NULL DEFAULT (unixepoch()),
          ended_at INTEGER,
          notes TEXT
        )
      `).run();
      const columns = (await db.prepare(`PRAGMA table_info(${WORKOUT_TABLE})`).all()).results || [];
      const present = new Set(columns.map((column) => String(column.name)));
      const additions = [
        ["source", "TEXT"],
        ["hr_average_bpm", "REAL"],
        ["hr_max_bpm", "REAL"],
        ["energy_kcal", "REAL"],
      ];
      for (const [name, type] of additions) {
        if (!present.has(name)) {
          try {
            await db.prepare(`ALTER TABLE ${WORKOUT_TABLE} ADD COLUMN ${name} ${type}`).run();
          } catch (error) {
            // Another isolate may have added the same column between the
            // PRAGMA check and here; that race is benign, anything else is not.
            if (!/duplicate column|already exists/i.test(String(error?.message || error))) throw error;
          }
        }
      }
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

async function logAction(db, action, target, detail) {
  try {
    await db.prepare(`INSERT INTO action_log (provider, action, target, detail_json, status) VALUES ('silk', ?1, ?2, ?3, 'completed')`)
      .bind(action, clean(target, 180), JSON.stringify(detail || {})).run();
  } catch (error) {
    console.error("Could not log SILK health action", error);
  }
}

async function readBody(request) {
  try { return await request.json(); }
  catch { throw new HealthError(400, "A valid JSON body is required."); }
}

function numberOrNull(value) {
  const number = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(number) ? null : number;
}

function clean(value, maxLength) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, maxLength) : "";
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

export class HealthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function healthErrorResponse(error) {
  const status = error instanceof HealthError ? error.status : 500;
  return json({ error: error instanceof Error ? error.message : "SILK Health failed." }, status);
}
