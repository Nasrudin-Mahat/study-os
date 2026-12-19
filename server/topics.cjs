const { db } = require('./db.cjs');
const studyPack = require('./studyPack.cjs');
const canvas = require('./canvas.cjs');
const vision = require('./vision.cjs');
const sourceCredentials = require('./sourceCredentials.cjs');
const { htmlToText } = require('./assignments.cjs');

/**
 * Keeping "current topic" and "next topic" true without anyone typing them.
 *
 * Every course at USN publishes a fremdriftsplan — a week-by-week table of
 * what is taught when — but each publishes it somewhere different: two on
 * their own password-protected site, two on a Canvas front page, two as a
 * shared PDF in Canvas Files. The topics themselves were dead fields until
 * now precisely because there was no single place to read them from.
 *
 * So this tries each source a course actually has, in order of how reliable
 * it is, and stops at the first that yields a plan. What it will not do is
 * guess: if no source produces a week table, the topics are left exactly as
 * they were, because a wrong topic here misdirects the warm-ups, the
 * revision plan and the exam weighting downstream.
 */

const FILE_SEARCH_TERM = 'fremdrift';
// Enough of a page to hold a semester's table without paying for the rest.
const MAX_PLAN_CHARS = 40000;

const SYSTEM_PROMPT = `You read a university course's "fremdriftsplan" — a week-by-week teaching plan — and report what is being taught in a specific week.

You will be given the plan (as text, or as a PDF) and the ISO week number of the current week.

Rules:
- Find the row for the CURRENT week, and the row for the FOLLOWING week.
- "currentTopic" is what is taught in the current week. "nextTopic" is what is taught in the following week.
- Use the plan's own wording for topics, in its own language (usually Norwegian Bokmål). Tidy it into a readable phrase — strip chapter numbers, page ranges, exercise lists, lecturer names and file links — but do not translate it or invent a better name for it.
- If the following week repeats the current week's topic, look further ahead and use the next week whose topic actually CHANGES. Repeating the same text in both fields is useless to the student.
- If a week is marked as having no teaching (holiday, "ingen undervisning", "alternativ undervisning", self-study), skip past it for "nextTopic".
- Some plans cover two subjects at once, marked with a prefix such as (M) for maths and (F) for physics. You will be told which subject to read; take only that subject's entries.
- If the plan has no row for the current week — the semester has not started, or has finished — set that field to null. Do NOT substitute a nearby week.
- If the text you are given is not a week-by-week plan at all, set both to null. An empty answer is correct and expected; a guess is not.

Return ONLY a JSON object, no prose, no code fences:
{"currentTopic": "..." | null, "nextTopic": "..." | null, "weekFound": true | false}`;

/** ISO-8601 week number, which is what Norwegian course plans are keyed by. */
function isoWeek(date = new Date()) {
  const t = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - yearStart) / 86400000 + 1) / 7);
}

/**
 * Asks the model to read one plan. `pdf` carries raw bytes instead of text.
 * Returns { currentTopic, nextTopic } with nulls where the plan is silent.
 */
async function readPlan({ courseLabel, subjectHint, week, text, pdf }) {
  const client = studyPack.getClient();
  const instruction = `Course: ${courseLabel}\n`
    + `Current ISO week: ${week}. The following week is ${week + 1}.\n`
    + (subjectHint ? `Read ONLY the entries for: ${subjectHint}.\n` : '')
    + '\nThe plan follows.';

  const content = pdf
    ? [
      { type: 'document', source: { type: 'base64', media_type: vision.PDF_TYPE, data: pdf.toString('base64') } },
      { type: 'text', text: instruction },
    ]
    : `${instruction}\n\n${String(text).slice(0, MAX_PLAN_CHARS)}`;

  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 1000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content }],
  });

  const clean = (v) => {
    const s = typeof v === 'string' ? v.trim() : '';
    // The model is told to use null; guard against it writing the word.
    return s && s.toLowerCase() !== 'null' ? s : null;
  };
  return { currentTopic: clean(raw && raw.currentTopic), nextTopic: clean(raw && raw.nextTopic) };
}

