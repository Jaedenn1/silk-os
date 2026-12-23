// SILK command registry (Milestone 1, DR-004 item 2).
//
// A data-driven registry of deterministic commands, tried in worker/index.ts
// AFTER the existing Life Control and calendar-chat routers and BEFORE the
// monolith's LLM chat — so it extends the deterministic layer without
// changing anything the older routers already handle. Every registry entry
// is data: command id, alias patterns, typed parameter specs, action id,
// permission level, the DR-001 intelligence layer that answers it, a
// cooldown, and the soundboard clip ids for its success/failure outcomes.
//
// Permission model: every entry here is permission "local" — it may read and
// write SILK's own D1 data only, exactly like the existing deterministic
// routers. No registry action may perform an external write (Google/OneNote
// writes still go through the approval queue in the monolith), and unknown
// phrases return null so the normal chain decides — a command is never
// guessed into existence.
//
// Every handled request writes one action_log row (action "command.<id>",
// detail_json {layer, outcome, params}). Those rows are the data source for
// the DR-003 "AI calls avoided" counter: getCommandStats() below, surfaced
// in the existing /api/usage response. Cooldown hits are logged but not
// counted (nothing was resolved).

import { startStudyBlock, finishWorkout } from "./silk-life-chat.js";
import { getSoundSettings, resolveSound } from "./silk-soundboard.js";

const TIME_ZONE = "America/Toronto";

export const COMMAND_REGISTRY = Object.freeze([
  {
    id: "good_morning",
    label: "Good morning",
    actionId: "morning_brief",
    layer: 2,
    permission: "local",
    patterns: [{ re: /^good morning( silk)?$/ }],
    params: [],
    cooldownSeconds: 30,
    sounds: { success: "silk.greeting.morning", failure: "silk.failure" },
  },
  {
    id: "set_timer",
    label: "Timer",
    actionId: "timer",
    layer: 1,
    permission: "local",
    patterns: [{ re: /^(?:set|start) (?:a )?timer\b/ }, { re: /^timer\b/ }],
    params: [{ name: "duration_minutes", type: "duration", required: true, min: 1, max: 1440 }],
    cooldownSeconds: 0,
    sounds: { success: "silk.success", failure: "silk.failure" },
  },
  {
    id: "study_mode",
    label: "Study mode",
    actionId: "study_mode",
    layer: 1,
    permission: "local",
    patterns: [
      { re: /^(?:activate|enter) study mode(?:\s+(?:for\s+)?(.+))?$/ },
      { re: /^study mode(?:\s+(?:for\s+)?(.+))?$/ },
      { re: /^(?:activate|enter) focus mode(?:\s+(?:for\s+)?(.+))?$/ },
      { re: /^focus mode(?:\s+(?:for\s+)?(.+))?$/ },
    ],
    params: [{ name: "detail", type: "capture", group: 1, required: false }],
    cooldownSeconds: 10,
    sounds: { success: "silk.success", failure: "silk.failure" },
  },
  {
    id: "workout",
    label: "Workout",
    actionId: "workout",
    layer: 1,
    permission: "local",
    patterns: [
      { re: /\bmark (?:my |the )?workout (?:as )?(?:done|complete|finished)\b/, mode: "complete" },
      { re: /\blog (?:my |the )?workout\b/, mode: "complete" },
      { re: /\bworkout (?:is )?done\b/, mode: "complete" },
      { re: /\bi (?:just )?(?:finished|completed) my workout\b/, mode: "complete" },
      { re: /\bdid i (?:work out|do my workout|train) today\b/, mode: "status" },
      { re: /\bhave i worked out today\b/, mode: "status" },
    ],
    params: [{ name: "mode", type: "pattern_mode", required: true }],
    cooldownSeconds: 5,
    sounds: { success: "silk.success", failure: "silk.failure" },
  },
  {
    id: "good_night",
    label: "Good night",
    actionId: "evening_summary",
    layer: 2,
    permission: "local",
    patterns: [{ re: /^good ?night( silk)?$/ }],
    params: [],
    cooldownSeconds: 30,
    sounds: { success: "silk.greeting.night", failure: "silk.failure" },
  },
]);

export function normalizeCommandText(message) {
  return String(message || "")
    .replace(/^silk[,\s:!-]*/i, "")
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .trim();
}

export function parseDurationMinutes(text) {
  const source = String(text || "");
  const hours = source.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr|h)\b/);
  const minutes = source.match(/(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|min|m)\b/);
  if (hours || minutes) {
    let total = 0;
    if (hours) total += Number(hours[1]) * 60;
    if (minutes) total += Number(minutes[1]);
    return Math.round(total);
  }
  const bare = source.match(/(\d{1,4})\s*$/);
  return bare ? Number(bare[1]) : null;
}

