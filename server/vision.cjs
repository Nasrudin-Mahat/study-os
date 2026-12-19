const fs = require('node:fs');
const studyPack = require('./studyPack.cjs');

/**
 * Reading study material out of an image.
 *
 * The rule from ACTIVE-LEARNING.md §2: do NOT flatten every screenshot to
 * plain OCR text. For an ER diagram, a truth table, a circuit or a worked
 * equation, the *structure* is the content — which box points at which, which
 * column belongs to which row, what the exponents actually are. So the prompt
 * asks for a structured reading (markdown tables, LaTeX-ish maths, fenced
 * code, explicit relationships) rather than a transcription.
 *
 * The result is stored as `images.description` and then becomes ordinary
 * study material: it can seed recall questions, practice problems and study
 * packs exactly like a typed note.
 */

// Anthropic's vision input. Matches the formats the app accepts on upload.
const SUPPORTED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/**
 * PDFs go to the model as a `document` block rather than being parsed
 * locally. That is deliberate: every JS PDF text-extractor loses exactly the
 * structure this feature exists to preserve (equations, tables, diagrams),
 * and the alternatives need native addons this machine cannot compile. The
 * model sees the rendered pages, so a scanned exam sheet works as well as a
 * digital one.
 */
const PDF_TYPE = 'application/pdf';
// The API rejects oversized requests, and base64 inflates by ~4/3.
const MAX_PDF_BYTES = 20 * 1024 * 1024;

const SYSTEM_PROMPT = `You read a university student's study material out of an image or a PDF — a lecture slide, a photographed page, handwritten notes, an exercise sheet, a past exam, a diagram, a table, code, or a screenshot from a course website.

Your job is to capture the material so it can be studied and turned into questions later. Not to summarise it away, and not to flatten it into a wall of text.

Rules:
- Transcribe the actual content. Keep the material's own language (usually Norwegian Bokmål with English technical terms).
- PRESERVE STRUCTURE, because in technical material the structure IS the content:
  - tables -> markdown tables, with the real column headers
  - equations -> written out clearly and unambiguously, including subscripts, exponents and units
  - code -> a fenced code block, with the language if identifiable, preserving indentation
  - diagrams (ER models, circuits, graphs, flowcharts) -> describe every labelled element AND the relationships between them: what connects to what, cardinalities, directions, gate types, axis labels
  - lists and numbered steps -> keep the numbering
- If it poses exercises, questions or past-exam problems, transcribe them exactly — they are the most useful part. Transcribe any worked solution or marking guide separately from the question itself, clearly labelled, so the student can attempt the problem before seeing the answer.
- For a multi-page document, work through every page that carries study material and keep the page structure, with a "## Page N" heading per page. Skip pure cover pages and boilerplate.
- Write down what is actually visible. If part is cut off, blurry or unreadable, say so in that spot rather than guessing at it. Never invent a value, label or line of code you cannot see.
- If there is no study material at all (a photo of a room, a random UI screenshot with nothing to learn), say that plainly in one sentence instead of inventing content.

Return ONLY a JSON object, no prose, no code fences:
{
  "title": "short descriptive title, max 8 words",
  "kind": "slide|notes|handwriting|diagram|table|code|exercise|textbook|other",
  "content": "the structured reading, in markdown",
  "concepts": ["short topic names the image covers"],
  "hasStudyMaterial": true
}`;

function mediaTypeFor(mime) {
  const clean = String(mime || '').toLowerCase();
  if (SUPPORTED.has(clean)) return clean;
  // Browsers hand us image/jpg occasionally; Anthropic wants image/jpeg.
  if (clean === 'image/jpg') return 'image/jpeg';
  if (clean === PDF_TYPE) return PDF_TYPE;
  return null;
}

function isPdf(mime) {
  return String(mime || '').toLowerCase() === PDF_TYPE;
}

/**
 * Reads one image file and returns its structured description.
 * Throws with `code = 'unsupported_type'` for anything that isn't an image
 * the vision model accepts, so the caller can say something specific.
 */
