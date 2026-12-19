const { db } = require('./db.cjs');
const activeLearning = require('./activeLearning.cjs');
const spacedRepetition = require('./spacedRepetition.cjs');
const calendarFeeds = require('./calendarFeeds.cjs');

/**
 * Turns everything the app already knows into an actionable "do this next".
 *
 * ACTIVE-LEARNING.md §8 and §9: Study Guidance must stop being a deadline
 * list and start weighing deadlines + mastery + previous mistakes + what is
 * being lectured this week. The point is explicitly NOT another standalone
 * tool — it is the join between systems that already exist, which is why this
 * module only reads from them and owns no tables of its own.
 *
 * Every recommendation carries its own reasons, because a suggestion the
 * student can't interrogate is one they won't trust.
 */

const DEFAULT_MINUTES = 30;

function todayIso(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const { decayIntervalFor, daysSince } = activeLearning;

function daysUntil(due) {
  const d = new Date(`${due}T00:00:00`);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

/** Course ids with a timetabled lecture in the next 7 days. */
async function coursesLecturingSoon() {
  const out = new Map();
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('timeeditIcsUrl');
    if (!row || !row.value) return out;
    const feed = await calendarFeeds.fetchEvents(row.value, 'timeedit');
    if (!feed.connected) return out;
    const now = Date.now();
    const horizon = now + 7 * 86400000;
    for (const e of feed.events) {
      if (!e.courseId || !e.start) continue;
      const t = new Date(e.start).getTime();
      if (t >= now && t <= horizon && !out.has(e.courseId)) out.set(e.courseId, e.start);
    }
  } catch {
    // A dead feed must not take guidance down with it.
  }
  return out;
}

/**
 * Ranked next actions. Lower `rank` sorts first.
 *
 * Weights encode a deliberate opinion: an overdue or imminent submission beats
 * everything, because a missed deadline can't be recovered by studying. After
 * that, weak topics with a lecture coming up beat weak topics without one —
 * the lecture will assume the shaky material.
 */
async function recommendations({ minutes = DEFAULT_MINUTES } = {}) {
  const budget = Math.max(5, Math.min(Number(minutes) || DEFAULT_MINUTES, 240));
  const lecturing = await coursesLecturingSoon();
  const courses = new Map(db.prepare('SELECT * FROM courses').all().map((c) => [c.id, c]));
  const items = [];

  // --- Exams, and the USN approval rule ----------------------------------
  // Obligs must be APPROVED — not merely submitted — at least two weeks
  // before the exam, so an outstanding oblig close to one is the single most
  // urgent thing the app can surface.
  for (const c of courses.values()) {
    if (!c.exam_date) continue;
    const n = daysUntil(c.exam_date);
    if (n < 0 || n > 45) continue;

    const unapproved = db.prepare(`
      SELECT COUNT(*) AS n FROM tasks
      WHERE course_id = ? AND status IN ('todo', 'submitted', 'rejected')
    `).get(c.id).n;
    const rejected = db.prepare(
      "SELECT COUNT(*) AS n FROM tasks WHERE course_id = ? AND status = 'rejected'"
    ).get(c.id).n;

    if (unapproved > 0) {
      const reasons = [`Exam in ${n} days`];
      if (rejected > 0) reasons.push(`${rejected} rejected — must be redone`);
      reasons.push(`${unapproved} oblig${unapproved === 1 ? '' : 's'} not approved yet`);
      if (n <= 14) reasons.push('past the 2-week approval deadline');
      items.push({
        kind: 'exam-block',
        courseId: c.id,
        title: `${unapproved} oblig${unapproved === 1 ? '' : 's'} still need approval`,
        reasons,
        estMinutes: 30,
        action: { label: 'Open course', href: `#/assignments?course=${c.id}` },
        // Beats everything: an unapproved oblig can bar you from the exam.
        rank: n <= 14 ? -2 : -1,
      });
    } else if (n <= 21) {
      items.push({
        kind: 'exam',
        courseId: c.id,
        title: `${c.name} exam`,
        reasons: [`In ${n} days`, ...(c.exam_kind ? [c.exam_kind] : []), 'all obligs approved'],
        estMinutes: 20,
        action: { label: 'Revise weak topics', href: `#/learn?mode=session&kind=course&course=${c.id}` },
        rank: 0.5,
      });
    }
  }

  // --- Deadlines -----------------------------------------------------------
  for (const t of db.prepare('SELECT * FROM tasks WHERE done = 0 AND due_date IS NOT NULL').all()) {
    const n = daysUntil(t.due_date);
    if (n > 10) continue;
    const reasons = [n < 0 ? `${Math.abs(n)} days overdue` : n === 0 ? 'Due today' : `Due in ${n} days`];
    if (lecturing.has(t.course_id)) reasons.push('lecture this week');
    items.push({
      kind: 'assignment',
      courseId: t.course_id,
      title: t.title,
      reasons,
      estMinutes: 45,
      action: { label: 'Open assignment', href: `#/assignments/${t.id}` },
      rank: n < 0 ? 0 : n,
    });
  }

  // --- Weak and untested concepts -----------------------------------------
  const mastery = activeLearning.masteryFor(null);
  const openMistakes = db.prepare(`
    SELECT course_id, concept_id, COUNT(*) AS n FROM mistakes
    WHERE resolved = 0 GROUP BY course_id, concept_id
  `).all();
  const mistakesByConcept = new Map(openMistakes.map((m) => [m.concept_id, m.n]));

  for (const m of mastery) {
    // A "strong" concept is not permanently strong. Once it has gone longer
    // than its decay interval without being retrieved, it comes back — the
    // stored level is left untouched, because going quiet is not evidence of
    // forgetting. Answering it is what updates mastery, either way.
    const idle = m.idleDays;
    const faded = m.dueForCheck;
    if (m.level === 'strong' && !faded) continue;

    const priorMistakes = mistakesByConcept.get(m.concept_id) || 0;
    const reasons = [];
    if (faded) reasons.push(`Solid ${idle} days ago, untested since`);
    else if (m.level === 'weak') reasons.push('Weak area');
    else if (m.level === 'developing') reasons.push('Still shaky');
    else reasons.push('Not tested yet');
    if (lecturing.has(m.course_id)) reasons.push('lecture this week');
    if (priorMistakes > 0) reasons.push(`${priorMistakes} previous ${priorMistakes === 1 ? 'mistake' : 'mistakes'}`);

    // Weak-with-a-lecture is the sharpest signal; untested-with-nothing-else
    // is the softest, so it sits behind real deadlines. A faded concept sits
    // between the two: worth checking, but not ahead of something known weak.
    let rank = faded ? 6 : m.level === 'weak' ? 2 : m.level === 'developing' ? 5 : 8;
    // The longer it has been, the more it is worth checking. Logarithmic
    // because the difference between 1x and 2x overdue matters far more than
    // between 10x and 20x, and a linear bonus saturates at the cap almost
    // immediately — making a 40-day gap indistinguishable from a 200-day one.
    // Capped so nothing from last semester outranks a live weakness.
    if (faded) rank -= Math.min(1.5, Math.log2(idle / decayIntervalFor(m.correct)) * 0.5);
    if (lecturing.has(m.course_id)) rank -= 1;
    if (priorMistakes > 0) rank -= 1;

    items.push({
      // Distinct kind so the UI can say "keeping this fresh" rather than
      // implying the student is bad at something they actually know.
      kind: faded ? 'refresh' : 'concept',
      courseId: m.course_id,
      title: m.name,
      reasons,
      // A check-up on something known is shorter than learning it.
      estMinutes: faded ? 5 : 10,
      action: {
        label: faded ? 'Check you still know it' : 'Practise this',
        href: `#/learn?mode=recall&kind=course&course=${m.course_id}`,
      },
      rank,
    });
  }

  // --- Mistakes that are actually due --------------------------------------
  const dueMistakes = activeLearning.dueMistakes(null);
  const dueByCourse = new Map();
  for (const m of dueMistakes) {
    if (!m.course_id) continue;
    dueByCourse.set(m.course_id, (dueByCourse.get(m.course_id) || 0) + 1);
  }
  for (const [courseId, n] of dueByCourse) {
    items.push({
      kind: 'mistakes',
      courseId,
      title: `Retry ${n} past ${n === 1 ? 'mistake' : 'mistakes'}`,
      reasons: ['Scheduled for review', ...(lecturing.has(courseId) ? ['lecture this week'] : [])],
      estMinutes: 10,
      action: { label: 'Practise mistakes', href: `#/learn?mode=recall&kind=mistakes&course=${courseId}` },
      rank: 3,
    });
  }

  // --- Due flashcards ------------------------------------------------------
  const cards = spacedRepetition.stats(null);
  if (cards.due > 0) {
    items.push({
      kind: 'cards',
      courseId: null,
      title: `${cards.due} flashcards due`,
      reasons: ['Scheduled for today'],
      estMinutes: Math.max(5, Math.round(cards.due * 0.4)),
      action: { label: 'Review', href: '#/review' },
      rank: 1,
    });
  }

  items.sort((a, b) => a.rank - b.rank);

  // --- Fit a plan into the stated budget -----------------------------------
  // Deliberately not "everything sorted by rank": the student asked for a
  // session of a given length, so return what actually fits, keeping the
  // ordering. One over-long item still gets offered rather than an empty plan.
  const plan = [];
  let used = 0;
  for (const it of items) {
    if (used + it.estMinutes > budget && plan.length > 0) continue;
    plan.push(it);
    used += it.estMinutes;
    if (used >= budget) break;
  }

  const decorate = (it) => ({
    ...it,
    courseCode: it.courseId && courses.get(it.courseId) ? courses.get(it.courseId).code : null,
    courseName: it.courseId && courses.get(it.courseId) ? courses.get(it.courseId).name : null,
  });

  return {
    minutes: budget,
    plannedMinutes: used,
    plan: plan.map(decorate),
    // The full ranked list, so the UI can offer "more" without another call.
    all: items.slice(0, 25).map(decorate),
  };
}

module.exports = { recommendations };
