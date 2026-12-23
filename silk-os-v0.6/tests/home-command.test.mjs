import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildDayRows,
  buildHomeCommandModel,
  countdownLabel,
  dayElapsed,
  deriveFitness,
  deriveStudy,
  pickUrgentChip,
  torontoDayKey,
  weatherChipText,
} from "../app/home-command-model.js";

// DR-012 — the Home Command landing (the owner's element-by-element
// redesign of the command-center home, Dec 19 2026). The model is plain
// JS so these tests exercise the shipped logic directly, on fixtures
// shaped like the real API payloads — the Dec 19 fixture is the actual
// day from the owner's screenshots.

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

// December in Toronto is EST (UTC-5): local wall time + 5h = UTC.
const toronto = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h + 5, min) / 1000;
const NOW = toronto(2026, 12, 19, 3, 36); // Sat Dec 19, 2026, 3:36 AM Toronto

const DEC19_EVENTS = [
  { id: 1, title: "(11) Iowa vs (6) Tennessee — CFP First Round", start_at: toronto(2026, 12, 19, 12), end_at: toronto(2026, 12, 19, 15, 30), all_day: false, location: "Neyland Stadium", category: "other" },
  { id: 2, title: "e1ER", start_at: toronto(2026, 12, 19, 15), end_at: toronto(2026, 12, 19, 23), all_day: false, location: "", category: "work" },
  { id: 3, title: "(12) Boise State vs (5) Texas — CFP First Round", start_at: toronto(2026, 12, 19, 15, 30), end_at: toronto(2026, 12, 19, 19), all_day: false, location: "DKR-Texas Memorial Stadium", category: "other" },
  { id: 4, title: "(10) Texas Tech vs (7) Miami — CFP First Round", start_at: toronto(2026, 12, 19, 19, 30), end_at: toronto(2026, 12, 19, 23), all_day: false, location: "Hard Rock Stadium", category: "other" },
];

test("hero day list: Dec 19 renders all four events chronologically with one free row and the NEXT badge on the first", () => {
  const { rows, count, front } = buildDayRows(DEC19_EVENTS, NOW);
  assert.equal(count, 4);
  assert.equal(front.title, "(11) Iowa vs (6) Tennessee — CFP First Round");
  assert.deepEqual(
    rows.map((row) => (row.type === "free" ? row.label : row.title)),
    [
      "Free until 12:00 PM",
      "(11) Iowa vs (6) Tennessee — CFP First Round",
      "e1ER",
      "(12) Boise State vs (5) Texas — CFP First Round",
      "(10) Texas Tech vs (7) Miami — CFP First Round",
    ],
  );
  const first = rows.find((row) => row.type === "event");
  assert.equal(first.isFront, true);
  assert.equal(first.badge, "NEXT · in 8h 24m");
  // The shift overlaps the first game and covers the evening: no other
  // free rows, even though Boise State starts after the first game ends.
  assert.equal(rows.filter((row) => row.type === "free").length, 1);
  // Meta lines match the approved mock: games carry time + venue, the
  // shift carries its category.
  assert.equal(first.meta, "12:00 PM–3:30 PM · Neyland Stadium");
  assert.equal(rows[2].meta, "Work · 3:00 PM–11:00 PM");
});

test("hero day list: strictly chronological — work does NOT jump the queue here", () => {
  const dec26 = [
    { id: 5, title: "Virginia vs Northwestern — Pinstripe Bowl", start_at: toronto(2026, 12, 26, 12), end_at: toronto(2026, 12, 26, 15, 30), all_day: false, location: "", category: "other" },
    { id: 6, title: "James Madison vs Pitt — Fenway Bowl", start_at: toronto(2026, 12, 26, 14), end_at: toronto(2026, 12, 26, 17, 30), all_day: false, location: "", category: "other" },
    { id: 7, title: "n1ER", start_at: toronto(2026, 12, 26, 23), end_at: toronto(2026, 12, 27, 7), all_day: false, location: "", category: "work" },
  ];
  const { rows, front } = buildDayRows(dec26, toronto(2026, 12, 26, 8));
  const titles = rows.filter((row) => row.type === "event").map((row) => row.title);
  assert.deepEqual(titles, [
    "Virginia vs Northwestern — Pinstripe Bowl",
    "James Madison vs Pitt — Fenway Bowl",
    "n1ER",
  ]);
  assert.equal(front.title, "Virginia vs Northwestern — Pinstripe Bowl");
});

