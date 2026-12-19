const { db } = require('./db.cjs');

/**
 * Images embedded in a note body.
 *
 * A note stores a plain-text marker at the point the screenshot was pasted:
 *
 *     ![[image:12]]
 *
 * The renderer swaps that for the picture. Everything that *reads* a note for
 * study purposes — recall sessions, practice, study packs — swaps it instead
 * for the image's extracted text, so a note that is mostly screenshots still
 * produces real questions rather than a page of markers.
 *
 * The marker is deliberately plain text: the note stays editable in a normal
 * textarea, survives copy/paste, and degrades to something legible if this
 * code ever goes away.
 */

const MARKER = /!\[\[image:(\d+)\]\]/g;

/** Image ids referenced by a note body, in order of appearance. */
function referencedIds(body) {
  const ids = [];
  for (const m of String(body || '').matchAll(MARKER)) {
    const id = Number(m[1]);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Replaces each marker with the image's structured reading, so the model sees
 * the content of a screenshot rather than an opaque token.
 *
 * An image that hasn't been read yet becomes an honest placeholder instead of
 * silently vanishing — otherwise a half-processed note would quietly generate
 * questions from only part of its material.
 */
function expandForStudy(body) {
  const text = String(body || '');
  if (!MARKER.test(text)) return text;
  MARKER.lastIndex = 0;

  const cache = new Map();
  return text.replace(MARKER, (_full, rawId) => {
    const id = Number(rawId);
    if (!cache.has(id)) {
      const row = db.prepare('SELECT caption, description, analysis_state FROM images WHERE id = ?').get(id);
      let block;
      if (!row) {
        block = '[an image that is no longer available]';
      } else if (row.description) {
        let reading = null;
        try { reading = JSON.parse(row.description); } catch { /* unreadable blob */ }
        block = reading && reading.content
          ? `\n\n--- image: ${reading.title || row.caption || 'screenshot'} ---\n${reading.content}\n--- end image ---\n\n`
          : `[image: ${row.caption || 'screenshot'} — could not be read]`;
      } else {
        block = `[image: ${row.caption || 'screenshot'} — not read yet]`;
      }
      cache.set(id, block);
    }
    return cache.get(id);
  });
}

/** Whether a note has any real content once its images are accounted for. */
function hasStudyContent(body) {
  const stripped = String(body || '').replace(MARKER, '').trim();
  return stripped.length > 0 || referencedIds(body).length > 0;
}

module.exports = { MARKER, referencedIds, expandForStudy, hasStudyContent };
