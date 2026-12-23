import assert from "node:assert/strict";
import test from "node:test";

import {
  getCommandStats,
  matchCommand,
  parseDurationMinutes,
  resetCommandCooldowns,
  tryHandleSilkCommands,
} from "../worker/silk-commands.js";

// Milestone 1 (DR-004 item 2): the deterministic command registry.
// Handler tests use a permissive fake D1 routed by SQL substring; the
// morning brief action is injected exactly as worker/index.ts injects it.

const NOW = Date.parse("2026-12-16T17:00:00Z"); // noon in Toronto
const NOW_S = Math.floor(NOW / 1000);

function fakeDb(fixtures = {}) {
  const writes = [];
  const route = (sql) => {
    if (sql.includes("FROM settings")) return fixtures.settingsRows || [];
    if (sql.includes("FROM action_log")) return fixtures.actionLogRows || [];
    if (sql.includes("FROM usage_events")) return [{ count: fixtures.usageCount || 0 }];
    if (sql.includes("requires_completion = 1")) return fixtures.pendingWorkout ? [fixtures.pendingWorkout] : [];
    if (sql.includes("FROM silk_calendar_events_v2") && sql.includes("category = 'workout'")) return fixtures.plannedWorkouts || [];
    if (sql.includes("FROM silk_calendar_events_v2")) return fixtures.tomorrowEvents || [];
    if (sql.includes("FROM workout_sessions") && sql.includes("ended_at IS NULL")) {
      return fixtures.activeWorkout ? [fixtures.activeWorkout] : [];
    }
    if (sql.includes("FROM workout_sessions")) return fixtures.endedSessions || [];
    if (sql.includes("FROM daily_items") && sql.includes("GROUP BY status")) return fixtures.todayCounts || [];
    if (sql.includes("FROM daily_items") && sql.includes("status = 'done'")) return fixtures.doneWorkoutItems || [];
    return [];
  };
  const statement = (sql) => {
    const stmt = {
      args: [],
      bind(...args) { stmt.args = args; return stmt; },
      async all() { return { results: route(sql) }; },
      async first() { const rows = route(sql); return rows.length ? rows[0] : null; },
      async run() { writes.push({ sql, args: stmt.args }); return { success: true, meta: { last_row_id: 42 } }; },
    };
    return stmt;
  };
  return {
    writes,
    prepare: statement,
    async batch(statements) { for (const stmt of statements) await stmt.run(); return []; },
  };
}

