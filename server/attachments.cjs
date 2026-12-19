const fs = require('node:fs');
const path = require('node:path');
const { db, dbPath } = require('./db.cjs');
const vision = require('./vision.cjs');

/**
 * Loading screenshots and PDFs so a model can be shown them.
 *
 * Shared by the review itself and by the conversation about it: a student who
 * attaches their code as a screenshot when asking "is this right now?" needs
 * the reviewer to actually see it, exactly like the original submission did.
 */

// Every attachment is base64'd into the same request, so the ceiling is the
// request size, not the student's patience.
const MAX_ATTACHMENTS = 8;

// Derived from dbPath, the same way index.cjs does it, so the two can never
// disagree about where uploads live.
const imagesDir = path.join(path.dirname(dbPath), 'images');

/**
 * Resolves a stored filename inside the images folder.
 * Rejects anything that escapes it, so a crafted name can't read a file
 * elsewhere on disk.
 */
function resolveImagePath(fileName) {
  if (!fileName || typeof fileName !== 'string') return null;
  const resolved = path.resolve(imagesDir, fileName);
  const root = path.resolve(imagesDir) + path.sep;
  return resolved.startsWith(root) ? resolved : null;
}

/**
 * Loads attachments by id, in the order given, skipping any whose file has
 * gone missing.
 *
 * A deleted or unreadable attachment must not fail the whole request — the
 * text and the remaining screenshots are still worth acting on — so this
 * drops what it cannot read and lets the caller carry on with the rest.
 */
function loadImages(ids) {
  const out = [];
  for (const id of ids || []) {
    const row = db.prepare('SELECT * FROM images WHERE id = ?').get(id);
    if (!row) continue;
    const mimeType = vision.mediaTypeFor(row.mime_type);
    if (!mimeType) continue;
    const filePath = resolveImagePath(row.file_name);
    if (!filePath) continue;
    let bytes;
    try {
      bytes = fs.readFileSync(filePath);
    } catch {
      continue; // the DB row outlived the file
    }
    if (mimeType === vision.PDF_TYPE && bytes.length > vision.MAX_PDF_BYTES) continue;
    out.push({
      id: row.id,
      // file_name is the randomised name on disk; the uploader stores the
      // student's own filename as the caption, which is what to show someone
      // being asked "which screenshot do you mean?".
      fileName: row.caption || row.file_name,
      mimeType,
      data: bytes.toString('base64'),
    });
  }
  return out;
}

/** Parses a stored JSON id list, tolerating anything unreadable. */
function parseIds(json) {
  if (!json) return [];
  try {
    const raw = JSON.parse(json);
    return Array.isArray(raw) ? raw.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

/** Normalises ids arriving from a request body. */
function sanitizeIds(input) {
  return Array.isArray(input)
    ? input.map(Number).filter(Number.isInteger).slice(0, MAX_ATTACHMENTS)
    : [];
}

/**
 * Content blocks for one set of attachments, each preceded by its label.
 *
 * The label goes BEFORE the image: the API reads a message in order, and a
 * caption placed after a picture cannot tell the model what it was looking at.
 */
function toBlocks(images, startIndex = 0) {
  const blocks = [];
  images.forEach((img, i) => {
    blocks.push({ type: 'text', text: `Attachment ${startIndex + i + 1}: ${img.fileName}` });
    blocks.push(img.mimeType === vision.PDF_TYPE
      ? { type: 'document', source: { type: 'base64', media_type: vision.PDF_TYPE, data: img.data } }
      : { type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });
  });
  return blocks;
}

module.exports = {
  MAX_ATTACHMENTS, loadImages, parseIds, sanitizeIds, toBlocks, resolveImagePath,
};
