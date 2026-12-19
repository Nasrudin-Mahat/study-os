/**
 * What counts as an attachable screenshot, shared by everywhere that accepts
 * one — the submission box and the questions you ask the reviewer.
 *
 * These mirror the server: `vision.mediaTypeFor()` decides what the model can
 * actually be shown, and MAX_ATTACHMENTS matches its per-request cap. Keeping
 * one copy here stops the two screens from drifting apart on what they accept.
 */

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'];
export const PDF_TYPE = 'application/pdf';
export const MAX_ATTACHMENTS = 8;

export function isAttachment(file: File): boolean {
  const t = file.type.toLowerCase();
  return IMAGE_TYPES.includes(t) || t === PDF_TYPE;
}