test("hero day list: free rows need a full uncovered hour; overlaps and short gaps produce none", () => {
  const events = [
    { id: 1, title: "Long block", start_at: toronto(2026, 12, 19, 9), end_at: toronto(2026, 12, 19, 17), all_day: false, location: "", category: "work" },
    { id: 2, title: "Inside the block", start_at: toronto(2026, 12, 19, 10), end_at: toronto(2026, 12, 19, 11), all_day: false, location: "", category: "other" },
    { id: 3, title: "Short gap before", start_at: toronto(2026, 12, 19, 17, 45), end_at: toronto(2026, 12, 19, 18, 30), all_day: false, location: "", category: "other" },
    { id: 4, title: "Evening", start_at: toronto(2026, 12, 19, 20), end_at: toronto(2026, 12, 19, 21), all_day: false, location: "", category: "other" },
  ];
  const { rows } = buildDayRows(events, toronto(2026, 12, 19, 8, 30));
  const free = rows.filter((row) => row.type === "free");
  // 8:30→9:00 is 30m (no row); the inside event is covered; 17:00→17:45
  // is 45m (no row); 18:30→20:00 is 90m (one row).
  assert.deepEqual(free.map((row) => row.label), ["Free until 8:00 PM"]);
});

test("hero day list: past events render dimmed, never take the badge, and other days are excluded", () => {
  const events = [
    { id: 1, title: "Done already", start_at: toronto(2026, 12, 19, 6), end_at: toronto(2026, 12, 19, 7), all_day: false, location: "", category: "other" },
    { id: 2, title: "Tomorrow", start_at: toronto(2026, 12, 20, 9), end_at: toronto(2026, 12, 20, 10), all_day: false, location: "", category: "other" },
    ...DEC19_EVENTS,
  ];
  const { rows, count, front } = buildDayRows(events, toronto(2026, 12, 19, 8));
  assert.equal(count, 5);
  assert.equal(rows[0].title, "Done already");
  assert.equal(rows[0].past, true);
  assert.equal(rows[0].badge, null);
  assert.equal(front.title, "(11) Iowa vs (6) Tennessee — CFP First Round");
  assert.equal(countdownLabel({ start_at: NOW - 600 }, NOW), "NEXT · happening now");
  assert.equal(torontoDayKey(NOW), "2026-12-19");
});

test("hero day list: pickup-week markers are calendar furniture — no row, no count, no NEXT badge", () => {
  // The production marker row for the Dec 13–19 pickup week: a
  // week-span all-day band, category work, source pickup-week:<sunday>.
  // Unfiltered it would top the list every day of the week (earliest
  // start, still running) and take the badge as "happening now".
  const marker = {
    id: 900,
    title: "Pickup week — 3–11s open",
    start_at: toronto(2026, 12, 13, 0),
    end_at: toronto(2026, 12, 20, 0),
    all_day: true,
    location: "",
    category: "work",
    source: "pickup-week:2026-12-13",
  };
  const { rows, count, front } = buildDayRows([marker, ...DEC19_EVENTS], NOW);
  assert.equal(count, 4, "the marker does not inflate the things-that-matter count");
  assert.equal(rows.some((row) => row.title === "Pickup week — 3–11s open"), false, "no hero row for the marker");
  assert.equal(front.title, "(11) Iowa vs (6) Tennessee — CFP First Round", "the badge stays on a real event");
  const first = rows.find((row) => row.type === "event");
  assert.equal(first.isFront, true);
  assert.equal(first.badge, "NEXT · in 8h 24m");

  // The marker alone is an empty day, not a one-item day.
  const only = buildDayRows([marker], NOW);
  assert.equal(only.count, 0);
  assert.deepEqual(only.rows, []);
  assert.equal(only.front, null);

  // Only the marker is excluded, not its category: a real work event
  // still takes the badge when it is next.
  const workNext = buildDayRows([marker, DEC19_EVENTS[1]], toronto(2026, 12, 19, 12));
  assert.equal(workNext.count, 1);
  assert.equal(workNext.front.title, "e1ER");
  assert.equal(workNext.rows.find((row) => row.type === "event").badge, "NEXT · in 3h");
});

