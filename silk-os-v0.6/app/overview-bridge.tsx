"use client";

import {
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  CloudSun,
  Dumbbell,
  HeartPulse,
  Home,
  ListChecks,
  Menu,
  MessageCircle,
  Play,
  Radio,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./overview.module.css";
import {
  buildOverviewModel,
  CROSSWORD_CLUES,
  CROSSWORD_SOLUTION,
  STATUS_LABELS,
  STATUS_ORDER,
} from "./overview-model.js";

type BootstrapData = {
  today: {
    date: string;
    items: unknown[];
    progress: { completed: number; total: number; percent: number };
    deadlines: Array<{ id: number; name: string; due_at: number; priority: number }>;
    synced_at: number;
  };
  approvals: Array<{ id: number; status: string }>;
  weather: {
    status: string;
    location: string;
    condition?: string;
    temperature?: number;
    feels_like?: number;
    unit?: string;
  };
  settings: { owner_name: string; assistant_name: string };
};

type UsageData = {
  commands?: { ai_calls_avoided: number; llm_requests: number };
};

type SoundManifest = {
  packs?: Array<{ clips?: Array<{ enabled?: boolean }> }>;
};

type Filter = "all" | "needs-you" | "in-progress" | "watching" | "waiting";

const GROUP_ICONS = {
  calendar: CalendarDays,
  today: ListChecks,
  sound: Radio,
  athlete: HeartPulse,
} as const;

const GROUP_ACTIONS: Record<string, { label: string; view: string }> = {
  calendar: { label: "Open Calendar", view: "Calendar" },
  today: { label: "Open Today", view: "Today" },
  ai: { label: "Usage & cost", view: "Settings" },
  athlete: { label: "Open Workouts", view: "Workouts" },
};

function findNavButton(label: string) {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".side-nav button"));
  return buttons.find((button) => button.textContent?.trim() === label) || null;
}

