import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gameTierForTitle } from "../app/calendar/game-tier.js";
import {
  isPickupWeekMarker,
  pickupWeekSundays,
  pickupWeekMondays,
  PICKUP_WEEK_SOURCE_PREFIX,
  PICKUP_WEEK_LINE_CLASS,
} from "../app/calendar/pickup-week.js";

// DR-009 rendering fix. The base views render into `.workspace-scroll >
// .page-grid`; the only CSS that may hide that grid is a rule keyed on the
// replacement bridge portal actually being mounted (`:has()`), never on a
// shell class a bridge toggles by sniffing the topbar title — a desync
// between that class and the portal leaves the grid hidden with nothing
// shown in its place (the nine-module invisible-text fault).
const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

test("base page grid hides only while a bridge portal is mounted", async () => {
  const homeCss = await read("../app/home-v2.module.css");
  assert.doesNotMatch(homeCss, /home-v2-active \.workspace-scroll>\.page-grid/);
  assert.match(homeCss, /\.workspace-scroll:has\(> \[data-home-v2-portal\]\)>\.page-grid\)\{display:none\}/);
  // The Today v2 bridge that shared this mechanism was abolished with
  // the Today page in #166 — see tests/today-removal.test.mjs.
});

test("CSP allows FullCalendar's embedded icon font (data: URI)", async () => {
  const worker = await read("../worker/index.ts");
  assert.match(worker, /font-src 'self' data:/);
});

test("calendar carries an explicit FullCalendar dark layer", async () => {
  const css = await read("../app/calendar/calendar.module.css");
  // List-day headers painted dark with light text (no white-on-white).
  assert.match(css, /fc-list-day-cushion\) \{ background: #15141f; \}/);
  assert.match(css, /fc-list-day-text\)/);
  // The toolbar title can never wrap: it stays on one line at every width,
  // and below 900px its chunk takes a full-width row of its own (the first
  // pass's flex-direction stacking rule shipped but did not produce the
  // stacked layout on the owner's phone, so the follow-up uses chunk
  // ordering + flex-basis instead, with !important on the wrap).
  assert.match(css, /fc-toolbar-title\) \{ white-space: nowrap; \}/);
  assert.match(css, /fc-header-toolbar\) \{\s*flex-wrap: wrap !important;/);
  assert.match(css, /fc-toolbar-chunk:nth-child\(2\)\) \{\s*order: -1;\s*flex: 1 0 100%;/);
});