test("urgent chip: nearest dated deadline wins; today/tomorrow wording; stale and empty hide the chip", () => {
  const deadlines = [
    { id: 1, name: "Raffi ring balance", due_at: toronto(2026, 12, 31, 23, 59), priority: 5 },
    { id: 2, name: "Cancel HighLevel", due_at: toronto(2026, 12, 24, 9), priority: 4 },
  ];
  assert.deepEqual(pickUrgentChip(deadlines, NOW), {
    id: 2,
    name: "Cancel HighLevel",
    when: "due Dec 24",
    label: "Cancel HighLevel · due Dec 24",
  });
  assert.equal(pickUrgentChip([{ id: 3, name: "Today thing", due_at: toronto(2026, 12, 19, 23), priority: 3 }], NOW).when, "due today");
  assert.equal(pickUrgentChip([{ id: 4, name: "Tomorrow thing", due_at: toronto(2026, 12, 20, 9), priority: 3 }], NOW).when, "due tomorrow");
  assert.equal(pickUrgentChip([{ id: 5, name: "Long past", due_at: toronto(2026, 12, 18, 9), priority: 3 }], NOW), null);
  assert.equal(pickUrgentChip([], NOW), null);
  assert.equal(pickUrgentChip(null, NOW), null);
});

test("weather chip: ready feed renders city/temp/condition; anything less hides it", () => {
  assert.equal(
    weatherChipText({ status: "ready", location: "Kitchener, Ontario", temperature: 8.4, condition: "Partly cloudy", unit: "°C" }),
    "Kitchener · 8°C Partly cloudy",
  );
  assert.equal(weatherChipText({ status: "unavailable", location: "Kitchener, Ontario" }), null);
  assert.equal(weatherChipText({ status: "ready", location: "Kitchener, Ontario", condition: "Partly cloudy" }), null);
  assert.equal(weatherChipText(null), null);
});

test("fitness: active session names itself; A/B rotation derives the other letter; non-rotation falls back to last session", () => {
  assert.deepEqual(deriveFitness({ active: { name: "Workout A" }, recent_sessions: [] }), {
    title: "Workout A",
    sub: "In session now",
  });
  const afterB = deriveFitness({
    active: null,
    recent_sessions: [{ name: "Workout B", started_at: toronto(2026, 12, 17, 18), ended_at: toronto(2026, 12, 17, 19) }],
  });
  assert.equal(afterB.title, "Workout A");
  assert.match(afterB.sub, /^Next up · last was Workout B/);
  const other = deriveFitness({
    active: null,
    recent_sessions: [{ name: "Leg day", started_at: toronto(2026, 12, 17, 18), ended_at: toronto(2026, 12, 17, 19) }],
  });
  assert.equal(other.title, "Leg day");
  assert.match(other.sub, /^Last session/);
  assert.equal(deriveFitness({ active: null, recent_sessions: [] }).title, "Nothing logged");
  assert.equal(deriveFitness(null).title, "Nothing logged");
});