function chatRequest(message) {
  return new Request("https://silk.test/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
}

async function runCommand(message, { db = fakeDb(), actions = {}, nowMs = NOW } = {}) {
  resetCommandCooldowns();
  const response = await tryHandleSilkCommands(chatRequest(message), { DB: db }, actions, { nowMs });
  return response ? response.json() : null;
}

test("matcher claims the five commands and their aliases", () => {
  assert.equal(matchCommand("Good morning!")?.entry.id, "good_morning");
  assert.equal(matchCommand("Silk, good morning")?.entry.id, "good_morning");
  assert.equal(matchCommand("set a timer for 25 minutes")?.entry.id, "set_timer");
  assert.equal(matchCommand("activate study mode")?.entry.id, "study_mode");
  assert.equal(matchCommand("study mode for anatomy")?.params.detail, "anatomy");
  assert.equal(matchCommand("mark my workout done")?.params.mode, "complete");
  assert.equal(matchCommand("log my workout")?.params.mode, "complete");
  assert.equal(matchCommand("did I work out today?")?.params.mode, "status");
  assert.equal(matchCommand("good night")?.entry.id, "good_night");
});

test("matcher leaves unknown phrases to the rest of the chain", () => {
  assert.equal(matchCommand("what's the weather like in Toronto tomorrow?"), null);
  assert.equal(matchCommand("tell me a joke"), null);
  assert.equal(matchCommand(""), null);
  assert.equal(matchCommand("schedule a meeting with Sam"), null);
});

test("timer parameter parsing: units, combinations, and bare numbers", () => {
  assert.equal(parseDurationMinutes("set a timer for 25 minutes"), 25);
  assert.equal(parseDurationMinutes("set a timer for 1.5 hours"), 90);
  assert.equal(parseDurationMinutes("set a timer for 1 hour 30 minutes"), 90);
  assert.equal(parseDurationMinutes("timer 45"), 45);
  assert.equal(parseDurationMinutes("set a timer"), null);
});

test("timer parameter validation produces deterministic clarifications", () => {
  assert.match(matchCommand("set a timer")?.paramError || "", /How long/);
  assert.match(matchCommand("set a timer for 0 minutes")?.paramError || "", /at least 1 minute/);
  assert.match(matchCommand("set a timer for 5000 minutes")?.paramError || "", /longest timer/);
  assert.equal(matchCommand("set a timer for 25 minutes")?.paramError, null);
});

test("timer command returns a machine-readable timer action", async () => {
  const payload = await runCommand("set a timer for 25 minutes");
  assert.equal(payload.command.id, "set_timer");
  assert.equal(payload.command.layer, 1);
  assert.equal(payload.command.outcome, "success");
  assert.equal(payload.action.timer.duration_seconds, 1500);
  assert.equal(payload.action.timer.ends_at, NOW_S + 1500);
  assert.match(payload.reply, /Timer set for 25 minutes/);
  // No audio assets exist: the soundboard must attach nothing.
  assert.equal(payload.sound, undefined);
});

test("good morning runs the injected brief and logs a Layer 2 execution", async () => {
  const db = fakeDb();
  const brief = {
    weather: { status: "ready", location: "Toronto", temperature: 12.4, unit: "°C", condition: "Clear", high: 18 },
    calendar: { count: 2 },
    today: {
      items: [{ source_type: "calendar" }, { source_type: "manual" }],
      progress: { completed: 1, total: 3 },
    },
    recommendation: "Start with the ER shift prep.",
  };
  const payload = await runCommand("good morning", { db, actions: { morningBrief: async () => brief } });
  assert.equal(payload.command.id, "good_morning");
  assert.equal(payload.command.layer, 2);
  assert.match(payload.reply, /You have 2 calendar events and 1 unfinished tracked task today\. 1 of 3 items are complete\./);
  const logWrite = db.writes.find((write) => write.sql.includes("INSERT INTO action_log"));
  assert.ok(logWrite, "execution was logged");
  const detail = JSON.parse(logWrite.args[2]);
  assert.equal(detail.layer, 2);
  assert.equal(detail.outcome, "success");
});

test("good morning declines when the brief action was not injected", async () => {
  const response = await tryHandleSilkCommands(chatRequest("good morning"), { DB: fakeDb() }, {}, { nowMs: NOW });
  assert.equal(response, null);
});

test("cooldown: an immediate repeat is logged but not re-executed", async () => {
  resetCommandCooldowns();
  const db = fakeDb();
  const actions = { morningBrief: async () => ({ weather: null, calendar: { count: 0 }, today: { items: [], progress: { completed: 0, total: 0 } }, recommendation: "None." }) };
  const first = await (await tryHandleSilkCommands(chatRequest("good morning"), { DB: db }, actions, { nowMs: NOW })).json();
  assert.equal(first.command.outcome, "success");
  const second = await (await tryHandleSilkCommands(chatRequest("good morning"), { DB: db }, actions, { nowMs: NOW + 1000 })).json();
  assert.equal(second.command.outcome, "cooldown");
  const stats = await getCommandStats(db);
  assert.equal(stats.ai_calls_avoided, 0); // this fake serves no action_log rows back
});

test("study mode delegates to the Life Control study block", async () => {
  const db = fakeDb();
  const payload = await runCommand("study mode for 45 minutes anatomy", { db });
  assert.equal(payload.command.id, "study_mode");
  assert.equal(payload.command.outcome, "success");
  assert.match(payload.reply, /anatomy study is started for 45 minutes/i);
  const insert = db.writes.find((write) => write.sql.includes("INSERT INTO daily_items"));
  assert.ok(insert, "a daily study item was created");
});

test("workout completion finishes the active session", async () => {
  // finishWorkout measures elapsed time against the real clock, so the
  // fixture start is relative to Date.now(), not the injected NOW.
  const startedAt = Math.floor(Date.now() / 1000) - 3600;
  const db = fakeDb({ activeWorkout: { id: 5, name: "Full Body A", started_at: startedAt } });
  const payload = await runCommand("mark my workout done", { db });
  assert.equal(payload.command.outcome, "success");
  assert.match(payload.reply, /Full Body A is complete — \d+ minutes tracked\./);
});

test("workout completion with only a pending check-in asks for the named command", async () => {
  const db = fakeDb({ pendingWorkout: { id: 9, title: "GYM" } });
  const payload = await runCommand("mark my workout done", { db });
  assert.equal(payload.command.outcome, "needs_input");
  assert.match(payload.reply, /mark GYM done/);
});

test("workout status answers from today's completed sessions", async () => {
  const db = fakeDb({ endedSessions: [{ name: "Full Body A", ended_at: NOW_S - 600 }] });
  const payload = await runCommand("did I work out today?", { db });
  assert.equal(payload.command.outcome, "success");
  assert.match(payload.reply, /Yes — you worked out today: Full Body A\./);
});

test("good night summarizes today and names tomorrow's first event", async () => {
  const db = fakeDb({
    todayCounts: [
      { status: "done", count: 2 },
      { status: "todo", count: 1 },
      { status: "skipped", count: 5 },
    ],
    tomorrowEvents: [{ title: "ER Shift", start_at: NOW_S + 3600 }],
  });
  const payload = await runCommand("good night", { db });
  assert.equal(payload.command.id, "good_night");
  assert.match(payload.reply, /completed 2 of 3 tracked items/);
  assert.match(payload.reply, /Tomorrow starts with ER Shift/);
});

test("avoided-calls counter counts registry executions by layer, excluding cooldowns", async () => {
  const db = fakeDb({
    actionLogRows: [
      { detail_json: JSON.stringify({ layer: 1, outcome: "success" }) },
      { detail_json: JSON.stringify({ layer: 1, outcome: "needs_input" }) },
      { detail_json: JSON.stringify({ layer: 2, outcome: "success" }) },
      { detail_json: JSON.stringify({ layer: 2, outcome: "cooldown" }) },
    ],
    usageCount: 7,
  });
  const stats = await getCommandStats(db);
  assert.equal(stats.ai_calls_avoided, 3);
  assert.equal(stats.avoided_by_layer.layer_1, 2);
  assert.equal(stats.avoided_by_layer.layer_2, 1);
  assert.equal(stats.llm_requests, 7);
});
