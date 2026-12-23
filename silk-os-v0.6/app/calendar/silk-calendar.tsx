"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./calendar.module.css";
import { gameTierFor } from "./game-tier.js";
import { isPickupWeekMarker, pickupWeekMondays, PICKUP_WEEK_LINE_CLASS } from "./pickup-week.js";

type CompletionStatus = "none" | "pending" | "completed" | "not_completed";
type Category = "personal" | "work" | "school" | "study" | "workout" | "appointment" | "other";

type SilkCalendarEvent = {
  id: number;
  title: string;
  start_at: number;
  end_at: number;
  all_day: boolean;
  location: string;
  notes: string;
  category: Category;
  requires_completion: boolean;
  completion_status: CompletionStatus;
  source: string;
};

type Draft = {
  id?: number;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  location: string;
  notes: string;
  category: Category;
  requires_completion: boolean;
  completion_status: CompletionStatus;
};

type CalendarApi = {
  render(): void;
  destroy(): void;
  refetchEvents(): void;
  unselect(): void;
};

type FullCalendarGlobal = {
  Calendar: new (element: HTMLElement, options: Record<string, unknown>) => CalendarApi;
};

declare global {
  interface Window {
    FullCalendar?: FullCalendarGlobal;
  }
}

const FULLCALENDAR_SRC = "https://cdn.jsdelivr.net/npm/fullcalendar@6.1.21/index.global.min.js";

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json", Accept: "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.status === 401) {
    window.location.assign("/");
    throw new Error("Unlock SILK first.");
  }
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `Request failed (${response.status})`);
  return body as T;
}

function loadFullCalendar(): Promise<void> {
  if (window.FullCalendar?.Calendar) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-silk-fullcalendar="true"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("FullCalendar could not load.")), { once: true });
      if (window.FullCalendar?.Calendar) resolve();
      return;
    }

    const script = document.createElement("script");
    script.src = FULLCALENDAR_SRC;
    script.async = true;
    script.dataset.silkFullcalendar = "true";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("FullCalendar could not load."));
    document.head.appendChild(script);
  });
}

function localInput(value: Date | number) {
  const date = typeof value === "number" ? new Date(value * 1000) : value;
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function newDraft(start = new Date(), end = new Date(Date.now() + 60 * 60_000)): Draft {
  return {
    title: "",
    start: localInput(start),
    end: localInput(end),
    all_day: false,
    location: "",
    notes: "",
    category: "personal",
    requires_completion: false,
    completion_status: "none",
  };
}

function draftFromEvent(event: SilkCalendarEvent): Draft {
  return {
    id: event.id,
    title: event.title,
    start: localInput(event.start_at),
    end: localInput(event.end_at),
    all_day: event.all_day,
    location: event.location,
    notes: event.notes,
    category: event.category,
    requires_completion: event.requires_completion,
    completion_status: event.completion_status,
  };
}

function eventPayload(draft: Draft) {
  const start = new Date(draft.start);
  const end = new Date(draft.end);
  if (!draft.title.trim()) throw new Error("Give the event a title.");
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) throw new Error("Choose a valid start and end time.");
  if (end.getTime() < start.getTime()) throw new Error("The event cannot end before it starts.");

  const requiresCompletion = draft.category === "workout" || draft.requires_completion;
  return {
    title: draft.title.trim(),
    start: start.toISOString(),
    end: end.toISOString(),
    all_day: draft.all_day,
    location: draft.location.trim(),
    notes: draft.notes.trim(),
    category: draft.category,
    requires_completion: requiresCompletion,
    completion_status: requiresCompletion
      ? (draft.completion_status === "none" ? "pending" : draft.completion_status)
      : "none",
    source: "silk-calendar",
  };
}

