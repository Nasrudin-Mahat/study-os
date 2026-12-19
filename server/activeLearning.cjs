const { db } = require('./db.cjs');
const studyPack = require('./studyPack.cjs');

/**
 * The active-learning engine: question generation, answer grading, and the
 * mastery/mistake bookkeeping those produce.
 *
 * Design rule from ACTIVE-LEARNING.md: concepts, mastery and mistakes are ONE
 * shared substrate. Every mode (recall, teach-back, practice) writes to the
 * same estimate, so doing badly in one place is visible everywhere else —
 * including Study Guidance. Nothing here is a separate per-feature score.
 *
 * Honesty rule: mastery is an *estimate*. The grader is told to say "partial"
 * when it cannot tell, never to award "correct" for an answer it can't verify.
 */

const VERDICTS = ['correct', 'partial', 'incorrect'];
const LEVELS = ['untested', 'weak', 'developing', 'strong'];

// How much one new result moves the running score. 0.4 keeps roughly the last
// three attempts dominant — recent performance should matter more than a good
// run from three weeks ago, without a single unlucky answer erasing history.
const EMA_ALPHA = 0.4;
const VERDICT_VALUE = { correct: 1, partial: 0.5, incorrect: 0 };

function slugify(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9æøå ]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Score → level. Untested stays untested until there's at least one attempt. */
function levelFor(score, attempts) {
  if (!attempts) return 'untested';
  if (score >= 0.8) return 'strong';
  if (score >= 0.5) return 'developing';
  return 'weak';
}

/**
 * How long a concept can go untested before it is worth asking again.
 *
 * Indexed by how many times it has been recalled correctly, so something you
 * have retrieved five times is left alone far longer than something you got
 * right once. The same expanding-interval shape as the flashcard and mistake
 * schedulers, but coarser still: these are whole topics, and re-testing one
 * costs a real chunk of a study session.
 *
 * This is the missing half of mastery. Without it a concept answered well in
 * August stays "strong" forever, and the app confidently recommends against
 * the one thing most likely to have faded. It lives here rather than in
 * guidance.cjs because it is a property of mastery itself — the course view
 * and the recommendation ranking must never disagree about what has faded.
 */
const DECAY_STEPS = [10, 21, 45, 75, 120];

function decayIntervalFor(correct) {
  return DECAY_STEPS[Math.min(Math.max(correct - 1, 0), DECAY_STEPS.length - 1)];
}

/** Whole days since a concept was last tested, or null if it never was. */
function daysSince(timestamp) {
  if (!timestamp) return null;
  // SQLite writes "YYYY-MM-DD HH:MM:SS" in UTC.
  const then = new Date(`${String(timestamp).replace(' ', 'T')}Z`);
  if (Number.isNaN(then.getTime())) return null;
  return Math.floor((Date.now() - then.getTime()) / 86400000);
}

/** Finds or creates the concept row for a name within a course. */
function upsertConcept(courseId, name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const slug = slugify(clean);
  if (!slug) return null;

  const existing = db.prepare('SELECT * FROM concepts WHERE course_id IS ? AND slug = ?')
    .get(courseId || null, slug);
  if (existing) return existing;

  const info = db.prepare('INSERT INTO concepts (course_id, name, slug) VALUES (?, ?, ?)')
    .run(courseId || null, clean, slug);
  db.prepare('INSERT INTO concept_mastery (concept_id) VALUES (?)').run(info.lastInsertRowid);
  return db.prepare('SELECT * FROM concepts WHERE id = ?').get(info.lastInsertRowid);
}

/** Applies one graded answer to a concept's rolling mastery estimate. */
function recordMastery(conceptId, verdict) {
  if (!conceptId || !VERDICTS.includes(verdict)) return null;
  const row = db.prepare('SELECT * FROM concept_mastery WHERE concept_id = ?').get(conceptId)
    || { attempts: 0, correct: 0, partial: 0, incorrect: 0, score: 0 };

  const value = VERDICT_VALUE[verdict];
  // First attempt seeds the score outright; blending against 0 would make a
  // perfect first answer look like a 0.4.
  const score = row.attempts === 0 ? value : row.score + EMA_ALPHA * (value - row.score);
  const attempts = row.attempts + 1;

  db.prepare(`
    INSERT INTO concept_mastery (concept_id, attempts, correct, partial, incorrect, score, level, last_tested_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(concept_id) DO UPDATE SET
      attempts = excluded.attempts, correct = excluded.correct,
      partial = excluded.partial, incorrect = excluded.incorrect,
      score = excluded.score, level = excluded.level,
      last_tested_at = excluded.last_tested_at, updated_at = excluded.updated_at
  `).run(
    conceptId, attempts,
    row.correct + (verdict === 'correct' ? 1 : 0),
    row.partial + (verdict === 'partial' ? 1 : 0),
    row.incorrect + (verdict === 'incorrect' ? 1 : 0),
    score, levelFor(score, attempts)
  );
  return db.prepare('SELECT * FROM concept_mastery WHERE concept_id = ?').get(conceptId);
}