test("study: weakest topic is the focus; then the latest next step; then caught up", () => {
  const weak = deriveStudy({ weakest_topics: [{ topic: "Anatomical planes", score: 62.5, attempts: 4 }], latest: null });
  assert.equal(weak.title, "Anatomical planes");
  assert.equal(weak.sub, "Weakest topic · 62.5 avg over 4 attempts");
  const step = deriveStudy({ weakest_topics: [], latest: { next_step: "Review heart valves", subject: "Anatomy", studied_at: toronto(2026, 12, 17, 10) } });
  assert.equal(step.title, "Review heart valves");
  assert.equal(deriveStudy({ weakest_topics: [], latest: null }).title, "Caught up");
});

test("full model on the Dec 19 fixture: every element derives from its source", () => {
  const bootstrap = {
    settings: { owner_name: "Jaedenn", assistant_name: "Silk" },
    weather: { status: "ready", location: "Kitchener, Ontario", temperature: 8.4, condition: "Partly cloudy", unit: "°C" },
    today: {
      date: "2026-12-19",
      progress: { completed: 1, total: 7, percent: 14 },
      focus_minutes: 30,
      deadlines: [
        { id: 2, name: "Cancel HighLevel", due_at: toronto(2026, 12, 24, 9), priority: 4 },
        { id: 1, name: "Raffi ring balance", due_at: toronto(2026, 12, 31, 23, 59), priority: 5 },
      ],
      items: [
        { id: 11, title: "Anatomical planes review", kind: "task", source_type: "study", status: "todo", duration_minutes: 45, scheduled_at: null },
        { id: 12, title: "Build Silk v0.7", kind: "task", source_type: "project", status: "todo", duration_minutes: 90, scheduled_at: null },
        { id: 13, title: "Morning brief", kind: "task", source_type: "manual", status: "done", duration_minutes: 10, scheduled_at: null },
        // Calendar-synced copies of the day's events: the Tasks block
        // must exclude them (events live in the hero).
        ...DEC19_EVENTS.map((event, index) => ({
          id: 100 + index,
          title: event.title,
          kind: "event",
          source_type: "calendar",
          status: "todo",
          duration_minutes: 60,
          scheduled_at: event.start_at,
        })),
        { id: 14, title: "Skipped thing", kind: "task", source_type: "manual", status: "skipped", duration_minutes: 5, scheduled_at: null },
      ],
      synced_at: NOW,
    },
    projects: [
      { id: 1, name: "Build Silk", status: "active", priority: 5, done_tasks: 6, task_count: 12, open_tasks: 6 },
      { id: 2, name: "Pre-Health Review", status: "active", priority: 4, done_tasks: 3, task_count: 6, open_tasks: 3 },
      { id: 3, name: "Refresh the daily brief", status: "active", priority: 3, done_tasks: 6, task_count: 12, open_tasks: 6 },
      { id: 4, name: "Parked project", status: "paused", priority: 1, done_tasks: 0, task_count: 2, open_tasks: 2 },
    ],
    study: { weakest_topics: [{ topic: "Anatomical planes", score: 62.5, attempts: 4 }], latest: null },
    workouts: {
      active: null,
      recent_sessions: [{ name: "Workout B", started_at: toronto(2026, 12, 17, 18), ended_at: toronto(2026, 12, 17, 19, 5) }],
    },
    approvals: [
      { id: 1, provider: "silk", action: "send_message", target: "Jenna", summary: "Send the drafted message", risk_level: "low", status: "pending" },
      { id: 2, provider: "silk", action: "old", target: "", summary: "Resolved one", risk_level: "low", status: "approved" },
    ],
  };

  const model = buildHomeCommandModel({ now: NOW * 1000, bootstrap, calendarEvents: DEC19_EVENTS });

  assert.equal(model.greeting, "Good morning");
  assert.equal(model.owner, "Jaedenn");
  assert.equal(model.dateLabel, "SATURDAY, DECEMBER 19");
  assert.equal(model.weatherChip, "Kitchener · 8°C Partly cloudy");
  assert.equal(model.urgentChip.label, "Cancel HighLevel · due Dec 24");
  assert.equal(model.day.count, 4);

  // Tasks: calendar copies and the skipped item are out; progress is
  // over the task set itself (3 tasks, 1 done).
  assert.equal(model.tasksTotal, 3);
  assert.equal(model.tasksDone, 1);
  assert.deepEqual(model.tasks.map((task) => task.title), ["Anatomical planes review", "Build Silk v0.7", "Morning brief"]);
  assert.equal(model.tasks[0].meta, "Study · 45 min");
  assert.equal(model.tasks[2].done, true);

  // Sleep: connection state only — the model must not carry a number.
  assert.match(model.sleep.sub, /Not connected yet/);
  assert.doesNotMatch(model.sleep.sub, /\d+\s*(h|hr|hour|min)/i);

  assert.equal(model.fitness.title, "Workout A");
  assert.equal(model.studyBlock.title, "Anatomical planes");

  assert.deepEqual(
    model.projects.map((project) => [project.name, project.done, project.total, project.percent]),
    [
      ["Build Silk", 6, 12, 50],
      ["Pre-Health Review", 3, 6, 50],
      ["Refresh the daily brief", 6, 12, 50],
    ],
  );

  assert.equal(model.needs.length, 1);
  assert.equal(model.needs[0].summary, "Send the drafted message");

  const pulse = Object.fromEntries(model.pulse.map((tile) => [tile.key, tile]));
  assert.equal(pulse.study.status, "Anatomical planes");
  assert.equal(pulse.study.tone, "warn");
  assert.equal(pulse.fitness.status, "Ready");
  assert.equal(pulse.schedule.status, "Booked");
  assert.equal(pulse.money.status, "Freeze on");
  assert.equal(pulse.money.static, true);
});

