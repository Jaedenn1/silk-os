import assert from "node:assert/strict";
import test from "node:test";

import {
  silkCalendarEventToDailyItem,
  syncSilkCalendarToDailyItems,
} from "../worker/silk-core.js";

// Milestone 1 (DR-004): Today and the morning brief read calendar items from
// exactly one backend — the SILK-owned calendar (silk_calendar_events_v2).
// These tests pin the conversion and the sync behaviour with a fake D1 that
// emulates the two statements the sync issues.

function torontoEpoch(date, hour, minute = 0) {
  const offset = date >= "2026-11-01" && date < "2027-03-14" ? "-05:00" : "-04:00";
  return Math.floor(Date.parse(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00${offset}`) / 1000);
}

function calendarRow(overrides = {}) {
  return {
    id: 7,
    title: "ER Shift",
    start_at: torontoEpoch("2026-10-15", 23),
    end_at: torontoEpoch("2026-10-16", 7),
    all_day: 0,
    location: "Hamilton Health Sciences",
    notes: "ER night shift",
    category: "work",
    ...overrides,
  };
}

test("SILK calendar event converts to a linked daily item", () => {
  const item = silkCalendarEventToDailyItem(calendarRow(), "2026-10-15");
  assert.equal(item.dateKey, "2026-10-15");
  assert.equal(item.title, "ER Shift");
  // Namespaced source id: SILK ids can never collide with Google event ids.
  assert.equal(item.sourceId, "silk-calendar:7");
  assert.equal(item.scheduledAt, torontoEpoch("2026-10-15", 23));
  assert.equal(item.durationMinutes, 480);
  assert.equal(item.notes, "Hamilton Health Sciences — ER night shift");
});

test("all-day SILK events convert without a scheduled time", () => {
  const item = silkCalendarEventToDailyItem(
    calendarRow({ id: 9, title: "Orientation", all_day: 1, location: "", notes: "" }),
    "2026-10-15",
  );
  assert.equal(item.sourceId, "silk-calendar:9");
  assert.equal(item.scheduledAt, null);
  assert.equal(item.durationMinutes, 0);
  assert.equal(item.notes, "");
});

function fakeDb(events) {
  const items = new Map();
  return {
    items,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (sql.includes("FROM silk_calendar_events_v2")) {
                const [to, from] = args;
                return { results: events.filter((event) => event.start_at < to && event.end_at >= from) };
              }
              return { results: [] };
            },
            async first() { return null; },
            async run() {
              if (sql.includes("INSERT INTO daily_items")) {
                const [dateKey, title, sourceId, scheduledAt, durationMinutes, notes] = args;
                const key = `${dateKey}|calendar|${sourceId}`;
                const existing = items.get(key);
                if (existing) {
                  // Emulates the ON CONFLICT DO UPDATE: descriptive fields
                  // refresh, but a completed/skipped status is preserved.
                  existing.title = title;
                  existing.scheduled_at = scheduledAt;
                  existing.duration_minutes = durationMinutes;
                  existing.notes = notes;
                } else {
                  items.set(key, {
                    date_key: dateKey, title, source_type: "calendar", source_id: sourceId,
                    status: "todo", scheduled_at: scheduledAt, duration_minutes: durationMinutes, notes,
                  });
                }
                return { success: true, meta: {} };
              }
              return { success: true, meta: {} };
            },
          };
        },
      };
    },
  };
}

test("sync copies only events overlapping the Toronto day", async () => {
  const db = fakeDb([
    calendarRow(), // Oct 15 23:00 -> Oct 16 07:00 Toronto: overlaps Oct 15
    calendarRow({ id: 8, title: "Dentist", start_at: torontoEpoch("2026-10-20", 9), end_at: torontoEpoch("2026-10-20", 10) }),
    calendarRow({ id: 10, title: "Yesterday", start_at: torontoEpoch("2026-10-14", 9), end_at: torontoEpoch("2026-10-14", 10) }),
  ]);
  const events = await syncSilkCalendarToDailyItems(db, "2026-10-15");
  assert.equal(events.length, 1);
  assert.equal(db.items.size, 1);
  const [item] = [...db.items.values()];
  assert.equal(item.source_id, "silk-calendar:7");
  assert.equal(item.status, "todo");
});

test("re-sync refreshes the copy without resurrecting a completed item", async () => {
  const db = fakeDb([calendarRow()]);
  await syncSilkCalendarToDailyItems(db, "2026-10-15");
  const [item] = [...db.items.values()];
  item.status = "done"; // owner completed the linked item in Today
  await syncSilkCalendarToDailyItems(db, "2026-10-15");
  assert.equal(db.items.size, 1);
  assert.equal(item.status, "done");
});

test("sync tolerates a missing calendar table (calendar never opened)", async () => {
  const db = {
    prepare() {
      return {
        bind() {
          return {
            async all() { throw new Error("no such table: silk_calendar_events_v2"); },
            async run() { return { success: true, meta: {} }; },
          };
        },
      };
    },
  };
  const events = await syncSilkCalendarToDailyItems(db, "2026-10-15");
  assert.deepEqual(events, []);
});
