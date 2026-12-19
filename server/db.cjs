const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

// In dev this resolves next to the repo; in the packaged app the main
// process overrides STUDY_OS_USER_DATA to app.getPath('userData') before
// this module is required, so the DB always lands in a writable location.
const dataDir = process.env.STUDY_OS_USER_DATA || path.join(__dirname, '..', '.data');
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'study-os.sqlite3');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS courses (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    focus_area TEXT,
    current_topic TEXT,
    next_topic TEXT,
    in_focus INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL REFERENCES courses(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT REFERENCES courses(id),
    title TEXT NOT NULL,
    due_date TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS recordings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL REFERENCES courses(id),
    title TEXT NOT NULL,
    file_path TEXT NOT NULL,
    duration_sec INTEGER,
    transcript TEXT,
    study_pack TEXT,
    processing_state TEXT NOT NULL DEFAULT 'none',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Where a course's coursework actually comes from. Canvas is only ever one
  -- possibility: several lecturers publish obligs/labs on their own microsite
  -- and never mirror them into Canvas, which is why those courses previously
  -- showed zero assignments.
  CREATE TABLE IF NOT EXISTS assignment_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL REFERENCES courses(id),
    kind TEXT NOT NULL,                          -- canvas | microsite | manual
    label TEXT NOT NULL,
    url TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_checked_at TEXT,
    last_status TEXT NOT NULL DEFAULT 'never',   -- never | ok | error
    last_error TEXT,
    last_found INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- An AI pre-submission review of one assignment. Kept per attempt so the
  -- student can fix things and re-run, and compare against the earlier report.
  CREATE TABLE IF NOT EXISTS assignment_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    submission TEXT NOT NULL,
    instructions_used TEXT,
    rubric_used TEXT,
    report TEXT,                                 -- JSON, see studyPack-style contract
    readiness TEXT,                              -- ready | minor | needs-work
    state TEXT NOT NULL DEFAULT 'generating',    -- generating | done | error
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Spaced repetition state for one flashcard.
  --
  -- The cards themselves live inside the study_pack JSON blob on a
  -- recording or study_session, so there is no card table to point at. This
  -- table stores only the *scheduling* state, keyed by a stable hash of
  -- (source, front text) — see spacedRepetition.cjs's cardKey(). Keying on
  -- the question text means regenerating a pack keeps the review history for
  -- every card whose question survived, and quietly drops the ones that
  -- didn't, which is the behaviour you want.
  CREATE TABLE IF NOT EXISTS flashcard_reviews (
    card_key TEXT PRIMARY KEY,
    course_id TEXT REFERENCES courses(id),
    source_type TEXT NOT NULL,                   -- recording | session
    source_id INTEGER NOT NULL,
    front TEXT NOT NULL,                         -- denormalised for stats/debugging
    ease REAL NOT NULL DEFAULT 2.5,              -- SM-2 ease factor, floor 1.3
    interval_days INTEGER NOT NULL DEFAULT 0,
    reps INTEGER NOT NULL DEFAULT 0,             -- consecutive successful reviews
    lapses INTEGER NOT NULL DEFAULT 0,
    due_date TEXT NOT NULL,                      -- YYYY-MM-DD, local
    last_rating TEXT,                            -- again | hard | good | easy
    last_reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Pasted/dropped screenshots and photos: lecture slides, handwritten notes,
  -- exercise sheets, diagrams, textbook pages, code.
  --
  -- The file lives on disk next to recordings; only metadata and the AI's
  -- reading of it are stored here. description is a STRUCTURED reading, not
  -- flat OCR — for a diagram or table the layout carries meaning, so the
  -- vision prompt is told to preserve it (see vision.cjs).
  CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT REFERENCES courses(id),
    note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    byte_size INTEGER,
    caption TEXT,
    description TEXT,
    analysis_state TEXT NOT NULL DEFAULT 'none',  -- none | analyzing | done | error
    analysis_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- ---------- Active learning spine ----------
  -- Concepts, mastery and mistakes are deliberately ONE shared substrate
  -- rather than per-feature tables: Active Recall, Practice, Teach-It-Back,
  -- Smart Review and Study Guidance all read and write the same estimate, so
  -- performing badly in one mode is visible everywhere.

  -- A named idea inside a course ("foreign keys", "cardinality"). Created on
  -- demand as questions are generated, deduped per course by slug.
  CREATE TABLE IF NOT EXISTS concepts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT REFERENCES courses(id),
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Rolling mastery estimate. Explicitly an estimate, never a claim of
  -- measured knowledge — level is derived from score, an exponential
  -- moving average so recent performance outweighs old performance.
  CREATE TABLE IF NOT EXISTS concept_mastery (
    concept_id INTEGER PRIMARY KEY REFERENCES concepts(id) ON DELETE CASCADE,
    attempts INTEGER NOT NULL DEFAULT 0,
    correct INTEGER NOT NULL DEFAULT 0,
    partial INTEGER NOT NULL DEFAULT 0,
    incorrect INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0,
    level TEXT NOT NULL DEFAULT 'untested',  -- untested|weak|developing|strong
    last_tested_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- The Mistake Bank. Stores the CONCEPTUAL error ("confused foreign key with
  -- primary key"), not the wrong answer string, so it can be re-tested later.
  CREATE TABLE IF NOT EXISTS mistakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT REFERENCES courses(id),
    concept_id INTEGER REFERENCES concepts(id),
    summary TEXT NOT NULL,
    detail TEXT,
    origin TEXT NOT NULL,               -- recall | teach-back | practice | review | quiz
    origin_ref TEXT,
    times_seen INTEGER NOT NULL DEFAULT 1,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One run of a learning mode over some material.
  CREATE TABLE IF NOT EXISTS recall_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT REFERENCES courses(id),
    mode TEXT NOT NULL,                 -- recall | teach-back | practice
    title TEXT NOT NULL DEFAULT '',
    material_kind TEXT,                 -- note | session | recording | concept | mistakes
    material_id INTEGER,
    state TEXT NOT NULL DEFAULT 'generating', -- generating | active | done | error
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- A single question. expected is withheld from the client until the
  -- student has answered — the whole point of recall is answering first.
  CREATE TABLE IF NOT EXISTS recall_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES recall_sessions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    question TEXT NOT NULL,
    expected TEXT,
    concept_name TEXT,
    answer TEXT,
    verdict TEXT,                       -- correct | partial | incorrect
    feedback TEXT,                      -- JSON: { missed[], explanation, mistake }
    answered_at TEXT
  );

  -- Manual-notes study packs: Learning Studio generates summary/flashcards/
  -- quiz from notes typed in here, independent of the (deprioritized)
  -- recording/transcription pipeline above.
  CREATE TABLE IF NOT EXISTS study_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id TEXT NOT NULL REFERENCES courses(id),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    study_pack TEXT,
    pack_state TEXT NOT NULL DEFAULT 'none',
    pack_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Poor-man's migrations: add columns that didn't exist in the Phase-1 schema.
// SQLite has no "ADD COLUMN IF NOT EXISTS", so check pragma table_info first.
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}
ensureColumn('recordings', 'mime_type', 'mime_type TEXT');
ensureColumn('recordings', 'processing_error', 'processing_error TEXT');
ensureColumn('recordings', 'pack_state', "pack_state TEXT NOT NULL DEFAULT 'none'");
ensureColumn('recordings', 'pack_error', 'pack_error TEXT');
ensureColumn('tasks', 'external_id', 'external_id TEXT'); // Canvas ICS UID — prevents duplicate re-sync
ensureColumn('recordings', 'updated_at', "updated_at TEXT NOT NULL DEFAULT ''"); // drives "recently finished" notifications
db.exec("UPDATE recordings SET updated_at = created_at WHERE updated_at = ''");

// --- Assignments: a task becomes a first-class piece of coursework ---
// `source` alone said "canvas" or "manual"; coursework actually arrives from
// several places per course (Canvas, a lecturer's microsite, hand-entry), and
// each needs to survive re-syncing without duplicating or resurrecting.
ensureColumn('tasks', 'source_id', 'source_id INTEGER REFERENCES assignment_sources(id)');
ensureColumn('tasks', 'source_url', 'source_url TEXT');          // link back to the origin page
ensureColumn('tasks', 'instructions', 'instructions TEXT');      // what the lecturer actually asked for
ensureColumn('tasks', 'rubric', 'rubric TEXT');
ensureColumn('tasks', 'completed_at', 'completed_at TEXT');      // drives Completed history + undo
ensureColumn('tasks', 'fingerprint', 'fingerprint TEXT');        // stable identity across sources
ensureColumn('tasks', 'updated_at', "updated_at TEXT NOT NULL DEFAULT ''");
// Links a study pack back to the course note it was generated from, so
// re-generating updates that pack instead of piling up duplicates.
ensureColumn('study_sessions', 'note_id', 'note_id INTEGER REFERENCES notes(id)');
// Links a note to the timetable event it was taken during, so pressing
// "Take notes" twice on the same lecture reopens the note instead of
// creating a second one. A recurring ICS event repeats its UID across
// occurrences, so the stored value is uid + the occurrence's start time.
ensureColumn('notes', 'lecture_uid', 'lecture_uid TEXT');
// A structured learning session (ACTIVE-LEARNING.md §10) is one recall_session
// whose items are tagged with the stage they belong to, so the whole existing
// grading/mastery/mistake pipeline applies unchanged.
ensureColumn('recall_items', 'stage', "stage TEXT NOT NULL DEFAULT 'recall'");
ensureColumn('recall_sessions', 'orientation', 'orientation TEXT');
// Exam Mode. A timed attempt is the same session substrate with three extra
// facts: how long it may take, when the clock actually started, and when it
// was handed in. `submitted_at` is what gates feedback — until it is set,
// neither the reference answer nor any grading may reach the client, or the
// test stops being a test.
ensureColumn('recall_sessions', 'time_limit_minutes', 'time_limit_minutes INTEGER');
ensureColumn('recall_sessions', 'started_at', 'started_at TEXT');
ensureColumn('recall_sessions', 'submitted_at', 'submitted_at TEXT');
// Marks per question, so an exam totals like a real paper rather than
// counting every question equally.
ensureColumn('recall_items', 'marks', 'marks INTEGER NOT NULL DEFAULT 1');
// Help given on a question the student couldn't answer: 0 none, 1 hinted,
// 2 taught. The hint, lesson and check question live in help_json, so a
// reload resumes exactly where the student was.
ensureColumn('recall_items', 'help_level', 'help_level INTEGER NOT NULL DEFAULT 0');
ensureColumn('recall_items', 'help_json', 'help_json TEXT');
// Which lecture a session came from. A TimeEdit uid is a string, so it can't
// live in the existing integer material_id.
ensureColumn('recall_sessions', 'material_ref', 'material_ref TEXT');
// Screenshots and PDF pages attached to one review attempt, as a JSON array of
// image ids. Stored on the review rather than the task because each attempt is
// a snapshot: reopening an old review must show the diagram it actually saw,
// not whatever is attached now.
ensureColumn('assignment_reviews', 'image_ids', 'image_ids TEXT');
// A plain explanation of what a screenshot is showing, separate from
// images.description (which is a faithful transcription). Every other action
// on an image is retrieval; this is the one that helps when you don't
// understand it yet, so it is worth keeping rather than regenerating.
ensureColumn('images', 'explanation', 'explanation TEXT');
// Provenance for the current/next topic, so the course page can say where a
// topic came from and how fresh it is. Without this the fields are just two
// strings the student has to take on trust.
ensureColumn('courses', 'topics_source', 'topics_source TEXT');
ensureColumn('courses', 'topics_updated_at', 'topics_updated_at TEXT');
ensureColumn('courses', 'topics_week', 'topics_week INTEGER');
// Some fremdriftsplaner cover two subjects in one table, tagged (M) for
// maths and (F) for physics — the reader needs to be told which side to take.
ensureColumn('courses', 'topic_subject_hint', 'topic_subject_hint TEXT');
db.exec("UPDATE courses SET topic_subject_hint = 'matematikk, marked (M)' WHERE id = 'tres011' AND topic_subject_hint IS NULL");
db.exec("UPDATE courses SET topic_subject_hint = 'fysikk, marked (F)' WHERE id = 'tres022' AND topic_subject_hint IS NULL");
// Cached mistake-bank candidates for this review, as a JSON array. Kept on
// the review so the extraction is paid for once and survives reopening the
// report; filing them is a separate, deliberate act by the student.
ensureColumn('assignment_reviews', 'mistake_suggestions', 'mistake_suggestions TEXT');


// --- Conversational review ---
// Turns in a conversation about one review. `anchor` optionally pins a turn
// to a specific finding (e.g. "correctness:2") so follow-ups about one
// comment stay together, while the whole thread still shares context as the
// student moves between files.
db.exec(`
  CREATE TABLE IF NOT EXISTS review_chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    review_id INTEGER NOT NULL REFERENCES assignment_reviews(id) ON DELETE CASCADE,
    role TEXT NOT NULL,                 -- user | assistant
    anchor TEXT,
    text TEXT NOT NULL,
    /* Whether this turn arrived as speech, so the transcript can show it. */
    via TEXT NOT NULL DEFAULT 'text',   -- text | voice
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_review_chats ON review_chats(review_id, id);

  -- Per-finding state the student owns: resolved/reopened, and their own
  -- edit of the wording. Kept separate from the report so re-reading the
  -- original AI text is always possible, and so a finding the student
  -- resolved can be reopened without regenerating anything.
  CREATE TABLE IF NOT EXISTS review_comment_state (
    review_id INTEGER NOT NULL REFERENCES assignment_reviews(id) ON DELETE CASCADE,
    anchor TEXT NOT NULL,               -- section:index, e.g. "correctness:0"
    status TEXT NOT NULL DEFAULT 'open',-- open | resolved
    edited_text TEXT,
    dismissed_fix INTEGER NOT NULL DEFAULT 0,
    applied_fix INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (review_id, anchor)
  );
`);

// A screenshot attached to one turn of the conversation about a review: a
// student answering "here's what I actually wrote" needs the reviewer to see
// it, and reopening the thread later needs to show it. Declared after the
// table exists — an ensureColumn placed above its CREATE TABLE throws on a
// fresh database, which is invisible on any machine that already has one.
ensureColumn('review_chats', 'image_ids', 'image_ids TEXT');

// A study plan the student actually started.
//
// Study Guidance already produces the right ordered plan for a given number
// of minutes; what it could not do was be *run*. Handing back a list of links
// leaves the decision cost between every activity, which is where a session
// usually dies. A run is a snapshot of that plan — deliberately a copy, not a
// live query, because the plan legitimately changes as you work through it
// and a session that reshuffled underneath you would be unusable.
db.exec(`
  CREATE TABLE IF NOT EXISTS plan_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    minutes INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE TABLE IF NOT EXISTS plan_run_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL,
    course_id TEXT,
    course_code TEXT,
    title TEXT NOT NULL,
    reasons TEXT,                       -- JSON array, shown verbatim
    est_minutes INTEGER NOT NULL DEFAULT 10,
    href TEXT,
    action_label TEXT,
    state TEXT NOT NULL DEFAULT 'pending', -- pending | done | skipped
    done_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_plan_run_items ON plan_run_items(run_id, position);
`);

// --- Oblig approval state ---
// A USN oblig is not finished when it is submitted: it is submitted, then
// approved or rejected, and it must be APPROVED (not merely handed in) at
// least two weeks before the exam. Binary done/not-done made the app
// confidently wrong about exactly the case that matters most — a rejected
// oblig with an exam approaching. `done` stays as the derived "not active"
// flag so every existing view, counter and sync guarantee keeps working.
ensureColumn('tasks', 'status', "status TEXT NOT NULL DEFAULT 'todo'"); // todo|submitted|approved|rejected
db.exec("UPDATE tasks SET status = 'approved' WHERE done = 1 AND status = 'todo'");

// --- Mistakes on a spaced schedule ---
// An unrevisited misconception is one you repeat in the exam, so mistakes get
// the same treatment as flashcards rather than waiting to be chosen manually.
ensureColumn('mistakes', 'due_date', 'due_date TEXT');
ensureColumn('mistakes', 'interval_days', 'interval_days INTEGER NOT NULL DEFAULT 0');
ensureColumn('mistakes', 'reps', 'reps INTEGER NOT NULL DEFAULT 0');
db.exec("UPDATE mistakes SET due_date = date('now') WHERE due_date IS NULL");

// --- Exams ---
// Nothing in the app could represent an exam, so guidance had no way to know
// that a lab due Friday matters less than an exam nine days out.
ensureColumn('courses', 'exam_date', 'exam_date TEXT');
ensureColumn('courses', 'exam_kind', 'exam_kind TEXT');   // written | oral | project | other
ensureColumn('courses', 'exam_note', 'exam_note TEXT');
db.exec("UPDATE tasks SET updated_at = created_at WHERE updated_at = ''");
// Existing rows were completed before completed_at existed; give them a
// timestamp so they sort sensibly in Completed instead of vanishing.
db.exec("UPDATE tasks SET completed_at = created_at WHERE done = 1 AND completed_at IS NULL");

// A crash (or a kill -9 while transcribing / generating) leaves rows stuck in
// a transient state forever, because the only code that clears them lives in
// the request handler that died. Nothing is resumable across a restart, so
// reset them to an honest error the UI can offer a Retry on.
db.exec(`
  UPDATE recordings SET processing_state = 'error',
    processing_error = COALESCE(processing_error, 'Interrupted — the app closed while transcribing. Try again.')
  WHERE processing_state = 'processing';
  UPDATE recordings SET pack_state = 'error',
    pack_error = COALESCE(pack_error, 'Interrupted — the app closed while generating. Try again.')
  WHERE pack_state = 'generating';
  UPDATE study_sessions SET pack_state = 'error',
    pack_error = COALESCE(pack_error, 'Interrupted — the app closed while generating. Try again.')
  WHERE pack_state = 'generating';
  UPDATE assignment_reviews SET state = 'error',
    error = COALESCE(error, 'Interrupted — the app closed while reviewing. Try again.')
  WHERE state = 'generating';
`);

// Indexes for the lookups that actually run hot: per-course listing on every
// course page, and the external_id probe that runs once per event during a
// Canvas sync (was a full table scan each time).
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_notes_course ON notes(course_id);
  CREATE INDEX IF NOT EXISTS idx_recordings_course ON recordings(course_id);
  CREATE INDEX IF NOT EXISTS idx_study_sessions_course ON study_sessions(course_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_external ON tasks(external_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
  CREATE INDEX IF NOT EXISTS idx_tasks_course ON tasks(course_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_done ON tasks(done);
  CREATE INDEX IF NOT EXISTS idx_tasks_fingerprint ON tasks(fingerprint);
  CREATE INDEX IF NOT EXISTS idx_sources_course ON assignment_sources(course_id);
  CREATE INDEX IF NOT EXISTS idx_reviews_task ON assignment_reviews(task_id);
  -- The due-cards query runs on every Today load and every review session.
  CREATE INDEX IF NOT EXISTS idx_flashcards_due ON flashcard_reviews(due_date);
  CREATE INDEX IF NOT EXISTS idx_flashcards_course ON flashcard_reviews(course_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_lecture ON notes(lecture_uid) WHERE lecture_uid IS NOT NULL;
  -- One concept per course, so repeated question generation reuses the same
  -- row instead of splitting mastery across near-identical names.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_concepts_slug ON concepts(course_id, slug);
  CREATE INDEX IF NOT EXISTS idx_mistakes_course ON mistakes(course_id, resolved);
  CREATE INDEX IF NOT EXISTS idx_recall_items_session ON recall_items(session_id);
  CREATE INDEX IF NOT EXISTS idx_recall_sessions_course ON recall_sessions(course_id);
  CREATE INDEX IF NOT EXISTS idx_images_course ON images(course_id);
  CREATE INDEX IF NOT EXISTS idx_images_note ON images(note_id);
`);

// Same crash-recovery rule as the other async generators: nothing is
// resumable across a restart, so surface an honest error instead of a row
// stuck on "generating" forever.
db.exec(`
  UPDATE recall_sessions SET state = 'error',
    error = COALESCE(error, 'Interrupted — the app closed while generating questions. Try again.')
  WHERE state = 'generating';
`);

const SEED_COURSES = [
  { id: 'ib1010', code: 'IB1010', name: 'Ingeniørrollen', focus_area: 'Project work, sustainability', sort_order: 1 },
  { id: 'ib1020', code: 'IB1020', name: 'Programmering for beregning', focus_area: 'Python, NumPy, Spyder', sort_order: 2 },
  { id: 'pb1110', code: 'PB1110', name: 'Databasesystemer', focus_area: 'ER modelling, SQL, normalization', sort_order: 3 },
  { id: 'pb1130', code: 'PB1130', name: 'Digitalteknikk', focus_area: 'Number systems, logic, combinational/sequential', sort_order: 4 },
  { id: 'pb1170', code: 'PB1170', name: 'Programmering 1 / mikrokontrollere', focus_area: 'C, GCC/GDB, WSL, later microcontrollers', sort_order: 5 },
  { id: 'tres011', code: 'TRES011', name: 'Matematikk', focus_area: 'Vectors, integration', sort_order: 6 },
  { id: 'tres022', code: 'TRES022', name: 'Fysikk', focus_area: 'Motion, force, energy', sort_order: 7 },
];

const seedStmt = db.prepare(`
  INSERT INTO courses (id, code, name, focus_area, sort_order)
  VALUES (@id, @code, @name, @focus_area, @sort_order)
  ON CONFLICT(id) DO UPDATE SET code=excluded.code, name=excluded.name,
    focus_area=excluded.focus_area, sort_order=excluded.sort_order
`);
for (const row of SEED_COURSES) {
  seedStmt.run({
    '@id': row.id,
    '@code': row.code,
    '@name': row.name,
    '@focus_area': row.focus_area,
    '@sort_order': row.sort_order,
  });
}

// Every course gets a Canvas source row so the Sources UI can distinguish
// "checked, found nothing" from "never configured" — the difference between a
// course with genuinely no coursework and one whose lecturer publishes
// everything on their own site. The Canvas ICS feed is account-wide, so the
// URL lives in settings rather than on each row.
const canvasSourceStmt = db.prepare(`
  INSERT INTO assignment_sources (course_id, kind, label)
  SELECT ?, 'canvas', 'Canvas'
  WHERE NOT EXISTS (SELECT 1 FROM assignment_sources WHERE course_id = ? AND kind = 'canvas')
`);
for (const row of SEED_COURSES) canvasSourceStmt.run(row.id, row.id);

// Known lecturer microsites. Only seeded where the URL has actually been
// verified to exist — a guessed URL would show as a broken source and be
// worse than no source at all. More are added from the UI.
const KNOWN_MICROSITES = [
  { course_id: 'pb1170', label: 'Kursnettsted (debbie.usn.no)', url: 'https://debbie.usn.no/pb1170/' },
];
const micrositeStmt = db.prepare(`
  INSERT INTO assignment_sources (course_id, kind, label, url)
  SELECT ?, 'microsite', ?, ?
  WHERE NOT EXISTS (SELECT 1 FROM assignment_sources WHERE course_id = ? AND url = ?)
`);
for (const m of KNOWN_MICROSITES) {
  micrositeStmt.run(m.course_id, m.label, m.url, m.course_id, m.url);
}

// Closing the handle checkpoints the WAL back into the main .sqlite3 file.
// Without this the WAL grows unbounded across runs (it had reached ~2.7MB
// against a 40KB database), and an abrupt kill leaves recent writes living
// only in the sidecar file. Safe to call more than once.
let closed = false;
function closeDb() {
  if (closed) return;
  closed = true;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
  } catch (err) {
    console.error('[db] error while closing:', err.message);
  }
}

module.exports = { db, dbPath, closeDb };