// Pure matcher: returns { entry, params, paramError } or null when no
// registry command claims the message. A matched command with an invalid
// parameter still returns a match (paramError set) so the user gets a
// deterministic clarification instead of an LLM guess.
export function matchCommand(message) {
  const text = normalizeCommandText(message);
  if (!text) return null;
  for (const entry of COMMAND_REGISTRY) {
    for (const pattern of entry.patterns) {
      const match = text.match(pattern.re);
      if (!match) continue;
      const params = {};
      let paramError = null;
      for (const spec of entry.params) {
        if (spec.type === "duration") {
          const value = parseDurationMinutes(text);
          if (value === null) paramError = "How long should the timer be? Try “set a timer for 25 minutes”.";
          else if (value < spec.min) paramError = `A timer needs at least ${spec.min} minute. Try “set a timer for 25 minutes”.`;
          else if (value > spec.max) paramError = "The longest timer I can set is 24 hours. Try a shorter one, like “set a timer for 25 minutes”.";
          else params[spec.name] = value;
        } else if (spec.type === "capture") {
          params[spec.name] = String(match[spec.group || 1] || "").trim();
        } else if (spec.type === "pattern_mode") {
          params[spec.name] = pattern.mode || null;
        }
      }
      return { entry, params, paramError };
    }
  }
  return null;
}

const lastRunAt = new Map();

export function resetCommandCooldowns() {
  lastRunAt.clear();
}

export async function tryHandleSilkCommands(request, env, actions = {}, deps = {}) {
  if (request.method !== "POST") return null;
  const url = new URL(request.url);
  if (!["/api/chat", "/api/chat/stream"].includes(url.pathname)) return null;

  const body = await request.clone().json().catch(() => ({}));
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return null;

  const matched = matchCommand(message);
  if (!matched) return null;
  const { entry, params, paramError } = matched;

  // The morning brief lives in the monolith; index.ts injects it. Without
  // the injection this router cannot fulfil the command, so it declines and
  // the monolith's own direct-command path answers as before.
  if (entry.actionId === "morning_brief" && typeof actions.morningBrief !== "function") return null;

  const db = env.DB;
  const nowMs = Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();

  let result;
  if (paramError) {
    result = { reply: paramError, outcome: "needs_input" };
  } else if (isCoolingDown(entry, nowMs)) {
    result = {
      reply: `I just ran “${entry.label}” — give it a few seconds before running it again.`,
      outcome: "cooldown",
    };
  } else {
    result = await runAction(entry, { message, params, env, actions, nowMs });
    if (result.outcome === "success") lastRunAt.set(entry.id, nowMs);
  }

  const soundSettings = await getSoundSettings(db);
  const sound = resolveSound({
    successClipId: entry.sounds?.success,
    failureClipId: entry.sounds?.failure,
    outcome: result.outcome,
    settings: soundSettings,
    nowMs,
  });

  const payload = {
    reply: result.reply,
    provider: "silk",
    model: "SILK Commands",
    model_id: "silk.commands",
    sources: [],
    command: { id: entry.id, layer: entry.layer, outcome: result.outcome },
    action: {
      type: "command_executed",
      command_id: entry.id,
      layer: entry.layer,
      outcome: result.outcome,
      ...(result.actionExtra || {}),
    },
    ...(sound ? { sound } : {}),
  };

  await logCommandExecution(db, entry, result.outcome, params);
  await saveConversation(db, message, payload.reply);
  return url.pathname === "/api/chat/stream" ? streamResponse(payload, entry) : json(payload);
}

function isCoolingDown(entry, nowMs) {
  const cooldownMs = Number(entry.cooldownSeconds || 0) * 1000;
  if (!cooldownMs) return false;
  const last = lastRunAt.get(entry.id) || 0;
  return nowMs - last < cooldownMs;
}

