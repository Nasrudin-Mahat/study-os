const { db } = require('./db.cjs');
const studyPack = require('./studyPack.cjs');
const calendarFeeds = require('./calendarFeeds.cjs');
const {
  upsertAssignment, markSourceChecked, htmlToText, matchCourseId, stripCourseSuffix,
} = require('./assignments.cjs');
const sourceCredentials = require('./sourceCredentials.cjs');

const FETCH_TIMEOUT_MS = 25000;
const MAX_PAGE_CHARS = 60000; // plenty for a course page; caps token spend

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

/**
 * Canvas sync.
 *
 * Canvas's calendar feed mixes 200+ lecture duplicates in with the real
 * assignments; only UIDs prefixed `event-assignment-` are actual coursework
 * (the rest just repeats what TimeEdit already provides).
 */
async function syncCanvas() {
  const url = getSetting('canvasIcsUrl');
  const canvasSources = db.prepare(`SELECT * FROM assignment_sources WHERE kind = 'canvas' AND enabled = 1`).all();

  if (!url) {
    for (const s of canvasSources) {
      markSourceChecked(s.id, { ok: false, error: 'No Canvas feed URL set in Settings.', found: 0 });
    }
    return { ok: false, error: 'No Canvas feed URL configured.', created: 0, updated: 0 };
  }

  const result = await calendarFeeds.fetchEvents(url, 'canvas');
  if (!result.connected) {
    for (const s of canvasSources) {
      markSourceChecked(s.id, { ok: false, error: result.error || 'Canvas feed unreachable', found: 0 });
    }
    return { ok: false, error: result.error || 'Canvas feed unreachable', created: 0, updated: 0 };
  }

  const assignments = result.events.filter((e) => e.uid && e.uid.startsWith('event-assignment-'));
  const perCourseFound = new Map();
  let created = 0;
  let updated = 0;
  let skipped = 0;

  db.exec('BEGIN');
  try {
    for (const e of assignments) {
      const courseId = e.courseId || matchCourseId(e.title);
      const sourceRow = courseId
        ? canvasSources.find((s) => s.course_id === courseId)
        : null;

      const outcome = upsertAssignment({
        courseId,
        title: e.title,
        dueDate: e.start ? e.start.slice(0, 10) : null,
        source: 'canvas',
        externalId: e.uid,
        sourceId: sourceRow ? sourceRow.id : null,
        // Canvas descriptions frequently carry the real task text, or a link
        // to the lecturer's page where it lives.
        instructions: e.description ? htmlToText(e.description).slice(0, 20000) : null,
      });

      if (outcome === 'created') created += 1;
      else if (outcome === 'updated') updated += 1;
      else skipped += 1;

      if (courseId) perCourseFound.set(courseId, (perCourseFound.get(courseId) || 0) + 1);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    for (const s of canvasSources) {
      markSourceChecked(s.id, { ok: false, error: err.message, found: 0 });
    }
    throw err;
  }

  for (const s of canvasSources) {
    markSourceChecked(s.id, { ok: true, found: perCourseFound.get(s.course_id) || 0 });
  }
  return { ok: true, created, updated, skipped, total: assignments.length };
}

const EXTRACT_PROMPT = `You extract coursework from a university course web page.

You will be given the visible text of a lecturer's course site. Find the items the student is required to hand in or complete: obligs, arbeidskrav, innleveringer, labs, øvinger that are graded/mandatory, projects, mandatory assignments.

Rules — accuracy matters far more than completeness:
- Only extract items that are clearly assignments the student must DO or SUBMIT. Do NOT extract lecture topics, reading, chapter references, or schedule rows that merely describe what a week covers.
- If a page says an assignment exists but its text is not yet published (e.g. "upublisert", "kommer senere", "TBA"), still extract it — the student needs to know it is coming — and set "published": false.
- NEVER invent a due date. Only set "dueDate" if the page states one explicitly. Use ISO YYYY-MM-DD. If the page says only a week number or "week 35", leave dueDate null and put the wording in "dueHint".
- Do not invent assignments to be helpful. An empty list is a correct answer for a page that has none.
- "instructions" should be the actual task description if the page contains one, otherwise null.

Return ONLY a JSON array, no prose, no code fences:
[
  {
    "title": "short assignment title exactly as the page names it",
    "dueDate": "YYYY-MM-DD" | null,
    "dueHint": "e.g. uke 35" | null,
    "published": true | false,
    "instructions": "task text if present" | null
  }
]`;

/**
 * Runs extraction over page text already in hand and writes the results.
 *
 * Split out from fetching because several USN course sites sit behind a
 * login and answer a server-side fetch with 401 — the student's browser can
 * see them, this process can't. Rather than storing their credentials, the
 * UI lets them paste the page in and calls straight into here.
 */
async function extractFromText(source, pageText) {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(source.course_id);

  if (!pageText || pageText.length < 200) {
    markSourceChecked(source.id, { ok: false, error: 'Not enough page text to read', found: 0 });
    return { ok: false, error: 'Not enough page text to read', created: 0, updated: 0 };
  }

  let items;
  try {
    const client = studyPack.getClient();
    items = await studyPack.createJson(client, {
      model: 'claude-sonnet-5',
      max_tokens: 4096,
      system: EXTRACT_PROMPT,
      messages: [{
        role: 'user',
        content: `Course: ${course ? `${course.code} ${course.name}` : source.course_id}\nPage: ${source.url}\n\n${pageText}`,
      }],
    });
  } catch (err) {
    // The raw model output is the only way to diagnose a bad_json failure
    // after the fact; keep it in the log, out of the UI.
    if (err.rawPreview) console.error('[sourceSync] unparseable extraction output:', err.rawPreview);
    markSourceChecked(source.id, { ok: false, error: err.message, found: 0 });
    return { ok: false, error: err.message, created: 0, updated: 0 };
  }

  if (!Array.isArray(items)) {
    markSourceChecked(source.id, { ok: false, error: 'Extraction did not return a list', found: 0 });
    return { ok: false, error: 'Extraction did not return a list', created: 0, updated: 0 };
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;

  db.exec('BEGIN');
  try {
    for (const item of items) {
      const title = stripCourseSuffix(item && item.title);
      if (!title) continue;
      const due = typeof item.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate)
        ? item.dueDate
        : null;
      // A week hint ("uke 35") is real information the page gave us; keep it
      // in the instructions rather than fabricating a concrete date for it.
      const hint = item.dueHint ? `Frist: ${item.dueHint}\n\n` : '';
      const unpublished = item.published === false ? '(Oppgaveteksten er ikke publisert ennå.)\n\n' : '';
      const instructions = `${hint}${unpublished}${item.instructions || ''}`.trim() || null;

      const outcome = upsertAssignment({
        courseId: source.course_id,
        title,
        dueDate: due,
        source: 'microsite',
        externalId: null,
        sourceId: source.id,
        sourceUrl: source.url,
        instructions,
      });
      if (outcome === 'created') created += 1;
      else if (outcome === 'updated') updated += 1;
      else skipped += 1;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    markSourceChecked(source.id, { ok: false, error: err.message, found: 0 });
    throw err;
  }

  markSourceChecked(source.id, { ok: true, found: items.length });
  return { ok: true, created, updated, skipped, total: items.length };
}

/**
 * Microsite sync.
 *
 * Several lecturers never mirror coursework into Canvas, so their course site
 * is the only source of truth for it. Page structure varies wildly between
 * lecturers, so extraction is done by the model rather than hand-written
 * selectors — with a prompt tuned hard against inventing assignments or
 * guessing deadlines, because a fabricated deadline is worse than none.
 */
async function syncMicrosite(source) {
  let pageText;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    // A saved course login (HTTP Basic) turns the paste-the-page fallback
    // back into an ordinary automatic sync. Credentials are held in memory
    // only — see sourceCredentials.cjs.
    const auth = sourceCredentials.authHeader(source.id);
    const res = await fetch(source.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: auth ? { Authorization: auth } : undefined,
    });
    clearTimeout(timer);
    if (!res.ok) {
      // 401/403 means the page is behind a login this process can't pass —
      // a real and common case for USN course sites, so say so precisely
      // enough that the UI can offer the right next step.
      const authWall = res.status === 401 || res.status === 403;
      const err = new Error(authWall
        // Distinguish "no login saved" from "the saved login was rejected",
        // otherwise a mistyped password looks identical to no password.
        ? (auth
          ? `The saved login was rejected (HTTP ${res.status}) — check the username and password.`
          : `The site needs a login (HTTP ${res.status}) — add the course login, or paste the page contents.`)
        : `site returned ${res.status}`);
      err.authWall = authWall;
      err.badCredentials = authWall && !!auth;
      throw err;
    }
    pageText = htmlToText(await res.text()).slice(0, MAX_PAGE_CHARS);
  } catch (err) {
    const message = err.name === 'AbortError' ? 'Timed out fetching the page' : err.message;
    markSourceChecked(source.id, { ok: false, error: message, found: 0 });
    return {
      ok: false,
      error: message,
      needsManualPaste: !!err.authWall,
      needsLogin: !!err.authWall && !err.badCredentials,
      badCredentials: !!err.badCredentials,
      created: 0,
      updated: 0,
    };
  }

  return extractFromText(source, pageText);
}

/** Sync every enabled source. Canvas once (its feed is account-wide), then each microsite. */
async function syncAll() {
  const results = { canvas: null, microsites: [] };

  try {
    results.canvas = await syncCanvas();
  } catch (err) {
    results.canvas = { ok: false, error: err.message };
  }

  const microsites = db.prepare(
    `SELECT * FROM assignment_sources WHERE kind = 'microsite' AND enabled = 1 AND url IS NOT NULL`
  ).all();

  for (const source of microsites) {
    try {
      const r = await syncMicrosite(source);
      results.microsites.push({ sourceId: source.id, courseId: source.course_id, ...r });
    } catch (err) {
      results.microsites.push({ sourceId: source.id, courseId: source.course_id, ok: false, error: err.message });
    }
  }
  return results;
}

module.exports = { syncCanvas, syncMicrosite, syncAll, extractFromText, htmlToText };
