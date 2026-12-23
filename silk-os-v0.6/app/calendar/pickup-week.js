// DR-009 round 8 (owner direction on #162, Dec 19 2026): the
// pickup-week markers — week-span rows in silk_calendar_events_v2
// whose source is "pickup-week:<sunday-date>", category "work",
// spanning Sunday 00:00 → next Sunday 00:00 America/Toronto — must
// not render as events anywhere in the calendar UI. The owner, on
// seeing the titled bar across the Dec 14–19 row of his Month view:
// "I'm not a fan. Maybe... put it on the outside of the calendar
// vertically as green, just a green vertical line. That way I know
// what it is. No words needed."
//
// So the markers' only trace in the calendar is that line: in Month
// view (a Monday-first grid), the row holding the pickup week's
// Monday–Saturday gets a green vertical line on the grid's left
// edge. The component tags that row's first cell — the Monday cell,
// the pickup Sunday + 1 day — with PICKUP_WEEK_LINE_CLASS, and the
// line itself is painted by calendar-page.css. The rows stay in the
// database and in the /api/silk-calendar/events feed (the home
// hero's filter keys off the same source prefix); everything here
// is presentation only.
export const PICKUP_WEEK_SOURCE_PREFIX = "pickup-week:";
export const PICKUP_WEEK_LINE_CLASS = "silk-pickup-week-start";

/**
 * @param {{ source?: unknown } | null | undefined} event
 * @returns {boolean} true when the record is a pickup-week marker
 * row rather than a real event.
 */
export function isPickupWeekMarker(event) {
  return typeof event?.source === "string" && event.source.startsWith(PICKUP_WEEK_SOURCE_PREFIX);
}

// The local calendar day an epoch-seconds instant falls on, in the
// same "YYYY-MM-DD" shape the calendar component's dayKeyFromMillis
// produces (browser-local getters — the app runs in the owner's
// timezone, America/Toronto).
export function localDayKey(epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// Calendar arithmetic on a day key (no timezone involved): the key
// `days` later than the given one.
export function addDaysToDayKey(dayKey, days) {
  const [year, month, day] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${mm}-${dd}`;
}

/**
 * The Sundays that open a pickup week, one per marker row, derived
 * from the rows' own start instants — never from hardcoded dates.
 * @param {Array<{ source?: unknown, start_at?: unknown }>} records
 * @returns {Set<string>} day keys ("YYYY-MM-DD")
 */
export function pickupWeekSundays(records) {
  const sundays = new Set();
  for (const record of records || []) {
    if (isPickupWeekMarker(record) && Number.isFinite(record.start_at)) {
      sundays.add(localDayKey(record.start_at));
    }
  }
  return sundays;
}

/**
 * The Mondays of the pickup weeks. The Month grid is Monday-first,
 * so the Monday cell is the left-edge cell of the row that holds
 * the pickup week's Monday–Saturday — the cell the green line is
 * tagged onto.
 * @param {Array<{ source?: unknown, start_at?: unknown }>} records
 * @returns {Set<string>} day keys ("YYYY-MM-DD")
 */
export function pickupWeekMondays(records) {
  const mondays = new Set();
  for (const sunday of pickupWeekSundays(records)) {
    mondays.add(addDaysToDayKey(sunday, 1));
  }
  return mondays;
}
