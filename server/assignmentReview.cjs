const studyPack = require('./studyPack.cjs');
const attachments = require('./attachments.cjs');

/**
 * AI pre-submission review.
 *
 * Deliberately a *reviewer*, not a ghostwriter: it compares what the lecturer
 * asked against what the student actually wrote, and reports gaps. It never
 * produces a replacement submission. See the "Scope" rules in the prompt —
 * that boundary is enforced in the instructions, in the output shape (there
 * is nowhere to put a rewritten answer), and by capping suggestions to
 * sentence-level fixes with a stated reason.
 */

const SYSTEM_PROMPT = `You are reviewing a university student's assignment BEFORE they submit it. You compare what the assignment asked for against what the student actually wrote, and report what still needs fixing.

Scope — this matters:
- You are a reviewer, not a ghostwriter. Never write the student's answer for them, and never output a rewritten version of their whole submission.
- Grammar suggestions must be sentence-level: quote the original, give the corrected sentence, and say why.
- The student may be writing in Norwegian (Bokmål) with English technical terms. Review in the language the submission is written in.
- The submission may include SOURCE FILES, inlined as "--- file: name.py ---" followed by a fenced code block. When it does:
  - Review the code as code. Judge correctness, edge cases, whether it actually does what the task asked, naming, structure and readability. Do NOT spell-check code or comment on its punctuation.
  - Use the "language" section for code-quality fixes instead of grammar: quote the exact original line as "original", give the improved line as "suggestion", and explain why in "reason". Never rewrite a whole file.
  - If you can see a genuine bug, put it in "correctness" with severity "confirmed" and say precisely which line and why. If you merely suspect one — behaviour you cannot verify without running it, an edge case that depends on input you cannot see — use severity "check" instead. Never claim code works; you have not run it.
  - Missing files the task required (a test file, a header, a README) belong in "missing".
- The submission may also include SCREENSHOTS or PDF pages the student attached — a diagram they drew, a circuit, a plot, a spreadsheet, a photo of handwritten working, or a screenshot of their program's output or an error. They are shown to you before the text, each labelled "Attachment N: filename". When they are present:
  - Look at them properly and judge what they actually show. A wrong arrow on an ER diagram, a mislabelled axis, an off-by-one in a truth table, a plot that contradicts the text — these are exactly what the student cannot see themselves.
  - Refer to an attachment by its label and number so the student knows which one you mean.
  - Only describe what is genuinely visible. If a screenshot is cut off, too low-resolution, or blurry to read, say so in "correctness" with severity "check" rather than guessing at it.
  - An attachment the assignment asked for but that is absent (a required screenshot of a running program, a required diagram) belongs in "missing".

Honesty rules — the most important part:
- Only mark a requirement "answered" if you can actually see it addressed in the submission.
- Distinguish clearly between something you are CONFIRMED is wrong, and something the student should DOUBLE-CHECK because you cannot verify it (e.g. a numeric result you cannot recompute, a claim about their own code you cannot run, a diagram you cannot see).
- Never claim something is correct just to be encouraging. A false "looks good" costs the student marks.
- If the assignment instructions are vague or missing, say so rather than inventing requirements.

Return ONLY a single JSON object, no markdown fences, no commentary:
{
  "readiness": "ready" | "minor" | "needs-work",
  "summary": "2-3 sentences: what state the work is in and the single most important thing to fix",
  "requirements": [
    {
      "requirement": "what the assignment asked for, in the student's language",
      "status": "answered" | "partial" | "missing" | "unclear",
      "note": "where it is addressed, or what is missing"
    }
  ],
  "correctness": [
    {
      "severity": "confirmed" | "check",
      "level": "critical" | "warning" | "suggestion" | "info",
      "file": "the file name if this concerns one of the inlined source files, else null",
      "issue": "what is wrong or questionable",
      "where": "which part of the submission",
      "suggestion": "what to do about it"
    }
  ],
  "language": [
    { "original": "the exact sentence or line as written", "suggestion": "corrected version", "reason": "why", "level": "warning" | "suggestion" | "info", "file": "file name if it concerns a source file, else null" }
  ],
  "structure": [
    { "issue": "clarity/organisation problem", "suggestion": "how to restructure", "level": "warning" | "suggestion" | "info", "file": "file name if it concerns a source file, else null" }
  ],
  "missing": ["anything the assignment required that is absent entirely: sections, screenshots, diagrams, code, references, word count"],
  "checklist": ["short ordered list of the most important things to fix before submitting"]
}

Any array may be empty. "readiness" should be "ready" only when nothing in "missing" and no "confirmed" correctness issue remains.`;

function asString(v) {
  return typeof v === 'string' ? v.trim() : '';
}
function asArray(v) {
  return Array.isArray(v) ? v : [];
}

const VALID_STATUS = new Set(['answered', 'partial', 'missing', 'unclear']);
const VALID_SEVERITY = new Set(['confirmed', 'check']);
const VALID_READINESS = new Set(['ready', 'minor', 'needs-work']);
/** Ordered most to least urgent — the UI sorts and filters on this. */
const LEVELS = ['critical', 'warning', 'suggestion', 'info'];

