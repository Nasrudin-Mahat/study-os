const { db } = require('./db.cjs');
const studyPack = require('./studyPack.cjs');
const activeLearning = require('./activeLearning.cjs');

/**
 * Exam Mode, and the revision plan that leads up to it.
 *
 * Two things the app could not do before. It knew exam dates — they already
 * drive the oblig-approval warning — but nothing turned a date into
 * preparation, and there was no way to practise under the conditions the
 * exam actually imposes.
 *
 * The design rule that matters most: nothing is revealed until you hand in.
 * Every other session in the app grades an answer the moment you submit it,
 * which is right for learning and wrong for a rehearsal. Here the reference
 * answers and the grading are withheld behind `submitted_at`, enforced on
 * the server rather than by the UI declining to render them.
 */

const MIN_MINUTES = 15;
const MAX_MINUTES = 240;
// Roughly one question per 8 minutes, which lands near a real written paper.
const MINUTES_PER_QUESTION = 8;
const MAX_QUESTIONS = 14;

const EXAM_PROMPT = `You are setting a realistic written exam paper for a university engineering student, using their own course material.

This is a rehearsal for the real thing, so it must feel like the real thing.

The paper:
- Mix question types the way a real paper does. Some short definitional questions worth few marks, some that require working through a problem, some that require explaining WHY. Match the type to the subject: programming -> write, debug or predict the output of code; databases -> ER modelling, keys, normalisation, SQL, relational algebra; mathematics -> solve and justify; physics -> calculation plus the reasoning behind it; digital technology -> logic, circuits, binary conversion, timing.
- Order it like a paper: easier, shorter questions first, harder and longer ones later.
- Assign "marks" to each question in proportion to the work it demands — typically 2 for a short definition, 5-10 for a worked problem, up to 15 for something substantial. The paper should total roughly 60-100 marks.
- Everything must be answerable from the supplied material. Never invent facts, numbers or examples that are not derivable from it.
- Never restate an exercise from the material verbatim. Set NEW questions that test the same understanding.
- Questions must be answerable in writing, since the student types their answers.
- Keep the material's language, usually Norwegian Bokmal with English technical terms.

Weighting — this is what makes it useful rather than generic:
- You will be told which concepts the student is weak on and what they have previously got wrong. Weight the paper towards those, the way revision should be. Do not make the whole paper about them; a real exam covers the syllabus, and they still need to confirm the rest holds.
- Every question carries a "concept": a SHORT canonical topic name, reused across questions where they test the same idea. These drive mastery tracking, so prefer the standard course term.
- "expected" is the marking guide, used only after the student submits. Make it complete enough to grade against, and say what earns the marks.

Return ONLY a JSON object, no prose, no code fences:
{"items": [{"question": "...", "expected": "...", "concept": "...", "marks": 5}]}`;

/** How many questions fit a given time budget. */
function questionCountFor(minutes) {
  return Math.max(3, Math.min(Math.round(minutes / MINUTES_PER_QUESTION), MAX_QUESTIONS));
}

function clampMinutes(minutes) {
  return Math.max(MIN_MINUTES, Math.min(Number(minutes) || 90, MAX_MINUTES));
}

/**
 * What the student is currently weakest at, as prompt context.
 * Kept short: a long list would dilute the weighting rather than sharpen it.
 */
function weaknessBrief(courseId) {
  const mastery = activeLearning.masteryFor(courseId)
    .filter((m) => m.level === 'weak' || m.level === 'developing' || m.dueForCheck)
    .slice(0, 12);
  const mistakes = db.prepare(`
    SELECT summary, detail FROM mistakes
    WHERE resolved = 0 AND course_id IS ?
    ORDER BY times_seen DESC, last_seen_at DESC LIMIT 12
  `).all(courseId || null);

  const parts = [];
  if (mastery.length) {
    parts.push('Concepts this student is currently shaky on — weight the paper towards these:');
    for (const m of mastery) {
      const why = m.dueForCheck ? 'knew it, but not tested in a long time' : m.level;
      parts.push(`- ${m.name} (${why})`);
    }
  }
  if (mistakes.length) {
    parts.push('');
    parts.push('Mistakes they have actually made before — test the same understanding, asked differently:');
    for (const m of mistakes) parts.push(`- ${m.summary}${m.detail ? ` — ${m.detail}` : ''}`);
  }
  return parts.join('\n');
}

