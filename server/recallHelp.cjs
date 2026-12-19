const { db } = require('./db.cjs');
const studyPack = require('./studyPack.cjs');
const noteMedia = require('./noteMedia.cjs');

/**
 * What happens when the student doesn't remember.
 *
 * Grading "husker ikke" as a wrong answer did two harmful things. It handed
 * over a verdict and a reference answer to read — rereading, the one thing
 * this app exists to replace. And the grader could bank a fake
 * "misconception" ("did not answer the question") that never existed: not
 * knowing something is a gap, not a misunderstanding.
 *
 * Instead, a question the student can't answer escalates through the
 * sequence that actually builds memory:
 *
 *   1. HINT   — a cue from their own class notes, so they retrieve it
 *               themselves. Cued recall sticks far better than being told.
 *   2. TEACH  — if still stuck, a short explanation built from their notes,
 *               naming which note it comes from.
 *   3. CHECK  — one narrower question on what was just taught, so the
 *               episode ends in retrieval rather than reading.
 *
 * Everything is grounded in the student's own captured material. When the
 * notes don't cover something, the lesson says so explicitly instead of
 * quietly filling the gap from general knowledge.
 */

// ---------------------------------------------------------------------------
// Detecting "I don't know"
// ---------------------------------------------------------------------------

// Whole-answer phrases meaning "no attempt", Norwegian and English. Matched
// against a normalised answer, so punctuation and case don't matter.
const NO_ATTEMPT = [
  'husker ikke', 'husker ingenting', 'husker det ikke', 'jeg husker ikke',
  'vet ikke', 'veit ikke', 'jeg vet ikke', 'aner ikke', 'aner ikke hva',
  'ingen anelse', 'har ingen anelse', 'har ikke peiling', 'null peiling', 'ikke peiling',
  'kan ikke', 'kan ikke svare', 'ikke sikker', 'usikker', 'glemt', 'har glemt', 'har glemt det',
  'skjønner ikke', 'forstår ikke', 'aner ikke hva det er',
  'i dont know', 'dont know', 'idk', 'no idea', 'not sure', 'i dont remember',
  'dont remember', 'cant remember', 'i cant remember', 'forgot', 'i forgot', 'pass', 'skip',
];
// Longer than this and the student wrote something real, even if it also
// says they're unsure — that deserves grading, not a hint.
const MAX_NO_ATTEMPT_WORDS = 6;

