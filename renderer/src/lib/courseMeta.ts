import type { IconName } from '../components/Icon';

/**
 * The single source of course identity.
 *
 * Everything that represents a course — sidebar entries, course cards, task
 * tags, calendar events, guidance headers — reads its glyph and accent from
 * here, so a course can never end up with a database icon in one place and a
 * letter badge in another.
 *
 * `accent` is used sparingly and deliberately: a short rule under the card
 * icon, a tag's text colour, an event's left edge. It is never a large fill.
 */
export interface CourseMeta {
  /** Subject glyph, semantically distinct from every other course's. */
  icon: IconName;
  /** Muted identity colour — restrained enough to sit on a dark surface. */
  accent: string;
}

export const COURSE_META: Record<string, CourseMeta> = {
  // Project/engineering practice — briefcase.
  ib1010: { icon: 'engineering', accent: '#e06c5f' },
  // Python/numerics, taught at the command line — terminal, deliberately
  // different from PB1170's code brackets so the two programming courses
  // never read as the same subject.
  ib1020: { icon: 'terminal', accent: '#4fa876' },
  pb1110: { icon: 'database', accent: '#5b83e8' },
  // Digital electronics — a chip, not a generic "code" glyph.
  pb1130: { icon: 'circuit', accent: '#d98c3a' },
  // Was violet — retired along with the app's purple accent so this course's
  // identity colour no longer echoes the old interaction accent.
  pb1170: { icon: 'code', accent: '#c9a227' },
  tres011: { icon: 'math', accent: '#3fa9a0' },
  tres022: { icon: 'physics', accent: '#d4566b' },
  // The Guidance page groups both TRES courses under one card.
  tres: { icon: 'math', accent: '#3fa9a0' },
};

const FALLBACK: CourseMeta = { icon: 'book', accent: '#8a93a3' };

export function courseMeta(id: string): CourseMeta {
  return COURSE_META[id] || FALLBACK;
}
