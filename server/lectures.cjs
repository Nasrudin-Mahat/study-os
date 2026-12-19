const { db } = require('./db.cjs');
const calendarFeeds = require('./calendarFeeds.cjs');
const noteMedia = require('./noteMedia.cjs');

/**
 * Connecting the timetable to retrieval.
 *
 * Every piece of this existed and none of it touched: TimeEdit knows when
 * every lecture runs, notes are linked to a lecture by `lecture_uid`,
 * screenshots and transcripts are stamped with a course and a time — and
 * nothing ever turned any of it into a question.
 *
 * Two windows matter, for opposite reasons:
 *
 * - The hour AFTER a lecture is when retrieval is cheapest and most
 *   effective, and it is currently spent doing nothing.
 * - The morning BEFORE one is when a few minutes on the prerequisites
 *   changes how much of the lecture lands at all.
 */

// How long after a lecture ends we still offer the recall. Beyond a few
// hours it is no longer "while it is fresh", it is just homework.
const RECALL_WINDOW_MINUTES = 180;
// How far ahead a primer is worth offering. Twelve hours keeps it to "before
// this class", which is the only time a warm-up helps: at breakfast for a
// morning lecture, or after lunch for an afternoon one. Wider than that and
// Today starts advertising tomorrow, which is not what the page is for.
const PRIMER_WINDOW_HOURS = 12;
// And a floor: three minutes of warm-up for a lecture starting in two is
// just something else to feel behind on.
const PRIMER_MIN_LEAD_MINUTES = 10;

function feedUrl() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('timeeditIcsUrl');
  return row && row.value ? row.value : null;
}

/**
 * Lectures around now, from the timetable.
 * A dead or unset feed yields empty lists rather than an error — the rest of
 * the dashboard must not fail because the timetable is unreachable.
 */
async function around() {
  const url = feedUrl();
  if (!url) return { justEnded: [], upcoming: [], inSession: null };

  let feed;
  try {
    feed = await calendarFeeds.fetchEvents(url, 'timeedit');
  } catch {
    return { justEnded: [], upcoming: [], inSession: null };
  }
  if (!feed.connected) return { justEnded: [], upcoming: [], inSession: null };

  return classify(feed.events, Date.now());
}

/**
 * Decides which lectures are worth prompting about, given the time.
 *
 * Split out from fetching so the rules can be tested without a network call —
 * and they need testing, because the timetable is full of adjacent blocks and
 * the naive reading of "next lecture" gets them wrong.
 */
function classify(events, now) {
  const justEnded = [];
  const upcoming = [];
  let inSession = null;

  for (const e of events) {
    if (!e.courseId || !e.start) continue;
    const start = new Date(e.start).getTime();
    // TimeEdit always supplies an end; fall back to a two-hour block so a
    // malformed event still lands in a sensible window.
    const end = e.end ? new Date(e.end).getTime() : start + 2 * 3600000;
    if (Number.isNaN(start) || Number.isNaN(end)) continue;

    if (start <= now && now < end) {
      inSession = { ...e };
      continue;
    }
    if (end <= now && now - end <= RECALL_WINDOW_MINUTES * 60000) {
      justEnded.push({ ...e, endedMinutesAgo: Math.round((now - end) / 60000) });
    } else if (start > now) {
      const startsInMinutes = Math.round((start - now) / 60000);
      if (startsInMinutes >= PRIMER_MIN_LEAD_MINUTES
        && start - now <= PRIMER_WINDOW_HOURS * 3600000) {
        upcoming.push({ ...e, startsInMinutes });
      }
    }
  }

  // You are sitting in a lecture right now. A timetable full of adjacent
  // blocks means there is almost always a "next" one an hour away, and
  // offering to warm up for it — or to recall the one before it — while the
  // current one is still running is nonsense. Say nothing until you are out.
  if (inSession) return { justEnded: [], upcoming: [], inSession };

  justEnded.sort((a, b) => a.endedMinutesAgo - b.endedMinutesAgo);
  upcoming.sort((a, b) => a.startsInMinutes - b.startsInMinutes);
  // One of each is enough on a dashboard; a list of five prompts is a list
  // that gets ignored.
  return { justEnded: justEnded.slice(0, 3), upcoming: upcoming.slice(0, 3), inSession: null };
}