const EXPLAIN_PROMPT = `A university student has captured something they are studying — a lecture slide, a diagram, a worked example, code, an exercise — and does not understand it yet. Explain it to them.

You are teaching, not transcribing. They can already see the image; what they need is what it MEANS.

How to explain:
- Start with the single idea the material is really about, in one sentence.
- Then build it up in the order that makes it make sense, not the order it happens to appear on the page. Define a term the first time you use it.
- Work through the actual content in front of you — this specific diagram, these specific numbers, this specific code — never a generic version of the topic.
- If there is a step that is easy to get wrong, or a distinction students routinely confuse, say so explicitly and say why.
- If it poses an exercise, explain what is being asked and what approach the question is testing. Do NOT solve it for them — they should attempt it themselves.
- Write in the material's own language (usually Norwegian Bokmål with English technical terms).
- Keep it to 150-350 words. This is an explanation, not a chapter.
- Plain prose and short paragraphs. Markdown only where it genuinely helps: a short list of steps, or a fenced block for code or an equation. No headings.

If the image contains no study material at all, say that in one sentence instead of inventing an explanation.

Return ONLY the explanation as plain text. No JSON, no preamble, no closing summary.`;

/**
 * Explains what an image is showing.
 *
 * Deliberately separate from describeImage: that produces a faithful
 * transcription so the material can be studied and turned into questions,
 * which is a different job from making it understood in the first place.
 * Every other action on a screenshot is retrieval — quiz, practice, teach it
 * back — and all of them assume you already understood it once.
 */
async function explainImage({ filePath, mimeType, courseLabel, hint }) {
  const mediaType = mediaTypeFor(mimeType);
  if (!mediaType) {
    const err = new Error(`That file type (${mimeType || 'unknown'}) can't be read as an image.`);
    err.code = 'unsupported_type';
    throw err;
  }
  const bytes = fs.readFileSync(filePath);
  const pdf = isPdf(mediaType);
  if (pdf && bytes.length > MAX_PDF_BYTES) {
    const err = new Error('That PDF is too large to read.');
    err.code = 'too_large';
    throw err;
  }
  const data = bytes.toString('base64');
  const client = studyPack.getClient();

  const response = await client.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 1500,
    system: EXPLAIN_PROMPT,
    messages: [{
      role: 'user',
      content: [
        pdf
          ? { type: 'document', source: { type: 'base64', media_type: PDF_TYPE, data } }
          : { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
        {
          type: 'text',
          text: `Course: ${courseLabel || 'unknown'}.${hint ? `\nThe student labelled this: ${hint}` : ''}\n\nExplain this so I understand it.`,
        },
      ],
    }],
  });

  const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
  if (!text) {
    throw new Error(response.stop_reason === 'max_tokens'
      ? 'The explanation was cut off before it started. Try a smaller image.'
      : 'No explanation came back — try again.');
  }
  return text;
}

async function describeImage({ filePath, mimeType, courseLabel, hint }) {
  const mediaType = mediaTypeFor(mimeType);
  if (!mediaType) {
    const err = new Error(`That file type (${mimeType || 'unknown'}) can't be read as an image.`);
    err.code = 'unsupported_type';
    throw err;
  }

  const bytes = fs.readFileSync(filePath);
  const pdf = isPdf(mediaType);
  if (pdf && bytes.length > MAX_PDF_BYTES) {
    const err = new Error(
      `That PDF is ${(bytes.length / 1024 / 1024).toFixed(1)} MB — too large to read. Split it, or add the pages you need as screenshots.`
    );
    err.code = 'too_large';
    throw err;
  }
  const data = bytes.toString('base64');
  const client = studyPack.getClient();

  // A multi-page document needs more room to transcribe than one screenshot.
  const raw = await studyPack.createJson(client, {
    model: 'claude-sonnet-5',
    max_tokens: pdf ? 12000 : 4096,
    system: SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: [
        pdf
          ? { type: 'document', source: { type: 'base64', media_type: PDF_TYPE, data } }
          : { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
        {
          type: 'text',
          text: `Course: ${courseLabel || 'unknown'}.${hint ? `\nThe student labelled this: ${hint}` : ''}\n\n`
            + (pdf
              ? 'Read this document. Cover every page that contains study material, and keep each page\'s structure.'
              : 'Read this image.'),
        },
      ],
    }],
  });

  const asString = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    title: asString(raw?.title) || 'Untitled image',
    kind: asString(raw?.kind) || 'other',
    content: asString(raw?.content),
    concepts: Array.isArray(raw?.concepts) ? raw.concepts.map(asString).filter(Boolean) : [],
    // Explicitly false only when the model said so; anything else is treated
    // as "there is something here" so real material is never silently dropped.
    hasStudyMaterial: raw?.hasStudyMaterial !== false,
  };
}

module.exports = { describeImage, explainImage, SUPPORTED, mediaTypeFor, isPdf, PDF_TYPE, MAX_PDF_BYTES };
