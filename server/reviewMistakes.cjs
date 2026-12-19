const studyPack = require('./studyPack.cjs');

/**
 * Turning an assignment review into things worth practising later.
 *
 * A review is the sharpest evidence of misconception the app ever produces —
 * it names exactly what you got wrong, on work you cared about — and until now
 * it was written once and never read again. This converts the durable errors
 * in a report into Mistake Bank entries, so they come back as retrieval
 * instead of surviving to the exam.
 *
 * Two rules shape the whole design:
 *
 * 1. Bank CONCEPTS, not incidents. "Line 14 divides by zero" is an event;
 *    "doesn't guard division against a zero denominator" is the thing that
 *    will recur. Only the second is worth scheduling.
 * 2. Nothing is filed automatically. The student picks from suggestions, so
 *    the bank stays a short list of real weaknesses rather than a dump of
 *    every comma the reviewer disliked. A flooded bank gets ignored, and an
 *    ignored bank teaches nothing.
 */

const SYSTEM_PROMPT = `You read an AI review of a university student's assignment and pull out the misconceptions worth practising again later.

You are filling a "mistake bank": a short list of conceptual errors that get re-tested weeks later, mixed in with the student's other practice. So you are looking for what will RECUR, not for a list of what the review said.

Include an item only if all of these hold:
- It is a genuine error or gap, not a style preference, a naming nit, or a formatting point.
- It reflects a misunderstanding that would show up again on a different task. "Confused foreign key with primary key" recurs. "Typo in a variable name" does not.
- It is something the student could be re-tested on without seeing this specific assignment again.

Explicitly EXCLUDE:
- Spelling, grammar and punctuation.
- Anything the review only flagged as worth double-checking rather than confirmed wrong, UNLESS the underlying concept is clearly shaky.
- Missing deliverables that are purely administrative (a missing filename, a missing header).
- Anything you would have to restate the whole assignment to ask about.

For each item:
- "concept": a SHORT canonical topic name in the material's own language, the kind that is reused across many questions — e.g. "kardinalitet", "primærnøkler", "pekere", "bitmanipulasjon", "normalisering". Not a sentence. Prefer a standard course term over an invented phrase, because these names are how mastery is tracked across the whole app.
- "summary": one plain sentence naming the misconception itself, written so it still makes sense months later with no memory of this assignment. Start with the error, not with "the student".
- "detail": one or two sentences on what specifically went wrong here and what the correct understanding is. This is what the student reads when the mistake resurfaces.

Return between 0 and 5 items. Zero is the correct answer for a review that found only wording problems — do not pad, and do not merge two unrelated errors to reach a number.

Return ONLY a JSON array, no prose, no code fences:
[{"concept": "...", "summary": "...", "detail": "..."}]`;

const asString = (v) => (typeof v === 'string' ? v.trim() : '');

/** The parts of a report worth showing the extractor, as readable text. */
function renderReport(report) {
  const parts = [];
  if (asString(report.summary)) parts.push(`Overall: ${report.summary}`);

  const correctness = Array.isArray(report.correctness) ? report.correctness : [];
  if (correctness.length) {
    parts.push('\nCorrectness findings:');
    for (const c of correctness) {
      parts.push(`- [${c.severity === 'confirmed' ? 'CONFIRMED WRONG' : 'needs checking'}]`
        + `${c.file ? ` (${c.file})` : ''} ${asString(c.issue)}`
        + `${asString(c.where) ? ` — where: ${c.where}` : ''}`
        + `${asString(c.suggestion) ? ` — suggested: ${c.suggestion}` : ''}`);
    }
  }

  const requirements = (Array.isArray(report.requirements) ? report.requirements : [])
    .filter((r) => r.status === 'missing' || r.status === 'partial');
  if (requirements.length) {
    parts.push('\nRequirements not fully met:');
    for (const r of requirements) parts.push(`- [${r.status}] ${asString(r.requirement)} — ${asString(r.note)}`);
  }

  const missing = (Array.isArray(report.missing) ? report.missing : []).map(asString).filter(Boolean);
  if (missing.length) parts.push(`\nMissing entirely:\n${missing.map((m) => `- ${m}`).join('\n')}`);

  const structure = Array.isArray(report.structure) ? report.structure : [];
  if (structure.length) {
    parts.push('\nStructure notes:');
    for (const s of structure) parts.push(`- ${asString(s.issue)}${asString(s.suggestion) ? ` — ${s.suggestion}` : ''}`);
  }

  // `language` is deliberately omitted: it is grammar and phrasing, which the
  // prompt excludes anyway, and including it only invites the model to bank a
  // spelling correction as a misconception.
  return parts.join('\n');
}

/**
 * True when a report contains anything that could yield a mistake at all.
 * Saves a model call on a clean review, which is the common case for work
 * the student already fixed.
 */
function hasBankableContent(report) {
  if (!report || typeof report !== 'object') return false;
  const correctness = Array.isArray(report.correctness) ? report.correctness : [];
  const missing = Array.isArray(report.missing) ? report.missing : [];
  const shortfall = (Array.isArray(report.requirements) ? report.requirements : [])
    .filter((r) => r.status === 'missing' || r.status === 'partial');
  return correctness.length > 0 || missing.length > 0 || shortfall.length > 0;
}

/**
 * Suggests mistakes from one review. Returns [] rather than throwing when
 * there is nothing to bank, so the caller can treat "clean review" and
 * "nothing worth practising" the same way.
 */
async function suggest({ course, title, report, submission }) {
  if (!hasBankableContent(report)) return [];

  const rendered = renderReport(report);
  if (!rendered.trim()) return [];

  const context = [
    course ? `Course: ${course}` : null,
    title ? `Assignment: ${title}` : null,
    '',
    '=== THE REVIEW ===',
    rendered,
    '',
    "=== THE STUDENT'S SUBMISSION (for context on what they actually wrote) ===",
    // Enough to judge what the findings refer to without paying for the lot.
    String(submission || '').slice(0, 12000),
  ].filter((x) => x !== null).join('\n');

  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 2000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: context }],
  });

  return (Array.isArray(raw) ? raw : [])
    .map((m) => ({
      concept: asString(m && m.concept),
      summary: asString(m && m.summary),
      detail: asString(m && m.detail),
    }))
    .filter((m) => m.concept && m.summary)
    .slice(0, 5);
}

module.exports = { suggest, hasBankableContent, renderReport };
