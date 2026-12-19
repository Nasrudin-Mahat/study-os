const crypto = require('node:crypto');
const { db } = require('./db.cjs');

/**
 * Spaced repetition over the flashcards that already exist inside generated
 * study packs.
 *
 * Design note: the cards are NOT a table. They live inside the `study_pack`
 * JSON on `recordings` and `study_sessions`, and regenerating a pack rewrites
 * that blob wholesale. So rather than maintaining a mirrored card table that
 * would silently drift every time a pack is regenerated, the card universe is
 * derived from the packs on every read, and only the *scheduling* state is
 * persisted (in `flashcard_reviews`, keyed by a stable hash).
 *
 * The scheduler is SM-2, the algorithm behind Anki/SuperMemo, with the usual
 * practical adjustments: a fixed 1-day/3-day introduction, an ease floor so a
 * card you keep failing can't spiral to a meaningless interval, and a cap so
 * nothing gets scheduled past the end of a degree.
 */

const RATINGS = ['again', 'hard', 'good', 'easy'];
const EASE_FLOOR = 1.3;
const MAX_INTERVAL_DAYS = 365;

/** Local (not UTC) YYYY-MM-DD — "due today" has to mean the user's today. */
function todayIso(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Stable identity for a card. Keyed on the question text (normalised) plus
 * the pack it came from, so regenerating a pack preserves the history of
 * every card whose question survived regeneration.
 */
function cardKey(sourceType, sourceId, front) {
  const normalized = String(front || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha1').update(`${sourceType}:${sourceId}:${normalized}`).digest('hex').slice(0, 16);
}

function parsePack(json) {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null; // a corrupt blob shouldn't take the whole review session down
  }
}

/**
 * Every flashcard in every generated pack, with its scheduling state joined
 * on. `courseFilter` is optional.
 */
function allCards(courseFilter) {
  const cards = [];

  const push = (sourceType, row) => {
    const pack = parsePack(row.study_pack);
    if (!pack || !Array.isArray(pack.flashcards)) return;
    for (const card of pack.flashcards) {
      const front = typeof card?.front === 'string' ? card.front.trim() : '';
      const back = typeof card?.back === 'string' ? card.back.trim() : '';
      if (!front || !back) continue;
      cards.push({
        cardKey: cardKey(sourceType, row.id, front),
        courseId: row.course_id,
        sourceType,
        sourceId: row.id,
        sourceTitle: row.title,
        front,
        back,
      });
    }
  };

  const where = courseFilter ? 'WHERE course_id = ? AND study_pack IS NOT NULL' : 'WHERE study_pack IS NOT NULL';
  const args = courseFilter ? [courseFilter] : [];
  for (const row of db.prepare(`SELECT id, course_id, title, study_pack FROM recordings ${where}`).all(...args)) {
    push('recording', row);
  }
  for (const row of db.prepare(`SELECT id, course_id, title, study_pack FROM study_sessions ${where}`).all(...args)) {
    push('session', row);
  }

  // A pack can be regenerated with a duplicate question, and two packs in the
  // same course can legitimately share one. Both would produce the same key
  // only within a single source, so dedupe defensively on the key itself.
  const seen = new Set();
  const unique = [];
  for (const c of cards) {
    if (seen.has(c.cardKey)) continue;
    seen.add(c.cardKey);
    unique.push(c);
  }

  const state = new Map();
  for (const row of db.prepare('SELECT * FROM flashcard_reviews').all()) {
    state.set(row.card_key, row);
  }

  return unique.map((c) => {
    const s = state.get(c.cardKey) || null;
    return {
      ...c,
      isNew: !s,
      ease: s ? s.ease : 2.5,
      intervalDays: s ? s.interval_days : 0,
      reps: s ? s.reps : 0,
      lapses: s ? s.lapses : 0,
      dueDate: s ? s.due_date : null,
      lastRating: s ? s.last_rating : null,
      lastReviewedAt: s ? s.last_reviewed_at : null,
    };
  });
}

/**
 * Cards to study right now: everything overdue or due today, plus cards never
 * seen before. New cards go last so a backlog of due reviews — the ones at
 * genuine risk of being forgotten — is always cleared first.
 */
function dueCards({ courseId = null, limit = 40, newLimit = 15 } = {}) {
  const today = todayIso();
  const all = allCards(courseId);

  const due = all
    .filter((c) => !c.isNew && c.dueDate && c.dueDate <= today)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));

  // Introducing an unbounded number of new cards in one sitting is how a
  // review habit dies; cap it and let the rest wait for tomorrow.
  const fresh = all.filter((c) => c.isNew).slice(0, newLimit);

  return [...due, ...fresh].slice(0, limit);
}

