// SILK Overview model (DR-011) — the Dash-layout home view's data logic.
//
// Plain JS, no DOM and no fetches: the overview bridge feeds it the raw
// payloads it already loads (/api/bootstrap, /api/silk-calendar/events,
// /api/usage, /sounds/manifest.json) and renders what comes back. Keeping
// the derivation here means the tests import the shipped logic directly
// (the game-tier.js pattern), and every number on the page — counts,
// banner, coming-up order — is computed, never hand-written.
//
// Honesty rules baked in:
// - Group titles are data on every group (the Muse Dash renders its
//   group cards without titles because its data and renderer disagree on
//   a field name; this model cannot produce an untitled group).
// - Live items appear only when their source payload exists. Module-state
//   items (deploys, placeholders, pending owner decisions) are static but
//   accurate, and say so in their summaries.
// - No health numbers exist here: SILK has no Apple Health source, so the
//   Athlete card reports connection state and the pending owner pick only.

export const OVERVIEW_TIME_ZONE = "America/Toronto";

export const STATUS_LABELS = {
  "needs-you": "Needs you",
  "in-progress": "In progress",
  watching: "Watching",
  waiting: "Waiting",
};

export const STATUS_ORDER = ["needs-you", "in-progress", "watching", "waiting"];

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function torontoDayKey(epochSeconds) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: OVERVIEW_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(Number(epochSeconds) * 1000));
  const byType = {};
  for (const part of parts) byType[part.type] = part.value;
  return `${byType.year}-${byType.month}-${byType.day}`;
}

function torontoTimeLabel(epochSeconds) {
  return new Date(Number(epochSeconds) * 1000).toLocaleTimeString("en-US", {
    timeZone: OVERVIEW_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  });
}

function torontoDayLabel(epochSeconds) {
  return new Date(Number(epochSeconds) * 1000).toLocaleDateString("en-US", {
    timeZone: OVERVIEW_TIME_ZONE,
    month: "short",
    day: "numeric",
  });
}

function dateKeyLabel(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) return "";
  return `${MONTHS_SHORT[Number(match[2]) - 1]} ${Number(match[3])}`;
}

// Coming-up order (round 6 semantics, mirrored from the calendar's
// compareCalendarEvents): chronological by Toronto day; within a day,
// work-category events first however late they start, then start time,
// then longer duration, then all-day, then title.
export function compareComingUp(a, b) {
  const dayA = torontoDayKey(a.start_at);
  const dayB = torontoDayKey(b.start_at);
  if (dayA !== dayB) return dayA < dayB ? -1 : 1;
  const rankA = a.category === "work" ? 0 : 1;
  const rankB = b.category === "work" ? 0 : 1;
  if (rankA !== rankB) return rankA - rankB;
  if (Number(a.start_at) !== Number(b.start_at)) return Number(a.start_at) - Number(b.start_at);
  const durationA = Number(a.end_at) - Number(a.start_at);
  const durationB = Number(b.end_at) - Number(b.start_at);
  if (durationA !== durationB) return durationB - durationA;
  const allDayA = a.all_day ? 0 : 1;
  const allDayB = b.all_day ? 0 : 1;
  if (allDayA !== allDayB) return allDayA - allDayB;
  return String(a.title || "").localeCompare(String(b.title || ""));
}

export function selectComingUp(events, nowSeconds, limit = 6) {
  const now = Number(nowSeconds);
  const todayKey = torontoDayKey(now);
  return (Array.isArray(events) ? events : [])
    .filter((event) => Number(event?.end_at) >= now)
    .sort(compareComingUp)
    .slice(0, limit)
    .map((event) => {
      const dayKey = torontoDayKey(event.start_at);
      const isToday = dayKey === todayKey;
      const timeLabel = event.all_day
        ? "All day"
        : `${torontoTimeLabel(event.start_at)} – ${torontoTimeLabel(event.end_at)}`;
      return {
        id: event.id,
        title: event.title,
        category: event.category || "",
        location: event.location || "",
        dayKey,
        isToday,
        weekday: new Date(Number(event.start_at) * 1000)
          .toLocaleDateString("en-US", { timeZone: OVERVIEW_TIME_ZONE, weekday: "short" })
          .toUpperCase(),
        dayNumber: new Date(Number(event.start_at) * 1000).toLocaleDateString("en-US", {
          timeZone: OVERVIEW_TIME_ZONE,
          day: "numeric",
        }),
        timeLabel,
        whenLabel: isToday ? timeLabel : `${torontoDayLabel(event.start_at)} · ${timeLabel}`,
      };
    });
}

function countEventsInNextDays(events, nowSeconds, days) {
  const now = Number(nowSeconds);
  const horizon = now + days * 24 * 60 * 60;
  return (Array.isArray(events) ? events : []).filter(
    (event) => Number(event?.end_at) >= now && Number(event?.start_at) <= horizon,
  ).length;
}

