const Anthropic = require('@anthropic-ai/sdk');
const fs = require('node:fs');
const path = require('node:path');

// The Anthropic API key lives only in memory in this process (see
// index.cjs's PUT /api/internal/anthropic-key) — never in SQLite, never in a
// .env file. main.cjs pushes it here after decrypting it from safeStorage.
let apiKey = '';
function setApiKey(key) { apiKey = key || ''; }
function hasApiKey() { return !!apiKey; }

/**
 * Shared Anthropic client for every AI feature (study packs, microsite
 * assignment extraction, assignment review). Centralized here so the
 * in-memory-only key never has to be handed around or duplicated.
 * Throws a `no_api_key`-coded error rather than returning a broken client.
 */
function getClient() {
  if (!apiKey) {
    const err = new Error('No Anthropic API key configured — add one in Settings.');
    err.code = 'no_api_key';
    throw err;
  }
  return new Anthropic({ apiKey });
}

/**
 * Scans out the first complete JSON value in a string.
 *
 * Needed because a model that is told "return only JSON" still sometimes
 * appends a sentence after it ("Note: this page also mentions…"). Taking the
 * whole response then fails with "Unexpected non-whitespace character after
 * JSON", throwing away a perfectly good object over trailing prose. Depth
 * counting has to respect string literals and escapes, or a brace inside an
 * assignment title would end the scan early.
 */