/** Generates the paper. Returns items ready to insert as recall_items. */
async function generateExam({ courseLabel, courseId, material, minutes }) {
  const count = questionCountFor(minutes);
  const weakness = weaknessBrief(courseId);

  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 8000,
    system: EXAM_PROMPT,
    messages: [{
      role: 'user',
      content: `Course: ${courseLabel}\n`
        + `Set a paper of about ${count} questions for a ${minutes}-minute exam.\n\n`
        + (weakness ? `${weakness}\n\n` : '')
        + `=== COURSE MATERIAL ===\n${String(material).slice(0, 60000)}`,
    }],
  });

  const asString = (v) => (typeof v === 'string' ? v.trim() : '');
  return (Array.isArray(raw && raw.items) ? raw.items : [])
    .map((q) => {
      const marks = Number(q && q.marks);
      return {
        question: asString(q && q.question),
        expected: asString(q && q.expected),
        concept: asString(q && q.concept),
        // A missing or absurd mark value must not make the paper untotalable.
        marks: Number.isFinite(marks) && marks > 0 ? Math.min(Math.round(marks), 25) : 5,
      };
    })
    .filter((q) => q.question && q.expected);
}

/** Parses the SQLite UTC timestamp format into epoch ms, or NaN. */
function epochOf(timestamp) {
  return new Date(`${String(timestamp).replace(' ', 'T')}Z`).getTime();
}

/** Whether the clock has run out. A null time limit means untimed. */
function isExpired(session) {
  if (!session.started_at || !session.time_limit_minutes) return false;
  const started = epochOf(session.started_at);
  if (Number.isNaN(started)) return false;
  return Date.now() > started + session.time_limit_minutes * 60000;
}

/** Whole seconds left, or null when untimed or not yet started. */
function secondsRemaining(session) {
  if (!session.started_at || !session.time_limit_minutes) return null;
  const started = epochOf(session.started_at);
  if (Number.isNaN(started)) return null;
  return Math.max(0, Math.round((started + session.time_limit_minutes * 60000 - Date.now()) / 1000));
}

/**
 * Grades a submitted paper.
 *
 * Every answered question goes through the same grader the rest of the app
 * uses, so an exam feeds mastery and the Mistake Bank exactly like any other
 * session — which is the entire reason for running one. Graded a few at a
 * time: a 14-question paper fired at once invites rate limiting, and the
 * student is waiting on the whole set anyway.
 */
async function gradeSubmission(session, { courseLabel }) {
  const items = db.prepare('SELECT * FROM recall_items WHERE session_id = ? ORDER BY position').all(session.id);
  const CHUNK = 3;

  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK);
    await Promise.all(slice.map(async (item) => {
      // An unanswered question scores zero without costing a model call —
      // there is nothing to grade, and "you left this blank" needs no AI.
      if (!item.answer || !item.answer.trim()) {
        db.prepare(`
          UPDATE recall_items SET verdict = 'incorrect', feedback = ?, answered_at = datetime('now')
          WHERE id = ?
        `).run(JSON.stringify({
          missed: [], explanation: 'Left blank — no answer was given.', mistake: null, blank: true,
        }), item.id);
        return;
      }
      try {
        const graded = await activeLearning.gradeAnswer({
          courseLabel,
          question: item.question,
          expected: item.expected,
          answer: item.answer,
        });
        db.prepare('UPDATE recall_items SET verdict = ?, feedback = ? WHERE id = ?')
          .run(graded.verdict, JSON.stringify(graded), item.id);

        const concept = item.concept_name
          ? activeLearning.upsertConcept(session.course_id, item.concept_name) : null;
        if (concept) {
          activeLearning.recordMastery(concept.id, graded.verdict);
          activeLearning.rescheduleMistakes(concept.id, graded.verdict);
        }
        // Only a real conceptual error is worth banking — the grader decides,
        // the same way it does in an ordinary session.
        if (graded.mistake) {
          activeLearning.recordMistake({
            courseId: session.course_id,
            conceptId: concept ? concept.id : null,
            summary: graded.mistake,
            detail: graded.explanation,
            origin: 'exam',
            originRef: `session:${session.id}`,
          });
        }
      } catch (err) {
        db.prepare('UPDATE recall_items SET verdict = ?, feedback = ? WHERE id = ?')
          .run('partial', JSON.stringify({
            missed: [], explanation: `Could not be graded: ${err.message}`, mistake: null,
          }), item.id);
      }
    }));
  }

  db.prepare(`
    UPDATE recall_sessions SET submitted_at = datetime('now'), state = 'done', updated_at = datetime('now')
    WHERE id = ?
  `).run(session.id);
}

/** Marks earned per verdict. Partial credit, because real marking has it. */
const VERDICT_WEIGHT = { correct: 1, partial: 0.5, incorrect: 0 };

function scoreFor(sessionId) {
  const items = db.prepare('SELECT marks, verdict FROM recall_items WHERE session_id = ?').all(sessionId);
  const total = items.reduce((n, i) => n + (i.marks || 1), 0);
  const earned = items.reduce((n, i) => n + (i.marks || 1) * (VERDICT_WEIGHT[i.verdict] ?? 0), 0);
  return {
    total,
    earned: Math.round(earned * 10) / 10,
    percent: total > 0 ? Math.round((earned / total) * 100) : 0,
  };
}

// ---------------------------------------------------------------------------
// The revision plan
// ---------------------------------------------------------------------------