async function runAction(entry, { message, params, env, actions, nowMs }) {
  const db = env.DB;
  switch (entry.actionId) {
    case "morning_brief": {
      const brief = await actions.morningBrief();
      const weatherLine = brief.weather?.status === "ready"
        ? `${brief.weather.location} is ${Math.round(brief.weather.temperature)}${brief.weather.unit} and ${String(brief.weather.condition).toLowerCase()}, with a high of ${Math.round(brief.weather.high)}${brief.weather.unit}. `
        : "";
      const calendarCount = Number(brief.calendar?.count || 0);
      const taskCount = (brief.today?.items || []).filter((item) => item.source_type !== "calendar").length;
      return {
        reply: `${weatherLine}You have ${calendarCount} calendar event${calendarCount === 1 ? "" : "s"} and ${taskCount} unfinished tracked task${taskCount === 1 ? "" : "s"} today. ${brief.today.progress.completed} of ${brief.today.progress.total} items are complete. ${brief.recommendation}`,
        outcome: "success",
        actionExtra: { brief },
      };
    }
    case "timer": {
      const minutes = Number(params.duration_minutes);
      const endsAt = Math.floor(nowMs / 1000) + minutes * 60;
      return {
        reply: `Timer set for ${formatDuration(minutes)} — it finishes at ${formatClock(endsAt)}. The countdown runs here in SILK on this device.`,
        outcome: "success",
        actionExtra: { timer: { duration_seconds: minutes * 60, ends_at: endsAt } },
      };
    }
    case "study_mode": {
      // Delegate to the same Life Control action the older router uses, so
      // registry and Life Control study starts are indistinguishable.
      const detail = String(params.detail || "").trim();
      const delegated = detail ? `Start ${detail} study session` : "Start a study session";
      const payload = await startStudyBlock(delegated, db);
      return {
        reply: payload.reply,
        outcome: "success",
        actionExtra: { daily_item: payload.daily_item || null },
      };
    }
    case "workout":
      return workoutAction(message, params, db, nowMs);
    case "evening_summary":
      return eveningSummary(db, nowMs);
    default:
      return { reply: "That command is registered but has no action yet.", outcome: "failure" };
  }
}

async function workoutAction(message, params, db, nowMs) {
  if (params.mode === "status") return workoutStatus(db, nowMs);

  const active = await db.prepare(
    "SELECT id, name FROM workout_sessions WHERE ended_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1",
  ).first().catch(() => null);
  if (active) {
    const payload = await finishWorkout(message, db);
    return {
      reply: payload.reply,
      outcome: "success",
      actionExtra: { workout_session: payload.workout_session || null },
    };
  }

  // No live session: a finished calendar workout may be waiting on its
  // completion check-in. Completions are only ever recorded when the owner
  // names the item (§7 rule), so point at the exact command instead of
  // writing anything here.
  const pending = await db.prepare(`
    SELECT id, title FROM silk_calendar_events_v2
    WHERE category = 'workout' AND requires_completion = 1 AND completion_status = 'pending' AND end_at <= ?1
    ORDER BY end_at DESC, id DESC LIMIT 1
  `).bind(Math.floor(nowMs / 1000)).first().catch(() => null);
  if (pending) {
    return {
      reply: `You have a workout check-in waiting: “${pending.title}”. To record it, say “mark ${pending.title} done” — I only log completions you name explicitly.`,
      outcome: "needs_input",
    };
  }

  return {
    reply: "There's no active workout to finish and no workout check-in waiting. Say “start a workout” when you begin one.",
    outcome: "no_match",
  };
}

async function workoutStatus(db, nowMs) {
  const today = localDateKey(nowMs);
  const [dayStart, dayEnd] = dayRangeEpochs(today);

  const sessions = (await db.prepare(`
    SELECT name, ended_at FROM workout_sessions
    WHERE ended_at >= ?1 AND ended_at < ?2 ORDER BY ended_at, id
  `).bind(dayStart, dayEnd).all().catch(() => ({ results: [] }))).results || [];
  if (sessions.length) {
    const names = sessions.map((row) => row.name || "Workout").join("; ");
    return { reply: `Yes — you worked out today: ${names}.`, outcome: "success" };
  }

  const doneItems = (await db.prepare(`
    SELECT title FROM daily_items
    WHERE date_key = ?1 AND status = 'done' AND (source_type = 'workout' OR kind = 'workout')
    ORDER BY id LIMIT 3
  `).bind(today).all().catch(() => ({ results: [] }))).results || [];
  if (doneItems.length) {
    return { reply: `Yes — you worked out today: ${doneItems.map((row) => row.title).join("; ")}.`, outcome: "success" };
  }

  const planned = (await db.prepare(`
    SELECT title, start_at FROM silk_calendar_events_v2
    WHERE category = 'workout' AND start_at >= ?1 AND start_at < ?2 AND completion_status != 'completed'
    ORDER BY start_at, id LIMIT 1
  `).bind(dayStart, dayEnd).all().catch(() => ({ results: [] }))).results || [];
  if (planned.length) {
    return {
      reply: `Not yet — ${planned[0].title} is on today's calendar at ${formatClock(Number(planned[0].start_at))}.`,
      outcome: "success",
    };
  }

  return { reply: "No workout logged yet today, and none is on today's calendar.", outcome: "success" };
}