function extractFirstJson(text) {
  const start = text.search(/[[{]/);
  if (start === -1) return null;
  const open = text[start];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null; // unbalanced — typically a max_tokens truncation
}

/**
 * Removes an outer ```json fence.
 *
 * A non-greedy `/```...```/ ` match is wrong here: transcribed study material
 * routinely *contains* a fenced code block (a photo of Python, say), and the
 * lazy match stops at that inner closing fence, truncating the JSON. So take
 * everything between the end of the opening fence line and the LAST fence in
 * the response instead.
 */
function stripOuterFence(text) {
  if (!text.startsWith('```')) return text;
  const firstNewline = text.indexOf('\n');
  if (firstNewline === -1) return text;
  const lastFence = text.lastIndexOf('```');
  return lastFence > firstNewline
    ? text.slice(firstNewline + 1, lastFence).trim()
    : text.slice(firstNewline + 1).trim();
}

/**
 * Escapes raw control characters that appear *inside* JSON string literals.
 *
 * The one failure a retry cannot fix. Asked for a code review, the model puts
 * a multi-line snippet in "suggestion" and writes the newlines literally:
 *
 *   {"suggestion": "if n == 0:
 *       return 0"}
 *
 * That is invalid JSON ("Bad control character in string literal") and it
 * fails the same way every attempt, because it is what the content *is*, not
 * a random slip. Escaping them recovers the exact text the model meant to
 * send. Only characters inside a string are touched, so the JSON structure
 * itself cannot be altered by this pass.
 */
function repairControlChars(text) {
  const BACKSLASH = 92;
  const QUOTE = 34;
  let out = '';
  let inString = false;
  let escaped = false;
  let repaired = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (escaped) { out += ch; escaped = false; continue; }
    if (inString && code === BACKSLASH) { out += ch; escaped = true; continue; }
    if (code === QUOTE) { inString = !inString; out += ch; continue; }
    if (inString && code < 0x20) {
      repaired += 1;
      // JSON.stringify already knows the right escape for every control
      // character; slicing off its quotes leaves just the escaped form.
      out += JSON.stringify(ch).slice(1, -1);
      continue;
    }
    out += ch;
  }
  // null means there was nothing to repair, so re-parsing would be pointless.
  return repaired ? out : null;
}

/**
 * Calls the model and parses JSON, retrying once if the reply doesn't parse.
 *
 * Malformed JSON here is *intermittent*, not deterministic — the same
 * submission that failed once parsed fine on the next attempt. That is worth
 * a retry rather than more parser cleverness: the student sees a red error on
 * work they just spent an hour on, and re-running by hand costs another call
 * anyway. The retry appends an explicit reminder, since the usual failure is
 * prose or an unescaped newline creeping into a string.
 */
async function createJson(client, params, { retries = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const safe = { ...params, messages: sanitizeMessages(params.messages) };
    const response = await client.messages.create(
      attempt === 0
        ? safe
        : {
          ...safe,
          system: `${params.system}\n\nIMPORTANT: your previous reply could not be parsed as JSON. Return ONLY the raw JSON object. No prose before or after, no markdown fences, and every newline inside a string must be escaped as \\n.`,
        },
    );
    try {
      return parseJsonResponse(response);
    } catch (err) {
      lastError = err;
      // A truncated reply won't be fixed by asking again — it needs less input.
      if (err.code !== 'bad_json' || response.stop_reason === 'max_tokens') throw err;
      if (err.rawPreview) {
        console.error(`[createJson] attempt ${attempt + 1} unparseable:`, err.rawPreview);
      }
    }
  }
  throw lastError;
}

/**
 * Records an unparseable reply to a file.
 *
 * In the packaged app nothing captures the server's stdout, so console.error
 * is invisible exactly when a real failure happens on the student's machine.
 * The raw reply is the only thing that makes this class of bug diagnosable
 * after the fact, so it goes to a file next to the database. Best-effort by
 * design: a logging problem must never turn into a failed review.
 */
function logBadJson(raw, stopReason) {
  try {
    const dir = process.env.STUDY_OS_USER_DATA || path.join(__dirname, '..', '.data');
    const entry = [
      '--- ' + new Date().toISOString() + ' (stop_reason: ' + stopReason + ') ---',
      raw.slice(0, 4000),
      '',
    ].join('\n');
    fs.appendFileSync(path.join(dir, 'json-failures.log'), entry);
  } catch {
    // Nothing sensible to do — never let logging break the caller.
  }
}

/**
 * Removes empty text blocks from outgoing messages.
 *
 * The API rejects a request outright with "text content blocks must be
 * non-empty" if any block has blank text, and it is easy to produce one by
 * accident: replaying a stored chat turn whose text was empty because the
 * student sent only a screenshot, or joining strings that all happen to be
 * blank. One such block fails the whole call, so it is stripped centrally
 * rather than guarded at each of the half-dozen places that build content.
 */
function sanitizeMessages(messages) {
  return (messages || []).map((m) => {
    if (typeof m.content === 'string') {
      return m.content.trim() ? m : { ...m, content: '(no text)' };
    }
    if (!Array.isArray(m.content)) return m;
    const blocks = m.content.filter(
      (b) => !(b && b.type === 'text' && !String(b.text || '').trim()),
    );
    // A turn stripped down to nothing would break the user/assistant
    // alternation, so keep a placeholder rather than dropping the message.
    return { ...m, content: blocks.length ? blocks : [{ type: 'text', text: '(no text)' }] };
  });
}

/** Pull the first JSON object/array out of a model response. */
function parseJsonResponse(response) {
  const raw = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  const trimmed = raw.trim();
  const candidate = stripOuterFence(trimmed);

  // Strictest first: if the whole thing parses, use it verbatim.
  try {
    return JSON.parse(candidate);
  } catch {
    const scanned = extractFirstJson(candidate);
    if (scanned) {
      try {
        return JSON.parse(scanned);
      } catch { /* fall through to the shared error below */ }
    }
  }

  // Last resort: the model wrote real newlines inside a string.
  const repaired = repairControlChars(candidate);
  if (repaired) {
    try {
      return JSON.parse(repaired);
    } catch {
      const scanned = extractFirstJson(repaired);
      if (scanned) {
        try {
          return JSON.parse(scanned);
        } catch { /* genuinely unparseable — fall through */ }
      }
    }
  }

  const parseErr = new Error(
    response.stop_reason === 'max_tokens'
      ? 'The model ran out of output space before finishing. Try again with less input.'
      : 'The model returned output that was not valid JSON.'
  );
  parseErr.code = 'bad_json';
  // Kept for the server log only — never surfaced to the UI, but the one
  // thing that makes this class of failure diagnosable after the fact.
  parseErr.rawPreview = trimmed.slice(0, 400);
  logBadJson(trimmed, response.stop_reason);
  throw parseErr;
}

// Source material is either a lecture transcript or notes the student typed
// themselves in Learning Studio — the prompt stays neutral between the two so
// the same generator serves both.
const SYSTEM_PROMPT = `You turn a university student's study material — either a lecture transcript or notes they wrote themselves — into a study pack. The material is likely Norwegian (Bokmål) with English technical terms mixed in — keep the study pack in the same language as the source material.

Rules:
- Everything you write must be strictly derivable from the material. Never invent facts, examples, dates, or names that aren't in it.
- If the material is too short, garbled, or empty to produce a real study pack, still return valid JSON with your best honest effort — an empty array is fine, do not pad with invented content.
- Every quiz question must have exactly four options, and "correctIndex" must be the 0-based index of the correct one.
- Output ONLY a single JSON object matching this exact shape, no markdown code fences, no commentary before or after:

{
  "summary": "2-4 sentence summary of the material",
  "keyPoints": ["5 to 8 short key points"],
  "flashcards": [{"front": "question or term", "back": "answer or definition"}] (12 to 20 items),
  "quiz": [{"question": "string", "options": ["four options"], "correctIndex": 0, "explanation": "why that's correct"}] (10 to 20 items — cover as much of the material as genuinely supports a distinct question; never pad with near-duplicate or trivial questions just to hit the count)
}`;

function extractJson(text) {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  return fenced ? fenced[1] : trimmed;
}

/**
 * Coerces whatever the model returned into the exact shape the renderer
 * indexes into. Without this a syntactically-valid but structurally-wrong
 * response (missing `keyPoints`, a quiz item whose `correctIndex` points past
 * the end of `options`) gets stored verbatim and then blanks the UI when a
 * component does `pack.keyPoints.map(...)`. Dropping malformed items is
 * better than persisting a pack that cannot be rendered.
 */
function normalizeStudyPack(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    const err = new Error('Claude returned JSON that was not a study-pack object.');
    err.code = 'bad_shape';
    throw err;
  }
  const asString = (v) => (typeof v === 'string' ? v.trim() : '');
  const asArray = (v) => (Array.isArray(v) ? v : []);

  const flashcards = asArray(raw.flashcards)
    .map((c) => ({ front: asString(c && c.front), back: asString(c && c.back) }))
    .filter((c) => c.front && c.back);

  const quiz = asArray(raw.quiz)
    .map((q) => {
      const options = asArray(q && q.options).map(asString).filter(Boolean);
      const correctIndex = Number(q && q.correctIndex);
      return {
        question: asString(q && q.question),
        options,
        correctIndex: Number.isInteger(correctIndex) ? correctIndex : -1,
        explanation: asString(q && q.explanation),
      };
    })
    // A question whose answer isn't among its options can't be scored, so it
    // would render as an unanswerable dead end. Drop it rather than show it.
    .filter((q) => q.question && q.options.length >= 2 && q.correctIndex >= 0 && q.correctIndex < q.options.length);

  const pack = {
    summary: asString(raw.summary),
    keyPoints: asArray(raw.keyPoints).map(asString).filter(Boolean),
    flashcards,
    quiz,
  };

  if (!pack.summary && pack.keyPoints.length === 0 && flashcards.length === 0 && quiz.length === 0) {
    const err = new Error('Claude returned an empty study pack — try again, or add more detail to the source material.');
    err.code = 'empty_pack';
    throw err;
  }
  return pack;
}

