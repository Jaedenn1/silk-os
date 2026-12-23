import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SOUND_PACK,
  isWithinQuietHours,
  resolveSound,
} from "../worker/silk-soundboard.js";

// Milestone 1 (DR-004 item 4): soundboard plumbing. No audio assets exist
// yet, so the shipped pack must select nothing; the selection rules are
// pinned here with a synthetic enabled pack.

const ENABLED_PACK = {
  id: "test-pack",
  clips: [
    { id: "ok", kind: "success", src: "/sounds/test/ok.mp3", enabled: true, variants: [] },
    { id: "bad", kind: "failure", src: "/sounds/test/bad.mp3", enabled: true, variants: [] },
    { id: "off", kind: "success", src: "/sounds/test/off.mp3", enabled: false, variants: [] },
  ],
};

test("the shipped pack is fully disabled placeholders — nothing can play", () => {
  for (const clip of DEFAULT_SOUND_PACK.clips) {
    assert.equal(clip.enabled, false, clip.id);
  }
  const sound = resolveSound({ successClipId: "silk.success", failureClipId: "silk.failure", outcome: "success" });
  assert.equal(sound, null);
});

test("success outcome selects the success clip, failure selects the failure clip", () => {
  const ok = resolveSound({ pack: ENABLED_PACK, successClipId: "ok", failureClipId: "bad", outcome: "success" });
  assert.equal(ok.clip_id, "ok");
  assert.equal(ok.src, "/sounds/test/ok.mp3");
  const bad = resolveSound({ pack: ENABLED_PACK, successClipId: "ok", failureClipId: "bad", outcome: "failure" });
  assert.equal(bad.clip_id, "bad");
});

test("a success clip can never play for a failed action", () => {
  // No failure clip configured: a failed action selects nothing rather
  // than falling back to the success clip.
  const sound = resolveSound({ pack: ENABLED_PACK, successClipId: "ok", failureClipId: null, outcome: "failure" });
  assert.equal(sound, null);
  // A manifest that points the success slot at a failure-kind clip (or the
  // reverse) selects nothing — kind must agree with the verified outcome.
  const mismatched = resolveSound({ pack: ENABLED_PACK, successClipId: "bad", failureClipId: "ok", outcome: "success" });
  assert.equal(mismatched, null);
});

test("disabled clips, mute, and sound-off all select nothing", () => {
  assert.equal(resolveSound({ pack: ENABLED_PACK, successClipId: "off", outcome: "success" }), null);
  assert.equal(resolveSound({ pack: ENABLED_PACK, successClipId: "ok", outcome: "success", settings: { sound_muted: "true" } }), null);
  assert.equal(resolveSound({ pack: ENABLED_PACK, successClipId: "ok", outcome: "success", settings: { sound_enabled: "false" } }), null);
});

test("quiet hours suppress playback, including overnight windows", () => {
  const settings = { sound_quiet_start: "22:00", sound_quiet_end: "07:00" };
  const lateNight = Date.parse("2026-12-17T04:30:00Z"); // 23:30 in Toronto
  const midday = Date.parse("2026-12-16T17:00:00Z"); // 12:00 in Toronto
  assert.equal(isWithinQuietHours(settings, lateNight), true);
  assert.equal(isWithinQuietHours(settings, midday), false);
  assert.equal(resolveSound({ pack: ENABLED_PACK, successClipId: "ok", outcome: "success", settings, nowMs: lateNight }), null);
  assert.equal(resolveSound({ pack: ENABLED_PACK, successClipId: "ok", outcome: "success", settings, nowMs: midday })?.clip_id, "ok");
  // No window configured -> never quiet.
  assert.equal(isWithinQuietHours({}, lateNight), false);
});
