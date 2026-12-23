"use client";

import {
  AlertTriangle,
  BookOpen,
  Brain,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CloudSun,
  Dumbbell,
  FolderKanban,
  Home,
  Menu,
  MessageCircle,
  Mic,
  MoreHorizontal,
  Search,
  Send,
  Wallet,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./home-command.module.css";
import { buildHomeCommandModel } from "./home-command-model.js";

type BootstrapData = {
  today: {
    date: string;
    items: Array<Record<string, unknown>>;
    progress: { completed: number; total: number; percent: number };
    focus_minutes: number;
    deadlines: Array<{ id: number; name: string; due_at: number; priority: number }>;
    synced_at: number;
  };
  projects: Array<Record<string, unknown>>;
  study: Record<string, unknown>;
  workouts: Record<string, unknown>;
  health?: Record<string, unknown> | null;
  approvals: Array<Record<string, unknown>>;
  weather: {
    status: string;
    location: string;
    condition?: string;
    temperature?: number;
    unit?: string;
  };
  settings: { owner_name: string; assistant_name: string };
};

type Mode = {
  label: string;
  target: string | null;
  icon: typeof Home;
};

// The command center's orbit, unchanged from the home it replaces.
const MODES: Mode[] = [
  { label: "Overview", target: "Overview", icon: Home },
  { label: "Calendar", target: "Calendar", icon: CalendarDays },
  { label: "Fitness", target: "Workouts", icon: Dumbbell },
  { label: "Files", target: null, icon: FolderKanban },
  { label: "Memory", target: "Memory", icon: Brain },
  { label: "Projects", target: "Projects", icon: FolderKanban },
  { label: "Study", target: "Study", icon: BookOpen },
];

const PULSE_ICONS = {
  study: BookOpen,
  fitness: Dumbbell,
  schedule: Clock3,
  money: Wallet,
} as const;

const PULSE_TARGETS: Record<string, string | null> = {
  study: "Study",
  fitness: "Workouts",
  schedule: "Overview",
  money: null,
};

// Aurora's day-elapsed orb, transplanted whole at the owner's
// direction (Dec 19) — it replaces the WebGL core at the centre of
// the orbit. The construction is Aurora's own clock-face meter,
// lifted from the Aurora tracker: a 200-unit face, 60 minute ticks
// (every fifth — the hours — longer, wider and brighter), a gradient
// ring of radius 78 whose circumference is Aurora's exact 490.08845,
// and a two-circle glowing tip riding the ring's head. Only the
// elapsed fraction moves them; the math stays the model's dayElapsed.
const ORB_RING_CIRCUMFERENCE = 490.08845;
const ORB_TICKS = Array.from({ length: 60 }, (_, j) => ({
  key: j,
  length: j % 5 ? 3 : 5.5,
  opacity: j % 5 ? 0.42 : 0.77,
  width: j % 5 ? 1 : 1.45,
  rotate: j * 6,
}));

// Aurora's own duration format ("7h 12m"), used by the orb's title.
const orbDuration = (minutes: number) =>
  [minutes >= 60 ? `${Math.floor(minutes / 60)}h` : "", minutes % 60 ? `${minutes % 60}m` : ""]
    .filter(Boolean)
    .join(" ");

function findNavButton(label: string) {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".side-nav button"));
  return buttons.find((button) => button.textContent?.trim() === label) || null;
}