/**
 * Generates a study pack from source material (a transcript or typed notes)
 * using Claude. Returns a normalized study pack. Throws on failure (missing
 * key, API error, bad JSON, unusable shape).
 */
async function generateStudyPack(sourceText) {
  if (!hasApiKey()) {
    const err = new Error('No Anthropic API key configured — add one in Settings.');
    err.code = 'no_api_key';
    throw err;
  }
  const text = (sourceText || '').slice(0, 100000); // defensive cap, plenty for a lecture
  if (!text.trim()) {
    const err = new Error('There is no text to build a study pack from.');
    err.code = 'empty_source';
    throw err;
  }
  const client = new Anthropic({ apiKey });

  const response = await client.messages.create({
    // 4096 wasn't enough — a real 92-minute lecture's worth of flashcards/
    // quiz/summary got cut off mid-JSON (stop_reason: 'max_tokens'). Bumped
    // again when the quiz grew from ~6 to up to 20 questions, each with its
    // own four options + explanation — give it real headroom rather than
    // guessing a slightly-bigger number a second time.
    model: 'claude-sonnet-5',
    max_tokens: 12000,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: `Study material:\n\n${text}` }],
  });

  const raw = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  let parsed;
  try {
    parsed = JSON.parse(extractJson(raw));
  } catch (err) {
    // A truncated response is the one failure mode with an obvious fix, so
    // name it instead of surfacing a generic JSON syntax error.
    const parseErr = new Error(
      response.stop_reason === 'max_tokens'
        ? 'Claude ran out of output space before finishing the study pack. Try again with shorter source material.'
        : `Claude returned non-JSON output (stop_reason: ${response.stop_reason}): ${err.message}`
    );
    parseErr.code = 'bad_json';
    throw parseErr;
  }
  return normalizeStudyPack(parsed);
}

// ---------------------------------------------------------------------------
// New quiz rounds
// ---------------------------------------------------------------------------

/**
 * A fresh round of questions for a quiz the student has already taken.
 *
 * "Restart quiz" used to rewind to question one of the identical stored set.
 * By the second pass the student is recognising answers, not retrieving
 * them — the test has stopped measuring understanding. So a new round is
 * written from the same source material, never repeating a question already
 * asked, and aimed at what the last round revealed: the concepts behind the
 * missed questions from a new angle, or a step up in difficulty when
 * everything was right.
 */