function normalise(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’'`´]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Words that pad a "don't know" without adding an attempt: "jeg husker det
// dessverre ikke", "hmm vet ikke helt". Stripped before matching.
const FILLER = new Set(['jeg', 'det', 'helt', 'dessverre', 'sorry', 'nei', 'hmm', 'hm', 'altså', 'egentlig',
  'bare', 'nope', 'no', 'i', 'really', 'just', 'honestly', 'beklager', 'sånn', 'ass', 'lol', 'ærlig', 'talt',
  'noe', 'om', 'dette', 'this', 'about', 'anything']);

const stripFiller = (n) => n.split(' ').filter((w) => !FILLER.has(w)).join(' ');
const NO_ATTEMPT_SET = new Set(NO_ATTEMPT.map((p) => stripFiller(normalise(p))).filter(Boolean));

/**
 * True when an answer is a statement of not knowing rather than an attempt.
 *
 * Deliberately an EXACT match once filler words are removed. A looser rule
 * ("starts with usikker") would swallow real guesses like "usikker,
 * projeksjon", and a guess — even a shaky one — deserves to be graded.
 */
function isNoAttempt(answer) {
  const raw = String(answer || '').trim();
  if (!raw) return true;
  // Nothing but punctuation ("?", "...", "-") is also no attempt.
  if (!/[\p{L}\p{N}]/u.test(raw)) return true;
  const n = normalise(raw);
  if (n.split(' ').length > MAX_NO_ATTEMPT_WORDS) return false;
  const core = stripFiller(n);
  return core === '' || NO_ATTEMPT_SET.has(core);
}

// ---------------------------------------------------------------------------
// Grounding in the student's notes
// ---------------------------------------------------------------------------

const MAX_NOTES_CHARS = 16000;
const MAX_CHUNKS = 8;

/** Significant words of a question/concept, for ranking note passages. */
function keywords(...texts) {
  const stop = new Set(['hva', 'hvordan', 'hvorfor', 'forklar', 'med', 'som', 'det', 'den', 'og', 'eller',
    'til', 'for', 'fra', 'har', 'kan', 'ikke', 'the', 'and', 'what', 'how', 'why', 'with', 'this', 'that',
    'sies', 'være', 'uttrykkes', 'setningen', 'mellom']);
  const words = new Set();
  for (const t of texts) {
    for (const w of normalise(t).split(' ')) if (w.length > 2 && !stop.has(w)) words.add(w);
  }
  return [...words];
}

/**
 * The passages of the course's notes most relevant to one question.
 *
 * Notes are split into paragraphs and ranked by keyword hits, so a hint or
 * lesson can point at the part of a note where the topic was covered rather
 * than the whole semester. `sessionMaterial` (what the questions were built
 * from) is always included first — it is by definition on topic.
 */
function gatherNotes({ courseId, question, concept, sessionMaterial }) {
  const words = keywords(question, concept);
  const chunks = [];

  const addChunks = (title, date, body) => {
    for (const para of String(body || '').split(/\n\s*\n/)) {
      const text = para.trim();
      if (text.length < 20) continue;
      const n = normalise(text);
      const score = words.reduce((s, w) => s + (n.includes(w) ? 1 : 0), 0);
      if (score > 0) chunks.push({ title, date, text, score });
    }
  };

  if (courseId) {
    for (const note of db.prepare(
      'SELECT title, body, created_at FROM notes WHERE course_id = ? ORDER BY id DESC LIMIT 60'
    ).all(courseId)) {
      if (!noteMedia.hasStudyContent(note.body)) continue;
      addChunks(note.title, note.created_at, noteMedia.expandForStudy(note.body));
    }
    for (const img of db.prepare(
      'SELECT caption, description, created_at FROM images WHERE course_id = ? AND description IS NOT NULL ORDER BY id DESC LIMIT 60'
    ).all(courseId)) {
      try {
        const d = JSON.parse(img.description);
        if (d && d.content) addChunks(d.title || img.caption || 'Screenshot', img.created_at, d.content);
      } catch { /* unreadable blob */ }
    }
  }

  chunks.sort((a, b) => b.score - a.score);
  const picked = chunks.slice(0, MAX_CHUNKS);

  const parts = [];
  const sources = [];
  let used = 0;
  if (sessionMaterial && String(sessionMaterial).trim()) {
    const s = String(sessionMaterial).slice(0, Math.floor(MAX_NOTES_CHARS / 2));
    parts.push(`### Material this session was built from\n${s}`);
    used += s.length;
  }
  for (const c of picked) {
    const label = `${c.title}${c.date ? ` (${String(c.date).slice(0, 10)})` : ''}`;
    const block = `### From the note "${label}"\n${c.text}`;
    if (used + block.length > MAX_NOTES_CHARS) break;
    parts.push(block);
    used += block.length;
    if (!sources.includes(label)) sources.push(label);
  }
  return { text: parts.join('\n\n'), sources, hasNotes: parts.length > 0 };
}

// ---------------------------------------------------------------------------
// Hint and lesson
// ---------------------------------------------------------------------------

const HINT_PROMPT = `A university student is answering a study question and could not remember the answer. Give them a HINT so they can retrieve it themselves.

A hint is not the answer. Retrieving with a cue builds memory; being told does not.

Rules:
- Anchor the hint in the student's OWN class notes provided. Where possible, point at where it was covered ("I notatet ditt «X» fra 2. sept. …") and give a cue from that passage: a keyword they wrote, an example, a symbol, a first step, or the contrast the notes draw.
- Never state the answer, the reference answer's key points, or anything that makes answering a matter of copying.
- 1 to 3 sentences. Warm but direct. No "Great question".
- Write in the language of the notes (usually Norwegian Bokmål with English technical terms).
- If the notes don't cover this at all, give a cue from the question itself and say briefly that it isn't in their notes.

Return ONLY a JSON object, no prose, no code fences:
{"hint": "...", "fromNote": "title of the note the cue came from, or null"}`;

const TEACH_PROMPT = `A university student could not answer a study question, even with a hint. Teach them the topic so they understand it — using their own class notes as the basis.

Structure the lesson:
1. Start from what the concept is FOR, in one sentence, before any detail.
2. Build up exactly the pieces needed to answer the question, in the order that makes sense. Define a term the first time you use it.
3. Use the examples, notation and wording from THEIR notes wherever the notes have them, and say which note ("Dette står i notatet ditt «X»"). Seeing their own material again is what reconnects it.
4. If a common confusion applies, name it.
5. If something needed is NOT in their notes, say so plainly ("Dette står ikke i notatene dine:") and give a short standard explanation of just that part. Never present outside knowledge as if it came from their notes.

Keep it 120–250 words. Plain paragraphs; a short list only if it genuinely helps. No headings.

Then write ONE check question that tests the core of what you just taught:
- narrower and easier than the original question, answerable in one or two sentences,
- not a copy or light rewording of the original,
- with a short expected answer to grade against.

Also give 2–4 very short key points to remember.

Write in the language of the notes (usually Norwegian Bokmål with English technical terms).

Return ONLY a JSON object, no prose, no code fences:
{"lesson": "...", "keyPoints": ["..."], "fromNotes": ["note titles used"], "notInNotes": true | false,
 "check": {"question": "...", "expected": "..."}}`;

const asString = (v) => (typeof v === 'string' ? v.trim() : '');

function brief({ courseLabel, question, expected, concept, notes }) {
  return [
    `Course: ${courseLabel || 'unknown'}`,
    concept ? `Concept: ${concept}` : null,
    `\nThe question:\n${question}`,
    `\nThe reference answer (for your eyes only — do not reveal it in a hint):\n${expected}`,
    `\n=== THE STUDENT'S CLASS NOTES ===\n${notes.hasNotes ? notes.text : '(No notes on this topic were found.)'}`,
  ].filter((x) => x !== null).join('\n');
}

async function makeHint({ courseLabel, question, expected, concept, notes }) {
  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 600,
    system: HINT_PROMPT,
    messages: [{ role: 'user', content: brief({ courseLabel, question, expected, concept, notes }) }],
  });
  const hint = asString(raw && raw.hint);
  if (!hint) throw new Error('No hint came back — try again.');
  return { hint, fromNote: asString(raw && raw.fromNote) || null };
}

