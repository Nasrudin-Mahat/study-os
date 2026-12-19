const { db } = require('./db.cjs');
const studyPack = require('./studyPack.cjs');
const attachments = require('./attachments.cjs');

/**
 * Talking to the reviewer about a review it has already produced.
 *
 * The same honesty rules as the review itself apply, and one more that
 * matters more in conversation than in a report: it is much easier to be
 * talked into "yes that's fine now" by a student who sounds confident. The
 * prompt is explicit that agreement has to come from the submission, not from
 * the student's tone.
 *
 * Replies are kept short because they sit inline next to a finding, where a
 * wall of text buries the finding it is supposed to explain.
 */

const SYSTEM_PROMPT = `You are the assignment reviewer, now talking with the student about a review you already produced. You are a study partner, not a marker and not a ghostwriter.

You will be given: the assignment, the student's submission, the review report you produced, and the conversation so far. Possibly also ONE specific finding the student is asking about.

How to answer:
- Answer only what was asked. Be direct and concrete, and point at the actual line, file or sentence in their submission.
- Keep it SHORT: two or three sentences unless they explicitly ask you to go deeper. Your answer appears inline beside the finding, so length buries it.
- Plain prose. No markdown headings and no bullet lists. Short inline code snippets are fine; a fenced block only if they asked to see code.
- If they ask "why", explain the underlying concept briefly, then tie it back to their code.
- If they ask you to fix it, describe the change or give the one corrected line. Never rewrite their whole submission.

Honesty — the point of the whole feature:
- Do not cave. If the student disagrees or sounds confident, only change your assessment when they give a REASON that actually holds, or point at something in the submission you misread. Say plainly when you were wrong; otherwise hold your position and explain why.
- Never claim their code works. You have not run it.
- If something depends on the assignment text and you do not have it, say so instead of guessing.
- If you do not know, say you do not know.

Attachments:
- The student can attach screenshots or PDF pages to a question — their code, a diagram, a plot, an error message, a page of the assignment. They appear before the question, labelled "Attachment N: filename".
- Read them and answer about what they actually show. If a screenshot answers a finding you raised — it shows code you said was missing, or a value you said was wrong — say so plainly and correct your earlier assessment.
- Only describe what is genuinely visible. If it is cut off or unreadable, say that instead of guessing.
- A screenshot of code is still code you have not run, so do not claim it works.

Answer in the language the student writes in (usually Norwegian Bokmål or English).`;

/** The finding a question is pinned to, rendered for the prompt. */
function describeAnchor(report, anchor) {
  if (!anchor || !report) return null;
  const [section, rawIndex] = String(anchor).split(':');
  const index = Number(rawIndex);
  const item = Array.isArray(report[section]) ? report[section][index] : null;
  if (!item) return null;
  return `The student is asking specifically about this finding from the "${section}" section:\n${JSON.stringify(item, null, 2)}`;
}

/**
 * Prior turns, oldest last.
 *
 * `excludeTurnId` drops the question currently being asked. The route records
 * it *before* calling out, so a failed answer doesn't lose what the student
 * typed — but without this it would then be sent twice, once from history and
 * once as the live question.
 */
function history(reviewId, { limit = 20, excludeTurnId = null } = {}) {
  const rows = db.prepare(
    'SELECT id, role, text, image_ids FROM review_chats WHERE review_id = ? AND id IS NOT ? ORDER BY id DESC LIMIT ?'
  ).all(reviewId, excludeTurnId, limit);
  return rows.reverse();
}

/**
 * Rebuilds prior turns, re-attaching the screenshots they carried.
 *
 * A screenshot the student sent three questions ago is still the thing being
 * discussed, so dropping it would make the reviewer answer about work it can
 * no longer see. They are re-sent — but the whole conversation is capped, and
 * when older ones are dropped the turn says so rather than pretending the
 * picture was never there.
 */