function fullCalendarEvent(event: SilkCalendarEvent) {
  // DR-009 round 7: games carry a second class — silk-event-game
  // (grey) or silk-event-game-special (gold) — computed from the
  // record here, where every event is mapped, so Month chips, both
  // day popovers and List all inherit the same tier. The category
  // class stays first and the CSS paints the game classes after it.
  const tier = gameTierFor(event);
  return {
    id: String(event.id),
    title: event.title,
    start: new Date(event.start_at * 1000).toISOString(),
    end: new Date(event.end_at * 1000).toISOString(),
    allDay: event.all_day,
    classNames: [
      `silk-event-${event.category}`,
      ...(tier === "special" ? ["silk-event-game-special"] : tier === "game" ? ["silk-event-game"] : []),
    ],
    extendedProps: { record: event },
  };
}

// The SILK day popover is React-rendered with cat-<category> module
// classes; games use their tier class instead (round 7).
function popoverCategoryClass(event: SilkCalendarEvent): string {
  const tier = gameTierFor(event);
  if (tier === "special") return "cat-game-special";
  if (tier === "game") return "cat-game";
  return `cat-${event.category}`;
}

// DR-009 round 6: work shifts always sort first within a day, no
// matter how late they start — a 23:00 shift must never hide behind
// a day's games in the "+more" overflow (owner, Dec 18 2026). The
// category comes from the mirrored record itself: fullCalendarEvent
// attaches it as extendedProps.record (with the silk-event-<category>
// class as a fallback signal), so ordering never guesses from titles.
type FcEventLike = {
  start?: unknown;
  end?: unknown;
  allDay?: unknown;
  title?: unknown;
  classNames?: string[];
  extendedProps?: { record?: SilkCalendarEvent };
};

function fcEventCategory(event: FcEventLike): string | null {
  const category = event.extendedProps?.record?.category;
  if (typeof category === "string") return category;
  const fromClass = (event.classNames || []).find((name) => name.startsWith("silk-event-"));
  return fromClass ? fromClass.slice("silk-event-".length) : null;
}

function fcEventMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

// Work first; after that, FullCalendar's own default order (start,
// then longer duration, then all-day, then title), so every non-work
// event keeps the relative order it has always had.
function compareCalendarEvents(a: FcEventLike, b: FcEventLike): number {
  const aWork = fcEventCategory(a) === "work" ? 0 : 1;
  const bWork = fcEventCategory(b) === "work" ? 0 : 1;
  if (aWork !== bWork) return aWork - bWork;
  const aStart = fcEventMillis(a.start);
  const bStart = fcEventMillis(b.start);
  if (aStart !== bStart) return aStart - bStart;
  const aDuration = fcEventMillis(a.end) - aStart;
  const bDuration = fcEventMillis(b.end) - bStart;
  if (aDuration !== bDuration) return bDuration - aDuration;
  const aAllDay = a.allDay ? 1 : 0;
  const bAllDay = b.allDay ? 1 : 0;
  if (aAllDay !== bAllDay) return aAllDay - bAllDay;
  return String(a.title || "").localeCompare(String(b.title || ""));
}

function compareRecords(a: SilkCalendarEvent, b: SilkCalendarEvent): number {
  return compareCalendarEvents(
    { start: new Date(a.start_at * 1000), end: new Date(a.end_at * 1000), allDay: a.all_day, title: a.title, extendedProps: { record: a } },
    { start: new Date(b.start_at * 1000), end: new Date(b.end_at * 1000), allDay: b.all_day, title: b.title, extendedProps: { record: b } },
  );
}