async function teach({ courseLabel, question, expected, concept, notes }) {
  const client = studyPack.getClient();
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: 2000,
    system: TEACH_PROMPT,
    messages: [{ role: 'user', content: brief({ courseLabel, question, expected, concept, notes }) }],
  });
  const lesson = asString(raw && raw.lesson);
  const checkQ = asString(raw && raw.check && raw.check.question);
  const checkA = asString(raw && raw.check && raw.check.expected);
  if (!lesson) throw new Error('No explanation came back — try again.');
  return {
    lesson,
    keyPoints: (Array.isArray(raw && raw.keyPoints) ? raw.keyPoints : []).map(asString).filter(Boolean).slice(0, 4),
    fromNotes: (Array.isArray(raw && raw.fromNotes) ? raw.fromNotes : []).map(asString).filter(Boolean),
    // No notes found at all means everything came from outside them.
    notInNotes: !notes.hasNotes || raw.notInNotes === true,
    // A lesson without a usable check question still teaches; the student
    // just continues without the check.
    check: checkQ && checkA ? { question: checkQ, expected: checkA } : null,
  };
}

/**
 * The strongest evidence a helped answer can count as.
 *
 * Getting it right after a hint is cued recall; right straight after being
 * taught is short-term memory. Both are real but weaker than unaided recall,
 * so neither may move a concept towards "strong" as if it were.
 */
function capVerdict(verdict) {
  return verdict === 'correct' ? 'partial' : verdict;
}

module.exports = { isNoAttempt, gatherNotes, makeHint, teach, capVerdict, normalise };