/** Fetches a course microsite, using the saved login when there is one. */
async function fetchMicrosite(source) {
  const auth = sourceCredentials.authHeader(source.id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(source.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: auth ? { Authorization: auth } : undefined,
    });
    if (!res.ok) return null;
    return htmlToText(await res.text());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where a course's plan might live, most specific first.
 *
 * A lecturer's own site beats Canvas: it is where they actually work, so it
 * is the more current of the two when they disagree.
 */
async function collectPlan(course, canvasCourseId) {
  // 1. The course's own microsite.
  const microsite = db.prepare(
    `SELECT * FROM assignment_sources WHERE course_id = ? AND kind = 'microsite' AND enabled = 1 AND url IS NOT NULL`
  ).get(course.id);
  if (microsite) {
    const text = await fetchMicrosite(microsite);
    if (text && text.length > 200) {
      return { text, origin: `Kursnettsted (${new URL(microsite.url).hostname})` };
    }
  }

  if (!canvas.hasToken() || !canvasCourseId) return null;

  // 2. The Canvas front page, where several lecturers paste the whole table.
  const body = await canvas.frontPage(canvasCourseId);
  if (body) {
    const text = htmlToText(body);
    if (text && /uke/i.test(text) && text.length > 200) {
      return { text, origin: 'Canvas course page' };
    }
  }

  // 3. A fremdriftsplan PDF in Canvas Files — read as a document, since the
  //    structure of the table is the content and flattening it loses the weeks.
  const files = await canvas.findFiles(canvasCourseId, FILE_SEARCH_TERM);
  const pdf = files.find((f) => /pdf$/i.test(f.filename || f.display_name || ''));
  if (pdf) {
    const bytes = await canvas.downloadFile(pdf);
    if (bytes && bytes.length && bytes.length <= vision.MAX_PDF_BYTES) {
      return { pdf: bytes, origin: `Canvas file: ${pdf.display_name || pdf.filename}` };
    }
  }

  return null;
}

/**
 * Matches an app course to its Canvas course.
 *
 * Canvas course names embed the code ("PB1110 1 Databasesystemer 26H
 * Vestfold"), so the code is the reliable join — the names alone differ.
 */
function matchCanvasCourse(course, canvasCourses) {
  const code = String(course.code || '').toLowerCase().replace(/\s+/g, '');
  if (!code) return null;
  const hit = canvasCourses.find((c) => {
    const haystack = `${c.name || ''} ${c.course_code || ''}`.toLowerCase().replace(/\s+/g, '');
    return haystack.includes(code);
  });
  return hit ? hit.id : null;
}

/**
 * Refreshes topics for one course. Returns a result describing what happened,
 * so the UI can explain a miss rather than silently doing nothing.
 */
async function refreshCourse(course, canvasCourses, week) {
  const canvasId = matchCanvasCourse(course, canvasCourses);
  let plan;
  try {
    plan = await collectPlan(course, canvasId);
  } catch (err) {
    return { courseId: course.id, ok: false, error: err.message };
  }
  if (!plan) {
    return { courseId: course.id, ok: false, error: 'No fremdriftsplan found for this course.' };
  }

  let read;
  try {
    read = await readPlan({
      courseLabel: `${course.code} ${course.name}`,
      // The TRES plan covers maths and physics in one table, tagged (M)/(F).
      subjectHint: course.topic_subject_hint || null,
      week,
      text: plan.text,
      pdf: plan.pdf,
    });
  } catch (err) {
    return { courseId: course.id, ok: false, error: err.message, origin: plan.origin };
  }

  if (!read.currentTopic && !read.nextTopic) {
    return { courseId: course.id, ok: false, error: `Read ${plan.origin}, but it had no row for week ${week}.`, origin: plan.origin };
  }

  // Never blank a topic the student can see just because this week's row was
  // silent — keep whatever is already there for that field.
  db.prepare(`
    UPDATE courses SET
      current_topic = COALESCE(?, current_topic),
      next_topic = COALESCE(?, next_topic),
      topics_source = ?,
      topics_updated_at = datetime('now'),
      topics_week = ?
    WHERE id = ?
  `).run(read.currentTopic, read.nextTopic, plan.origin, week, course.id);

  return {
    courseId: course.id,
    ok: true,
    origin: plan.origin,
    currentTopic: read.currentTopic,
    nextTopic: read.nextTopic,
  };
}

/** Refreshes every course, or one when `courseId` is given. */
async function refresh({ courseId = null } = {}) {
  const week = isoWeek();
  const courses = courseId
    ? db.prepare('SELECT * FROM courses WHERE id = ?').all(courseId)
    : db.prepare('SELECT * FROM courses').all();

  let canvasCourses = [];
  if (canvas.hasToken()) {
    try {
      canvasCourses = await canvas.courses();
    } catch (err) {
      // A bad Canvas token must not stop the microsites from working.
      console.error('[topics] could not list Canvas courses:', err.message);
    }
  }

  const results = [];
  for (const course of courses) {
    results.push(await refreshCourse(course, canvasCourses, week));
  }
  return { week, results };
}

module.exports = { refresh, refreshCourse, readPlan, isoWeek, matchCanvasCourse };