test("day elapsed: Aurora's gauge math — Toronto minutes since midnight over the day", () => {
  // The pinned readings from the owner's Aurora screenshot: 4:47 AM → 19%.
  assert.deepEqual(dayElapsed(toronto(2026, 12, 19, 0, 0)), { fraction: 0, percent: 0 });
  const morning = dayElapsed(toronto(2026, 12, 19, 4, 47));
  assert.equal(morning.percent, 19);
  assert.ok(Math.abs(morning.fraction - 287 / 1440) < 1e-9, `fraction ${morning.fraction} ≈ 287/1440`);
  assert.deepEqual(dayElapsed(toronto(2026, 12, 19, 12, 0)), { fraction: 0.5, percent: 50 });
  assert.equal(dayElapsed(toronto(2026, 12, 19, 23, 59)).percent, 99);
  // The model carries the gauge for the bridge, computed from `now`.
  const model = buildHomeCommandModel({ now: toronto(2026, 12, 19, 4, 47) * 1000, bootstrap: null, calendarEvents: [] });
  assert.equal(model.elapsed.percent, 19);
});

test("full model with no data: honest empty states everywhere, no invented content", () => {
  const model = buildHomeCommandModel({ now: NOW * 1000, bootstrap: null, calendarEvents: [] });
  assert.equal(model.weatherChip, null);
  assert.equal(model.urgentChip, null);
  assert.equal(model.day.count, 0);
  assert.deepEqual(model.day.rows, []);
  assert.equal(model.tasksTotal, 0);
  assert.equal(model.projects.length, 0);
  assert.equal(model.needs.length, 0);
  assert.equal(model.fitness.title, "Nothing logged");
  assert.equal(model.studyBlock.title, "Caught up");
});

