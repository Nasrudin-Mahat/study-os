import type { Flashcard, QuizQuestion, StudyPack } from './api';

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asFlashcards(value: unknown): Flashcard[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((c) => ({ front: asString((c as Flashcard)?.front), back: asString((c as Flashcard)?.back) }))
    .filter((c) => c.front && c.back);
}

function asQuiz(value: unknown): QuizQuestion[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((q) => {
      const raw = q as Partial<QuizQuestion>;
      const options = Array.isArray(raw?.options) ? raw.options.map(asString).filter(Boolean) : [];
      return {
        question: asString(raw?.question),
        options,
        correctIndex: Number(raw?.correctIndex),
        explanation: asString(raw?.explanation),
      };
    })
    .filter(
      (q) =>
        q.question &&
        q.options.length >= 2 &&
        Number.isInteger(q.correctIndex) &&
        q.correctIndex >= 0 &&
        q.correctIndex < q.options.length,
    );
}

/**
 * Parses a stored study pack defensively.
 *
 * The server normalizes packs before saving them, but rows written before
 * that existed — or hand-edited/restored ones — can still be missing fields.
 * Components index straight into `keyPoints`/`flashcards`/`quiz`, so an
 * unchecked parse turns one bad row into a blank screen for the whole app.
 * Returns null only when there is genuinely nothing renderable.
 */
export function parseStudyPack(json: string | null): StudyPack | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;
  const pack: StudyPack = {
    summary: asString(obj.summary),
    keyPoints: Array.isArray(obj.keyPoints) ? obj.keyPoints.map(asString).filter(Boolean) : [],
    flashcards: asFlashcards(obj.flashcards),
    quiz: asQuiz(obj.quiz),
  };

  const isEmpty =
    !pack.summary && pack.keyPoints.length === 0 && pack.flashcards.length === 0 && pack.quiz.length === 0;
  return isEmpty ? null : pack;
}