export default function HomeCommandBridge() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<Record<string, unknown>[]>([]);
  const [preview, setPreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [rotation, setRotation] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [quickReply, setQuickReply] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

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
    shell.classList.toggle("home-command-active", active);
    shell.classList.toggle("home-command-nav-open", active && drawerOpen);
    return () => {
      shell.classList.remove("home-command-active", "home-command-nav-open");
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
      const session = (await sessionResponse.json().catch(() => ({}))) as { configured?: boolean; authenticated?: boolean };
      if (!session.configured) {
        setPreview(true);
        setBootstrap(null);
        setCalendarEvents([]);
        return;
      }
      if (!session.authenticated) return;

      const now = Date.now();
      const calendarQuery = new URLSearchParams({
        from: new Date(now - 48 * 60 * 60_000).toISOString(),
        to: new Date(now + 48 * 60 * 60_000).toISOString(),
      });

      const [response, calendarResponse] = await Promise.all([
        fetch("/api/bootstrap", { credentials: "same-origin" }),
        fetch(`/api/silk-calendar/events?${calendarQuery}`, { credentials: "same-origin" }),
      ]);

      if (response.ok) {
        setBootstrap((await response.json()) as BootstrapData);
        setPreview(false);
      }

      if (calendarResponse.ok) {
        const calendarPayload = (await calendarResponse.json().catch(() => ({}))) as { events?: Record<string, unknown>[] };
        setCalendarEvents(Array.isArray(calendarPayload.events) ? calendarPayload.events : []);
      } else {
        setCalendarEvents([]);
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
    () => buildHomeCommandModel({ now: nowMs, bootstrap, calendarEvents }),
    [nowMs, bootstrap, calendarEvents],
  );

  const openView = useCallback((label: string) => {
    findNavButton(label)?.click();
  }, []);

  const spin = (direction: number) => setRotation((value) => value + direction * (360 / MODES.length));

  const runQuickChat = useCallback(async (text: string) => {
    if (!text.trim() || quickBusy) return;
    setQuickReply("");
    setSteps([]);
    setQuickBusy(true);

    if (preview) {
      window.setTimeout(() => {
        setSteps(["Routing request", "Checking your workspace"]);
        setQuickReply("This is the SILK Home preview. Once your private workspace is connected, quick chat can read your calendar, Today list, projects, study data, and other SILK context from here.");
        setQuickBusy(false);
      }, 420);
      return;
    }

    try {
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      if (!response.ok || !response.body) throw new Error("SILK could not open quick chat.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() || "";

        for (const frame of frames) {
          const event = frame.split("\n").find((line) => line.startsWith("event:"))?.slice(6).trim();
          const raw = frame.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim();
          if (!event || !raw) continue;
          const payload = JSON.parse(raw) as Record<string, unknown>;

          if (event === "activity") {
            const label = String(payload.label || "Working");
            setSteps((current) => current.includes(label) ? current : [...current, label].slice(-4));
          }
          if (event === "message") {
            setQuickReply(String(payload.reply || ""));
          }
          if (event === "error") throw new Error(String(payload.error || "SILK could not answer."));
        }
      }
      void load();
    } catch (error) {
      setQuickReply(error instanceof Error ? error.message : "SILK could not answer.");
    } finally {
      setQuickBusy(false);
    }
  }, [load, preview, quickBusy]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = prompt.trim();
    if (!text) return;
    setPrompt("");
    void runQuickChat(text);
  };

  const openFullChat = () => {
    const refresh = document.querySelector<HTMLButtonElement>(".top-actions .icon-button:last-child");
    refresh?.click();
    window.setTimeout(() => openView("Ask Silk"), 350);
  };

  if (!target || !active) return null;

  const { day } = model;

  const elapsedFraction = model.elapsed.fraction;
  // Aurora's orb title: the time left in the Toronto day, in Aurora's
  // duration format, from the same elapsed fraction.
  const orbTitle = `${orbDuration(Math.round((1 - elapsedFraction) * 1440))} left today`;

  const home = (
    <div className={styles.home} data-home-command-portal="true">
      {drawerOpen && <button className={styles.backdrop} aria-label="Close navigation" onClick={() => setDrawerOpen(false)} />}

      <div className={styles.band}>
        <button className={styles.menuButton} onClick={() => setDrawerOpen(true)} aria-label="Open SILK navigation">
          <Menu size={18} />
          <span>SILK</span>
        </button>
        <div className={styles.bandChips}>
          {model.weatherChip && (
            <span className={styles.bandChip}>
              <CloudSun size={13} /> {model.weatherChip}
            </span>
          )}
          {model.urgentChip && (
            <span className={`${styles.bandChip} ${styles.bandChipUrgent}`}>
              <AlertTriangle size={13} /> {model.urgentChip.label}
            </span>
          )}
        </div>
        <div className={styles.bandMeta}>
          <span>{model.dateLabel}</span>
          <span className={styles.online}><i /> SILK ONLINE</span>
        </div>
      </div>

      <section className={styles.hero}>
        <div className={styles.heroGrid}>
          <div className={styles.brief}>
            <span className={styles.kicker}>PERSONAL COMMAND CENTER</span>
            <h1>{model.greeting}, {model.owner}.</h1>
            {day.count > 0 ? (
              <>
                <p className={styles.countLine}>
                  You have <strong>{day.count} thing{day.count === 1 ? "" : "s"} that matter today</strong>.
                </p>
                {day.front && (
                  <p className={styles.queueLine}>{day.front.title} is at the front of the queue.</p>
                )}
              </>
            ) : (
              <p className={styles.countLine}>Nothing is on your calendar today. Your queue is clear — pick one meaningful thing before the day fills itself for you.</p>
            )}

            <div className={styles.dayList}>
              {day.rows.map((row) =>
                row.type === "free" ? (
                  <div key={row.key} className={styles.freeRow}>{row.label}</div>
                ) : (
                  <button
                    key={row.key}
                    className={`${styles.eventRow} ${row.past ? styles.eventPast : ""} ${row.isFront ? styles.eventNext : ""}`}
                    onClick={() => openView("Calendar")}
                    title="Open Calendar"
                  >
                    <div>
                      <strong>{row.title}</strong>
                      <small>{row.meta}</small>
                    </div>
                    {row.badge && <span className={styles.nextBadge}>{row.badge}</span>}
                  </button>
                ),
              )}
              {!day.rows.length && <p className={styles.dayEmpty}>No events today.</p>}
            </div>
          </div>

          <div className={styles.sideCol}>
            <div className={styles.orbitStage} aria-label="SILK mode carousel">
              <div className={styles.orbitHalo} />
              <div
                className={styles.dayOrb}
                role="img"
                aria-label={`${model.elapsed.percent}% of the day has passed`}
                title={orbTitle}
              >
                <svg className={styles.dayOrbFace} viewBox="0 0 200 200" aria-hidden="true">
                  <defs>
                    <linearGradient id="homeCommandRingGrad" x1="0" y1=".8" x2=".78" y2=".22">
                      <stop stopColor="#b096ff" />
                      <stop offset=".45" stopColor="#8badff" />
                      <stop offset="1" stopColor="#68f4d2" />
                    </linearGradient>
                  </defs>
                  <g>
                    {ORB_TICKS.map((tick) => (
                      <path
                        key={tick.key}
                        d={`M100 10v${tick.length}`}
                        stroke="#e3f6ff"
                        opacity={tick.opacity}
                        strokeWidth={tick.width}
                        transform={`rotate(${tick.rotate} 100 100)`}
                      />
                    ))}
                  </g>
                  <circle cx="100" cy="100" r="78" fill="none" stroke="#ffffff14" strokeWidth="6" />
                  <circle
                    className={styles.dayOrbRing}
                    cx="100"
                    cy="100"
                    r="78"
                    fill="none"
                    transform="rotate(-90 100 100)"
                    stroke="url(#homeCommandRingGrad)"
                    strokeWidth="6"
                    strokeLinecap="round"
                    strokeDasharray={ORB_RING_CIRCUMFERENCE}
                    strokeDashoffset={ORB_RING_CIRCUMFERENCE * (1 - elapsedFraction)}
                  />
                  <g className={styles.dayOrbTip} style={{ transform: `rotate(${elapsedFraction * 360}deg)` }}>
                    <circle cx="100" cy="22" r="6.3" fill="#dcfff9" />
                    <circle cx="100" cy="22" r="3.9" fill="#9fffee" />
                  </g>
                </svg>
                <div className={styles.dayOrbCaption}>
                  <strong>{model.elapsed.percent}%</strong>
                  <span>Day elapsed</span>
                </div>
              </div>
              {MODES.map((mode, index) => {
                const angle = (index / MODES.length) * Math.PI * 2 - Math.PI / 2 + rotation * Math.PI / 180;
                const x = 50 + Math.cos(angle) * 41;
                const y = 50 + Math.sin(angle) * 41;
                const Icon = mode.icon;
                return (
                  <button
                    key={mode.label}
                    className={`${styles.mode} ${mode.target ? "" : styles.modeFuture}`}
                    style={{ left: `${x}%`, top: `${y}%` }}
                    onClick={() => mode.target && openView(mode.target)}
                    title={mode.target ? `Open ${mode.label}` : `${mode.label} workspace is planned`}
                  >
                    <span><Icon size={17} /></span>
                    <small>{mode.label}</small>
                  </button>
                );
              })}
              <button className={`${styles.orbitControl} ${styles.orbitLeft}`} onClick={() => spin(-1)} aria-label="Rotate modes left"><ChevronLeft size={16} /></button>
              <button className={`${styles.orbitControl} ${styles.orbitRight}`} onClick={() => spin(1)} aria-label="Rotate modes right"><ChevronRight size={16} /></button>
            </div>

            <form className={styles.promptBar} onSubmit={submit}>
              <Search size={16} />
              <input value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Ask SILK anything…" aria-label="Quick chat with SILK" />
              <button type="button" className={styles.promptTool} aria-label="Voice input"><Mic size={16} /></button>
              <button className={styles.sendButton} disabled={!prompt.trim() || quickBusy} aria-label="Send to SILK">
                {quickBusy ? <span className={styles.spinner} /> : <Send size={15} />}
              </button>
            </form>

            {(quickBusy || steps.length > 0 || quickReply) && (
              <div className={styles.quickPanel}>
                <div className={styles.thoughtLine}>
                  <span className={quickBusy ? styles.thinkingDot : styles.doneDot} />
                  <strong>{quickBusy ? "SILK is working" : "SILK finished"}</strong>
                  <div className={styles.steps}>
                    {steps.map((step, index) => <span key={`${step}-${index}`}><Check size={12} /> {step}</span>)}
                  </div>
                </div>
                {quickReply && (
                  <div className={styles.quickReply}>
                    <p>{quickReply}</p>
                    <button onClick={openFullChat}>Continue in Chat <ChevronRight size={14} /></button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      <section className={styles.lower1}>
        <article className={styles.card}>
          <div className={styles.panelHead}>
            <div><span>TODAY</span><h2>Your day</h2></div>
            <button onClick={() => openView("Overview")}>Open Overview <ChevronRight size={14} /></button>
          </div>
          <div className={styles.dayBlocks}>
            <div className={styles.block}>
              <div className={styles.blockLabel}>TASKS{model.tasksTotal ? ` · ${model.tasksDone}/${model.tasksTotal} DONE` : ""}</div>
              <div className={styles.taskList}>
                {model.tasks.map((task) => (
                  <div key={task.id} className={`${styles.taskRow} ${task.done ? styles.taskDone : ""}`}>
                    <span>{task.done ? <Check size={11} /> : null}</span>
                    <div>
                      <strong>{task.title}</strong>
                      <small>{task.meta}</small>
                    </div>
                  </div>
                ))}
                {!model.tasks.length && <p className={styles.empty}>No tasks tracked today.</p>}
              </div>
            </div>
            <div className={styles.block}>
              <div className={styles.blockLabel}>SLEEP</div>
              <div className={styles.blockTitle}>{model.sleep.title}</div>
              <div className={styles.blockSub}>{model.sleep.sub}</div>
            </div>
            <div className={styles.block}>
              <div className={styles.blockLabel}>FITNESS</div>
              <div className={styles.blockTitle}>{model.fitness.title}</div>
              <div className={styles.blockSub}>{model.fitness.sub}</div>
            </div>
            <div className={styles.block}>
              <div className={styles.blockLabel}>STUDY</div>
              <div className={styles.blockTitle}>{model.studyBlock.title}</div>
              <div className={styles.blockSub}>{model.studyBlock.sub}</div>
            </div>
          </div>
        </article>

        <article className={styles.card}>
          <div className={styles.panelHead}>
            <div><span>PROJECTS</span><h2>Active work</h2></div>
          </div>
          <div className={styles.projectsScroll}>
            {model.projects.map((project) => (
              <div key={project.id} className={styles.projectRow}>
                <div className={styles.projectRowTop}>
                  <strong>{project.name}</strong>
                  <span>{project.done}/{project.total}</span>
                </div>
                <div className={styles.projectSub}>{project.open} open</div>
                <div className={styles.progress}><i style={{ width: `${project.percent}%` }} /></div>
              </div>
            ))}
            {!model.projects.length && <p className={styles.empty}>No active projects.</p>}
          </div>
        </article>
      </section>

      <section className={styles.lower2}>
        <article className={styles.card}>
          <div className={styles.panelHead}>
            <div><span>NEEDS</span></div>
            <span className={styles.panelState}>{model.needs.length ? `${model.needs.length} waiting` : "Nothing flagged"}</span>
          </div>
          {model.needs.length ? (
            <div className={styles.needsList}>
              {model.needs.map((need) => (
                <div key={need.id} className={styles.needRow}>
                  <strong>{need.summary}</strong>
                  {need.meta && <small>{need.meta}{need.risk ? ` · risk ${need.risk}` : ""}</small>}
                </div>
              ))}
            </div>
          ) : (
            <p className={styles.needsEmpty}>No extra needs flagged. Anything waiting on your yes shows up here.</p>
          )}
        </article>

        <article className={styles.card}>
          <div className={styles.panelHead}>
            <div><span>LIFE PULSE</span><h2>Right now</h2></div>
          </div>
          <div className={styles.pulseTiles}>
            {model.pulse.map((tile) => {
              const Icon = PULSE_ICONS[tile.key as keyof typeof PULSE_ICONS] || Clock3;
              const target = PULSE_TARGETS[tile.key];
              const content = (
                <>
                  <Icon size={14} />
                  <span>{tile.label} · <strong>{tile.status}</strong></span>
                  <i className={tile.tone === "warn" ? styles.warn : styles.ok} />
                </>
              );
              return target ? (
                <button key={tile.key} className={styles.pulseTile} onClick={() => openView(target)}>{content}</button>
              ) : (
                <span key={tile.key} className={styles.pulseTile}>{content}</span>
              );
            })}
          </div>
        </article>
      </section>

      <nav className={styles.mobileDock} aria-label="SILK quick navigation">
        <button className={styles.mobileActive}><Home size={18} /><span>Home</span></button>
        <button onClick={() => openView("Ask Silk")}><MessageCircle size={18} /><span>Chat</span></button>
        <button onClick={() => openView("Overview")}><Home size={18} /><span>Overview</span></button>
        <button onClick={() => openView("Calendar")}><CalendarDays size={18} /><span>Calendar</span></button>
        <button onClick={() => setDrawerOpen(true)}><MoreHorizontal size={18} /><span>More</span></button>
      </nav>

      {loading && <div className={styles.loadingBadge}>Syncing SILK…</div>}
    </div>
  );

  return createPortal(home, target);
}
