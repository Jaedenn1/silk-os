"use client";

// Note Capture — the screenshot-to-studying workflow, ported from HOLO
// Glass (owner direction, Dec 20, 2026): photograph handwritten notes,
// read the transcription, check it against the unit's learning
// outcomes, then quiz one question at a time. Transcription, coverage
// and quiz content are stored data (filled in by EV or edited here);
// nothing in this surface calls a model (DR-001).

import { BookOpen, Check, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./note-capture.module.css";

type Outcome = { text: string; covered: boolean };
type QuizItem = { id: number; capture_id: number; question: string; answer: string; position: number };
type Coverage = { total: number; covered: number; missed: number; percent: number | null };
type Capture = {
  id: number;
  course: string;
  unit_key: string;
  title: string;
  photo_data: string | null;
  photo_name: string;
  transcription: string;
  outcomes: Outcome[];
  coverage: Coverage;
  quiz_items: QuizItem[];
  created_at: number;
  updated_at: number;
};

type RunFn = (work: () => Promise<void>) => void;

async function api<T = Record<string, unknown>>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin", ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `Request failed (${response.status})`);
  return body as T;
}

// Downscale a picked photo before upload so it fits SILK's storage:
// longest edge 1280px, JPEG — a page of handwriting stays legible.
async function downscalePhoto(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the photo.");
  context.drawImage(bitmap, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

export default function NoteCapture() {
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // New-capture form.
  const [title, setTitle] = useState("");
  const [course, setCourse] = useState("BIO101");
  const [unitKey, setUnitKey] = useState("bio101-1.1");
  const [photoData, setPhotoData] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await api<{ captures: Capture[] }>("/api/note-capture/captures");
      setCaptures(payload.captures || []);
      setLoadError("");
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Note Capture could not load.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(initial);
  }, [load]);

  const selected = captures.find((capture) => capture.id === selectedId) || captures[0] || null;

  const run: RunFn = (work) => {
    setBusy(true);
    setNotice("");
    void (async () => {
      try {
        await work();
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "Something went wrong saving that.");
      } finally {
        setBusy(false);
      }
    })();
  };

  const pickPhoto = async (file: File | null) => {
    if (!file) return;
    try {
      setPhotoData(await downscalePhoto(file));
      setPhotoName(file.name);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "That photo could not be read.");
    }
  };

  const createCapture = () => run(async () => {
    const payload = await api<{ capture: Capture }>("/api/note-capture/captures", {
      method: "POST",
      body: JSON.stringify({ title, course, unit_key: unitKey, photo_data: photoData, photo_name: photoName }),
    });
    setTitle("");
    setPhotoData(null);
    setPhotoName("");
    if (fileRef.current) fileRef.current.value = "";
    await load();
    setSelectedId(payload.capture.id);
  });

  const deleteCapture = (capture: Capture) => run(async () => {
    await api(`/api/note-capture/captures/${capture.id}`, { method: "DELETE" });
    setSelectedId(null);
    await load();
  });

  return (
    <section className="panel span-3">
      <header className="panel-head">
        <div>
          <span className="eyebrow">STUDY · PHOTO → TRANSCRIPTION → COVERAGE → QUIZ</span>
          <h2>Note Capture</h2>
        </div>
        <span className={styles.count}>{captures.length} capture{captures.length === 1 ? "" : "s"}</span>
      </header>

      <p className="panel-copy">
        Photograph a page of handwritten notes and file it under its unit. The transcription is
        checked against the unit&rsquo;s learning outcomes — covered vs missed — and each capture
        carries its own quiz, one question at a time.
      </p>

      {notice && <div className={styles.notice}>{notice}</div>}
      {loadError && !loading && (
        <div className={styles.notice}>Note Capture could not load ({loadError}). It reads your private workspace once SILK is unlocked.</div>
      )}

      <div className={styles.captureForm}>
        <label className="field-label">Title
          <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Lecture notes — properties of life" />
        </label>
        <div className={styles.formRow}>
          <label className="field-label">Course
            <input value={course} onChange={(event) => setCourse(event.target.value)} />
          </label>
          <label className="field-label">Unit
            <input value={unitKey} onChange={(event) => setUnitKey(event.target.value)} />
          </label>
        </div>
        <div className={styles.photoRow}>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className={styles.fileInput}
            onChange={(event) => void pickPhoto(event.target.files?.[0] || null)}
          />
          <button type="button" className="quiet-button" onClick={() => fileRef.current?.click()}>
            <Pencil size={14} /> {photoData ? "Replace photo" : "Add a photo of the page"}
          </button>
          {photoName && <span className={styles.photoName}>{photoName}</span>}
        </div>
        {photoData && <img className={styles.photoPreview} src={photoData} alt="Preview of the notes page to capture" />}
        <button type="button" className="primary-button" disabled={busy} onClick={createCapture}>
          <Plus size={14} /> Save capture
        </button>
      </div>

      {loading ? (
        <p className="panel-copy">Loading captures…</p>
      ) : captures.length === 0 ? (
        <div className="empty-state">
          <BookOpen size={21} />
          <div>
            <strong>No captures yet</strong>
            <span>Photograph your first page of notes above — BIO101 Unit 1.1 is the starting unit.</span>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.chips} role="tablist" aria-label="Note captures">
            {captures.map((capture) => (
              <button
                key={capture.id}
                type="button"
                role="tab"
                aria-selected={selected?.id === capture.id}
                className={`${styles.chip} ${selected?.id === capture.id ? styles.chipActive : ""}`}
                onClick={() => setSelectedId(capture.id)}
              >
                {capture.title || `${capture.course} ${capture.unit_key}`}
                <small>{capture.unit_key}</small>
              </button>
            ))}
          </div>

          {selected && (
            <CaptureDetail
              key={selected.id}
              capture={selected}
              busy={busy}
              run={run}
              reload={load}
              onDelete={() => deleteCapture(selected)}
            />
          )}
        </>
      )}
    </section>
  );
}

