// SILK Home Command model (DR-012) — the command-center home view's data
// logic, rebuilt to the owner's element-by-element spec (Dec 19, 2026).
//
// Plain JS, no DOM and no fetches: the home-command bridge feeds it the
// raw payloads it already loads (/api/bootstrap, /api/silk-calendar/events)
// and renders what comes back. Keeping the derivation here means the
// tests import the shipped logic directly (the game-tier.js /
// overview-model.js pattern), and every number on the page — the day's
// event count, the countdown, the task tally — is computed, never
// hand-written.
//
// Honesty rules baked in:
// - The hero day list is STRICTLY chronological (the owner explicitly
//   overruled the calendar's work-first order for this list).
// - Sleep has no source in SILK (Apple Health is not connected), so the
//   Sleep block reports the connection state and nothing else — no
//   estimated hours anywhere.
// - The urgent chip is the nearest dated deadline the bootstrap already
//   computes (active projects with a due date, next 7 days). When there
//   is none, the chip does not render — nothing is invented to fill it.
// - The Money pulse tile is static text ("Freeze on", the owner's
//   standing spending freeze): SILK has no money data source, so the
//   tile claims no numbers.

export const HOME_COMMAND_TIME_ZONE = "America/Toronto";

const FREE_GAP_SECONDS = 60 * 60;

export function torontoDayKey(epochSeconds) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: HOME_COMMAND_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(Number(epochSeconds) * 1000));
  const byType = {};
  for (const part of parts) byType[part.type] = part.value;
  return `${byType.year}-${byType.month}-${byType.day}`;
}

// Epoch seconds of Toronto midnight for a YYYY-MM-DD Toronto date key.
// One offset pass is exact here: Toronto's DST jumps happen at 2 AM,
// never at midnight, so the offset measured at the UTC-midnight guess
// is the offset in force at Toronto midnight.
function torontoMidnightEpoch(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return 0;
  const guess = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: HOME_COMMAND_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(guess));
  const byType = {};
  for (const part of parts) byType[part.type] = part.value;
  const wallAsUtc = Date.UTC(
    Number(byType.year),
    Number(byType.month) - 1,
    Number(byType.day),
    Number(byType.hour),
    Number(byType.minute),
    Number(byType.second),
  );
  return (guess - (wallAsUtc - guess)) / 1000;
}

function nextDateKey(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return dateKey;
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  const pad = (value) => String(value).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

// The orb's day-elapsed gauge (the owner pointed at Aurora's ring on
// Dec 19 and put it "right THERE", on the orb): the fraction of the
// Toronto day already gone — wall-clock seconds since Toronto midnight
// over the day's 86,400. Aurora reads the same math (4:47 AM → 19%).
// Pure clock derivation: no source, nothing stored, nothing invented.
// The percent floors, so the readout matches Aurora's (19.9% → 19%).
export function dayElapsed(epochSeconds) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: HOME_COMMAND_TIME_ZONE,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(Number(epochSeconds) * 1000));
  const byType = {};
  for (const part of parts) byType[part.type] = part.value;
  const elapsedSeconds =
    (Number(byType.hour) % 24) * 3600 + Number(byType.minute) * 60 + Number(byType.second);
  const fraction = Math.min(1, Math.max(0, elapsedSeconds / 86400));
  return { fraction, percent: Math.floor(fraction * 100) };
}

export function torontoClock(epochSeconds) {
  return new Date(Number(epochSeconds) * 1000).toLocaleTimeString("en-US", {
    timeZone: HOME_COMMAND_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  });
}

function torontoDayLabel(epochSeconds) {
  return new Date(Number(epochSeconds) * 1000).toLocaleDateString("en-US", {
    timeZone: HOME_COMMAND_TIME_ZONE,
    month: "short",
    day: "numeric",
  });
}

function categoryLabel(value) {
  const text = String(value || "").replace(/[._-]+/g, " ").trim();
  return text ? text.replace(/\b\w/g, (letter) => letter.toUpperCase()) : "";
}