async function eveningSummary(db, nowMs) {
  const today = localDateKey(nowMs);
  const items = (await db.prepare(`
    SELECT status, COUNT(*) AS count FROM daily_items WHERE date_key = ?1 GROUP BY status
  `).bind(today).all().catch(() => ({ results: [] }))).results || [];
  let done = 0;
  let total = 0;
  for (const row of items) {
    if (row.status === "skipped") continue;
    total += Number(row.count || 0);
    if (row.status === "done") done += Number(row.count || 0);
  }

  const tomorrow = addDateKey(today, 1);
  const [tomorrowStart, tomorrowEnd] = dayRangeEpochs(tomorrow);
  const next = await db.prepare(`
    SELECT title, start_at FROM silk_calendar_events_v2
    WHERE start_at >= ?1 AND start_at < ?2 ORDER BY start_at, id LIMIT 1
  `).bind(tomorrowStart, tomorrowEnd).first().catch(() => null);

  const tomorrowLine = next
    ? ` Tomorrow starts with ${next.title} at ${formatClock(Number(next.start_at))}.`
    : " Nothing is on tomorrow's calendar yet.";
  return {
    reply: `Good night. Today you completed ${done} of ${total} tracked item${total === 1 ? "" : "s"}.${tomorrowLine} Rest well.`,
    outcome: "success",
  };
}

// DR-003 counter: registry executions (Layers 1–2) are requests a naive
// design would have sent to an LLM. Cooldown hits resolved nothing and are
// excluded. llm_requests is the raw usage_events count for contrast.
export async function getCommandStats(db) {
  let avoided = 0;
  const byLayer = { layer_1: 0, layer_2: 0 };
  try {
    const rows = await db.prepare(
      "SELECT detail_json FROM action_log WHERE action LIKE 'command.%' ORDER BY id DESC LIMIT 5000",
    ).all();
    for (const row of rows.results || []) {
      let detail = {};
      try { detail = JSON.parse(row.detail_json || "{}"); } catch { detail = {}; }
      if (detail.outcome === "cooldown") continue;
      avoided += 1;
      if (Number(detail.layer) === 1) byLayer.layer_1 += 1;
      else if (Number(detail.layer) === 2) byLayer.layer_2 += 1;
    }
  } catch {
    // action_log is created by the core schema bootstrap; if it is missing
    // the counter is simply zero.
  }
  let llmRequests = 0;
  try {
    const row = await db.prepare("SELECT COUNT(*) AS count FROM usage_events").first();
    llmRequests = Number(row?.count || 0);
  } catch {
    llmRequests = 0;
  }
  return { ai_calls_avoided: avoided, avoided_by_layer: byLayer, llm_requests: llmRequests };
}

async function logCommandExecution(db, entry, outcome, params) {
  try {
    await db.prepare(
      "INSERT INTO action_log (provider, action, target, detail_json, status) VALUES ('silk', ?1, ?2, ?3, ?4)",
    ).bind(
      `command.${entry.id}`,
      entry.id,
      JSON.stringify({ layer: entry.layer, outcome, params: params || {} }),
      outcome === "success" ? "completed" : "recorded",
    ).run();
  } catch (error) {
    console.error("Could not log SILK command execution", error);
  }
}

async function saveConversation(db, userMessage, assistantMessage) {
  try {
    await db.batch([
      db.prepare("INSERT INTO messages (role, content) VALUES ('user', ?1)").bind(userMessage.slice(0, 4000)),
      db.prepare("INSERT INTO messages (role, content) VALUES ('assistant', ?1)").bind(assistantMessage.slice(0, 20000)),
    ]);
  } catch (error) {
    console.error("Could not save SILK command chat", error);
  }
}

function streamResponse(payload, entry) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      const emit = (event, data) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      emit("activity", { state: "commands", label: `Running ${entry.label}` });
      emit("message", payload);
      emit("activity", { state: "idle", label: "Ready" });
      emit("done", { ok: true });
      controller.close();
    },
  });
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", Connection: "keep-alive" },
  });
}

function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours} hour${hours === 1 ? "" : "s"}${rest ? ` ${rest} minute${rest === 1 ? "" : "s"}` : ""}`;
}

function formatClock(epoch) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(new Date(Number(epoch) * 1000));
}

function localDateKey(milliseconds) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(milliseconds));
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function addDateKey(key, days) {
  const [year, month, day] = String(key).split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

function dayRangeEpochs(dateKey) {
  const start = epochForLocal(dateKey, 0, 0);
  return [start, start + 86400];
}

function epochForLocal(dateKey, hour, minute) {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  const desiredUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let candidate = desiredUtc;
  for (let index = 0; index < 2; index += 1) candidate = desiredUtc - zoneOffsetMinutes(candidate) * 60_000;
  return Math.floor(candidate / 1000);
}

function zoneOffsetMinutes(milliseconds) {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, timeZoneName: "shortOffset" }).formatToParts(new Date(milliseconds)).find((item) => item.type === "timeZoneName")?.value || "GMT";
  const match = part.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) return 0;
  const value = Number(match[2]) * 60 + Number(match[3] || 0);
  return match[1] === "-" ? -value : value;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
