// Note Capture (ported from HOLO Glass study_notes, owner direction
// Dec 20, 2026): SILK owns the screenshot-to-studying workflow now.
// Jaedenn photographs handwritten class notes; each capture holds the
// photo, the transcription, the unit it belongs to and that unit's
// learning outcomes. Coverage (which outcomes the transcription covers
// vs misses) and the quiz questions are stored data, filled in by EV
// through this same API or edited in the UI — per DR-001 there is no
// LLM in this path: the app stores and displays, it does not generate.

const CAPTURE_TABLE = "note_captures";
const QUIZ_TABLE = "note_capture_quiz_items";
const MAX_PHOTO_CHARS = 900_000; // data URL ceiling; the client downscales first
const MAX_TRANSCRIPTION_CHARS = 20_000;
const MAX_OUTCOMES = 40;
let schemaPromise = null;

export async function handleSilkNotes(request, env) {
  await ensureSchema(env.DB);
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "GET" && path === "/api/note-capture/captures") {
    return json({ captures: await listCaptures(env.DB) });
  }

  if (request.method === "POST" && path === "/api/note-capture/captures") {
    const body = await readBody(request);
    const input = normalizeCaptureInput(body, { partial: false });
    const now = Math.floor(Date.now() / 1000);
    const result = await env.DB.prepare(`
      INSERT INTO ${CAPTURE_TABLE}
        (course, unit_key, title, photo_data, photo_name, transcription, outcomes_json, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
    `).bind(
      input.course, input.unit_key, input.title, input.photo_data, input.photo_name,
      input.transcription, JSON.stringify(input.outcomes), now,
    ).run();
    const capture = await getCapture(env.DB, Number(result?.meta?.last_row_id || 0));
    await logAction(env.DB, "note_capture.created", capture?.title || input.title || input.unit_key, { id: capture?.id, unit_key: input.unit_key });
    return json({ capture }, 201);
  }

  const captureMatch = path.match(/^\/api\/note-capture\/captures\/(\d+)$/);
  if (captureMatch && request.method === "GET") {
    const capture = await getCapture(env.DB, Number(captureMatch[1]));
    if (!capture) throw new NoteCaptureError(404, "That note capture no longer exists.");
    return json({ capture });
  }

  if (captureMatch && request.method === "PATCH") {
    const id = Number(captureMatch[1]);
    const current = await getCapture(env.DB, id);
    if (!current) throw new NoteCaptureError(404, "That note capture no longer exists.");
    const body = await readBody(request);
    const input = normalizeCaptureInput({
      course: current.course,
      unit_key: current.unit_key,
      title: current.title,
      photo_data: current.photo_data,
      photo_name: current.photo_name,
      transcription: current.transcription,
      outcomes: current.outcomes,
      ...body,
    }, { partial: true });
    await env.DB.prepare(`
      UPDATE ${CAPTURE_TABLE}
      SET course=?2, unit_key=?3, title=?4, photo_data=?5, photo_name=?6,
          transcription=?7, outcomes_json=?8, updated_at=unixepoch()
      WHERE id=?1
    `).bind(
      id, input.course, input.unit_key, input.title, input.photo_data, input.photo_name,
      input.transcription, JSON.stringify(input.outcomes),
    ).run();
    const capture = await getCapture(env.DB, id);
    await logAction(env.DB, "note_capture.updated", capture?.title || input.unit_key, { id });
    return json({ capture });
  }

  if (captureMatch && request.method === "DELETE") {
    const id = Number(captureMatch[1]);
    const current = await getCapture(env.DB, id);
    if (!current) throw new NoteCaptureError(404, "That note capture no longer exists.");
    await env.DB.prepare(`DELETE FROM ${QUIZ_TABLE} WHERE capture_id=?1`).bind(id).run();
    await env.DB.prepare(`DELETE FROM ${CAPTURE_TABLE} WHERE id=?1`).bind(id).run();
    await logAction(env.DB, "note_capture.deleted", current.title || current.unit_key, { id });
    return json({ deleted: true, id });
  }

  const quizCreateMatch = path.match(/^\/api\/note-capture\/captures\/(\d+)\/quiz$/);
  if (quizCreateMatch && request.method === "POST") {
    const captureId = Number(quizCreateMatch[1]);
    const capture = await getCapture(env.DB, captureId);
    if (!capture) throw new NoteCaptureError(404, "That note capture no longer exists.");
    const body = await readBody(request);
    const input = normalizeQuizInput(body);
    const position = capture.quiz_items.length;
    const result = await env.DB.prepare(`
      INSERT INTO ${QUIZ_TABLE} (capture_id, question, answer, position)
      VALUES (?1, ?2, ?3, ?4)
    `).bind(captureId, input.question, input.answer, position).run();
    const item = await getQuizItem(env.DB, Number(result?.meta?.last_row_id || 0));
    await logAction(env.DB, "note_capture.quiz_added", input.question, { id: item?.id, capture_id: captureId });
    return json({ item }, 201);
  }

  const quizMatch = path.match(/^\/api\/note-capture\/quiz\/(\d+)$/);
  if (quizMatch && request.method === "PATCH") {
    const id = Number(quizMatch[1]);
    const current = await getQuizItem(env.DB, id);
    if (!current) throw new NoteCaptureError(404, "That quiz question no longer exists.");
    const body = await readBody(request);
    const input = normalizeQuizInput({ question: current.question, answer: current.answer, ...body });
    await env.DB.prepare(`UPDATE ${QUIZ_TABLE} SET question=?2, answer=?3 WHERE id=?1`)
      .bind(id, input.question, input.answer).run();
    return json({ item: await getQuizItem(env.DB, id) });
  }

  if (quizMatch && request.method === "DELETE") {
    const id = Number(quizMatch[1]);
    const current = await getQuizItem(env.DB, id);
    if (!current) throw new NoteCaptureError(404, "That quiz question no longer exists.");
    await env.DB.prepare(`DELETE FROM ${QUIZ_TABLE} WHERE id=?1`).bind(id).run();
    await logAction(env.DB, "note_capture.quiz_deleted", current.question, { id, capture_id: current.capture_id });
    return json({ deleted: true, id });
  }

  return json({ error: "Note Capture route not found." }, 404);
}