function dayKeyFromMillis(ms: number): string {
  const date = new Date(ms);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// Which day an event belongs to in Month/List, mirroring the
// nextDayThreshold rule the calendar renders with (round 4): an
// event ending before 09:00 counts as ending the day before, and an
// all-day event's end is exclusive.
function eventLastDayKey(event: SilkCalendarEvent): string {
  const startKey = dayKeyFromMillis(event.start_at * 1000);
  const endMs = event.end_at * 1000;
  let lastKey = dayKeyFromMillis(endMs);
  if (lastKey > startKey) {
    const end = new Date(endMs);
    const endMinutes = end.getHours() * 60 + end.getMinutes();
    if (event.all_day || endMinutes < 9 * 60) {
      lastKey = dayKeyFromMillis(endMs - 24 * 60 * 60 * 1000);
    }
  }
  return lastKey;
}

function eventsForDay(records: SilkCalendarEvent[], dateStr: string): SilkCalendarEvent[] {
  return records
    // Round 8: pickup-week markers are not events for display —
    // the day popover lists real events only.
    .filter((event) => !isPickupWeekMarker(event))
    .filter((event) => dayKeyFromMillis(event.start_at * 1000) <= dateStr && dateStr <= eventLastDayKey(event))
    .sort(compareRecords);
}

function popoverTime(event: SilkCalendarEvent): string {
  if (event.all_day) return "All day";
  const start = new Date(event.start_at * 1000);
  const hours = start.getHours();
  const hour12 = hours % 12 || 12;
  const minutes = String(start.getMinutes()).padStart(2, "0");
  return `${hour12}:${minutes}${hours >= 12 ? "p" : "a"}`;
}

function eventTime(event: SilkCalendarEvent) {
  const start = new Date(event.start_at * 1000);
  return start.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function SilkCalendar() {
  const hostRef = useRef<HTMLDivElement>(null);
  const calendarRef = useRef<CalendarApi | null>(null);
  const [records, setRecords] = useState<SilkCalendarEvent[]>([]);
  const [ready, setReady] = useState(false);
  const [editor, setEditor] = useState<Draft | null>(null);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const [pending, setPending] = useState<SilkCalendarEvent[]>([]);
  const [saving, setSaving] = useState(false);
  const [dayPopover, setDayPopover] = useState<{ dateStr: string; left: number; top: number } | null>(null);
  // Time-zone honesty (PR #1 port, Dec 23, 2026): the calendar renders
  // in the device zone today (see the timeZone note at the Calendar
  // constructor), while SILK's configured zone lives in settings.
  // Name both, and warn when they differ — a traveller's browser must
  // never silently show shift times five hours off.
  const [deviceZone, setDeviceZone] = useState("");
  const [profileZone, setProfileZone] = useState("");
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => setDeviceZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "local device"), 0);
    void api<{ settings: { time_zone?: string } }>("/api/settings").then((result) => { if (active) setProfileZone(result.settings?.time_zone || ""); }).catch(() => { /* Show the verified device zone even if settings fail. */ });
    return () => { active = false; window.clearTimeout(timer); };
  }, []);

  const openEditor = useCallback((draft: Draft) => {
    setSaveError("");
    setEditor(draft);
  }, []);

  // DR-009 round 6: clicking a Month day cell opens the day itself
  // (the popover rendered below) instead of the new-event form —
  // for every day, even one with a single event or none. Creation
  // stays available via the header's "+ New event" button.
  const openDayPopover = useCallback((dateStr: string, jsEvent?: MouseEvent | null) => {
    const cell = hostRef.current?.querySelector<HTMLElement>(`.fc-daygrid-day[data-date="${dateStr}"]`);
    const rect = cell?.getBoundingClientRect();
    const width = 344;
    const left = rect
      ? Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
      : Math.max(8, Math.min(jsEvent?.clientX || 0, window.innerWidth - width - 8));
    const top = rect
      ? Math.max(8, Math.min(rect.top, Math.max(8, window.innerHeight - 430)))
      : Math.max(8, (jsEvent?.clientY || 0) - 10);
    setDayPopover({ dateStr, left, top });
  }, []);

  const closeDayPopover = useCallback(() => setDayPopover(null), []);

  // DR-009 round 8: the pickup-week markers' only trace in Month
  // view is a green vertical line on the grid's left edge, spanning
  // the pickup week's row (painted by calendar-page.css). The grid
  // is Monday-first, so the line is tagged onto the week's Monday
  // cell — the row's first cell. The Monday set is derived from the
  // marker rows among the loaded records (pickup-week.js), never
  // from hardcoded dates, and the tag is (re)applied by sweeping
  // the rendered cells whenever the records or the view change, so
  // paging months keeps the lines on the right weeks.
  const pickupMondaysRef = useRef<Set<string>>(new Set());
  const applyPickupWeekLines = useCallback(() => {
    const host = hostRef.current;
    if (!host) return;
    const mondays = pickupMondaysRef.current;
    host.querySelectorAll<HTMLElement>(".fc-daygrid-day[data-date]").forEach((cell) => {
      cell.classList.toggle(PICKUP_WEEK_LINE_CLASS, mondays.has(cell.dataset.date || ""));
    });
  }, []);

  useEffect(() => {
    pickupMondaysRef.current = pickupWeekMondays(records);
    const frame = window.requestAnimationFrame(() => applyPickupWeekLines());
    return () => window.cancelAnimationFrame(frame);
  }, [records, applyPickupWeekLines]);

  useEffect(() => {
    if (!dayPopover) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDayPopover(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dayPopover]);

  const dayEvents = useMemo(
    () => (dayPopover ? eventsForDay(records, dayPopover.dateStr) : []),
    [dayPopover, records],
  );

  const refreshPending = useCallback(async () => {
    try {
      const result = await api<{ events: SilkCalendarEvent[] }>("/api/silk-calendar/pending");
      setPending(result.events || []);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not load workout check-ins.");
    }
  }, []);

  const refetch = useCallback(() => {
    calendarRef.current?.refetchEvents();
    void refreshPending();
  }, [refreshPending]);

  const persistMove = useCallback(async (info: Record<string, unknown>) => {
    const event = info.event as {
      id: string;
      start: Date | null;
      end: Date | null;
      allDay: boolean;
      extendedProps?: { record?: SilkCalendarEvent };
    };
    const revert = info.revert as (() => void) | undefined;
    const record = event.extendedProps?.record;
    if (!record || !event.start) return;

    const fallbackDuration = Math.max(30 * 60_000, (record.end_at - record.start_at) * 1000);
    const end = event.end || new Date(event.start.getTime() + fallbackDuration);
    try {
      const result = await api<{ event: SilkCalendarEvent }>(`/api/silk-calendar/events/${record.id}`, {
        method: "PATCH",
        body: JSON.stringify({ start: event.start.toISOString(), end: end.toISOString(), all_day: event.allDay }),
      });
      if (!result.event?.id) throw new Error("SILK could not verify the moved event in D1.");
      setNotice(`${record.title} moved and saved.`);
      refetch();
    } catch (error) {
      revert?.();
      setNotice(error instanceof Error ? error.message : "Could not move the event.");
    }
  }, [refetch]);

  useEffect(() => {
    let cancelled = false;
    let calendar: CalendarApi | null = null;

    void (async () => {
      try {
        await loadFullCalendar();
        if (cancelled || !hostRef.current || !window.FullCalendar?.Calendar) return;

        calendar = new window.FullCalendar.Calendar(hostRef.current, {
          initialView: window.innerWidth < 720 ? "listWeek" : "dayGridMonth",
          height: "auto",
          nowIndicator: true,
          editable: true,
          selectable: true,
          selectMirror: true,
          // NOTE on the month row cap (DR-009 rounds 3 + 5): the cap
          // lives on the dayGridMonth view below as dayMaxEventRows,
          // and two FullCalendar traps apply. (1) dayMaxEvents must NOT
          // be set (not even to true): with height:"auto", FullCalendar
          // nulls BOTH options when either is `true` (its DayGrid body
          // checks `dayMaxEvents===true || dayMaxEventRows===true` and
          // disables both unless rows can expand into a fixed height) —
          // that is what silently killed the cap in production
          // (round 3). (2) The "+more" link counts as one of the
          // capped rows whenever a day overflows — proven by rendering
          // the real data: cap 3 showed 2 chips + link, cap 4 showed
          // 3 chips + link — so the value 5 is what actually yields
          // the owner's spec (round 5): 4 visible chips on every busy
          // day, a 4-event day shown in full with no link, and the
          // link appearing only from 5+ events. Scoped to Month on
          // purpose; the time-grid views ignore the option and List
          // is not row-capped.
          eventDisplay: "block",
          // Round 6: work events lead every day (see
          // compareCalendarEvents above). Applies to Month chips,
          // the "+more" popover and List alike, since all of them
          // render in eventOrder.
          eventOrder: compareCalendarEvents,
          firstDay: 1,
          views: {
            // Overnight events belong to their start day in Month and
            // List — the wall calendar's convention, and the owner's
            // (Dec 18, 2026: "Some STILL have the same event on two
            // days"). FullCalendar's default renders any event whose
            // end crosses midnight as a segment on BOTH days, so a
            // 23:00→07:00 shift showed up twice. nextDayThreshold is
            // the library's own rule for this: an event ending before
            // the threshold counts as ending on its start day. 09:00
            // covers every cross-midnight end in the mirrored data
            // (00:30 and 07:00 America/Toronto; verified in D1). It is
            // scoped to these two views on purpose: the time-grid
            // views keep the true overnight span, and the stored
            // start/end are never altered — Today/brief read D1
            // directly and are unaffected.
            dayGridMonth: { nextDayThreshold: "09:00:00", dayMaxEventRows: 5 },
            listWeek: { nextDayThreshold: "09:00:00", titleFormat: { year: "numeric", month: "short", day: "numeric" } },
            timeGridWeek: { titleFormat: { year: "numeric", month: "short", day: "numeric" } },
          },
          headerToolbar: {
            left: "prev,next today",
            center: "title",
            right: "dayGridMonth,timeGridWeek,timeGridDay,listWeek",
          },
          buttonText: { today: "Today", month: "Month", week: "Week", day: "Day", list: "List" },
          eventTimeFormat: { hour: "numeric", minute: "2-digit", meridiem: "narrow" },
          // Explicit, and deliberately "local" (PR #1 port, Dec 23,
          // 2026): the whole calendar pipeline — the editor's
          // datetime-local conversions, the day-popover day keys, the
          // pickup-week lines — is built on device-local wall time,
          // and the December fixes (nextDayThreshold start-day rule,
          // dayMaxEventRows cap, work-first order) were verified
          // against it. Pinning a named zone here without converting
          // that pipeline would desync display from editing, so the
          // zone is named, shown in the header, and a mismatch with
          // SILK's configured zone raises the warning banner instead.
          timeZone: "local",
          // slotMinTime widened to midnight (PR #1 port) so early
          // hours are visible in time-grid views; slotMaxTime stays
          // at 25:00 — the PR's cut to 24:00 was NOT ported: it
          // removes the post-midnight hour the owner's overnight
          // shifts (23:00 → 07:00) need in Week/Day.
          slotMinTime: "00:00:00",
          slotMaxTime: "25:00:00",
          events: async (info: { startStr: string; endStr: string }, success: (events: unknown[]) => void, failure: (error: Error) => void) => {
            try {
              const query = new URLSearchParams({ from: info.startStr, to: info.endStr });
              const result = await api<{ events: SilkCalendarEvent[] }>(`/api/silk-calendar/events?${query}`);
              const fetched = result.events || [];
              // Keep a merged copy of every record the calendar has
              // loaded — the day popover lists a day's events from it.
              setRecords((previous) => {
                const byId = new Map(previous.map((event) => [event.id, event]));
                fetched.forEach((event) => byId.set(event.id, event));
                return [...byId.values()];
              });
              // Round 8: pickup-week markers stay in the feed and
              // in the records above (the week-line derivation keys
              // off them) but are never handed to FullCalendar, so
              // they render nowhere — no Month bar, no List row,
              // no native-popover entry.
              success(fetched.filter((event) => !isPickupWeekMarker(event)).map(fullCalendarEvent));
            } catch (error) {
              failure(error instanceof Error ? error : new Error("Calendar events could not load."));
            }
          },
          // Round 8: keep the pickup-week lines on the right rows
          // as the view moves — datesSet covers navigation, and
          // dayCellDidMount tags a cell the moment it (re)mounts
          // when the marker data is already loaded. The records
          // effect in the component sweeps again once a fetch lands.
          datesSet: () => {
            window.requestAnimationFrame(() => applyPickupWeekLines());
          },
          dayCellDidMount: (info: { date: Date; el: HTMLElement }) => {
            if (pickupMondaysRef.current.has(dayKeyFromMillis(info.date.getTime()))) {
              info.el.classList.add(PICKUP_WEEK_LINE_CLASS);
            }
          },
          select: (info: { start: Date; end: Date; allDay: boolean; view?: { type?: string } }) => {
            // Round 6: a plain click on a Month day cell also
            // produces a one-day selection, and dateClick has
            // already opened the day popover for it — the selection
            // must not open the editor on top. Genuine drags
            // (multi-day) and time-grid selections keep the
            // create-by-selecting behaviour.
            if (info.view?.type === "dayGridMonth" && info.end.getTime() - info.start.getTime() <= 24 * 60 * 60 * 1000) {
              calendarRef.current?.unselect();
              return;
            }
            const draft = newDraft(info.start, info.end);
            draft.all_day = info.allDay;
            openEditor(draft);
          },
          dateClick: (info: { date: Date; dateStr: string; allDay: boolean; view?: { type?: string }; jsEvent?: MouseEvent }) => {
            // Round 6: in Month, clicking a day's empty space opens
            // that day's popover (the full-day event list), even if
            // the day has only one event or none — never the
            // new-event form. The time-grid views keep click-to-
            // create at the clicked time.
            if (info.view?.type === "dayGridMonth") {
              openDayPopover(info.dateStr, info.jsEvent);
              return;
            }
            const start = info.allDay
              ? new Date(info.date.getFullYear(), info.date.getMonth(), info.date.getDate(), 9, 0)
              : info.date;
            const draft = newDraft(start, new Date(start.getTime() + 60 * 60_000));
            draft.all_day = false;
            openEditor(draft);
          },
          eventClick: (info: { event: { extendedProps?: { record?: SilkCalendarEvent } } }) => {
            const record = info.event.extendedProps?.record;
            if (record) openEditor(draftFromEvent(record));
          },
          eventDrop: persistMove,
          eventResize: persistMove,
        });

        calendarRef.current = calendar;
        calendar.render();
        setReady(true);
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "The calendar could not start.");
      }
    })();

    return () => {
      cancelled = true;
      calendar?.destroy();
      calendarRef.current = null;
    };
  }, [openEditor, openDayPopover, persistMove, applyPickupWeekLines]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refreshPending(), 0);
    const timer = window.setInterval(() => void refreshPending(), 60_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [refreshPending]);

  const saveEvent = useCallback(async () => {
    if (!editor || saving) return;

    setSaveError("");
    setSaving(true);
    try {
      const payload = eventPayload(editor);
      const result = editor.id
        ? await api<{ event: SilkCalendarEvent }>(`/api/silk-calendar/events/${editor.id}`, { method: "PATCH", body: JSON.stringify(payload) })
        : await api<{ event: SilkCalendarEvent }>("/api/silk-calendar/events", { method: "POST", body: JSON.stringify(payload) });

      const savedId = Number(result.event?.id || 0);
      if (!savedId) throw new Error("SILK did not receive a saved event ID from D1.");

      const verified = await api<{ event: SilkCalendarEvent }>(`/api/silk-calendar/events/${savedId}`);
      if (!verified.event?.id) throw new Error("SILK could not verify the saved event in D1.");

      setNotice(editor.id ? `${verified.event.title} updated and saved.` : `${verified.event.title} added and saved to SILK Calendar.`);
      setEditor(null);
      calendarRef.current?.unselect();
      refetch();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save the event.";
      setSaveError(message);
      setNotice(message);
    } finally {
      setSaving(false);
    }
  }, [editor, refetch, saving]);

  const removeEvent = async () => {
    if (!editor?.id) return;
    if (!window.confirm(`Delete “${editor.title}” from SILK Calendar?`)) return;
    setSaving(true);
    try {
      await api(`/api/silk-calendar/events/${editor.id}`, { method: "DELETE" });
      setEditor(null);
      setNotice("Event deleted.");
      refetch();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not delete the event.";
      setSaveError(message);
      setNotice(message);
    } finally {
      setSaving(false);
    }
  };

  const checkIn = async (calendarEvent: SilkCalendarEvent, completed: boolean) => {
    try {
      const result = await api<{ event: SilkCalendarEvent }>(`/api/silk-calendar/events/${calendarEvent.id}`, {
        method: "PATCH",
        body: JSON.stringify({ completion_status: completed ? "completed" : "not_completed" }),
      });
      if (!result.event?.id) throw new Error("SILK could not verify the check-in update.");
      setNotice(completed ? `${calendarEvent.title} marked complete.` : `${calendarEvent.title} marked not completed.`);
      refetch();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not save the check-in.");
    }
  };

  const pendingLabel = useMemo(() => pending.length === 1 ? "1 check-in waiting" : `${pending.length} check-ins waiting`, [pending.length]);

  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.brand}>
          <div className={styles.mark}>S</div>
          <div>
            <span className={styles.eyebrow}>SILK OS / PRIVATE CALENDAR</span>
            <h1>SILK Calendar</h1>
            {deviceZone ? <p style={{ fontSize: 13, color: "#b3afbf", margin: "6px 0 0" }}>Calendar time zone: {deviceZone}</p> : null}
          </div>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.secondary} onClick={() => window.location.assign("/")}>Back to SILK</button>
          <button className={styles.primary} onClick={() => openEditor(newDraft())}>+ New event</button>
        </div>
      </header>

      {profileZone && deviceZone && profileZone !== deviceZone ? <div className={styles.notice} role="status">Calendar is displaying device time ({deviceZone}), while SILK is configured for {profileZone}. Times and dates may differ from Overview; verify the time zone before editing or adding events.</div> : null}
      {notice ? <div className={styles.notice}>{notice}</div> : null}

      <div className={styles.layout}>
        <section className={styles.calendarCard}>
          {!ready ? <div className={styles.loading}>Loading your private calendar…</div> : null}
          <div ref={hostRef} className={styles.calendarHost} />
        </section>

        <aside className={styles.side}>
          <section className={styles.sideCard}>
            <span className={styles.eyebrow}>ACCOUNTABILITY</span>
            <h2>{pending.length ? pendingLabel : "Nothing waiting"}</h2>
            <p>When a workout or another tracked event ends, SILK asks whether you actually did it.</p>
            <div className={styles.checkins}>
              {pending.map((item) => (
                <article className={styles.checkin} key={item.id}>
                  <strong>{item.title} completed?</strong>
                  <small>{eventTime(item)}</small>
                  <div className={styles.checkinActions}>
                    <button className={styles.no} onClick={() => void checkIn(item, false)}>No</button>
                    <button className={styles.yes} onClick={() => void checkIn(item, true)}>Yes</button>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <section className={styles.sideCard}>
            <span className={styles.eyebrow}>OWNED BY SILK</span>
            <h2>Google is optional.</h2>
            <p>These events live in SILK&apos;s private D1 database. Google Calendar can become a sync source later instead of holding the whole system hostage.</p>
          </section>

          <section className={styles.sideCard}>
            <span className={styles.eyebrow}>CATEGORIES</span>
            <div className={styles.legend}>
              <span><i /> Work</span>
              <span><i /> Workout</span>
              <span><i /> School / study</span>
              <span><i /> Appointment</span>
              <span><i /> Personal</span>
            </div>
          </section>
        </aside>
      </div>

      {dayPopover ? (
        <div
          className={styles.dayPopoverBackdrop}
          onMouseDown={(event) => {
            if (event.currentTarget === event.target) closeDayPopover();
          }}
        >
          <div
            className={styles.dayPopover}
            style={{ left: dayPopover.left, top: dayPopover.top }}
            role="dialog"
            aria-label={`Events on ${dayPopover.dateStr}`}
          >
            <header className={styles.dayPopoverHeader}>
              <strong>
                {new Date(`${dayPopover.dateStr}T12:00:00`).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })}
              </strong>
              <button type="button" className={styles.dayPopoverClose} onClick={closeDayPopover} aria-label="Close">×</button>
            </header>
            <div className={styles.dayPopoverBody}>
              {dayEvents.length ? dayEvents.map((event) => (
                <button
                  key={event.id}
                  type="button"
                  className={`${styles.dayPopoverEvent} ${styles[popoverCategoryClass(event)]}`}
                  onClick={() => {
                    closeDayPopover();
                    openEditor(draftFromEvent(event));
                  }}
                >
                  <span className={styles.dayPopoverTime}>{popoverTime(event)}</span>
                  <span className={styles.dayPopoverTitle}>{event.title}</span>
                </button>
              )) : <p className={styles.dayPopoverEmpty}>No events this day.</p>}
            </div>
          </div>
        </div>
      ) : null}

      {editor ? (
        <div className={styles.modalBackdrop} onMouseDown={(event) => !saving && event.currentTarget === event.target && setEditor(null)}>
          <form
            className={styles.modal}
            onSubmit={(event) => {
              event.preventDefault();
              void saveEvent();
            }}
          >
            <header className={styles.modalHeader}>
              <div>
                <span className={styles.eyebrow}>{editor.id ? "EDIT EVENT" : "NEW EVENT"}</span>
                <h2>{editor.id ? editor.title || "Calendar event" : "Add to SILK"}</h2>
                {editor.id && editor.requires_completion ? <span className={styles.statusChip}>{editor.completion_status.replace("_", " ")}</span> : null}
              </div>
              <button type="button" className={styles.close} disabled={saving} onClick={() => setEditor(null)} aria-label="Close">×</button>
            </header>

            {saveError ? <div className={styles.notice} role="alert">{saveError}</div> : null}

            <div className={styles.formGrid}>
              <label className={`${styles.field} ${styles.fieldWide}`}>
                Event
                <input autoFocus value={editor.title} onChange={(event) => setEditor({ ...editor, title: event.target.value })} placeholder="ER shift, Full Body A, Anatomy review…" />
              </label>
              <label className={styles.field}>
                Start {deviceZone ? `(${deviceZone})` : ""}
                <input type="datetime-local" value={editor.start} onChange={(event) => setEditor({ ...editor, start: event.target.value })} />
              </label>
              <label className={styles.field}>
                End {deviceZone ? `(${deviceZone})` : ""}
                <input type="datetime-local" value={editor.end} onChange={(event) => setEditor({ ...editor, end: event.target.value })} />
              </label>
              <label className={styles.field}>
                Category
                <select value={editor.category} onChange={(event) => {
                  const category = event.target.value as Category;
                  setEditor({ ...editor, category, requires_completion: category === "workout" ? true : editor.requires_completion });
                }}>
                  <option value="personal">Personal</option>
                  <option value="work">Work</option>
                  <option value="school">School</option>
                  <option value="study">Study</option>
                  <option value="workout">Workout</option>
                  <option value="appointment">Appointment</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label className={styles.field}>
                Location
                <input value={editor.location} onChange={(event) => setEditor({ ...editor, location: event.target.value })} placeholder="Optional" />
              </label>
              <label className={`${styles.field} ${styles.fieldWide}`}>
                Notes
                <textarea value={editor.notes} onChange={(event) => setEditor({ ...editor, notes: event.target.value })} placeholder="Anything SILK should know about this block." />
              </label>
              <label className={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={editor.category === "workout" || editor.requires_completion}
                  disabled={editor.category === "workout"}
                  onChange={(event) => setEditor({ ...editor, requires_completion: event.target.checked })}
                />
                <span><strong>Ask me if I completed this.</strong><br />After the event ends, SILK will ask “{editor.title || "Event"} completed?” with Yes / No.</span>
              </label>
            </div>

            <div className={styles.modalActions}>
              {editor.id ? <button type="button" className={styles.danger} disabled={saving} onClick={() => void removeEvent()}>Delete</button> : <span />}
              <div>
                <button type="button" className={styles.secondary} disabled={saving} onClick={() => setEditor(null)}>Cancel</button>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={saving}
                  onClick={() => void saveEvent()}
                >
                  {saving ? "Saving…" : "Save event"}
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}
    </main>
  );
}