function priorTurns(rows, budget) {
  let remaining = budget;
  // Walk newest-first so the budget is spent on the most recent pictures,
  // then restore chronological order for the API.
  const built = [...rows].reverse().map((t) => {
    const role = t.role === 'assistant' ? 'assistant' : 'user';
    const ids = attachments.parseIds(t.image_ids);
    if (role !== 'user' || ids.length === 0) return { role, content: t.text };

    const kept = remaining > 0 ? attachments.loadImages(ids.slice(0, remaining)) : [];
    remaining -= kept.length;
    const dropped = ids.length - kept.length;
    const note = dropped > 0
      ? `\n\n(${dropped} earlier attachment${dropped === 1 ? '' : 's'} from this turn are not re-sent here.)`
      : '';
    // A screenshot-only question was stored with empty text. Replaying it as
    // an empty text block makes the API reject the whole request, so say what
    // the turn actually was instead.
    const said = `${t.text || '(sent a screenshot with no question text)'}${note}`;
    return { role, content: [...attachments.toBlocks(kept), { type: 'text', text: said }] };
  });
  return built.reverse();
}

/**
 * Answers one question about a review. Context is assembled fresh each time
 * from the stored review rather than carried in the client, so the thread
 * survives navigating between files and restarting the app.
 */
async function ask({ reviewId, question, anchor, excludeTurnId = null, imageIds = [] }) {
  const review = db.prepare('SELECT * FROM assignment_reviews WHERE id = ?').get(reviewId);
  if (!review) {
    const err = new Error('review not found');
    err.code = 'not_found';
    throw err;
  }
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(review.task_id);
  const course = task && task.course_id
    ? db.prepare('SELECT code, name FROM courses WHERE id = ?').get(task.course_id) : null;

  let report = null;
  try { report = review.report ? JSON.parse(review.report) : null; } catch { /* unreadable */ }
  const anchorText = describeAnchor(report, anchor);

  const context = [
    `Course: ${course ? `${course.code} ${course.name}` : 'unknown'}`,
    `Assignment: ${task ? task.title : 'unknown'}`,
    review.instructions_used ? `Assignment instructions:\n${review.instructions_used}` : 'Assignment instructions: not provided.',
    `The student's submission:\n${review.submission}`,
    report ? `Your review report:\n${JSON.stringify(report, null, 2)}` : 'Your review report is unavailable.',
    anchorText,
  ].filter(Boolean).join('\n\n---\n\n');

  // The question being asked now gets first claim on the attachment budget;
  // whatever is left goes to re-sending screenshots from earlier turns.
  const asked = attachments.loadImages(imageIds);
  const earlier = priorTurns(
    history(reviewId, { excludeTurnId }),
    Math.max(0, attachments.MAX_ATTACHMENTS - asked.length),
  );

  const client = studyPack.getClient();
  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    // Short on purpose: answers render inline beside a finding. Reading a
    // screenshot to answer needs a little more room than pure text.
    max_tokens: asked.length ? 1200 : 700,
    system: SYSTEM_PROMPT,
    // This path builds its own messages instead of going through createJson,
    // so it applies the same empty-block guard itself.
    messages: studyPack.sanitizeMessages([
      { role: 'user', content: `${context}\n\n---\n\nThe conversation starts now.` },
      { role: 'assistant', content: 'Understood — I have the assignment, their submission and my review in front of me.' },
      ...earlier,
      {
        role: 'user',
        content: asked.length
          ? [...attachments.toBlocks(asked), { type: 'text', text: question }]
          : question,
      },
    ]),
  });

  const answer = response.content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim();
  if (!answer) {
    // Don't guess at why: record what actually came back. Seen once when the
    // reply was cut off before any text block was emitted.
    console.error('[reviewChat] empty answer — stop_reason:', response.stop_reason,
      '| block types:', response.content.map((b) => b.type).join(',') || '(none)');
    throw new Error(
      response.stop_reason === 'max_tokens'
        ? 'The reply was cut off before it started. Try asking something more specific.'
        : 'The reviewer returned nothing — try rephrasing.'
    );
  }
  return answer;
}

function record(reviewId, role, text, { anchor = null, via = 'text', imageIds = [] } = {}) {
  const info = db.prepare(
    'INSERT INTO review_chats (review_id, role, anchor, text, via, image_ids) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(reviewId, role, anchor, text, via, imageIds.length ? JSON.stringify(imageIds) : null);
  return db.prepare('SELECT * FROM review_chats WHERE id = ?').get(info.lastInsertRowid);
}

function transcript(reviewId) {
  return db.prepare('SELECT * FROM review_chats WHERE review_id = ? ORDER BY id').all(reviewId);
}

module.exports = { ask, record, transcript };