// DR-009 follow-up (owner verdict on #150): List passed, month did not.
// The month grid gets the full page width (side panel stacked below it),
// month events render as block chips under a fixed row cap with a
// "+more" popover, and range-view titles use a compact format so
// they fit. (The cap's value is pinned by the round-5 test below.)
test("month view has room and legible overflow behaviour", async () => {
  const css = await read("../app/calendar/calendar.module.css");
  // No fixed 300px side column squeezing the grid; side cards sit below
  // in a three-column row on desktop.
  assert.doesNotMatch(css, /grid-template-columns: minmax\(0, 1fr\) 300px/);
  assert.match(css, /\.side \{\s*display: grid;\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  // Taller day cells, chip styling, visible "+more" link.
  assert.match(css, /fc-daygrid-day-frame\) \{ min-height: 108px; \}/);
  assert.match(css, /fc-daygrid-more-link\) \{/);

  // The "+more" popover is portaled to <body> by FullCalendar, outside
  // the module's host element, so its dark styling lives in the page's
  // global stylesheet (loaded only on /calendar), not the CSS module.
  const pageCss = await read("../app/calendar/calendar-page.css");
  assert.match(pageCss, /\.fc-popover \{\s*\/\*[\s\S]*?\*\/\s*background: #12121d !important;/);

  const calendar = await read("../app/calendar/silk-calendar.tsx");
  assert.match(calendar, /dayGridMonth: \{ nextDayThreshold: "09:00:00", dayMaxEventRows: 5 \}/);
  assert.match(calendar, /eventDisplay: "block"/);
  assert.match(calendar, /listWeek: \{ nextDayThreshold: "09:00:00", titleFormat: \{ year: "numeric", month: "short", day: "numeric" \} \}/);
});

// DR-009 round 3 (owner verdict on #151): the per-day cap, the phone
// title-only rule and the toolbar rules were all present in the served
// bundle yet did nothing on the owner's devices. Two root causes:
// (1) FullCalendar nulls dayMaxEventRows when dayMaxEvents is also set
//     (to true) while height is "auto" — the config must carry the
//     numeric row cap ALONE.
// (2) FullCalendar mounts its root element ON the host div (the host
//     itself gains the .fc classes), so every ".calendarHost .fc …"
//     descendant selector in the module matched zero elements; only the
//     compound ".calendarHost:global(.fc)" form can match. All .fc
//     selectors in the calendar module must use the compound form.
test("calendar config and selectors actually reach FullCalendar", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  assert.doesNotMatch(calendar, /dayMaxEvents:/);
  assert.match(calendar, /dayMaxEventRows: 5/);
  assert.match(calendar, /meridiem: "narrow"/);

  const css = (await read("../app/calendar/calendar.module.css")).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /\.calendarHost :global\(\.fc/);
  assert.match(css, /\.calendarHost:global\(\.fc\)/);
  // The time element must not flex-shrink (it clipped mid-token), the
  // title ellipsizes, and phone month chips are title-only.
  assert.match(css, /fc-daygrid-event \.fc-event-time\) \{ flex: none; \}/);
  assert.match(css, /fc-daygrid-event \.fc-event-title\) \{ overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(css, /@media \(max-width: 680px\) \{\s*\.calendarHost:global\(\.fc\) :global\(\.fc-daygrid-event \.fc-event-time\) \{ display: none; \}/);
});

// DR-009 round 4 (owner verdict on #152, Dec 18 2026): overnight shifts
// (23:00→07:00) rendered as segments on BOTH days in Month view — the
// same event on two days. The mirrored rows in D1 are single and
// correct (verified live: n3ER Dec 10 23:00→Dec 11 07:00, one row);
// FullCalendar's dayGrid simply draws any event whose end crosses
// midnight on every day it touches. The fix is the library's own
// nextDayThreshold, scoped to the two start-day views (Month, List):
// an event ending before 09:00 counts as ending on its start day.
// The time-grid views must NOT carry it — they keep the true span.
test("overnight events belong to their start day in month and list views", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  assert.match(calendar, /dayGridMonth: \{ nextDayThreshold: "09:00:00", dayMaxEventRows: 5 \}/);
  assert.match(calendar, /listWeek: \{ nextDayThreshold: "09:00:00", titleFormat:/);
  assert.doesNotMatch(calendar, /timeGridWeek: \{[^}]*nextDayThreshold/);
  assert.doesNotMatch(calendar, /timeGridDay: \{[^}]*nextDayThreshold/);
});

// DR-009 round 5 (owner verdict on #153, Dec 18 2026): the overnight fix
// passed ("Beautiful! It worked"), but the number of chips shown per day
// wobbled — busy days showed 3 chips, or only 2 before a "+2 more".
// Cause: the old cap of 3 was fit-based in effect because FullCalendar
// counts the "+more" link itself as one of the capped rows whenever a
// day overflows (rendering proof with the real December data: cap 3 →
// 2 chips + link; cap 4 → 3 chips + link; cap 5 → 4 chips + link). The
// owner's spec — at least 3 shown before any "+x more", and a 4-event
// day shown in full with no link — is met by a FIXED cap scoped to the
// month view whose value yields exactly 4 visible chips: 5. There must
// be exactly one numeric cap in the config, on dayGridMonth only —
// never on List or the time-grid views.
test("month view has a fixed cap of four visible chips per day", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  const caps = calendar.match(/dayMaxEventRows: \d+/g) || [];
  assert.deepEqual(caps, ["dayMaxEventRows: 5"]);
  assert.match(calendar, /dayGridMonth: \{ nextDayThreshold: "09:00:00", dayMaxEventRows: 5 \}/);
  assert.doesNotMatch(calendar, /listWeek: \{[^}]*dayMaxEventRows/);
  assert.doesNotMatch(calendar, /timeGridWeek: \{[^}]*dayMaxEventRows/);
  assert.doesNotMatch(calendar, /timeGridDay: \{[^}]*dayMaxEventRows/);
});

// DR-009 round 6 (owner requests on #154, Dec 18 2026): two changes.
// (1) Work shifts always lead their day, however late they start —
//     Dec 26 had five games ahead of the 23:00 n1ER, which hid behind
//     the "+2 more". Ordering is driven by the mirrored record's
//     category field (attached as extendedProps.record, with the
//     silk-event-<category> class as fallback), never by title text,
//     and is installed as the calendar's eventOrder so Month chips,
//     the "+more" popover and List all agree.
// (2) Clicking a Month day cell's empty space opens the day popover
//     (the full-day list), even for a one-event or empty day — never
//     the new-event form. A plain click also fires a one-day select,
//     so the select handler must stand down for that case or the
//     editor would open on top of the popover. Creation stays
//     available via the header's "+ New event" button.
test("work events lead every day, ordered by category not title", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  // The record (and with it the category) reaches the client events.
  assert.match(calendar, /extendedProps: \{ record: event \}/);
  assert.match(calendar, /classNames: \[\s*`silk-event-\$\{event\.category\}`,/);
  // The comparator reads the category off the record and ranks
  // "work" first; the calendar config installs it as eventOrder.
  assert.match(calendar, /event\.extendedProps\?\.record\?\.category/);
  assert.match(calendar, /fcEventCategory\(a\) === "work"/);
  assert.match(calendar, /eventOrder: compareCalendarEvents/);
  // The day popover's list uses the same ordering on the records.
  assert.match(calendar, /\.sort\(compareRecords\)/);
});

test("month day-cell clicks open the day popover, never the editor", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  // dateClick routes Month clicks to the day popover and returns
  // before any editor code can run.
  assert.match(calendar, /if \(info\.view\?\.type === "dayGridMonth"\) \{\s*openDayPopover\(info\.dateStr, info\.jsEvent\);\s*return;\s*\}/);
  // The one-day selection a plain click also produces must not open
  // the editor either; multi-day drags still may.
  assert.match(calendar, /info\.view\?\.type === "dayGridMonth" && info\.end\.getTime\(\) - info\.start\.getTime\(\) <= 24 \* 60 \* 60 \* 1000/);
  // The popover exists, with an empty state for eventless days, and
  // its day membership mirrors the round-4 threshold rule.
  assert.match(calendar, /No events this day\./);
  assert.match(calendar, /event\.all_day \|\| endMinutes < 9 \* 60/);
  // Event creation is still one tap away in the page header.
  assert.match(calendar, /openEditor\(newDraft\(\)\)\}\>\+ New event</);
  // The popover's styles live in the module (it is React-rendered,
  // not FullCalendar-portaled, so plain classes reach it).
  const css = await read("../app/calendar/calendar.module.css");
  assert.match(css, /\.dayPopover \{/);
  assert.match(css, /\.cat-work \{ background: #303a69;/);
});

// DR-009 round 7 (owner request on #155, Dec 18 2026): games are
// grey, special games gold — special being, in the owner's words,
// "the CFP games and bowl games that have a ranked team in them".
// Grounding: SILK has no sports category; the wall-calendar mirror
// maps sports to category "other" (DEPLOY-AND-IMPORT.md), and in the
// live D1 data every game — and nothing else — is an "other" event
// titled "<Team> vs <Team> — <event name>", with (N) ranking markers
// in the matchup part, "Bowl" in bowl names, and CFP rounds naming
// the playoff. The classifier (app/calendar/game-tier.js) is pinned
// here against the real mirrored titles.
test("game classifier: CFP and ranked bowls are special, everything else grey", () => {
  const tier = (title) => gameTierForTitle("other", title);
  // CFP games are special, ranked or not.
  assert.equal(tier("(9) Indiana vs (8) BYU — CFP First Round"), "special");
  assert.equal(tier("Texas Tech/Miami winner vs (2) Utah — Vrbo Fiesta Bowl — CFP Quarterfinal"), "special");
  assert.equal(tier("TBD vs TBD — Capital One Orange Bowl — CFP Semifinal"), "special");
  assert.equal(tier("TBD vs TBD — CFP National Championship"), "special");
  // Bowl games with a ranked team are special.
  assert.equal(tier("Cincinnati vs (13) Alabama — Union Home Mortgage Gasparilla Bowl"), "special");
  assert.equal(tier("(18) Houston vs (17) Oregon — Valero Alamo Bowl"), "special");
  assert.equal(tier("Duke vs (16) Arizona — The Onion Holiday Bowl"), "special");
  // Bowl games with no ranked team are plain games (grey).
  assert.equal(tier("Virginia vs Northwestern — Bad Boy Mowers Pinstripe Bowl"), "game");
  assert.equal(tier("Minnesota vs UCF — Cactus Bowl"), "game");
  assert.equal(tier("Buffalo vs North Texas — Frisco Football Classic"), "game");
  // Ranked teams alone do not make a game special: a championship
  // (not a bowl, not the CFP) stays grey even with markers.
  assert.equal(tier("(3) Georgia vs (5) Texas — SEC Championship"), "game");
  assert.equal(tier("Utah vs Texas Tech — Big 12 Championship"), "game");
  // Not games at all: genuine "other" events keep their colour, and
  // no other category is ever treated as a game.
  assert.equal(gameTierForTitle("other", "Cook — first oat bake batch"), null);
  assert.equal(gameTierForTitle("other", "Happy birthday!"), null);
  assert.equal(gameTierForTitle("work", "(9) Indiana vs (8) BYU — CFP First Round"), null);
  assert.equal(gameTierForTitle("school", "Team A vs Team B — Quiz Bowl"), null);
});

test("game tiers are wired into chips, both popovers and list", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  // The tier is computed where events are mapped for the client and
  // rides beside the category class; the day popover picks its row
  // class from the same helper.
  assert.match(calendar, /import \{ gameTierFor \} from "\.\/game-tier\.js";/);
  assert.match(calendar, /tier === "special" \? \["silk-event-game-special"\] : tier === "game" \? \["silk-event-game"\]/);
  assert.match(calendar, /styles\[popoverCategoryClass\(event\)\]/);

  const css = await read("../app/calendar/calendar.module.css");
  // Chip rules paint after the category rules (game tier wins), in
  // the compound host form round 3 pinned, plus the List dot and
  // the SILK popover's row classes.
  assert.match(css, /:global\(\.silk-event-game\) \{ background: #404047;/);
  assert.match(css, /:global\(\.silk-event-game-special\) \{ background: #71601d;/);
  assert.match(css, /:global\(\.fc-list-event\.silk-event-game\) :global\(\.fc-list-event-dot\) \{ border-color: #a7a7ae; \}/);
  assert.match(css, /:global\(\.fc-list-event\.silk-event-game-special\) :global\(\.fc-list-event-dot\) \{ border-color: #f2c14e; \}/);
  assert.match(css, /\.cat-game \{ background: #404047;/);
  assert.match(css, /\.cat-game-special \{ background: #71601d;/);
  // FullCalendar paints event text on the .fc-event-main child, so
  // the gold text tint must be declared there too — a colour on the
  // event element alone never reaches the title (found by rendering
  // round 7's first deploy: gold background, default text).
  assert.match(css, /:global\(\.silk-event-game-special\) :global\(\.fc-event-main\) \{ color: #ffeaa9; \}/);

  // FullCalendar's native popover is portaled to <body>; its game
  // colours live in the page stylesheet (round-3 mechanism).
  const pageCss = await read("../app/calendar/calendar-page.css");
  assert.match(pageCss, /\.fc-popover \.silk-event-game \{ background: #404047;/);
  assert.match(pageCss, /\.fc-popover \.silk-event-game-special \{ background: #71601d;/);
  assert.match(pageCss, /\.fc-popover \.silk-event-game-special \.fc-event-main \{ color: #ffeaa9; \}/);
});

// DR-009 round 8 (owner direction on #162, Dec 19 2026): the
// pickup-week markers — week-span rows sourced "pickup-week:<sunday>"
// — rendered in Month as a titled bar across the week, and the owner
// rejected the bar: "put it on the outside of the calendar vertically
// as green, just a green vertical line. That way I know what it is.
// No words needed." So the markers render NOWHERE as events (Month,
// List, native popover, SILK day popover), and their only trace is a
// green vertical line on the left edge of the Month grid beside each
// pickup week's row. The derivation (app/calendar/pickup-week.js) is
// pinned here against production-shaped rows: Toronto-midnight
// Sunday→Sunday spans, category "work".
const pickupMarker = (sundayKey, startIso, endIso) => ({
  id: 901,
  title: "Pickup week — 3–11s open",
  start_at: Date.parse(startIso) / 1000,
  end_at: Date.parse(endIso) / 1000,
  all_day: true,
  location: "",
  notes: "",
  category: "work",
  requires_completion: false,
  completion_status: "none",
  source: `${PICKUP_WEEK_SOURCE_PREFIX}${sundayKey}`,
});
const dec13Marker = pickupMarker("2026-12-13", "2026-12-13T05:00:00Z", "2026-12-20T05:00:00Z");
const dec27Marker = pickupMarker("2026-12-27", "2026-12-27T05:00:00Z", "2027-01-03T05:00:00Z");
const realShift = {
  id: 2,
  title: "e1ER",
  start_at: Date.parse("2026-12-19T20:00:00Z") / 1000,
  end_at: Date.parse("2026-12-20T04:00:00Z") / 1000,
  all_day: false,
  category: "work",
  source: "wall-calendar:431d510e",
};

test("pickup-week markers are identified by source prefix, never by title", () => {
  assert.equal(isPickupWeekMarker(dec13Marker), true);
  assert.equal(isPickupWeekMarker(dec27Marker), true);
  // A marker is a marker whatever its title says, and a real work
  // event that merely shares the category is not one.
  assert.equal(isPickupWeekMarker({ ...dec13Marker, title: "Anything" }), true);
  assert.equal(isPickupWeekMarker(realShift), false);
  assert.equal(isPickupWeekMarker({ source: "silk-calendar" }), false);
  assert.equal(isPickupWeekMarker({}), false);
  assert.equal(isPickupWeekMarker(null), false);
});

test("pickup week lines key off the marker rows: sundays in, mondays out", () => {
  const records = [realShift, dec13Marker, dec27Marker];
  assert.deepEqual([...pickupWeekSundays(records)].sort(), ["2026-12-13", "2026-12-27"]);
  // The Month grid is Monday-first: the line is tagged onto the
  // Monday cell (Sunday + 1), the left-edge cell of the row that
  // holds the pickup week's Monday–Saturday.
  assert.deepEqual([...pickupWeekMondays(records)].sort(), ["2026-12-14", "2026-12-28"]);
  // No markers, no lines.
  assert.deepEqual([...pickupWeekMondays([realShift])], []);
  assert.deepEqual([...pickupWeekMondays([])], []);
  assert.equal(PICKUP_WEEK_LINE_CLASS, "silk-pickup-week-start");
});

test("pickup-week markers render nowhere as events; the line is wired", async () => {
  const calendar = await read("../app/calendar/silk-calendar.tsx");
  assert.match(calendar, /import \{ isPickupWeekMarker, pickupWeekMondays, PICKUP_WEEK_LINE_CLASS \} from "\.\/pickup-week\.js";/);
  // FullCalendar is handed every fetched event EXCEPT the markers,
  // so no Month bar, no List row and no native-popover entry exists.
  assert.match(calendar, /success\(fetched\.filter\(\(event\) => !isPickupWeekMarker\(event\)\)\.map\(fullCalendarEvent\)\)/);
  // The SILK day popover's day list excludes them too.
  assert.match(calendar, /\.filter\(\(event\) => !isPickupWeekMarker\(event\)\)\s*\.filter\(\(event\) => dayKeyFromMillis/);
  // The week set is derived from the loaded records, and the tag is
  // swept onto the rendered cells, re-applied on navigation
  // (datesSet) and on cell (re)mount (dayCellDidMount).
  assert.match(calendar, /pickupMondaysRef\.current = pickupWeekMondays\(records\)/);
  assert.match(calendar, /classList\.toggle\(PICKUP_WEEK_LINE_CLASS, mondays\.has\(cell\.dataset\.date \|\| ""\)\)/);
  assert.match(calendar, /datesSet: \(\) =>/);
  assert.match(calendar, /dayCellDidMount: \(info: \{ date: Date; el: HTMLElement \}\) =>/);
  // The line itself: a wordless green overlay on the tagged cell's
  // left edge in the page stylesheet (the component applies the
  // class to FullCalendar's own DOM nodes by name).
  const pageCss = await read("../app/calendar/calendar-page.css");
  assert.match(pageCss, /\.fc \.fc-daygrid-day\.silk-pickup-week-start \{ position: relative; \}/);
  assert.match(pageCss, /\.fc \.fc-daygrid-day\.silk-pickup-week-start::after \{\s*content: "";\s*position: absolute;\s*top: 0;\s*bottom: 0;\s*left: 0;\s*width: 4px;\s*background: #3fb950;/);
});
