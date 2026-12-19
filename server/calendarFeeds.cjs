const ical = require('node-ical');
const { db } = require('./db.cjs');

// Course code → id, for matching a feed event's text back to one of the
// seeded courses (see db.cjs SEED_COURSES).
const COURSE_CODES = {
  ib1010: 'ib1010',
  ib1020: 'ib1020',
  pb1110: 'pb1110',
  pb1130: 'pb1130',
  pb1170: 'pb1170',
  tres011: 'tres011',
  tres022: 'tres022',
};

function matchCourseId(text) {
  const lower = (text || '').toLowerCase();
  for (const [code, id] of Object.entries(COURSE_CODES)) {
    if (lower.includes(code)) return id;
  }
  return null;
}

// Course names change only when the seed data does, but a feed can carry
// hundreds of events — looking each one up individually meant hundreds of
// queries per fetch. Load the whole (7-row) table once per fetch instead.
function loadCourseNames() {
  const names = new Map();
  for (const row of db.prepare('SELECT id, name FROM courses').all()) {
    names.set(row.id, row.name);
  }
  return names;
}

// ICS feeds occasionally carry a malformed DTSTART/DTEND. `new Date(...)`
// yields an Invalid Date, and .toISOString() on that throws a RangeError —
// which would previously abort the whole mapping pass and drop every event in
// the feed. Treat one unusable timestamp as one missing timestamp instead.
function toIso(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// TimeEdit's ICS export doesn't put a usable title anywhere: `summary` is
// just a confirmation status ("Bekreftet"), `location` actually holds the
// student-group/lecturer/course-code text, and the real room sits in
// `description` (as its first line, followed by an internal "ID ####").
// Confirmed by reading raw VEVENT output directly — not a guess.
function mapTimeEditEvent(e, courseNames) {
  const courseId = matchCourseId(`${e.location} ${e.description}`);
  const room = (e.description || '').split('\n')[0].trim();
  return {
    uid: e.uid,
    title: (courseId && courseNames.get(courseId)) || (e.location || '').split('\n').pop().trim() || '(untitled)',
    description: e.location || '',
    location: room,
    start: toIso(e.start),
    end: toIso(e.end),
    courseId,
  };
}

// Canvas follows normal ICS conventions: summary is the real assignment/
// event title, description has details, location is usually empty.
function mapCanvasEvent(e) {
  return {
    uid: e.uid,
    title: e.summary || '(untitled)',
    description: e.description || '',
    location: e.location || '',
    start: toIso(e.start),
    end: toIso(e.end),
    courseId: matchCourseId(`${e.summary} ${e.description}`),
  };
}

// Cache per feed URL so re-fetching every request doesn't hammer TimeEdit/
// Canvas — "cache briefly, refresh periodically" per the spec. Keyed by URL
// (not a fixed name) so changing the URL in Settings invalidates it for free.
const cache = new Map(); // url -> { events, fetchedAt }
const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20 * 1000;

// The feed URL is user-supplied (Settings). Restricting it to http(s) keeps a
// pasted `file://` or similar from turning a calendar fetch into a local-file
// read, and gives a clear message instead of an opaque library error.
function isFetchableUrl(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// node-ical has no timeout of its own; a feed host that accepts the connection
// then stalls would hang /api/calendar/status indefinitely, and with it the
// Calendar page's loading state.
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`feed request timed out after ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchEvents(url, kind) {
  if (!url) return { connected: false, events: [], lastUpdated: null };
  if (!isFetchableUrl(url)) {
    return { connected: false, events: [], lastUpdated: null, error: 'Feed URL must start with http:// or https://' };
  }

  const cacheKey = `${kind}:${url}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { connected: true, events: cached.events, lastUpdated: cached.fetchedAt };
  }

  try {
    const data = await withTimeout(ical.async.fromURL(url), FETCH_TIMEOUT_MS);
    const courseNames = loadCourseNames();
    const events = Object.values(data)
      .filter((e) => e.type === 'VEVENT')
      .map((e) => (kind === 'canvas' ? mapCanvasEvent(e) : mapTimeEditEvent(e, courseNames)));
    cache.set(cacheKey, { events, fetchedAt: Date.now() });
    return { connected: true, events, lastUpdated: Date.now() };
  } catch (err) {
    // Never go blank on a fetch failure — fall back to the last-known good
    // fetch for this URL if we have one, same as the spec's "Unavailable
    // (fall back to last-known schedule)" state.
    if (cached) {
      return { connected: true, stale: true, events: cached.events, lastUpdated: cached.fetchedAt, error: err.message };
    }
    return { connected: false, events: [], lastUpdated: null, error: err.message };
  }
}

module.exports = { fetchEvents, matchCourseId };