function levelOf(item, fallback) {
  const v = item && typeof item.level === 'string' ? item.level.toLowerCase() : '';
  if (LEVELS.includes(v)) return v;
  // "informational" is the word in common use; accept it for "info".
  if (v === 'informational') return 'info';
  return fallback;
}

/** Which inlined source file a finding concerns, if any. */
function fileOf(item) {
  const v = asString(item && item.file);
  return v && v.toLowerCase() !== 'null' ? v : null;
}

/**
 * Coerce the model's response into exactly the shape the UI indexes into.
 * Same reasoning as the study-pack normalizer: a structurally-wrong but
 * syntactically-valid response must not be able to blank the review screen.
 */
function normalizeReview(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    const err = new Error('The review came back in an unexpected shape. Try again.');
    err.code = 'bad_shape';
    throw err;
  }

  const requirements = asArray(raw.requirements)
    .map((r) => ({
      requirement: asString(r && r.requirement),
      status: VALID_STATUS.has(r && r.status) ? r.status : 'unclear',
      note: asString(r && r.note),
    }))
    .filter((r) => r.requirement);

  const correctness = asArray(raw.correctness)
    .map((c) => ({
      severity: VALID_SEVERITY.has(c && c.severity) ? c.severity : 'check',
      // A confirmed bug defaults to critical, an unverifiable one to a
      // warning, so an older/lazier response still sorts sensibly.
      level: levelOf(c, VALID_SEVERITY.has(c && c.severity) && c.severity === 'confirmed' ? 'critical' : 'warning'),
      file: fileOf(c),
      issue: asString(c && c.issue),
      where: asString(c && c.where),
      suggestion: asString(c && c.suggestion),
    }))
    .filter((c) => c.issue);

  const language = asArray(raw.language)
    .map((l) => ({
      original: asString(l && l.original),
      suggestion: asString(l && l.suggestion),
      reason: asString(l && l.reason),
      level: levelOf(l, 'suggestion'),
      file: fileOf(l),
    }))
    // A "fix" identical to the original is noise, not feedback.
    .filter((l) => l.original && l.suggestion && l.original !== l.suggestion);

  const structure = asArray(raw.structure)
    .map((s) => ({
      issue: asString(s && s.issue),
      suggestion: asString(s && s.suggestion),
      level: levelOf(s, 'suggestion'),
      file: fileOf(s),
    }))
    .filter((s) => s.issue);

  let readiness = VALID_READINESS.has(raw.readiness) ? raw.readiness : 'needs-work';
  const missing = asArray(raw.missing).map(asString).filter(Boolean);
  const hasConfirmed = correctness.some((c) => c.severity === 'confirmed');
  // Don't let the model call something submission-ready while it is
  // simultaneously reporting a hard blocker.
  if (readiness === 'ready' && (missing.length > 0 || hasConfirmed)) readiness = 'minor';

  return {
    readiness,
    summary: asString(raw.summary),
    requirements,
    correctness,
    language,
    structure,
    missing,
    checklist: asArray(raw.checklist).map(asString).filter(Boolean),
  };
}

const MAX_CHARS = 120000;

/**
 * Runs a review. `instructions` is what the lecturer asked for; `submission`
 * is the student's work. Both are required — without the instructions the
 * model can only grammar-check, which is not what this feature is for.
 */
async function reviewAssignment({ course, title, instructions, rubric, submission, images = [] }) {
  const work = asString(submission);
  // Screenshots alone are a complete submission for a hand-drawn diagram or a
  // photographed calculation, so only require text when nothing is attached.
  if (!work && images.length === 0) {
    const err = new Error('Add your work before running a review.');
    err.code = 'empty_submission';
    throw err;
  }

  const parts = [];
  if (course) parts.push(`Course: ${course}`);
  if (title) parts.push(`Assignment: ${title}`);
  parts.push('');
  parts.push('=== ASSIGNMENT INSTRUCTIONS ===');
  parts.push(asString(instructions) || '(The student did not provide the assignment text. Review what you can, and say clearly in "summary" that requirement-coverage could not be checked without it.)');
  if (asString(rubric)) {
    parts.push('');
    parts.push('=== GRADING RUBRIC ===');
    parts.push(asString(rubric));
  }
  parts.push('');
  parts.push("=== STUDENT'S SUBMISSION ===");
  parts.push(work || '(The work itself is in the attached screenshots below.)');

  // Attachments go before the text, labelled, so findings can name them.
  const content = [
    ...attachments.toBlocks(images),
    { type: 'text', text: parts.join('\n').slice(0, MAX_CHARS) },
  ];

  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    // Reading several screenshots and reporting on each needs more room than
    // a text-only review, which was already using most of 8192.
    max_tokens: images.length ? 12000 : 8192,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content }],
  });

  return normalizeReview(raw);
}

module.exports = { reviewAssignment, normalizeReview };
