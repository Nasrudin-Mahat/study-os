import { useEffect, useRef, useState } from 'react';
import { api, type QuizQuestion } from '../lib/api';
import Icon from './Icon';

/**
 * Multiple-choice quiz, run in rounds.
 *
 * There is deliberately no "restart" that replays the same questions. On a
 * second pass through an identical set the student recognises answers
 * instead of retrieving them, so the score stops meaning anything. Finishing
 * a round instead offers a NEW round written from the same material: aimed at
 * the concepts behind what was missed, or harder when everything was right,
 * and never repeating any question from any earlier round. When the material
 * can't support more genuinely new questions, the quiz says so and points at
 * practice rather than quietly looping.
 */

export type QuizSource = { kind: 'recording' | 'session'; id: number };

export default function QuizRunner({ questions, source }: { questions: QuizQuestion[]; source?: QuizSource }) {
  const [round, setRound] = useState(1);
  const [current, setCurrent] = useState<QuizQuestion[]>(questions);
  const [index, setIndex] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [missed, setMissed] = useState<string[]>([]);
  const [finished, setFinished] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exhausted, setExhausted] = useState(false);

  // Every question shown in any round so far. A ref, not state: it only ever
  // grows, and nothing renders from it.
  const asked = useRef<string[]>([]);

  function resetRound() {
    setIndex(0);
    setSelected(null);
    setScore(0);
    setMissed([]);
    setFinished(false);
  }

  // A different pack is a different quiz: start over from its own questions.
  useEffect(() => {
    asked.current = questions.map((q) => q.question);
    setRound(1);
    setCurrent(questions);
    resetRound();
    setExhausted(false);
    setError(null);
  }, [questions]);

  async function newRound() {
    if (!source) return;
    setLoading(true);
    setError(null);
    try {
      const r = await api.quizRound({
        source: source.kind,
        id: source.id,
        asked: asked.current,
        missed,
        allCorrect: missed.length === 0,
      });
      if (r.exhausted) {
        setExhausted(true);
        return;
      }
      asked.current = [...asked.current, ...r.questions.map((q) => q.question)];
      setCurrent(r.questions);
      setRound((n) => n + 1);
      resetRound();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not write a new round.');
    } finally {
      setLoading(false);
    }
  }

  if (current.length === 0) return <p className="empty">No quiz questions in this study pack.</p>;

  if (finished) {
    const perfect = missed.length === 0;
    const practiceHref = source ? `#/learn?mode=practice&kind=${source.kind}&id=${source.id}` : null;
    const recallHref = source ? `#/learn?mode=recall&kind=${source.kind}&id=${source.id}` : null;

    return (
      <div className="quiz-done">
        {round > 1 && <div className="meta">Round {round}</div>}
        <div className="quiz-score">{score} / {current.length}</div>
        <p className="page-sub">correct</p>

        {exhausted ? (
          <>
            <p className="meta quiz-next-note">
              This material doesn&apos;t support more genuinely new multiple-choice questions — another
              round would only repeat what you&apos;ve seen. Test it a different way instead:
            </p>
            <div className="quiz-actions">
              {practiceHref && <a className="btn" href={practiceHref}>Practise with problems</a>}
              {recallHref && <a className="btn secondary" href={recallHref}>Answer from memory</a>}
            </div>
          </>
        ) : source ? (
          <>
            <p className="meta quiz-next-note">
              {perfect
                ? 'All correct. The next round has new, harder questions on the same material.'
                : `The next round has new questions aimed at what you missed, asked from a different angle — not the same ${missed.length === 1 ? 'question' : 'questions'} again.`}
            </p>
            <div className="quiz-actions">
              <button className="btn" onClick={newRound} disabled={loading}>
                <Icon name="sparkles" size={16} />
                {loading ? 'Writing new questions…' : 'New round'}
              </button>
              {!perfect && practiceHref && (
                <a className="btn secondary" href={practiceHref}>Practise instead</a>
              )}
            </div>
          </>
        ) : null}

        {error && <div className="inline-notice tone-danger" style={{ marginTop: 12 }}>{error}</div>}
      </div>
    );
  }

  const q = current[index];

  function choose(i: number) {
    if (selected !== null) return;
    setSelected(i);
    if (i === q.correctIndex) setScore((s) => s + 1);
    else setMissed((m) => [...m, q.question]);
  }

  function next() {
    if (index + 1 >= current.length) setFinished(true);
    else { setIndex(index + 1); setSelected(null); }
  }

  return (
    <div className="quiz">
      <div className="quiz-progress mono">
        {round > 1 && `Round ${round} · `}Question {index + 1} / {current.length}
      </div>
      <div className="quiz-question">{q.question}</div>
      <div className="quiz-options">
        {q.options.map((opt, i) => {
          let cls = 'quiz-option';
          if (selected !== null) {
            if (i === q.correctIndex) cls += ' correct';
            else if (i === selected) cls += ' incorrect';
          }
          return (
            <button key={i} className={cls} onClick={() => choose(i)} disabled={selected !== null}>
              {opt}
            </button>
          );
        })}
      </div>
      {selected !== null && (
        <div className="quiz-explanation">
          <b>{selected === q.correctIndex ? 'Correct.' : 'Not quite.'}</b> {q.explanation}
        </div>
      )}
      {selected !== null && (
        <button className="btn" onClick={next}>{index + 1 >= current.length ? 'See score' : 'Next question'}</button>
      )}
    </div>
  );
}
