const crypto = require('node:crypto');
const { db } = require('./db.cjs');

/**
 * Assignment aggregation.
 *
 * Coursework arrives from several places per course — Canvas for some,
 * a lecturer's own microsite for others, hand-entry for the rest — and the
 * student shouldn't have to care which. This module normalizes all of them
 * into `tasks`, deduplicates across sources, and (critically) never
 * resurrects something the student has already completed.
 */

// Canvas appends the course context to every assignment title, e.g.
// "Lab/PØ 2 - Multiplekser [PB1130 1 Digitalteknikk 26H Vestfold]". That
// suffix is noise in the UI and, worse, makes the same assignment look
// different from the microsite's version of it when deduplicating.
function stripCourseSuffix(title) {
  return String(title || '').replace(/\s*\[[^\]]*\]\s*$/, '').trim();
}

/**
 * Collapse a title to a comparison key. The same assignment is routinely
 * written three ways across sources ("Lab/PØ 2 - Multiplekser",
 * "Lab/PØ 2 – Multiplekser", "Lab/PØ 2 Multiplekser"), so punctuation,
 * dash variants, case and spacing all have to come out.
 */
function normalizeTitle(title) {
  return stripCourseSuffix(title)
    .toLowerCase()
    .replace(/[–—]/g, '-')          // en/em dash → hyphen
    .replace(/[^\p{L}\p{N}]+/gu, ' ') // drop punctuation, keep letters/digits
    .trim()
    .replace(/\s+/g, ' ');
}

/** Stable identity for an assignment within a course, independent of source. */
function fingerprintFor(courseId, title) {
  const key = `${courseId || 'nocourse'}::${normalizeTitle(title)}`;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}

const COURSE_CODES = ['ib1010', 'ib1020', 'pb1110', 'pb1130', 'pb1170', 'tres011', 'tres022'];

/** Find which course a piece of free text belongs to, by course code. */
function matchCourseId(text) {
  const lower = String(text || '').toLowerCase();
  for (const code of COURSE_CODES) {
    if (lower.includes(code)) return code;
  }
  return null;
}

/**
 * Insert or update one assignment.
 *
 * Matching order matters: an exact source id (Canvas's stable UID) wins over
 * a fuzzy title fingerprint, so re-syncing Canvas updates its own row rather
 * than colliding with a similarly-named microsite entry.
 *
 * Returns 'created' | 'updated' | 'skipped-completed'.
 */
function upsertAssignment({
  courseId, title, dueDate, source, externalId, sourceId, sourceUrl, instructions,
}) {
  const cleanTitle = stripCourseSuffix(title);
  if (!cleanTitle) return 'skipped-empty';
  const fingerprint = fingerprintFor(courseId, cleanTitle);

  let existing = null;
  if (externalId) {
    existing = db.prepare('SELECT * FROM tasks WHERE external_id = ?').get(externalId);
  }
  if (!existing) {
    existing = db.prepare('SELECT * FROM tasks WHERE fingerprint = ?').get(fingerprint);
  }

  if (existing) {
    // Completion is the student's own state and must outlive any sync. A
    // completed assignment still sitting on the lecturer's page is not new
    // work, and silently re-activating it would be the worst kind of bug —
    // the student would think they'd missed something they'd already done.
    if (existing.done) return 'skipped-completed';

    db.prepare(`
      UPDATE tasks SET
        title        = ?,
        due_date     = COALESCE(?, due_date),
        course_id    = COALESCE(?, course_id),
        source_url   = COALESCE(?, source_url),
        source_id    = COALESCE(?, source_id),
        instructions = COALESCE(?, instructions),
        fingerprint  = ?,
        updated_at   = datetime('now')
      WHERE id = ?
    `).run(cleanTitle, dueDate || null, courseId || null, sourceUrl || null,
      sourceId || null, instructions || null, fingerprint, existing.id);
    return 'updated';
  }

  db.prepare(`
    INSERT INTO tasks (course_id, title, due_date, source, external_id, source_id, source_url, instructions, fingerprint)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(courseId || null, cleanTitle, dueDate || null, source || 'manual',
    externalId || null, sourceId || null, sourceUrl || null, instructions || null, fingerprint);
  return 'created';
}

function markSourceChecked(sourceId, { ok, error, found }) {
  db.prepare(`
    UPDATE assignment_sources
    SET last_checked_at = datetime('now'),
        last_status = ?,
        last_error = ?,
        last_found = ?
    WHERE id = ?
  `).run(ok ? 'ok' : 'error', ok ? null : String(error || '').slice(0, 500), found || 0, sourceId);
}

/** Strip HTML to readable text, preserving list/heading structure as newlines. */
function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

module.exports = {
  stripCourseSuffix,
  normalizeTitle,
  fingerprintFor,
  matchCourseId,
  upsertAssignment,
  markSourceChecked,
  htmlToText,
};