const QUIZ_ROUND_PROMPT = `You write a new round of multiple-choice questions for a university student who has just taken a quiz on this material.

The student must NOT see the same questions again. Recognising a question you have seen is not the same as understanding the material, so every question you write must be genuinely new.

Hard rules:
- Never repeat a question from the "already asked" list, and never lightly reword one. Changing a few words, swapping the order of options, or asking for the same fact in different phrasing counts as a repeat.
- Everything must be answerable from the supplied material. Never invent facts, numbers or examples that are not derivable from it.
- Keep the material's own language (usually Norwegian Bokmål with English technical terms).
- Exactly four options per question. "correctIndex" is the 0-based index of the correct option. Make the wrong options plausible — the mistakes a student who half-understands would actually make.
- "explanation" says why the right answer is right AND why the tempting wrong answer is wrong.

What to aim at:
- If the student MISSED questions, test the same underlying concepts from a different angle: apply it to a new situation, ask why rather than what, compare it with a concept it is easily confused with, or give a small scenario. Do not simply re-ask the missed question.
- If the student got EVERYTHING right, raise the difficulty: application to unfamiliar cases, reasoning across two concepts, edge cases, "which statement is false", multi-step problems.
- Also cover parts of the material the earlier round did not touch.

If the material cannot support the requested number of genuinely new questions, return fewer. An honest short round is correct; a padded or repeated one is not. Return an empty list if nothing new can be asked.

Return ONLY a JSON object, no prose, no code fences:
{"questions": [{"question": "...", "options": ["...", "...", "...", "..."], "correctIndex": 0, "explanation": "..."}]}`;

/** Lower-cased, punctuation-free, whitespace-collapsed — for repeat detection. */
function normaliseQuestion(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Word-set overlap between two questions. The prompt forbids rewording, but a
 * model under pressure to hit a count will still slip one through, so the
 * server checks rather than trusts.
 */
function overlap(a, b) {
  const wa = new Set(normaliseQuestion(a).split(' ').filter((w) => w.length > 2));
  const wb = new Set(normaliseQuestion(b).split(' ').filter((w) => w.length > 2));
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / Math.min(wa.size, wb.size);
}

const REPEAT_OVERLAP = 0.8;

function isRepeat(question, asked) {
  const n = normaliseQuestion(question);
  return asked.some((prev) => normaliseQuestion(prev) === n || overlap(question, prev) >= REPEAT_OVERLAP);
}

/**
 * Generates one new round.
 *
 * `asked` is every question the student has seen across all previous rounds,
 * not just the last one — otherwise round three could quietly bring back a
 * question from round one.
 */
async function generateQuizRound({ sourceText, asked = [], missed = [], allCorrect = false, count = 10 }) {
  const text = String(sourceText || '').slice(0, 100000);
  if (!text.trim()) {
    const err = new Error('There is no source material to write new questions from.');
    err.code = 'empty_source';
    throw err;
  }

  // Through the export, like every other module, so a test can substitute it.
  const client = module.exports.getClient();
  const brief = [
    `Write ${count} new questions.`,
    allCorrect
      ? 'The student answered every question in the last round correctly. Raise the difficulty.'
      : missed.length
        ? `The student missed these questions in the last round. Test the same concepts from a different angle — do not re-ask them:\n${missed.map((q) => `- ${q}`).join('\n')}`
        : '',
    asked.length
      ? `\nAlready asked — do not repeat or reword any of these:\n${asked.map((q) => `- ${q}`).join('\n')}`
      : '',
    `\nStudy material:\n\n${text}`,
  ].filter(Boolean).join('\n');

  const raw = await createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 8000,
    system: QUIZ_ROUND_PROMPT,
    messages: [{ role: 'user', content: brief }],
  });

  // Reuse the study-pack quiz normaliser so a round can never produce an item
  // the runner can't render (wrong option count, out-of-range answer).
  const { quiz } = normalizeQuizOnly(raw && Array.isArray(raw.questions) ? raw.questions : []);

  // Enforce "never the same question twice" on the server, including against
  // repeats inside this very round.
  const seen = [...asked];
  const fresh = [];
  for (const q of quiz) {
    if (isRepeat(q.question, seen)) continue;
    fresh.push(q);
    seen.push(q.question);
  }
  return fresh;
}

/** The quiz half of normalizeStudyPack, usable on its own. */
function normalizeQuizOnly(items) {
  const asString = (v) => (typeof v === 'string' ? v.trim() : '');
  const quiz = (Array.isArray(items) ? items : [])
    .map((q) => {
      const options = (Array.isArray(q && q.options) ? q.options : []).map(asString).filter(Boolean);
      const correctIndex = Number(q && q.correctIndex);
      return {
        question: asString(q && q.question),
        options,
        correctIndex: Number.isInteger(correctIndex) ? correctIndex : -1,
        explanation: asString(q && q.explanation),
      };
    })
    .filter((q) => q.question && q.options.length >= 2 && q.correctIndex >= 0 && q.correctIndex < q.options.length);
  return { quiz };
}

module.exports = {
  setApiKey, hasApiKey, generateStudyPack, normalizeStudyPack, createJson,
  getClient, parseJsonResponse, generateQuizRound, isRepeat, sanitizeMessages,
};