export function buildOverviewModel(input = {}) {
  const nowMs = Number(input.now ?? Date.now());
  const nowSeconds = Math.floor(nowMs / 1000);
  const bootstrap = input.bootstrap || null;
  const today = bootstrap?.today || null;
  const events = Array.isArray(input.calendarEvents) ? input.calendarEvents : [];
  const usage = input.usage || null;
  const manifest = input.soundManifest || null;

  const pendingApprovals = (bootstrap?.approvals || []).filter((item) => item?.status === "pending").length;

  // --- Calendar ------------------------------------------------------------
  const calendarItems = [
    {
      id: "cal-popover-verdict",
      headline: "Day popover verdict",
      summary: "Rounds 4–7 are live; the day popover's own pixels on your Neo are the last gate.",
      status: "needs-you",
      dateLabel: "Dec 18",
    },
    {
      id: "cal-game-colours",
      headline: "Game colours live",
      summary: "All games grey; CFP games and ranked bowls gold (build #157).",
      status: "watching",
      dateLabel: "Dec 18",
    },
    {
      id: "cal-work-first",
      headline: "Work shifts lead every day",
      summary: "Shifts sort first in Month, List and the day popover, however late they start.",
      status: "watching",
      dateLabel: "Dec 18",
    },
  ];
  if (events.length) {
    const count30 = countEventsInNextDays(events, nowSeconds, 30);
    calendarItems.push({
      id: "cal-next-30",
      headline: `${count30} event${count30 === 1 ? "" : "s"} in the next 30 days`,
      summary: "Mirrored from the wall calendar into SILK's own calendar.",
      status: "watching",
      dateLabel: "Live",
    });
  }

  // --- Today & brief ---------------------------------------------------------
  const todayItems = [];
  if (today?.progress) {
    const { completed, total } = today.progress;
    todayItems.push(
      total > 0
        ? {
            id: "today-progress",
            headline: `Today: ${completed} of ${total} tracked items complete`,
            summary: "Today and the morning brief read SILK's own calendar — one source.",
            status: "in-progress",
            dateLabel: dateKeyLabel(today.date) || "Today",
          }
        : {
            id: "today-progress",
            headline: "Nothing tracked yet today",
            summary: "Today and the morning brief read SILK's own calendar — one source.",
            status: "watching",
            dateLabel: dateKeyLabel(today.date) || "Today",
          },
    );
  }
  todayItems.push(
    {
      id: "today-brief-sync",
      headline: "Brief syncs from SILK's calendar",
      summary: "The Google path is retired for Today; the SILK calendar is the single source.",
      status: "watching",
      dateLabel: "Dec 17",
    },
    {
      id: "today-ai-off-run",
      headline: "AI-off acceptance run",
      summary: "Flip SILK_LLM_DISABLED and run the five commands — Milestone 1's acceptance, still to be run.",
      status: "waiting",
      dateLabel: "No date set",
    },
  );

  // --- AI & sound ------------------------------------------------------------
  const aiItems = [];
  if (usage?.commands) {
    const avoided = Number(usage.commands.ai_calls_avoided || 0);
    const llmRequests = Number(usage.commands.llm_requests || 0);
    aiItems.push({
      id: "ai-calls-avoided",
      headline: `${avoided} AI call${avoided === 1 ? "" : "s"} avoided`,
      summary: `Deterministic commands resolved without the model · ${llmRequests} AI request${llmRequests === 1 ? "" : "s"} logged.`,
      status: "watching",
      dateLabel: "Live",
    });
  }
  aiItems.push({
    id: "ai-usage-dashboard",
    headline: "API usage dashboard",
    summary: "Spend cap, limits and the avoided counter on one page — directed Dec 16, not built yet.",
    status: "in-progress",
    dateLabel: "No date set",
  });
  const clips = (manifest?.packs || []).flatMap((pack) => pack?.clips || []);
  if (clips.length) {
    const enabled = clips.filter((clip) => clip?.enabled).length;
    aiItems.push({
      id: "ai-soundboard",
      headline: enabled ? `${enabled} of ${clips.length} soundboard clips live` : "Soundboard clips are placeholders",
      summary: `${enabled} of ${clips.length} clips enabled — no audio assets recorded yet.`,
      status: "waiting",
      dateLabel: "No date set",
    });
  } else {
    aiItems.push({
      id: "ai-soundboard",
      headline: "Soundboard clips are placeholders",
      summary: "All five clips are disabled placeholders — no audio recorded yet.",
      status: "waiting",
      dateLabel: "No date set",
    });
  }

  // --- Athlete ---------------------------------------------------------------
  const athleteItems = [
    {
      id: "athlete-pick",
      headline: "Athlete view — pick a shape",
      summary: "Readiness panel on Today, a separate Athlete view, or look only — your call (Dec 18).",
      status: "needs-you",
      dateLabel: "Dec 18",
    },
    {
      id: "athlete-health",
      headline: "Apple Health not connected",
      summary: "No sleep, HRV or workout data flows into SILK — nothing here is estimated.",
      status: "waiting",
      dateLabel: "No date set",
    },
    {
      id: "athlete-triathlon",
      headline: "Triathlon — May/June 2027",
      summary: "The goal block lives here once the Athlete view exists.",
      status: "watching",
      dateLabel: "2027",
    },
  ];

  const groups = [
    { id: "calendar", title: "Calendar", icon: "calendar", items: calendarItems },
    { id: "today", title: "Today & brief", icon: "today", items: todayItems },
    { id: "ai", title: "AI & sound", icon: "sound", items: aiItems },
    { id: "athlete", title: "Athlete", icon: "athlete", items: athleteItems },
  ];

  const counts = { all: 0, "needs-you": 0, "in-progress": 0, watching: 0, waiting: 0 };
  for (const group of groups) {
    for (const item of group.items) {
      counts.all += 1;
      if (counts[item.status] !== undefined) counts[item.status] += 1;
    }
  }

  const needsYouHeadlines = groups
    .flatMap((group) => group.items)
    .filter((item) => item.status === "needs-you")
    .map((item) => item.headline);

  // --- For you ---------------------------------------------------------------
  const forYou = [];
  if (pendingApprovals > 0) {
    forYou.push(`${pendingApprovals} approval${pendingApprovals === 1 ? "" : "s"} waiting for your decision.`);
  }
  const deadline = today?.deadlines?.[0];
  if (deadline?.name) {
    forYou.push(`Nearest deadline: ${deadline.name}${deadline.due_at ? ` — ${torontoDayLabel(deadline.due_at)}` : ""}.`);
  }
  forYou.push("Calendar rounds 4–7 are live; your Neo verdict on the day popover is the last open gate.");
  forYou.push("Athlete view is waiting on your pick — nothing health-related gets built until you choose.");
  if (forYou.length < 3) {
    forYou.push("All SILK work is committed locally on the rendering-fix branch; nothing is pushed to GitHub.");
  }

  // --- Today at a glance -------------------------------------------------------
  const comingUp = selectComingUp(events, nowSeconds, 6);
  const weather = bootstrap?.weather || null;
  let glance;
  if (weather?.status === "ready" && weather.temperature !== undefined && weather.temperature !== null) {
    const unit = weather.unit || "°C";
    const city = String(weather.location || "").split(",")[0].trim() || "Local";
    const condition = String(weather.condition || "Weather").toLowerCase();
    const feels =
      weather.feels_like !== undefined && weather.feels_like !== null
        ? `, feels like ${Math.round(Number(weather.feels_like))}${unit}`
        : "";
    glance = { kind: "weather", text: `${city}: ${Math.round(Number(weather.temperature))}${unit}, ${condition}${feels}` };
  } else if (comingUp.length) {
    glance = { kind: "next", text: `Next up: ${comingUp[0].title} · ${comingUp[0].whenLabel}` };
  } else {
    glance = { kind: "none", text: "Nothing else is on the calendar." };
  }

  const updatedEpoch = Number(today?.synced_at) || nowSeconds;
  const updatedLabel = `Updated ${new Date(updatedEpoch * 1000).toLocaleString("en-US", {
    timeZone: OVERVIEW_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  })}`;
  const eyebrow = new Date(nowMs)
    .toLocaleDateString("en-US", {
      timeZone: OVERVIEW_TIME_ZONE,
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    })
    .toUpperCase();

  return {
    eyebrow,
    updatedLabel,
    groups,
    counts,
    attention: { count: counts["needs-you"], headlines: needsYouHeadlines },
    glance,
    comingUp,
    forYou: forYou.slice(0, 4),
    pendingApprovals,
  };
}

// The Dash's 4×4 mini-crossword word square, ported as data so the Play
// mode and the tests share one source of truth.
export const CROSSWORD_SOLUTION = ["CARD", "AREA", "REAL", "DALE"];
export const CROSSWORD_CLUES = {
  across: [
    { number: 1, answer: "CARD", clue: "Each tracker group lives on one" },
    { number: 2, answer: "AREA", clue: "A category's home turf" },
    { number: 3, answer: "REAL", clue: "Genuine — not a placeholder" },
    { number: 4, answer: "DALE", clue: "A small valley" },
  ],
  down: [
    { number: 1, answer: "CARD", clue: "The square's first word, both ways" },
    { number: 2, answer: "AREA", clue: "A zone or region" },
    { number: 3, answer: "REAL", clue: "Actually existing" },
    { number: 4, answer: "DALE", clue: "Valley's smaller cousin" },
  ],
};