test("home-command wiring: page mounts the new bridge; deleted sections stay deleted", async () => {
  const page = await read("../app/page.tsx");
  assert.match(page, /HomeCommandBridge/);
  assert.doesNotMatch(page, /OverviewBridge/, "the DR-011 overview is no longer mounted (files stay on disk)");
  assert.doesNotMatch(page, /HomeV2Bridge/, "Home V2 is no longer mounted (files stay on disk)");

  const bridge = await read("../app/home-command-bridge.tsx");
  assert.match(bridge, /data-home-command-portal="true"/);
  assert.match(bridge, /buildHomeCommandModel/);
  // Aurora's day-elapsed orb replaces the WebGL core at the centre of
  // the orbit: Aurora's own construction — the 200-unit clock face,
  // its exact 490.08845 ring circumference, the lavender→blue→teal
  // gradient stops, the 60 minute ticks, and the percent + "Day
  // elapsed" caption inside the orb itself.
  assert.match(bridge, /dayOrb/);
  assert.match(bridge, /490\.08845/);
  assert.match(bridge, /#b096ff/);
  assert.match(bridge, /#8badff/);
  assert.match(bridge, /#68f4d2/);
  assert.match(bridge, /Day elapsed/);
  assert.match(bridge, /model\.elapsed\.percent/);
  assert.match(bridge, /model\.elapsed\.fraction/);
  // The #160 gauge on the orbit ring, the under-orb readout and the
  // WebGL core are gone — the Aurora orb carries the arc and the
  // readout itself now.
  assert.doesNotMatch(bridge, /elapsedGauge|elapsedReadout|GAUGE_/);
  assert.doesNotMatch(bridge, /SilkCoreWebGL|coreWrap|coreState|coreLabel/);
  // The sections the owner deleted must not reappear in the new home.
  assert.doesNotMatch(bridge, /PRIORITY SIGNAL|SILK RECOMMENDS|SILK ACTIVITY|NEXT UP/);
  // The old single-event chip row is gone; the queue line remains.
  assert.doesNotMatch(bridge, /Free focus/);
  assert.match(bridge, /front of the queue/);
  // The home-today-needs enhancer targets an <article> with a semantic
  // <header> ("TODAY" / "Your day") and would inject the old timeline
  // into this panel — the new bridge must not offer it a match.
  assert.doesNotMatch(bridge, /<header/, "panel heads are divs so the legacy today/needs enhancer cannot match them");

  const css = await read("../app/home-command.module.css");
  assert.match(css, /\.workspace-scroll:has\(> \[data-home-command-portal\]\)>\.page-grid\)\{display:none\}/);
  assert.doesNotMatch(css, /home-command-active \.workspace-scroll>\.page-grid/, "no shell-class-keyed grid hiding (DR-009)");
  // Your Day's four blocks sit in one left-to-right row on desktop.
  assert.match(css, /\.dayBlocks\{[^}]*grid-template-columns:1\.35fr 1fr 1fr 1fr/);
  // The Projects card scrolls internally, in the old Priority Signal footprint.
  assert.match(css, /\.lower1\{[^}]*grid-template-columns:minmax\(0,1fr\) 248px/);
  assert.match(css, /\.projectsScroll\{[^}]*overflow-y:auto/);
  // The Aurora orb sits at the centre of the orbit stage: its navy
  // disc is Aurora's radial gradient, its ring carries Aurora's glow
  // and entrance sweep, and its caption keeps Aurora's typography.
  assert.match(css, /\.dayOrb\{[^}]*width:54%/);
  assert.match(css, /\.dayOrb:before\{[^}]*radial-gradient\(circle at 30% 5%,#35497852,#10183199 78%\)/);
  assert.match(css, /\.dayOrbRing\{[^}]*drop-shadow\(0 0 5px #76f5f465\)/);
  assert.match(css, /@keyframes dayOrbRingIn\{from\{stroke-dashoffset:490\.08845\}\}/);
  assert.match(css, /\.dayOrbCaption strong\{[^}]*font-size:clamp\(2\.05rem,3vw,2\.65rem\)/);
  // The gauge and readout styles are gone with their markup.
  assert.doesNotMatch(css, /elapsedGauge|gaugeArc|gaugeHead|elapsedReadout|coreWrap/);
  // The plain orbit track the mode buttons ride on is a visible ring
  // again (the #160 gauge SVG used to stroke it; the border returns).
  assert.match(css, /\.orbitStage:before\{[^}]*border:1px solid rgba\(162,154,236,\.11\)/);
});