/**
 * Files a conceptual mistake. Re-making the same mistake bumps a counter
 * rather than creating a second row — "I keep confusing these two" is the
 * signal worth surfacing, and duplicates would bury it.
 */
function recordMistake({ courseId, conceptId, summary, detail, origin, originRef }) {
  const clean = String(summary || '').trim();
  if (!clean) return null;

  const existing = db.prepare(`
    SELECT * FROM mistakes
    WHERE course_id IS ? AND resolved = 0 AND lower(summary) = lower(?)
  `).get(courseId || null, clean);

  if (existing) {
    db.prepare(`UPDATE mistakes SET times_seen = times_seen + 1, last_seen_at = datetime('now') WHERE id = ?`)
      .run(existing.id);
    return db.prepare('SELECT * FROM mistakes WHERE id = ?').get(existing.id);
  }

  const info = db.prepare(`
    INSERT INTO mistakes (course_id, concept_id, summary, detail, origin, origin_ref)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(courseId || null, conceptId || null, clean, detail || null, origin || 'recall', originRef || null);
  return db.prepare('SELECT * FROM mistakes WHERE id = ?').get(info.lastInsertRowid);
}

/**
 * Reschedules the open mistakes attached to a concept after it was answered.
 *
 * A misconception you never revisit is one you repeat in the exam, so the
 * mistake bank is scheduled rather than waiting to be picked manually.
 * Intervals are deliberately coarser than the flashcard scheduler's: these
 * are conceptual errors, and getting one right once is weaker evidence than
 * recalling a fact once.
 */
const MISTAKE_STEPS = [1, 3, 7, 16, 35];

function rescheduleMistakes(conceptId, verdict) {
  if (!conceptId) return 0;
  const rows = db.prepare('SELECT * FROM mistakes WHERE concept_id = ? AND resolved = 0').all(conceptId);
  for (const m of rows) {
    let reps = m.reps;
    let interval;
    if (verdict === 'correct') {
      reps = m.reps + 1;
      interval = MISTAKE_STEPS[Math.min(reps - 1, MISTAKE_STEPS.length - 1)];
    } else {
      // Partial counts as not yet understood: bring it straight back.
      reps = 0;
      interval = 1;
    }
    const due = new Date();
    due.setDate(due.getDate() + interval);
    db.prepare(`
      UPDATE mistakes SET reps = ?, interval_days = ?, due_date = ?, last_seen_at = datetime('now')
      WHERE id = ?
    `).run(reps, interval, `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`, m.id);
  }
  return rows.length;
}

/** Unresolved mistakes that are due for another attempt. */
function dueMistakes(courseId = null) {
  return db.prepare(`
    SELECT m.*, c.name AS concept_name FROM mistakes m
    LEFT JOIN concepts c ON c.id = m.concept_id
    WHERE m.resolved = 0 AND (m.due_date IS NULL OR m.due_date <= date('now'))
      AND (? IS NULL OR m.course_id = ?)
    ORDER BY m.times_seen DESC, m.due_date
  `).all(courseId, courseId);
}

/** Mastery for a course, weakest first — the order Study Guidance wants. */
function masteryFor(courseId) {
  const rows = db.prepare(`
    SELECT c.id AS concept_id, c.course_id, c.name,
           COALESCE(m.attempts, 0) AS attempts,
           COALESCE(m.correct, 0) AS correct,
           COALESCE(m.partial, 0) AS partial,
           COALESCE(m.incorrect, 0) AS incorrect,
           COALESCE(m.score, 0) AS score,
           COALESCE(m.level, 'untested') AS level,
           m.last_tested_at
    FROM concepts c
    LEFT JOIN concept_mastery m ON m.concept_id = c.id
    ${courseId ? 'WHERE c.course_id = ?' : ''}
  `).all(...(courseId ? [courseId] : []));

  // Decay is reported alongside the level so the course view and the
  // recommendation ranking can never disagree about what has gone stale.
  const decorated = rows.map((r) => {
    const idleDays = daysSince(r.last_tested_at);
    const checkAfter = decayIntervalFor(r.correct);
    return {
      ...r,
      idleDays,
      checkAfter,
      // Only a concept you actually knew can fade; a weak one is already
      // being surfaced on its own merits.
      dueForCheck: r.level === 'strong' && idleDays !== null && idleDays >= checkAfter,
    };
  });

  const rank = { weak: 0, developing: 1, untested: 2, strong: 3 };
  return decorated.sort((a, b) => {
    // A faded concept sorts with the things needing attention rather than
    // sitting at the bottom among the settled ones.
    const ra = a.dueForCheck ? 1.5 : rank[a.level];
    const rb = b.dueForCheck ? 1.5 : rank[b.level];
    return (ra - rb) || (a.score - b.score);
  });
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

const MODE_BRIEF = {
  recall: `Write questions that force the student to RETRIEVE knowledge from memory.
Favour "why", "how", "what happens if", "explain the difference" over one-word definitions.`,

  'teach-back': `Write prompts that ask the student to EXPLAIN a concept in their own words,
as if teaching it. One concept per prompt, phrased like "Explain X and why it matters."`,

  prime: `Write a SHORT warm-up for a student about to walk into a lecture.
The goal is NOT to teach the lecture in advance. It is to reactivate the
handful of things the lecture will build on, so it lands when they hear it.
Ask only about foundations already present in the material: a definition they
will need, a distinction that is easy to confuse, one small worked step.
Keep every question answerable in a sentence or two — this is five minutes in
a corridor, not a study session.`,

  practice: `Write PROBLEMS the student must solve and work through, not definitions.
Match the problem type to the subject: programming → write/debug/predict code;
databases → ER models, keys, normalisation, SQL, relational algebra;
mathematics → solve a new problem; physics → calculation plus conceptual reasoning;
digital technology → logic, circuits, binary, digital-system problems.
Invent NEW problems that test the same concepts — never restate the source exercise.`,
};

function generationPrompt(mode) {
  return `You create active-learning questions from a university student's own study material.

${MODE_BRIEF[mode] || MODE_BRIEF.recall}

Rules:
- Everything must be answerable from the supplied material. Never invent facts, numbers or examples that are not derivable from it.
- Keep the material's language (usually Norwegian Bokmål with English technical terms).
- "concept" must be a SHORT canonical topic name reused across questions — e.g. "primærnøkler", "kardinalitet", "pekere". It is used to track mastery, so prefer an existing standard term over a long phrase.
- "expected" is the reference answer, used only to grade the student afterwards. Make it complete enough to grade against.
- If the material is too thin for a real question, return fewer questions. Never pad.

Return ONLY a JSON array, no prose, no code fences:
[{"question": "...", "expected": "...", "concept": "short topic name"}]`;
}

/**
 * The structured session (ACTIVE-LEARNING.md §10). One model call produces the
 * orientation plus every stage's questions, because the stages have to be
 * coherent with each other — the final-recall questions are meant to revisit
 * the same concepts the earlier stages exposed, which is impossible if each
 * stage is generated in isolation.
 */
const SESSION_PROMPT = `You design one structured study session from a university student's own material.

The session runs: orientation -> active recall -> practice -> final recall. The student answers everything in their own words and is graded afterwards, so questions must be answerable in writing.

Produce:
- "orientation": 2-3 sentences naming what this material covers and what the student should be able to DO by the end. No filler, no encouragement.
- "items": questions, each tagged with its stage:
  - stage "recall" (4 items): retrieval from memory. "Why", "how", "what happens if", "explain the difference".
  - stage "practice" (3 items): apply it. A NEW problem to work through — for programming write/debug/predict code; databases ER/keys/normalisation/SQL; mathematics solve a problem; physics calculation plus reasoning; digital technology logic/circuits/binary. Never restate an exercise from the material.
  - stage "final" (3 items): revisit the MOST important concepts from the recall and practice stages, asked differently — not a repeat of the earlier wording.

Rules:
- Everything must be answerable from the supplied material. Never invent facts, numbers or examples that are not derivable from it.
- Keep the material's language (usually Norwegian Bokmål with English technical terms).
- "concept" is a SHORT canonical topic name, reused across stages where they cover the same idea — it drives mastery tracking.
- "expected" is the reference answer, used only for grading. Make it complete enough to grade against.
- If the material is too thin, produce fewer items rather than padding.

Return ONLY a JSON object, no prose, no code fences:
{"orientation":"...","items":[{"question":"...","expected":"...","concept":"...","stage":"recall|practice|final"}]}`;

const STAGES = ['recall', 'practice', 'final'];

async function generateSession({ courseLabel, material }) {
  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 8000,
    system: SESSION_PROMPT,
    messages: [{
      role: 'user',
      content: `Course: ${courseLabel}\n\nStudy material:\n\n${String(material).slice(0, MAX_MATERIAL_CHARS)}`,
    }],
  });
  const asString = (v) => (typeof v === 'string' ? v.trim() : '');
  const items = (Array.isArray(raw?.items) ? raw.items : [])
    .map((q) => ({
      question: asString(q?.question),
      expected: asString(q?.expected),
      concept: asString(q?.concept),
      stage: STAGES.includes(q?.stage) ? q.stage : 'recall',
    }))
    .filter((q) => q.question && q.expected);

  // Keep the pedagogical order even if the model returned them shuffled.
  items.sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage));
  return { orientation: asString(raw?.orientation), items };
}

const GRADING_PROMPT = `You grade a university student's free-text answer against a reference answer.

You are a tutor, not a marker: be accurate and useful, never encouraging for its own sake.

Rules:
- "verdict" is exactly one of: "correct", "partial", "incorrect".
- Award "correct" only if the answer genuinely covers the substance of the reference. Different wording is fine; missing substance is not.
- Use "partial" when the answer is on the right track but incomplete or imprecise — and ALSO when you cannot tell whether it is right. Never guess "correct".
- "missed" lists the specific points in the reference the student did not cover. Empty array if none.
- "explanation" is a short, targeted correction of what they got wrong or missed. Do not restate the whole topic if they mostly had it. Keep it under 90 words.
- "followUp" is ONE short probing question that targets the weakest part of their understanding. Always provide it — this is a tutor, so the conversation continues rather than ending in a verdict.
- "mistake" captures the CONCEPTUAL error in one short sentence, for a long-term mistake log — e.g. "Confused foreign key with primary key" or "Forgot acceleration is constant in free fall". Set it to null unless there is a real conceptual misunderstanding worth re-testing later. A merely incomplete answer is not a mistake.
- Answer in the same language the student used.

Return ONLY a JSON object, no prose, no code fences:
{"verdict":"correct|partial|incorrect","missed":["..."],"explanation":"...","followUp":"...","mistake":"..."|null}`;

// ---------------------------------------------------------------------------
// Model calls
// ---------------------------------------------------------------------------

const MAX_MATERIAL_CHARS = 60000;

async function generateQuestions({ mode, courseLabel, material, count }) {
  const client = studyPack.getClient();
  const parsed = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 6000,
    system: generationPrompt(mode),
    messages: [{
      role: 'user',
      content: `Course: ${courseLabel}\nWrite ${count} questions.\n\nStudy material:\n\n${String(material).slice(0, MAX_MATERIAL_CHARS)}`,
    }],
  });
  const list = Array.isArray(parsed) ? parsed : [];
  return list
    .map((q) => ({
      question: typeof q?.question === 'string' ? q.question.trim() : '',
      expected: typeof q?.expected === 'string' ? q.expected.trim() : '',
      concept: typeof q?.concept === 'string' ? q.concept.trim() : '',
    }))
    .filter((q) => q.question && q.expected);
}

async function gradeAnswer({ courseLabel, question, expected, answer }) {
  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 1500,
    system: GRADING_PROMPT,
    messages: [{
      role: 'user',
      content: `Course: ${courseLabel}\n\nQuestion:\n${question}\n\nReference answer:\n${expected}\n\nThe student's answer:\n${answer}`,
    }],
  });
  const verdict = VERDICTS.includes(raw?.verdict) ? raw.verdict : 'partial';
  const asString = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    verdict,
    missed: Array.isArray(raw?.missed) ? raw.missed.map(asString).filter(Boolean) : [],
    explanation: asString(raw?.explanation),
    followUp: asString(raw?.followUp),
    // Only a real conceptual error is worth banking; a thin answer isn't one.
    mistake: asString(raw?.mistake) || null,
  };
}

module.exports = {
  slugify, levelFor, upsertConcept, recordMastery, recordMistake, masteryFor,
  decayIntervalFor, daysSince, DECAY_STEPS,
  rescheduleMistakes, dueMistakes,
  generateQuestions, generateSession, gradeAnswer, VERDICTS, LEVELS, STAGES,
};