function stats(courseId = null) {
  const today = todayIso();
  const all = allCards(courseId);
  let due = 0, fresh = 0, learning = 0, mature = 0;
  for (const c of all) {
    if (c.isNew) { fresh++; continue; }
    if (c.dueDate && c.dueDate <= today) due++;
    if (c.intervalDays >= 21) mature++;
    else learning++;
  }
  return { total: all.length, due, new: fresh, learning, mature };
}

/**
 * SM-2 next-interval calculation.
 *
 * "again" resets the card to be re-seen today and costs ease; the first two
 * successful reps use fixed 1-day/3-day steps rather than the formula, which
 * would otherwise schedule a brand-new card 2.5 days out on its very first
 * correct answer and call that learned.
 */
function schedule(prev, rating) {
  let { ease, interval_days: interval, reps, lapses } = prev;

  if (rating === 'again') {
    return {
      ease: Math.max(EASE_FLOOR, ease - 0.2),
      intervalDays: 0, // back today
      reps: 0,
      lapses: lapses + 1,
    };
  }

  if (rating === 'hard') {
    ease = Math.max(EASE_FLOOR, ease - 0.15);
    interval = reps === 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
  } else if (rating === 'good') {
    if (reps === 0) interval = 1;
    else if (reps === 1) interval = 3;
    else interval = Math.max(1, Math.round(interval * ease));
  } else if (rating === 'easy') {
    ease = ease + 0.15;
    if (reps === 0) interval = 2;
    else if (reps === 1) interval = 5;
    else interval = Math.max(1, Math.round(interval * ease * 1.3));
  }

  return {
    ease,
    intervalDays: Math.min(MAX_INTERVAL_DAYS, interval),
    reps: reps + 1,
    lapses,
  };
}

/**
 * Records one answer and returns the card's new state. The card row is
 * created on first grade — cards that have never been reviewed simply have no
 * row, which is what makes "new" free to compute.
 */
function grade({ cardKey: key, courseId, sourceType, sourceId, front, rating }) {
  if (!RATINGS.includes(rating)) {
    const err = new Error(`rating must be one of: ${RATINGS.join(', ')}`);
    err.code = 'bad_rating';
    throw err;
  }

  const prev = db.prepare('SELECT * FROM flashcard_reviews WHERE card_key = ?').get(key)
    || { ease: 2.5, interval_days: 0, reps: 0, lapses: 0 };

  const next = schedule(prev, rating);
  const dueDate = todayIso(next.intervalDays);

  db.prepare(`
    INSERT INTO flashcard_reviews
      (card_key, course_id, source_type, source_id, front, ease, interval_days, reps, lapses, due_date, last_rating, last_reviewed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(card_key) DO UPDATE SET
      ease = excluded.ease,
      interval_days = excluded.interval_days,
      reps = excluded.reps,
      lapses = excluded.lapses,
      due_date = excluded.due_date,
      last_rating = excluded.last_rating,
      last_reviewed_at = excluded.last_reviewed_at
  `).run(
    key, courseId || null, sourceType, sourceId, front,
    next.ease, next.intervalDays, next.reps, next.lapses, dueDate, rating
  );

  return { ...next, dueDate, rating };
}

module.exports = { allCards, dueCards, stats, grade, cardKey, todayIso, RATINGS };