function durationLabel(minutes) {
  const value = Number(minutes || 0);
  if (!value) return "Flexible";
  if (value < 60) return `${value} min`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function countdownLabel(event, nowSeconds) {
  const now = Number(nowSeconds);
  if (Number(event.start_at) <= now) return "NEXT · happening now";
  const mins = Math.max(1, Math.round((Number(event.start_at) - now) / 60));
  if (mins < 60) return `NEXT · in ${mins}m`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest ? `NEXT · in ${hours}h ${rest}m` : `NEXT · in ${hours}h`;
}

// The hero day list. Events overlapping Toronto today, in strictly
// chronological order (start, then end, then title) — the calendar's
// work-first rule does NOT apply here, by the owner's explicit call.
// Free stretches of at least an hour that are still ahead appear as
// muted rows before the event that ends them; a stretch is only free
// when no event covers it (an in-progress or overlapping event pushes
// the coverage cursor to its end). All-day events render as rows but
// never consume the coverage cursor.
//
// Pickup-week markers (source "pickup-week:<sunday>", the coloured
// week bands) are calendar furniture, not events: they are excluded
// HERE, in the home layer only — no hero row, no share of the "things
// that matter" count, and they can never take the NEXT badge. The
// calendar reads the same feed and keeps them in full (the owner's
// call, Dec 19 2026).
export function buildDayRows(events, nowSeconds) {
  const now = Number(nowSeconds);
  const todayKey = torontoDayKey(now);
  const dayStart = torontoMidnightEpoch(todayKey);
  const dayEnd = torontoMidnightEpoch(nextDateKey(todayKey));

  const todays = (Array.isArray(events) ? events : [])
    .filter((event) => !String(event?.source || "").startsWith("pickup-week:"))
    .filter((event) => Number(event?.start_at) < dayEnd && Number(event?.end_at) > dayStart)
    .sort((a, b) => {
      if (Number(a.start_at) !== Number(b.start_at)) return Number(a.start_at) - Number(b.start_at);
      if (Number(a.end_at) !== Number(b.end_at)) return Number(a.end_at) - Number(b.end_at);
      return String(a.title || "").localeCompare(String(b.title || ""));
    });

  const rows = [];
  let cover = now;
  let front = null;

  for (const event of todays) {
    const start = Number(event.start_at);
    const end = Number(event.end_at);
    const past = end <= now;
    const isFront = !past && front === null;
    if (isFront) front = event;

    if (!past && !event.all_day && start - cover >= FREE_GAP_SECONDS) {
      rows.push({ type: "free", key: `free-${event.id}`, until: start, label: `Free until ${torontoClock(start)}` });
    }
    if (!past && !event.all_day) cover = Math.max(cover, end);

    const metaParts = [];
    const category = categoryLabel(event.category);
    if (category && String(event.category).toLowerCase() !== "other") metaParts.push(category);
    metaParts.push(event.all_day ? "All day" : `${torontoClock(start)}–${torontoClock(end)}`);
    if (event.location) metaParts.push(String(event.location));

    rows.push({
      type: "event",
      key: `event-${event.id}`,
      id: event.id,
      title: String(event.title || ""),
      meta: metaParts.join(" · "),
      past,
      isFront,
      badge: isFront ? countdownLabel(event, now) : null,
    });
  }

  return { rows, count: todays.length, front: front ? { id: front.id, title: String(front.title || "") } : null };
}

// The top band's weather chip, from the bootstrap's Open-Meteo summary.
// Null when the feed is not ready or carries no temperature — the chip
// hides rather than guessing.
export function weatherChipText(weather) {
  if (!weather || weather.status !== "ready") return null;
  if (weather.temperature === undefined || weather.temperature === null) return null;
  const city = String(weather.location || "").split(",")[0].trim() || "Local";
  const unit = weather.unit || "°C";
  const condition = String(weather.condition || "Weather");
  return `${city} · ${Math.round(Number(weather.temperature))}${unit} ${condition}`;
}

// The top band's urgent chip: the nearest upcoming dated deadline the
// bootstrap computes (active projects with due_at inside the next 7
// days, already sorted by due date). A deadline that fell due in the
// last few hours still counts as today's urgent item; anything older
// drops off. Null when there is no dated item — the chip hides.
export function pickUrgentChip(deadlines, nowSeconds) {
  const now = Number(nowSeconds);
  const todayKey = torontoDayKey(now);
  const list = (Array.isArray(deadlines) ? deadlines : [])
    .filter((deadline) => deadline?.name && Number(deadline.due_at) > now - 6 * 60 * 60)
    .sort((a, b) => Number(a.due_at) - Number(b.due_at));
  const deadline = list[0];
  if (!deadline) return null;
  const dueKey = torontoDayKey(deadline.due_at);
  const when =
    dueKey === todayKey
      ? "due today"
      : dueKey === nextDateKey(todayKey)
        ? "due tomorrow"
        : `due ${torontoDayLabel(deadline.due_at)}`;
  return { id: deadline.id, name: String(deadline.name), when, label: `${deadline.name} · ${when}` };
}

// Fitness block, from the bootstrap workout overview. There is no
// stored "next workout" in SILK; the honest derivations are: a session
// in progress names itself; otherwise his A/B rotation means the next
// session is the other letter of the most recent logged session — and
// when the latest session is not an A/B session, the block reports the
// last session instead of inventing a next one.
export function deriveFitness(workouts, health) {
  const active = workouts?.active || null;
  if (active) {
    return { title: String(active.name || "Workout in progress"), sub: "In session now" };
  }
  const recent = Array.isArray(workouts?.recent_sessions) ? workouts.recent_sessions : [];
  const last = recent.find((session) => session?.ended_at) || recent[0] || null;
  if (!last) return { title: "Nothing logged", sub: "No sessions in SILK yet" };
  const name = String(last.name || "Workout");
  const match = /workout\s*([ab])\b/i.exec(name) || /\b([ab])\s*(?:day|session)?$/i.exec(name.trim());
  const base = match
    ? { title: `Workout ${match[1].toUpperCase() === "A" ? "B" : "A"}`, sub: `Next up · last was ${name} · ${torontoDayLabel(last.started_at)}` }
    : { title: name, sub: `Last session · ${torontoDayLabel(last.started_at)}` };
  // Steps from the latest COMPLETE Apple Health day ride along in the
  // sub. Partial edge days (sync still catching up) never stand in for
  // a full day here.
  const stepsDay = health?.daily?.latest_complete || null;
  if (stepsDay && typeof stepsDay.step_count === "number" && stepsDay.step_count > 0) {
    const steps = `${Math.round(stepsDay.step_count).toLocaleString("en-US")} steps`;
    const dayLabel = torontoDayLabel(dateStringNoonEpoch(stepsDay.date));
    base.sub += base.sub.endsWith(dayLabel) ? ` · ${steps}` : ` · ${steps} ${dayLabel}`;
  }
  return base;
}

// The Sleep block reads the latest recorded night from Apple Health.
// "Last night" is the most recent session SILK actually has — the sub
// names its date rather than pretending it was yesterday.
export function deriveSleep(health) {
  const latest = health?.sleep?.latest || null;
  if (!latest || !latest.total_sec) {
    return { title: "Last night", sub: "Not connected yet — Apple Health isn't connected to SILK" };
  }
  const parts = [torontoDayLabel(latest.start_ts)];
  if (typeof latest.deep_sec === "number" && latest.deep_sec > 0) parts.push(`Deep ${sleepDurationLabel(latest.deep_sec)}`);
  if (typeof latest.rem_sec === "number" && latest.rem_sec > 0) parts.push(`REM ${sleepDurationLabel(latest.rem_sec)}`);
  if (typeof latest.efficiency === "number") parts.push(`${Math.round(latest.efficiency)}% efficiency`);
  return { title: sleepDurationLabel(latest.total_sec), sub: parts.join(" · ") };
}

function sleepDurationLabel(seconds) {
  const totalMinutes = Math.max(1, Math.round(Number(seconds || 0) / 60));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const rest = totalMinutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

// A health_daily date ("2026-12-19") at noon UTC is the same calendar
// day in Toronto, so its day label is safe to derive from the string.
function dateStringNoonEpoch(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  if (!match) return 0;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12) / 1000;
}

// Study block, from the bootstrap study overview: the weakest scored
// topic is the focus; with no scored topics, the latest session's
// recorded next step; with neither, SILK is caught up.
export function deriveStudy(study) {
  const weakest = Array.isArray(study?.weakest_topics) ? study.weakest_topics[0] : null;
  if (weakest?.topic) {
    const score = weakest.score === null || weakest.score === undefined ? null : Number(weakest.score);
    const attempts = Number(weakest.attempts || 0);
    const sub =
      score !== null
        ? `Weakest topic · ${score} avg${attempts ? ` over ${attempts} attempt${attempts === 1 ? "" : "s"}` : ""}`
        : "Weakest topic on record";
    return { title: String(weakest.topic), sub };
  }
  const latest = study?.latest || null;
  if (latest?.next_step) {
    return { title: String(latest.next_step), sub: `Next step · ${latest.subject || latest.course || "Study"}` };
  }
  if (latest?.subject) {
    return { title: String(latest.subject), sub: `Last session · ${torontoDayLabel(latest.studied_at)}` };
  }
  return { title: "Caught up", sub: "No weak topics on record" };
}

export function buildHomeCommandModel(input = {}) {
  const nowMs = Number(input.now ?? Date.now());
  const nowSeconds = Math.floor(nowMs / 1000);
  const bootstrap = input.bootstrap || null;
  const today = bootstrap?.today || null;
  const events = Array.isArray(input.calendarEvents) ? input.calendarEvents : [];

  const owner = String(bootstrap?.settings?.owner_name || "Jaedenn");
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: HOME_COMMAND_TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(
      new Date(nowMs),
    ),
  );
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const dateLabel = new Date(nowMs)
    .toLocaleDateString("en-US", { timeZone: HOME_COMMAND_TIME_ZONE, weekday: "long", month: "long", day: "numeric" })
    .toUpperCase();

  const day = buildDayRows(events, nowSeconds);

  // Your Day tasks: today's tracker items minus the calendar-synced
  // ones (events live in the hero now). Progress is computed over this
  // task set, so the block's "x/y done" describes the block itself.
  const taskItems = (Array.isArray(today?.items) ? today.items : []).filter(
    (item) => item && item.source_type !== "calendar" && item.status !== "skipped",
  );
  const tasksDone = taskItems.filter((item) => item.status === "done").length;
  const tasks = taskItems.slice(0, 6).map((item) => {
    const metaParts = [];
    const source = categoryLabel(item.source_type || item.kind || "task");
    if (source) metaParts.push(source);
    metaParts.push(durationLabel(item.duration_minutes));
    if (item.scheduled_at) metaParts.push(torontoClock(item.scheduled_at));
    return {
      id: item.id,
      title: String(item.title || ""),
      meta: metaParts.join(" · "),
      done: item.status === "done",
      doing: item.status === "doing",
    };
  });

  const fitness = deriveFitness(bootstrap?.workouts || null, bootstrap?.health || null);
  const studyBlock = deriveStudy(bootstrap?.study || null);

  const projects = (Array.isArray(bootstrap?.projects) ? bootstrap.projects : [])
    .filter((project) => project?.status === "active")
    .map((project) => {
      const total = Number(project.task_count || 0);
      const done = Number(project.done_tasks || 0);
      return {
        id: project.id,
        name: String(project.name || ""),
        done,
        total,
        open: Number(project.open_tasks || 0),
        percent: total ? Math.round((done / total) * 100) : 0,
      };
    });

  const needs = (Array.isArray(bootstrap?.approvals) ? bootstrap.approvals : [])
    .filter((approval) => approval?.status === "pending")
    .map((approval) => ({
      id: approval.id,
      summary: String(approval.summary || approval.action || approval.target || "Approval waiting"),
      meta: [categoryLabel(approval.provider), categoryLabel(approval.action), approval.target ? String(approval.target) : ""]
        .filter(Boolean)
        .join(" · "),
      risk: String(approval.risk_level || ""),
    }));

  const weakestTopic = bootstrap?.study?.weakest_topics?.[0]?.topic || null;
  const workouts = bootstrap?.workouts || null;
  const remainingToday = day.rows.filter((row) => row.type === "event" && !row.past).length;
  const focusMinutes = Number(today?.focus_minutes || 0);
  const pulse = [
    {
      key: "study",
      label: "Study",
      status: weakestTopic ? String(weakestTopic) : "Caught up",
      tone: weakestTopic ? "warn" : "ok",
    },
    {
      key: "fitness",
      label: "Fitness",
      status: workouts?.active ? "Active" : workouts?.recent_sessions?.length ? "Ready" : "Unlogged",
      tone: workouts?.active || workouts?.recent_sessions?.length ? "ok" : "warn",
    },
    {
      key: "schedule",
      label: "Schedule",
      status: remainingToday === 0 ? "Clear" : focusMinutes >= 120 ? "Flexible" : "Booked",
      tone: remainingToday === 0 || focusMinutes >= 120 ? "ok" : "warn",
    },
    // No money source exists in SILK; this tile is the owner's standing
    // spending-freeze state as static text and carries no numbers.
    { key: "money", label: "Money", status: "Freeze on", tone: "ok", static: true },
  ];

  return {
    owner,
    greeting,
    dateLabel,
    elapsed: dayElapsed(nowSeconds),
    weatherChip: weatherChipText(bootstrap?.weather || null),
    urgentChip: pickUrgentChip(today?.deadlines || [], nowSeconds),
    day,
    tasks,
    tasksDone,
    tasksTotal: taskItems.length,
    // Sleep reads the imported Apple Health nights (Dec 20, 2026).
    // With no night on record the block falls back to the connection
    // state, exactly as before the import existed.
    sleep: deriveSleep(bootstrap?.health || null),
    fitness,
    studyBlock,
    projects,
    needs,
    pulse,
  };
}
