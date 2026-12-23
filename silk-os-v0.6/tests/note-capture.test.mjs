import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  coverageSummary,
  normalizeCaptureInput,
  normalizeOutcomes,
  normalizePhotoData,
  normalizeQuizInput,
  NoteCaptureError,
} from "../worker/silk-notes.js";

// Note Capture port (Dec 20, 2026): HOLO's study workflow moved to SILK
// on the owner's word. These tests pin the data rules of the port —
// defaults from the HOLO study_notes shape (course BIO101, unit
// bio101-1.1), coverage stored as data (no model in the path, DR-001),
// and the route/UI wiring.

const read = (rel) => readFile(new URL(rel, import.meta.url), "utf8");

test("capture input defaults to the HOLO study_notes unit shape", () => {
  const input = normalizeCaptureInput({ title: "  Lecture page 1  " });
  assert.equal(input.course, "BIO101");
  assert.equal(input.unit_key, "bio101-1.1");
  assert.equal(input.title, "Lecture page 1");
  assert.equal(input.photo_data, null);
  assert.equal(input.transcription, "");
  assert.deepEqual(input.outcomes, []);
});

test("capture input keeps transcription line breaks and trims single-line fields", () => {
  const input = normalizeCaptureInput({
    course: "  BIO101 ",
    unit_key: "bio101-1.2",
    transcription: "  line one\nline two\n\nline four  ",
  });
  assert.equal(input.course, "BIO101");
  assert.equal(input.transcription, "line one\nline two\n\nline four");
});

test("an empty capture is refused with a plain-language error", () => {
  assert.throws(
    () => normalizeCaptureInput({}),
    (error) => error instanceof NoteCaptureError && error.status === 400 && /photo, a title, or some transcription/.test(error.message),
  );
});

test("photo data must be an image data URL under the storage ceiling", () => {
  const png = `data:image/png;base64,${"A".repeat(128)}`;
  assert.equal(normalizePhotoData(png), png);
  assert.equal(normalizePhotoData(""), null);
  assert.equal(normalizePhotoData(null), null);
  assert.throws(() => normalizePhotoData("https://example.com/page.png"), /must be an image/);
  assert.throws(
    () => normalizePhotoData(`data:image/png;base64,${"A".repeat(900_001)}`),
    (error) => error instanceof NoteCaptureError && error.status === 413 && /too large/.test(error.message),
  );
});

test("outcomes normalize: strings start missed, duplicates collapse, cap holds", () => {
  const outcomes = normalizeOutcomes([
    "Define the properties of life",
    { text: "Explain levels of organisation", covered: true },
    { text: "define the properties of LIFE", covered: true },
    { text: "   " },
    "Describe homeostasis",
  ]);
  assert.deepEqual(outcomes, [
    { text: "Define the properties of life", covered: false },
    { text: "Explain levels of organisation", covered: true },
    { text: "Describe homeostasis", covered: false },
  ]);
  const capped = normalizeOutcomes(Array.from({ length: 60 }, (_, i) => `Outcome ${i}`));
  assert.equal(capped.length, 40);
  assert.deepEqual(normalizeOutcomes("not json"), []);
  assert.deepEqual(normalizeOutcomes('[{"text":"From storage","covered":true}]'), [
    { text: "From storage", covered: true },
  ]);
});

test("coverage summary counts covered vs missed and percentages", () => {
  assert.deepEqual(coverageSummary([]), { total: 0, covered: 0, missed: 0, percent: null });
  assert.deepEqual(
    coverageSummary([
      { text: "a", covered: true },
      { text: "b", covered: false },
      { text: "c", covered: true },
      { text: "d", covered: false },
    ]),
    { total: 4, covered: 2, missed: 2, percent: 50 },
  );
});

test("quiz input requires a question and keeps the answer's line breaks", () => {
  assert.throws(() => normalizeQuizInput({ question: "  " }), /needs a question/);
  assert.deepEqual(
    normalizeQuizInput({ question: " What makes something alive? ", answer: " organisation\n+ response " }),
    { question: "What makes something alive?", answer: "organisation\n+ response" },
  );
});

test("worker registers the owner-gated Note Capture routes", async () => {
  const workerIndex = await read("../worker/index.ts");
  assert.match(workerIndex, /from "\.\/silk-notes\.js"/);
  assert.match(workerIndex, /url\.pathname\.startsWith\("\/api\/note-capture\/"\)/);
  assert.match(workerIndex, /Unlock SILK before using Note Capture\./);

  const notes = await read("../worker/silk-notes.js");
  assert.match(notes, /CAPTURE_TABLE = "note_captures"/);
  assert.match(notes, /QUIZ_TABLE = "note_capture_quiz_items"/);
  assert.match(notes, /CREATE TABLE IF NOT EXISTS \$\{CAPTURE_TABLE\}/);
  assert.match(notes, /CREATE TABLE IF NOT EXISTS \$\{QUIZ_TABLE\}/);
  // DR-001: no model call anywhere in the Note Capture path.
  assert.doesNotMatch(notes, /callAI|OPENAI|openai|chat\/completions/);
});

test("Study view mounts Note Capture and the surface covers the workflow", async () => {
  const shell = await read("../app/silk-os.tsx");
  assert.match(shell, /import NoteCapture from "\.\/note-capture";/);
  assert.match(shell, /<NoteCapture\/>/);

  const surface = await read("../app/note-capture.tsx");
  assert.match(surface, /Note Capture/);
  assert.match(surface, /\/api\/note-capture\/captures/);
  assert.match(surface, /Transcription/);
  assert.match(surface, /Covered/);
  assert.match(surface, /Missed/);
  assert.match(surface, /Reveal answer/);
  assert.match(surface, /one question at a time/i);
});