// Keyed by capture id from the parent, so this component remounts per
// capture and its drafts initialize straight from the capture's data.
function CaptureDetail({ capture, busy, run, reload, onDelete }: {
  capture: Capture;
  busy: boolean;
  run: RunFn;
  reload: () => Promise<void>;
  onDelete: () => void;
}) {
  const [transcriptionDraft, setTranscriptionDraft] = useState(capture.transcription);
  const [newOutcome, setNewOutcome] = useState("");
  const [quizQuestion, setQuizQuestion] = useState("");
  const [quizAnswer, setQuizAnswer] = useState("");
  const [quizIndex, setQuizIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);

  const saveTranscription = () => run(async () => {
    await api(`/api/note-capture/captures/${capture.id}`, {
      method: "PATCH",
      body: JSON.stringify({ transcription: transcriptionDraft }),
    });
    await reload();
  });

  const saveOutcomes = (outcomes: Outcome[]) => run(async () => {
    await api(`/api/note-capture/captures/${capture.id}`, {
      method: "PATCH",
      body: JSON.stringify({ outcomes }),
    });
    await reload();
  });

  const addOutcome = () => {
    if (!newOutcome.trim()) return;
    saveOutcomes([...capture.outcomes, { text: newOutcome.trim(), covered: false }]);
    setNewOutcome("");
  };

  const addQuizItem = () => {
    if (!quizQuestion.trim()) return;
    run(async () => {
      await api(`/api/note-capture/captures/${capture.id}/quiz`, {
        method: "POST",
        body: JSON.stringify({ question: quizQuestion, answer: quizAnswer }),
      });
      setQuizQuestion("");
      setQuizAnswer("");
      await reload();
    });
  };

  const deleteQuizItem = (itemId: number) => run(async () => {
    await api(`/api/note-capture/quiz/${itemId}`, { method: "DELETE" });
    await reload();
  });

  const quizItems = capture.quiz_items;
  const quizItem = quizItems[Math.min(quizIndex, Math.max(0, quizItems.length - 1))] || null;

  return (
    <div className={styles.detail}>
      <div className={styles.detailHead}>
        <div>
          <strong>{capture.title || "Untitled capture"}</strong>
          <span>{capture.course} · Unit {capture.unit_key}</span>
        </div>
        <button type="button" className="text-button danger" disabled={busy} onClick={onDelete}>
          <Trash2 size={13} /> Delete capture
        </button>
      </div>

      {capture.photo_data
        ? <img className={styles.photo} src={capture.photo_data} alt={capture.photo_name || "Photographed page of handwritten notes"} />
        : <p className="panel-copy">No photo on this capture yet.</p>}

      <h3 className={styles.sectionTitle}>Transcription</h3>
      {capture.transcription
        ? <pre className={styles.transcription}>{capture.transcription}</pre>
        : <p className="panel-copy">Not transcribed yet — EV fills this in from the photo, or type it below.</p>}
      <label className="field-label">Edit transcription
        <textarea
          className={styles.textarea}
          rows={6}
          value={transcriptionDraft}
          onChange={(event) => setTranscriptionDraft(event.target.value)}
          placeholder="The words on the page, line by line…"
        />
      </label>
      <button type="button" className="quiet-button" disabled={busy} onClick={saveTranscription}>
        <Check size={14} /> Save transcription
      </button>

      <h3 className={styles.sectionTitle}>Coverage — learning outcomes</h3>
      {capture.coverage.total > 0 ? (
        <>
          <div className={styles.coverageBar} aria-label={`Coverage ${capture.coverage.percent}%`}>
            <i style={{ width: `${capture.coverage.percent || 0}%` }} />
          </div>
          <p className={styles.coverageLine}>
            {capture.coverage.covered} of {capture.coverage.total} outcomes covered
            {capture.coverage.missed > 0 ? ` · ${capture.coverage.missed} missed` : " · nothing missed"}
          </p>
        </>
      ) : (
        <p className="panel-copy">No outcomes recorded for this unit yet — add them below and mark each one covered or missed.</p>
      )}
      <ul className={styles.outcomes}>
        {capture.outcomes.map((outcome, index) => (
          <li key={`${outcome.text}-${index}`} className={outcome.covered ? styles.outcomeCovered : styles.outcomeMissed}>
            <button
              type="button"
              className={styles.outcomeToggle}
              disabled={busy}
              onClick={() => saveOutcomes(capture.outcomes.map((item, i) => (i === index ? { ...item, covered: !item.covered } : item)))}
              title={outcome.covered ? "Covered — tap to mark missed" : "Missed — tap to mark covered"}
            >
              {outcome.covered ? <Check size={13} /> : <X size={13} />}
              <span>{outcome.covered ? "Covered" : "Missed"}</span>
            </button>
            <span className={styles.outcomeText}>{outcome.text}</span>
            <button
              type="button"
              className={styles.iconQuiet}
              disabled={busy}
              onClick={() => saveOutcomes(capture.outcomes.filter((_, i) => i !== index))}
              aria-label={`Remove outcome ${outcome.text}`}
            >
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ul>
      <div className="inline-add">
        <input
          value={newOutcome}
          onChange={(event) => setNewOutcome(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") addOutcome(); }}
          placeholder="Add a learning outcome for this unit…"
          aria-label="New learning outcome"
        />
        <button type="button" disabled={busy} onClick={addOutcome} aria-label="Add outcome"><Plus size={15} /></button>
      </div>

      <h3 className={styles.sectionTitle}>Quiz — one question at a time</h3>
      {quizItem ? (
        <div className={styles.quizCard}>
          <span className={styles.quizCount}>Question {Math.min(quizIndex, quizItems.length - 1) + 1} of {quizItems.length}</span>
          <p className={styles.quizQuestion}>{quizItem.question}</p>
          {revealed
            ? <p className={styles.quizAnswer}>{quizItem.answer || "No answer recorded for this one yet."}</p>
            : <button type="button" className="quiet-button" onClick={() => setRevealed(true)}>Reveal answer</button>}
          <div className={styles.quizNav}>
            <button
              type="button"
              className="text-button"
              disabled={quizIndex <= 0}
              onClick={() => { setQuizIndex((value) => Math.max(0, value - 1)); setRevealed(false); }}
            >
              <ChevronRight size={13} className={styles.flip} /> Back
            </button>
            <button
              type="button"
              className="text-button"
              disabled={quizIndex >= quizItems.length - 1}
              onClick={() => { setQuizIndex((value) => Math.min(quizItems.length - 1, value + 1)); setRevealed(false); }}
            >
              Next <ChevronRight size={13} />
            </button>
          </div>
          <ul className={styles.quizList}>
            {quizItems.map((item, index) => (
              <li key={item.id}>
                <button type="button" className={styles.quizJump} onClick={() => { setQuizIndex(index); setRevealed(false); }}>
                  {index + 1}. {item.question}
                </button>
                <button type="button" className={styles.iconQuiet} disabled={busy} onClick={() => deleteQuizItem(item.id)} aria-label={`Delete question ${item.question}`}>
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="panel-copy">No quiz questions on this capture yet — EV adds them from the transcription, or add your own below.</p>
      )}
      <div className={styles.quizForm}>
        <label className="field-label">Question
          <input value={quizQuestion} onChange={(event) => setQuizQuestion(event.target.value)} placeholder="Invent the question yourself…" />
        </label>
        <label className="field-label">Answer
          <input value={quizAnswer} onChange={(event) => setQuizAnswer(event.target.value)} placeholder="The claim, in a short fragment" />
        </label>
        <button type="button" className="quiet-button" disabled={busy} onClick={addQuizItem}>
          <Plus size={14} /> Add question
        </button>
      </div>
    </div>
  );
}