/**
 * Everything captured during one lecture, as study material.
 *
 * Notes are matched by `lecture_uid`, which the "Take notes" button already
 * writes. Screenshots and a recording are matched by course and time instead,
 * because neither carries a lecture id — anything captured inside the
 * lecture's own window almost certainly belongs to it.
 */
function materialFor(lectureUid, courseId, startIso, endIso) {
  const parts = [];
  let found = false;

  for (const n of db.prepare('SELECT title, body FROM notes WHERE lecture_uid = ?').all(lectureUid)) {
    if (!noteMedia.hasStudyContent(n.body)) continue;
    // Pasted screenshots become their extracted text, so a note that is
    // mostly images still yields real questions.
    parts.push(`## ${n.title}\n${noteMedia.expandForStudy(n.body)}`);
    found = true;
  }

  if (startIso && endIso && courseId) {
    // A little slack either side: people screenshot a slide as it appears
    // and keep typing after the lecturer stops.
    const from = new Date(new Date(startIso).getTime() - 30 * 60000).toISOString().slice(0, 19).replace('T', ' ');
    const to = new Date(new Date(endIso).getTime() + 60 * 60000).toISOString().slice(0, 19).replace('T', ' ');

    for (const img of db.prepare(`
      SELECT caption, description FROM images
      WHERE course_id = ? AND description IS NOT NULL AND created_at BETWEEN ? AND ?
    `).all(courseId, from, to)) {
      try {
        const d = JSON.parse(img.description);
        if (d && d.content) {
          parts.push(`## ${d.title || img.caption || 'Screenshot'}\n${d.content}`);
          found = true;
        }
      } catch { /* unreadable blob */ }
    }

    for (const r of db.prepare(`
      SELECT title, transcript FROM recordings
      WHERE course_id = ? AND transcript IS NOT NULL AND created_at BETWEEN ? AND ?
    `).all(courseId, from, to)) {
      if (r.transcript && r.transcript.trim()) {
        parts.push(`## ${r.title} (transcript)\n${r.transcript}`);
        found = true;
      }
    }
  }

  return found ? parts.join('\n\n') : null;
}

/** Whether a lecture has anything captured against it yet. */
function hasMaterial(lectureUid, courseId, startIso, endIso) {
  return materialFor(lectureUid, courseId, startIso, endIso) !== null;
}

/**
 * Material for a primer on an upcoming lecture.
 *
 * Deliberately the course's EXISTING material, not the coming lecture's —
 * that has not happened yet. The point is to reactivate what the lecture
 * will build on, so the student walks in with the prerequisites already in
 * working memory.
 */
function primerMaterial(courseId) {
  const parts = [];
  for (const n of db.prepare(
    'SELECT title, body FROM notes WHERE course_id = ? ORDER BY id DESC LIMIT 6'
  ).all(courseId)) {
    if (noteMedia.hasStudyContent(n.body)) parts.push(`## ${n.title}\n${noteMedia.expandForStudy(n.body)}`);
  }
  for (const img of db.prepare(`
    SELECT caption, description FROM images
    WHERE course_id = ? AND description IS NOT NULL ORDER BY id DESC LIMIT 6
  `).all(courseId)) {
    try {
      const d = JSON.parse(img.description);
      if (d && d.content) parts.push(`## ${d.title || img.caption || 'Screenshot'}\n${d.content}`);
    } catch { /* unreadable blob */ }
  }
  return parts.length ? parts.join('\n\n') : null;
}

module.exports = {
  around, classify, materialFor, hasMaterial, primerMaterial,
  RECALL_WINDOW_MINUTES, PRIMER_WINDOW_HOURS,
};
