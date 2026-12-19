// Shared between whisper.mjs (local) and openaiTranscribe.cjs (cloud) — both
// transcription paths have been observed producing a stuck loop (the same
// sentence repeated dozens/hundreds of times), usually over a quiet/ambiguous
// stretch of audio. This collapses an immediate repeat run down to one
// occurrence. It does not fix genuine (non-repeating) hallucination, and
// deliberately only collapses back-to-back duplicates, not a phrase the
// speaker plausibly repeated for real minutes apart.
function collapseRepeats(text) {
  const sentences = text.split(/(?<=[.?!])\s+/);
  const out = [];
  let lastNorm = null;
  let runLength = 0;
  for (const s of sentences) {
    const norm = s.trim().toLowerCase();
    if (norm && norm === lastNorm) {
      runLength += 1;
      if (runLength < 2) out.push(s); // allow one immediate repeat, drop the rest
    } else {
      out.push(s);
      lastNorm = norm;
      runLength = 0;
    }
  }
  return out.join(' ');
}

module.exports = { collapseRepeats };