export async function listCaptures(db) {
  await ensureSchema(db);
  const rows = (await db.prepare(`
    SELECT id, course, unit_key, title, photo_data, photo_name, transcription,
           outcomes_json, created_at, updated_at
    FROM ${CAPTURE_TABLE}
    ORDER BY id DESC
  `).all()).results || [];
  const captures = [];
  for (const row of rows) {
    captures.push(await withQuizItems(db, normalizeCaptureRow(row)));
  }
  return captures;
}

async function getCapture(db, id) {
  if (!Number.isFinite(Number(id)) || Number(id) <= 0) return null;
  const row = await db.prepare(`
    SELECT id, course, unit_key, title, photo_data, photo_name, transcription,
           outcomes_json, created_at, updated_at
    FROM ${CAPTURE_TABLE} WHERE id=?1
  `).bind(Number(id)).first();
  if (!row) return null;
  return withQuizItems(db, normalizeCaptureRow(row));
}

async function withQuizItems(db, capture) {
  const rows = (await db.prepare(`
    SELECT id, capture_id, question, answer, position, created_at
    FROM ${QUIZ_TABLE} WHERE capture_id=?1 ORDER BY position, id
  `).bind(capture.id).all()).results || [];
  return { ...capture, quiz_items: rows.map(normalizeQuizRow) };
}

async function getQuizItem(db, id) {
  if (!Number.isFinite(Number(id)) || Number(id) <= 0) return null;
  const row = await db.prepare(`
    SELECT id, capture_id, question, answer, position, created_at
    FROM ${QUIZ_TABLE} WHERE id=?1
  `).bind(Number(id)).first();
  return row ? normalizeQuizRow(row) : null;
}

export function normalizeCaptureInput(value, { partial = false } = {}) {
  const course = clean(value?.course, 60) || "BIO101";
  const unitKey = clean(value?.unit_key, 40) || "bio101-1.1";
  const title = clean(value?.title, 160);
  const transcription = cleanText(value?.transcription, MAX_TRANSCRIPTION_CHARS);
  const photoName = clean(value?.photo_name, 120);
  const photoData = normalizePhotoData(value?.photo_data);
  if (!partial && !title && !photoData && !transcription) {
    throw new NoteCaptureError(400, "Add a photo, a title, or some transcription text before saving a capture.");
  }
  return {
    course,
    unit_key: unitKey,
    title,
    photo_data: photoData,
    photo_name: photoName,
    transcription,
    outcomes: normalizeOutcomes(value?.outcomes ?? value?.outcomes_json),
  };
}

