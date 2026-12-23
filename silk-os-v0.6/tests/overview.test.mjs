import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildOverviewModel,
  compareComingUp,
  CROSSWORD_CLUES,
  CROSSWORD_SOLUTION,
  selectComingUp,
  torontoDayKey,
} from "../app/overview-model.js";

// DR-011 — the SILK Overview (Muse Dash layout, SILK skin). The model is
// plain JS so these tests exercise the shipped logic directly, on
// fixtures shaped like the real API payloads.

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

// December in Toronto is EST (UTC-5): local wall time + 5h = UTC.
const toronto = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h + 5, min) / 1000;
const NOW = toronto(2026, 12, 19, 8); // Sat Dec 19, 2026, 8:00 AM Toronto

const EVENTS = [
  { id: 1, title: "Iowa vs Vanderbilt — ReliaQuest Bowl", start_at: toronto(2026, 12, 19, 12), end_at: toronto(2026, 12, 19, 15, 30), all_day: false, location: "", category: "other" },
  { id: 2, title: "e1ER", start_at: toronto(2026, 12, 19, 15), end_at: toronto(2026, 12, 19, 23), all_day: false, location: "Juravinski", category: "work" },
  { id: 3, title: "Happy birthday!", start_at: toronto(2026, 12, 25, 0), end_at: toronto(2026, 12, 26, 0), all_day: true, location: "", category: "other" },
  { id: 4, title: "n1ER", start_at: toronto(2026, 12, 25, 23), end_at: toronto(2026, 12, 26, 7), all_day: false, location: "Juravinski", category: "work" },
  { id: 5, title: "Virginia vs Northwestern — Pinstripe Bowl", start_at: toronto(2026, 12, 26, 12), end_at: toronto(2026, 12, 26, 15, 30), all_day: false, location: "", category: "other" },
  { id: 6, title: "James Madison vs Pitt — Fenway Bowl", start_at: toronto(2026, 12, 26, 14), end_at: toronto(2026, 12, 26, 17, 30), all_day: false, location: "", category: "other" },
  { id: 7, title: "n1ER", start_at: toronto(2026, 12, 26, 23), end_at: toronto(2026, 12, 27, 7), all_day: false, location: "Juravinski", category: "work" },
  // Already over by NOW — must never appear in Coming up.
  { id: 8, title: "Past game", start_at: toronto(2026, 12, 18, 12), end_at: toronto(2026, 12, 18, 15), all_day: false, location: "", category: "other" },
];

const BOOTSTRAP = {
  today: {
    date: "2026-12-19",
    items: [],
    progress: { completed: 1, total: 3, percent: 33 },
    deadlines: [{ id: 1, name: "Raffi ring balance", due_at: toronto(2026, 12, 31, 23, 59), priority: 5 }],
    synced_at: NOW,
  },
  approvals: [
    { id: 1, status: "pending" },
    { id: 2, status: "approved" },
  ],
  weather: {
    status: "ready",
    location: "Kitchener, Ontario",
    condition: "Rain and snow",
    temperature: 1,
    feels_like: -4,
    unit: "°C",
  },
  settings: { owner_name: "Jaedenn", assistant_name: "Silk" },
};

const USAGE = { commands: { ai_calls_avoided: 7, llm_requests: 42 } };
const MANIFEST = {
  packs: [{ clips: Array.from({ length: 5 }, () => ({ enabled: false })) }],
};

test("coming up: work leads its day however late it starts; days stay chronological", () => {
  assert.equal(torontoDayKey(EVENTS[3].start_at), "2026-12-25");
  const upcoming = selectComingUp(EVENTS, NOW, 6);
  assert.deepEqual(
    upcoming.map((event) => event.id),
    [2, 1, 4, 3, 7, 5],
    "Dec 19 shift before the noon game; Dec 25 shift before the all-day birthday; Dec 26 shift before the bowls",
  );
  assert.equal(upcoming[0].isToday, true);
  assert.equal(upcoming[0].weekday, "SAT");
  assert.equal(upcoming[0].timeLabel, "3:00 PM – 11:00 PM");
  assert.ok(!upcoming.some((event) => event.id === 8), "finished events are excluded");
  // The comparator alone pins the same rule on a single day.
  assert.ok(compareComingUp(EVENTS[6], EVENTS[4]) < 0, "Dec 26 n1ER (23:00, work) before the 12:00 game");
  assert.ok(compareComingUp(EVENTS[0], EVENTS[4]) < 0, "Dec 19 before Dec 26 regardless of category");
});