/**
 * A revision roadmap for one course, computed fresh on every read.
 *
 * Deliberately not stored. A plan written once and saved is stale the moment
 * you learn something, and the brief was explicit that it must move as
 * mastery changes — so it is derived from current state every time, exactly
 * like the recommendation engine.
 */
function examPlan(courseId) {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(courseId);
  if (!course || !course.exam_date) return null;

  const examDay = new Date(`${course.exam_date}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysLeft = Math.round((examDay.getTime() - today.getTime()) / 86400000);

  const mastery = activeLearning.masteryFor(courseId);
  const weak = mastery.filter((m) => m.level === 'weak');
  const developing = mastery.filter((m) => m.level === 'developing');
  const untested = mastery.filter((m) => m.level === 'untested');
  const faded = mastery.filter((m) => m.dueForCheck);
  const openMistakes = db.prepare(
    'SELECT COUNT(*) AS n FROM mistakes WHERE resolved = 0 AND course_id IS ?'
  ).get(courseId).n;
  const unapproved = db.prepare(`
    SELECT COUNT(*) AS n FROM tasks
    WHERE course_id = ? AND status IN ('todo', 'submitted', 'rejected')
  `).get(courseId).n;

  const phases = [];

  // An unapproved oblig outranks all revision: at USN it can bar you from
  // sitting the exam at all, and the deadline is two weeks before.
  if (unapproved > 0) {
    phases.push({
      key: 'obligs',
      title: `Get ${unapproved} oblig${unapproved === 1 ? '' : 's'} approved`,
      window: daysLeft <= 14 ? 'Overdue — the approval deadline has passed' : `Within the next ${daysLeft - 14} days`,
      why: 'Approval is required at least two weeks before the exam, and it is not automatic.',
      urgent: daysLeft <= 14,
      concepts: [],
      action: { label: 'Open assignments', href: `#/assignments?course=${courseId}` },
    });
  }

  if (untested.length > 0) {
    phases.push({
      key: 'untested',
      title: `Find out where you stand on ${untested.length} topic${untested.length === 1 ? '' : 's'}`,
      window: daysLeft > 14 ? 'This week' : 'Now — you are running out of time to discover surprises',
      why: 'These have never been tested, so nobody knows whether you know them. An untested topic is more dangerous than a weak one.',
      concepts: untested.slice(0, 6).map((m) => m.name),
      action: { label: 'Run a session', href: `#/learn?mode=recall&kind=course&course=${courseId}` },
    });
  }

  if (weak.length > 0 || openMistakes > 0) {
    phases.push({
      key: 'repair',
      title: 'Repair the weak fundamentals',
      window: daysLeft > 10 ? `Next ${Math.min(7, Math.max(3, daysLeft - 7))} days` : 'Now',
      why: openMistakes > 0
        ? `${weak.length} weak topic${weak.length === 1 ? '' : 's'} and ${openMistakes} unresolved mistake${openMistakes === 1 ? '' : 's'}. Fixing these is worth more marks than polishing what you already know.`
        : 'Weak topics cost the most marks per hour spent.',
      concepts: weak.slice(0, 6).map((m) => m.name),
      action: { label: 'Practise mistakes', href: `#/learn?mode=recall&kind=mistakes&course=${courseId}` },
    });
  }

  if (developing.length > 0 || faded.length > 0) {
    phases.push({
      key: 'consolidate',
      title: 'Consolidate the middle ground',
      window: daysLeft > 7 ? 'The week after' : 'Alongside the above',
      why: faded.length > 0
        ? `${developing.length} still shaky, and ${faded.length} you knew but have not been asked about in a while.`
        : 'Half-known topics are the ones that collapse under exam pressure.',
      concepts: [...developing, ...faded].slice(0, 6).map((m) => m.name),
      action: { label: 'Mixed practice', href: `#/learn?mode=practice&kind=course&course=${courseId}` },
    });
  }

  phases.push({
    key: 'simulate',
    title: 'Sit timed papers',
    window: daysLeft > 7 ? 'Final week' : daysLeft > 2 ? 'Now — this is the final week' : 'Today',
    why: 'Writing under time is a different skill from knowing the material, and it is the one being assessed. Each paper feeds what it finds back into your weak list.',
    concepts: [],
    action: { label: 'Start an exam', href: `#/learn?mode=exam&course=${courseId}` },
  });

  return {
    courseId,
    examDate: course.exam_date,
    examKind: course.exam_kind || null,
    daysLeft,
    // Stated plainly, so the plan cannot be mistaken for a fixed schedule.
    basis: {
      weak: weak.length,
      developing: developing.length,
      untested: untested.length,
      faded: faded.length,
      openMistakes,
      unapproved,
    },
    phases,
  };
}

module.exports = {
  generateExam, gradeSubmission, scoreFor, examPlan, isExpired, secondsRemaining,
  clampMinutes, questionCountFor, MIN_MINUTES, MAX_MINUTES,
};