export default function OverviewBridge() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<Record<string, unknown>[]>([]);
  const [usage, setUsage] = useState<UsageData | null>(null);
  const [soundManifest, setSoundManifest] = useState<SoundManifest | null>(null);
  const [preview, setPreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const cardsRef = useRef<HTMLDivElement | null>(null);

  const syncShell = useCallback(() => {
    const workspace = document.querySelector<HTMLElement>(".workspace-scroll");
    const title = document.querySelector<HTMLElement>(".topbar-title h1")?.textContent?.trim();
    setTarget(workspace);
    setActive(Boolean(workspace && title === "Overview"));
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(syncShell, 0);
    const observer = new MutationObserver(syncShell);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => {
      window.clearTimeout(initial);
      observer.disconnect();
    };
  }, [syncShell]);

  useEffect(() => {
    const shell = document.querySelector<HTMLElement>(".silk-shell");
    if (!shell) return;
    shell.classList.toggle("overview-active", active);
    shell.classList.toggle("overview-nav-open", active && drawerOpen);
    return () => {
      shell.classList.remove("overview-active", "overview-nav-open");
    };
  }, [active, drawerOpen]);

  useEffect(() => {
    const closeDrawer = (event: MouseEvent) => {
      const button = (event.target as HTMLElement | null)?.closest(".side-nav button");
      if (button) setDrawerOpen(false);
    };
    document.addEventListener("click", closeDrawer, true);
    return () => document.removeEventListener("click", closeDrawer, true);
  }, []);

  const load = useCallback(async () => {
    try {
      const sessionResponse = await fetch("/api/session", { credentials: "same-origin" });
      const session = (await sessionResponse.json().catch(() => ({}))) as {
        configured?: boolean;
        authenticated?: boolean;
      };
      if (!session.configured) {
        setPreview(true);
        setBootstrap(null);
        setCalendarEvents([]);
        setUsage(null);
      } else if (!session.authenticated) {
        return;
      } else {
        setPreview(false);
        const now = new Date();
        const from = new Date(now.getTime() - 24 * 60 * 60_000);
        const to = new Date(now.getTime() + 45 * 24 * 60 * 60_000);
        const calendarQuery = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
        const [bootstrapResponse, calendarResponse, usageResponse] = await Promise.all([
          fetch("/api/bootstrap", { credentials: "same-origin" }),
          fetch(`/api/silk-calendar/events?${calendarQuery}`, { credentials: "same-origin" }),
          fetch("/api/usage", { credentials: "same-origin" }),
        ]);
        if (bootstrapResponse.ok) setBootstrap((await bootstrapResponse.json()) as BootstrapData);
        if (calendarResponse.ok) {
          const payload = (await calendarResponse.json().catch(() => ({}))) as { events?: Record<string, unknown>[] };
          setCalendarEvents(Array.isArray(payload.events) ? payload.events : []);
        }
        if (usageResponse.ok) setUsage((await usageResponse.json().catch(() => null)) as UsageData | null);
      }
      const manifestResponse = await fetch("/sounds/manifest.json", { credentials: "same-origin" }).catch(() => null);
      if (manifestResponse?.ok) {
        setSoundManifest((await manifestResponse.json().catch(() => null)) as SoundManifest | null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const model = useMemo(
    () =>
      buildOverviewModel({
        now: nowMs,
        bootstrap,
        calendarEvents,
        usage,
        soundManifest,
        preview,
      }),
    [nowMs, bootstrap, calendarEvents, usage, soundManifest, preview],
  );

  const openView = useCallback((label: string) => {
    findNavButton(label)?.click();
  }, []);

  const reviewNeedsYou = useCallback(() => {
    setFilter("needs-you");
    requestAnimationFrame(() => {
      cardsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, []);

  if (!target || !active) return null;

  const queryText = query.trim().toLowerCase();
  const filtering = filter !== "all" || queryText.length > 0;
  const visibleGroups = model.groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (filter !== "all" && item.status !== filter) return false;
        if (!queryText) return true;
        return `${group.title} ${item.headline} ${item.summary}`.toLowerCase().includes(queryText);
      }),
    }))
    .filter((group) => !filtering || group.items.length > 0);

  const overview = (
    <div className={styles.overview} data-silk-overview-portal="true">
      {drawerOpen && (
        <button className={styles.backdrop} aria-label="Close navigation" onClick={() => setDrawerOpen(false)} />
      )}

      <div className={styles.page}>
        <div className={styles.topbar}>
          <button className={styles.menuButton} onClick={() => setDrawerOpen(true)} aria-label="Open SILK navigation">
            <Menu size={18} />
            <span>SILK</span>
          </button>
          <button className={styles.customize} onClick={() => openView("Settings")}>
            <Settings size={14} /> Customize
          </button>
        </div>

        <header className={styles.head}>
          <span className={styles.eyebrow}>{model.eyebrow}</span>
          <h1>SILK</h1>
          <p className={styles.subtitle}>everything SILK is doing for you today</p>
          <span className={styles.updated}>
            <Clock3 size={12} /> {model.updatedLabel}
          </span>
        </header>

        <div className={styles.layout}>
          <div className={styles.main}>
            <h2 className={styles.mainTitle}>Here&rsquo;s what I&rsquo;m doing</h2>
            <p className={styles.countLine}>
              {model.counts.all} thing{model.counts.all === 1 ? "" : "s"} I&rsquo;m keeping track of for you.
            </p>

            {model.attention.count > 0 && (
              <section className={styles.banner} aria-label="Needs your attention">
                <div>
                  <strong>
                    {model.attention.count} thing{model.attention.count === 1 ? "" : "s"} need your attention
                  </strong>
                  <span>
                    {model.attention.headlines.slice(0, 2).join(" · ")}
                    {model.attention.count > 2 ? ` · +${model.attention.count - 2} more` : ""}
                  </span>
                </div>
                <button onClick={reviewNeedsYou}>Review {model.attention.count} →</button>
              </section>
            )}

            <div className={styles.filterRow}>
              <button
                className={filter === "all" ? styles.pillActive : styles.pill}
                onClick={() => setFilter("all")}
              >
                All {model.counts.all}
              </button>
              {STATUS_ORDER.map((status) => (
                <button
                  key={status}
                  className={filter === status ? styles.pillActive : styles.pill}
                  onClick={() => setFilter(status)}
                >
                  {STATUS_LABELS[status]} {model.counts[status]}
                </button>
              ))}
              {searchOpen ? (
                <span className={styles.searchBox}>
                  <Search size={14} />
                  <input
                    autoFocus
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Find something I'm tracking…"
                    aria-label="Find something I'm tracking"
                  />
                  <button
                    aria-label="Close search"
                    onClick={() => {
                      setSearchOpen(false);
                      setQuery("");
                    }}
                  >
                    <X size={14} />
                  </button>
                </span>
              ) : (
                <button className={styles.searchButton} aria-label="Search" onClick={() => setSearchOpen(true)}>
                  <Search size={15} />
                </button>
              )}
            </div>

            <div className={styles.cards} ref={cardsRef}>
              {visibleGroups.map((group) => {
                const Icon = GROUP_ICONS[group.icon as keyof typeof GROUP_ICONS] || Sparkles;
                const action = GROUP_ACTIONS[group.id];
                return (
                  <article key={group.id} className={styles.card}>
                    <header className={styles.cardHead}>
                      <span className={`${styles.groupIcon} ${styles[`tone-${group.id}`] || ""}`}>
                        <Icon size={16} />
                      </span>
                      <h3>{group.title}</h3>
                      <span className={styles.countPill}>{group.items.length}</span>
                      {action && (
                        <button className={styles.cardAction} onClick={() => openView(action.view)}>
                          {action.label} <ChevronRight size={13} />
                        </button>
                      )}
                    </header>
                    <div>
                      {group.items.map((item) => (
                        <div key={item.id} className={styles.item}>
                          <div className={styles.itemMain}>
                            <strong>{item.headline}</strong>
                            <span className={styles.itemSummary}>{item.summary}</span>
                            <small className={styles.itemDate}>{item.dateLabel}</small>
                          </div>
                          <span className={`${styles.statusPill} ${styles[`status-${item.status}`] || ""}`}>
                            {STATUS_LABELS[item.status as keyof typeof STATUS_LABELS] || item.status}
                          </span>
                        </div>
                      ))}
                      {!group.items.length && <p className={styles.empty}>Nothing here right now.</p>}
                    </div>
                  </article>
                );
              })}
              {filtering && !visibleGroups.length && (
                <p className={styles.empty}>Nothing matches that filter.</p>
              )}
            </div>

            <div className={styles.glanceRow}>
              <span className={styles.glanceChip}>
                <CloudSun size={15} />
                <span>
                  <strong>Today at a glance</strong> · {model.glance.text}
                </span>
              </span>
            </div>
          </div>

          <aside className={styles.rail}>
            <section className={styles.railCard}>
              <h3>For you</h3>
              <div>
                {model.forYou.map((note, index) => (
                  <p key={index} className={styles.note}>
                    {note}
                  </p>
                ))}
              </div>
            </section>

            <section className={styles.railCard}>
              <h3>Coming up</h3>
              <div>
                {model.comingUp.length ? (
                  model.comingUp.map((event) => (
                    <div key={event.id} className={styles.comingRow}>
                      <span className={`${styles.dateTile} ${event.isToday ? styles.dateTileToday : ""}`}>
                        <small>{event.weekday}</small>
                        <strong>{event.dayNumber}</strong>
                      </span>
                      <span className={styles.comingText}>
                        <strong>{event.title}</strong>
                        <small>
                          {event.whenLabel}
                          {event.location ? ` · ${event.location}` : ""}
                        </small>
                      </span>
                    </div>
                  ))
                ) : (
                  <p className={styles.empty}>No events listed for the days ahead.</p>
                )}
              </div>
            </section>

            <section className={styles.railCard}>
              <h3>Shared with you</h3>
              <p className={styles.sharedPlaceholder}>Spaces shared with you can appear here.</p>
            </section>

            <CrosswordCard />
          </aside>
        </div>

        <footer className={styles.footer}>
          <span>
            <Sparkles size={13} /> Built for Jaedenn
          </span>
          <span>A snapshot of your day · Live from your SILK workspace</span>
        </footer>
      </div>

      <nav className={styles.mobileDock} aria-label="SILK quick navigation">
        <button className={styles.mobileActive}>
          <Home size={18} />
          <span>Home</span>
        </button>
        <button onClick={() => openView("Ask Silk")}>
          <MessageCircle size={18} />
          <span>Chat</span>
        </button>
        <button onClick={() => openView("Today")}>
          <ListChecks size={18} />
          <span>Today</span>
        </button>
        <button onClick={() => openView("Calendar")}>
          <CalendarDays size={18} />
          <span>Calendar</span>
        </button>
        <button onClick={() => setDrawerOpen(true)}>
          <Menu size={18} />
          <span>More</span>
        </button>
      </nav>

      {loading && <div className={styles.loadingBadge}>Syncing SILK…</div>}
    </div>
  );

  return createPortal(overview, target);
}

function CrosswordCard() {
  const [playing, setPlaying] = useState(false);
  const [entries, setEntries] = useState<string[][]>(() =>
    CROSSWORD_SOLUTION.map((row) => row.split("").map(() => "")),
  );
  const [checked, setChecked] = useState(false);

  const setCell = (row: number, col: number, value: string) => {
    const letter = value.replace(/[^a-zA-Z]/g, "").slice(-1).toUpperCase();
    setEntries((current) => current.map((r, ri) => r.map((c, ci) => (ri === row && ci === col ? letter : c))));
    setChecked(false);
  };

  const cellClass = (row: number, col: number) => {
    if (!playing) return styles.cwCell;
    if (!checked || !entries[row][col]) return `${styles.cwCell} ${styles.cwInputCell}`;
    return entries[row][col] === CROSSWORD_SOLUTION[row][col]
      ? `${styles.cwCell} ${styles.cwInputCell} ${styles.cwRight}`
      : `${styles.cwCell} ${styles.cwInputCell} ${styles.cwWrong}`;
  };

  return (
    <section className={`${styles.railCard} ${styles.pauseCard}`}>
      <h3>A small pause</h3>
      <p className={styles.pauseMeta}>4 × 4 · A minute for you</p>
      <div className={styles.cwGrid} role="grid" aria-label="Mini crossword">
        {CROSSWORD_SOLUTION.map((row, ri) =>
          row.split("").map((letter, ci) =>
            playing ? (
              <input
                key={`${ri}-${ci}`}
                className={cellClass(ri, ci)}
                value={entries[ri][ci]}
                onChange={(event) => setCell(ri, ci, event.target.value)}
                maxLength={1}
                aria-label={`Row ${ri + 1}, column ${ci + 1}`}
              />
            ) : (
              <span key={`${ri}-${ci}`} className={cellClass(ri, ci)}>
                {letter}
              </span>
            ),
          ),
        )}
      </div>
      {playing ? (
        <>
          <div className={styles.cwClues}>
            <div>
              <strong>Across</strong>
              {CROSSWORD_CLUES.across.map((clue) => (
                <span key={`a-${clue.number}`}>
                  {clue.number}. {clue.clue}
                </span>
              ))}
            </div>
            <div>
              <strong>Down</strong>
              {CROSSWORD_CLUES.down.map((clue) => (
                <span key={`d-${clue.number}`}>
                  {clue.number}. {clue.clue}
                </span>
              ))}
            </div>
          </div>
          <div className={styles.cwActions}>
            <button className={styles.cwPrimary} onClick={() => setChecked(true)}>
              <Check size={13} /> Check
            </button>
            <button
              className={styles.cwQuiet}
              onClick={() => {
                setEntries(CROSSWORD_SOLUTION.map((row) => row.split("").map(() => "")));
                setChecked(false);
              }}
            >
              <RotateCcw size={13} /> Clear
            </button>
            <button className={styles.cwQuiet} onClick={() => setPlaying(false)}>
              Done
            </button>
          </div>
        </>
      ) : (
        <button className={styles.cwPlay} onClick={() => setPlaying(true)}>
          <Play size={13} /> Play
        </button>
      )}
      <span className={styles.pauseHint}>
        <Dumbbell size={12} /> It counts as recovery.
      </span>
    </section>
  );
}