test("overview model: titled groups, honest statuses, counts that add up", () => {
  const model = buildOverviewModel({
    now: NOW * 1000,
    bootstrap: BOOTSTRAP,
    calendarEvents: EVENTS,
    usage: USAGE,
    soundManifest: MANIFEST,
  });

  // The anti-Dash-bug pin: every group carries a visible title.
  assert.deepEqual(
    model.groups.map((group) => group.title),
    ["Calendar", "Today & brief", "AI & sound", "Athlete"],
  );
  for (const group of model.groups) assert.ok(group.title.trim().length > 0);

  const total = model.groups.reduce((sum, group) => sum + group.items.length, 0);
  assert.equal(model.counts.all, total);
  assert.equal(
    model.counts["needs-you"] + model.counts["in-progress"] + model.counts.watching + model.counts.waiting,
    total,
  );

  // Attention banner = exactly the Needs-you items.
  assert.equal(model.attention.count, model.counts["needs-you"]);
  assert.equal(model.attention.count, 2);
  assert.deepEqual(model.attention.headlines, ["Day popover verdict", "Athlete view — pick a shape"]);

  const items = Object.fromEntries(
    model.groups.flatMap((group) => group.items.map((item) => [item.id, item])),
  );
  assert.equal(items["today-progress"].headline, "Today: 1 of 3 tracked items complete");
  assert.equal(items["today-progress"].status, "in-progress");
  assert.equal(items["ai-calls-avoided"].headline, "7 AI calls avoided");
  assert.match(items["ai-soundboard"].summary, /0 of 5 clips enabled/);
  assert.equal(items["athlete-health"].status, "waiting");
  assert.match(items["cal-next-30"].headline, /in the next 30 days/);

  // For you leads with live signals before static notes.
  assert.equal(model.forYou[0], "1 approval waiting for your decision.");
  assert.match(model.forYou[1], /^Nearest deadline: Raffi ring balance/);

  // Glance chip uses SILK's real weather source when it is ready.
  assert.equal(model.glance.kind, "weather");
  assert.equal(model.glance.text, "Kitchener: 1°C, rain and snow, feels like -4°C");

  assert.match(model.eyebrow, /SATURDAY, DECEMBER 19, 2026/);
  assert.match(model.updatedLabel, /^Updated Dec 19, 2026/);
});

test("overview model: glance falls back to the next event, then to an honest empty state", () => {
  const noWeather = buildOverviewModel({
    now: NOW * 1000,
    bootstrap: { ...BOOTSTRAP, weather: { status: "error", location: "" } },
    calendarEvents: EVENTS,
    usage: USAGE,
    soundManifest: MANIFEST,
  });
  assert.equal(noWeather.glance.kind, "next");
  assert.match(noWeather.glance.text, /^Next up: e1ER/);

  const bare = buildOverviewModel({ now: NOW * 1000 });
  assert.equal(bare.glance.kind, "none");
  assert.equal(bare.counts["needs-you"], 2, "static Needs-you items exist even with no live sources");
  assert.deepEqual(
    bare.groups.map((group) => group.title),
    ["Calendar", "Today & brief", "AI & sound", "Athlete"],
  );
});

test("crossword: the ported 4×4 is a true word square with matching clues", () => {
  assert.deepEqual(CROSSWORD_SOLUTION, ["CARD", "AREA", "REAL", "DALE"]);
  for (let col = 0; col < 4; col += 1) {
    assert.equal(
      CROSSWORD_SOLUTION.map((row) => row[col]).join(""),
      CROSSWORD_SOLUTION[col],
      "columns spell the same words as rows",
    );
  }
  assert.deepEqual(
    CROSSWORD_CLUES.across.map((clue) => clue.answer),
    CROSSWORD_SOLUTION,
  );
  assert.deepEqual(
    CROSSWORD_CLUES.down.map((clue) => clue.answer),
    CROSSWORD_SOLUTION,
  );
});

test("overview wiring: the overview bridge stays on disk; DR-012 superseded it as the landing view", async () => {
  const page = await read("../app/page.tsx");
  // DR-012 (Dec 19): the owner replaced the landing again — page.tsx now
  // mounts HomeCommandBridge. The overview's files stay on disk and its
  // model/CSS pins below still guard them; only the mount moved.
  assert.match(page, /HomeCommandBridge/);
  assert.doesNotMatch(page, /OverviewBridge/, "the overview is no longer the landing view (files stay on disk)");
  assert.doesNotMatch(page, /HomeV2Bridge/, "Home V2 is replaced as the landing view (files stay on disk)");

  const bridge = await read("../app/overview-bridge.tsx");
  assert.match(bridge, /data-silk-overview-portal="true"/);
  assert.match(bridge, /buildOverviewModel/);

  const css = await read("../app/overview.module.css");
  assert.match(css, /\.workspace-scroll:has\(> \[data-silk-overview-portal\]\)>\.page-grid\)\{display:none\}/);
  assert.doesNotMatch(css, /overview-active \.workspace-scroll>\.page-grid/, "no shell-class-keyed grid hiding (DR-009)");
  // The Dash layout in SILK's skin: 270px rail, two-column cards, banner.
  assert.match(css, /\.layout\{display:grid;grid-template-columns:minmax\(0,1fr\) 270px/);
  assert.match(css, /\.cards\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.banner\{/);
  assert.match(css, /\.status-needs-you\{/);
});