export function normalizePhotoData(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(value)) {
    throw new NoteCaptureError(400, "The photo must be an image (PNG, JPEG, or WebP).");
  }
  if (value.length > MAX_PHOTO_CHARS) {
    throw new NoteCaptureError(413, "That photo is too large for SILK to store. Try a smaller or tighter screenshot of the page.");
  }
  return value;
}

export function normalizeOutcomes(value) {
  let values = value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      values = Array.isArray(parsed) ? parsed : [];
    } catch {
      values = [];
    }
  }
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const output = [];
  for (const item of values) {
    const text = clean(typeof item === "string" ? item : item?.text, 300);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    output.push({ text, covered: Boolean(typeof item === "string" ? false : item?.covered) });
    if (output.length >= MAX_OUTCOMES) break;
  }
  return output;
}

export function coverageSummary(outcomes) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  const total = list.length;
  const covered = list.filter((outcome) => outcome?.covered).length;
  return {
    total,
    covered,
    missed: total - covered,
    percent: total ? Math.round((covered / total) * 100) : null,
  };
}

export function normalizeQuizInput(value) {
  const question = clean(value?.question, 400);
  if (!question) throw new NoteCaptureError(400, "A quiz item needs a question.");
  return { question, answer: cleanText(value?.answer, 2000) };
}

function normalizeCaptureRow(row) {
  const outcomes = normalizeOutcomes(row.outcomes_json);
  return {
    id: Number(row.id),
    course: String(row.course || "BIO101"),
    unit_key: String(row.unit_key || "bio101-1.1"),
    title: String(row.title || ""),
    photo_data: row.photo_data ? String(row.photo_data) : null,
    photo_name: String(row.photo_name || ""),
    transcription: String(row.transcription || ""),
    outcomes,
    coverage: coverageSummary(outcomes),
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0),
  };
}

function normalizeQuizRow(row) {
  return {
    id: Number(row.id),
    capture_id: Number(row.capture_id),
    question: String(row.question || ""),
    answer: String(row.answer || ""),
    position: Number(row.position || 0),
    created_at: Number(row.created_at || 0),
  };
}

async function ensureSchema(db) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS ${CAPTURE_TABLE} (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          course TEXT NOT NULL DEFAULT 'BIO101',
          unit_key TEXT NOT NULL DEFAULT 'bio101-1.1',
          title TEXT NOT NULL DEFAULT '',
          photo_data TEXT,
          photo_name TEXT NOT NULL DEFAULT '',
          transcription TEXT NOT NULL DEFAULT '',
          outcomes_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL DEFAULT (unixepoch()),
          updated_at INTEGER NOT NULL DEFAULT (unixepoch())
        )
      `).run();
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS ${QUIZ_TABLE} (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          capture_id INTEGER NOT NULL REFERENCES ${CAPTURE_TABLE}(id) ON DELETE CASCADE,
          question TEXT NOT NULL,
          answer TEXT NOT NULL DEFAULT '',
          position INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL DEFAULT (unixepoch())
        )
      `).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_note_capture_quiz_capture ON ${QUIZ_TABLE}(capture_id, position, id)`).run();
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

async function logAction(db, action, target, detail) {
  try {
    await db.prepare(`INSERT INTO action_log (provider, action, target, detail_json, status) VALUES ('silk', ?1, ?2, ?3, 'completed')`)
      .bind(action, clean(target, 180), JSON.stringify(detail || {})).run();
  } catch (error) {
    console.error("Could not log SILK note capture action", error);
  }
}

async function readBody(request) {
  try { return await request.json(); }
  catch { throw new NoteCaptureError(400, "A valid JSON body is required."); }
}

// Single-line fields: collapse whitespace like the rest of SILK does.
function clean(value, maxLength) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, maxLength) : "";
}

// Free text (transcription, answers): keep line breaks, trim the ends only.
function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

export class NoteCaptureError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function noteCaptureErrorResponse(error) {
  const status = error instanceof NoteCaptureError ? error.status : 500;
  return json({ error: error instanceof Error ? error.message : "SILK Note Capture failed." }, status);
}
