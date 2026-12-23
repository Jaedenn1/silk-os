// SILK soundboard (Milestone 1, DR-004 item 4) — plumbing only.
//
// No audio assets exist in this repository yet (audit finding: zero audio
// files at HEAD). This module ships the manifest format, the clip-selection
// rules, and the settings plumbing so that real clips can be dropped in
// later without touching the command registry. Every clip in the built-in
// pack is a clearly-marked placeholder with `enabled: false` and an empty
// `src`, so resolveSound() returns null for everything until the owner
// records or generates original clips and enables them. No audio is
// fabricated, and no third-party/movie audio is included (§17 licensing
// rule: original or appropriately licensed assets only).
//
// Manifest format (mirrored as data in public/sounds/manifest.json):
//   pack:  { id, name, clips: [clip] }
//   clip:  {
//     id:         stable clip id referenced by the command registry,
//     kind:       "success" | "failure" — a success clip may only ever be
//                 selected for a verified-success outcome (enforced in
//                 resolveSound, not by convention),
//     event:      human-readable trigger description,
//     src:        path the clip will be served from once recorded
//                 ("/sounds/<pack-id>/<file>"),
//     enabled:    false for placeholders; true only when a real asset
//                 exists at src,
//     provenance: where the audio came from (owner-recorded / generated /
//                 licensed) — required before enabling,
//     variants:   alternate takes of the same clip (may be empty),
//   }
//
// Settings (read from the existing settings table when present; no sound
// settings existed before this milestone, so defaults apply):
//   sound_enabled      "true" | "false"   (default "true")
//   sound_muted        "true" | "false"   (default "false")
//   sound_quiet_start  "HH:MM" Toronto local, "" disables quiet hours
//   sound_quiet_end    "HH:MM" Toronto local; windows may wrap midnight

const TIME_ZONE = "America/Toronto";

const PLACEHOLDER = "placeholder — no audio asset exists yet; record or generate an original clip, place it at src, set enabled: true";

export const SOUND_PACKS = Object.freeze([
  {
    id: "original-silk",
    name: "Original SILK",
    clips: Object.freeze([
      { id: "silk.success", kind: "success", event: "command succeeded", src: "/sounds/original-silk/success.mp3", enabled: false, provenance: PLACEHOLDER, variants: [] },
      { id: "silk.failure", kind: "failure", event: "command failed or could not be completed", src: "/sounds/original-silk/failure.mp3", enabled: false, provenance: PLACEHOLDER, variants: [] },
      { id: "silk.greeting.morning", kind: "success", event: "good morning briefing delivered", src: "/sounds/original-silk/good-morning.mp3", enabled: false, provenance: PLACEHOLDER, variants: [] },
      { id: "silk.greeting.night", kind: "success", event: "good night summary delivered", src: "/sounds/original-silk/good-night.mp3", enabled: false, provenance: PLACEHOLDER, variants: [] },
      { id: "silk.timer.complete", kind: "success", event: "timer finished (client-side playback)", src: "/sounds/original-silk/timer-complete.mp3", enabled: false, provenance: PLACEHOLDER, variants: [] },
    ]),
  },
]);

export const DEFAULT_SOUND_PACK = SOUND_PACKS[0];

export const DEFAULT_SOUND_SETTINGS = Object.freeze({
  sound_enabled: "true",
  sound_muted: "false",
  sound_quiet_start: "",
  sound_quiet_end: "",
});

export async function getSoundSettings(db) {
  const settings = { ...DEFAULT_SOUND_SETTINGS };
  try {
    const rows = await db.prepare(
      "SELECT key, value FROM settings WHERE key IN ('sound_enabled', 'sound_muted', 'sound_quiet_start', 'sound_quiet_end')",
    ).all();
    for (const row of rows.results || []) {
      if (Object.hasOwn(settings, row.key)) settings[row.key] = String(row.value);
    }
  } catch {
    // Settings table not initialized yet — defaults apply.
  }
  return settings;
}

export function isWithinQuietHours(settings = {}, nowMs = Date.now()) {
  const start = parseClock(settings.sound_quiet_start);
  const end = parseClock(settings.sound_quiet_end);
  if (start === null || end === null || start === end) return false;
  const now = torontoMinutes(nowMs);
  if (start < end) return now >= start && now < end;
  return now >= start || now < end; // window wraps midnight
}

// The one place clip selection happens. Rules, in order:
//   1. Sound disabled or muted -> nothing plays.
//   2. Quiet hours -> nothing plays.
//   3. The clip consulted is chosen by the VERIFIED outcome: success
//      outcomes look up the success clip id, every other outcome looks up
//      the failure clip id. A success clip can therefore never play for a
//      failed action, and a manifest whose clip kind disagrees with the
//      outcome selects nothing at all.
//   4. Disabled or asset-less (placeholder) clips select nothing.
export function resolveSound({
  pack = DEFAULT_SOUND_PACK,
  successClipId = null,
  failureClipId = null,
  outcome,
  settings = {},
  nowMs = Date.now(),
} = {}) {
  if (settings.sound_enabled === "false") return null;
  if (settings.sound_muted === "true") return null;
  if (isWithinQuietHours(settings, nowMs)) return null;

  const succeeded = outcome === "success";
  const wantedId = succeeded ? successClipId : failureClipId;
  if (!wantedId) return null;

  const clip = (pack?.clips || []).find((entry) => entry.id === wantedId);
  if (!clip || clip.enabled !== true) return null;
  if (clip.kind !== (succeeded ? "success" : "failure")) return null;

  const sources = [clip.src, ...(Array.isArray(clip.variants) ? clip.variants : [])]
    .filter((value) => typeof value === "string" && value.trim());
  if (!sources.length) return null;

  return {
    pack_id: pack.id,
    clip_id: clip.id,
    kind: clip.kind,
    src: sources[0],
    variants: sources.slice(1),
  };
}

function parseClock(value) {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function torontoMinutes(nowMs) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Number(map.hour) * 60 + Number(map.minute);
}
