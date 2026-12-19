import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Course, type DueCard, type CardRating, type ReviewStats } from '../lib/api';
import { courseMeta } from '../lib/courseMeta';
import Icon from '../components/Icon';

/**
 * The spaced-repetition session runner.
 *
 * Cards come from study packs already generated in Learning Studio — this
 * page never invents a card. Each answer is graded against SM-2 server-side,
 * so closing the app mid-session loses nothing already rated.
 */

const RATINGS: { key: CardRating; label: string; hint: string; tone: string; keycap: string }[] = [
  { key: 'again', label: 'Again', hint: 'No idea', tone: 'again', keycap: '1' },
  { key: 'hard', label: 'Hard', hint: 'Barely', tone: 'hard', keycap: '2' },
  { key: 'good', label: 'Good', hint: 'Got it', tone: 'good', keycap: '3' },
  { key: 'easy', label: 'Easy', hint: 'Instant', tone: 'easy', keycap: '4' },
];

/** "+3d" / "+1 month" — what the button will actually do, shown on it. */
function intervalPreview(card: DueCard, rating: CardRating): string {
  // Mirrors spacedRepetition.cjs's schedule(). Only ever a preview: the
  // server recomputes authoritatively when the answer is submitted.
  const { ease, intervalDays: iv, reps } = card;
  let days: number;
  if (rating === 'again') days = 0;
  else if (rating === 'hard') days = reps === 0 ? 1 : Math.max(1, Math.round(iv * 1.2));
  else if (rating === 'good') days = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(1, Math.round(iv * ease));
  else days = reps === 0 ? 2 : reps === 1 ? 5 : Math.max(1, Math.round(iv * ease * 1.3));
  days = Math.min(365, days);

  if (days === 0) return 'today';
  if (days === 1) return '1d';
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  return months === 1 ? '1mo' : `${months}mo`;
}

export default function Review() {
  const [params] = useSearchParams();
  const courseParam = params.get('course') || '';

  const [cards, setCards] = useState<DueCard[] | null>(null);
  const [stats, setStats] = useState<ReviewStats | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [grading, setGrading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cards rated "Again" come back at the end of this same sitting — that's
  // the whole point of "again", and waiting until tomorrow would waste it.
  const [requeued, setRequeued] = useState<DueCard[]>([]);
  const [counts, setCounts] = useState({ again: 0, hard: 0, good: 0, easy: 0 });

  const load = useCallback(() => {
    api.dueCards(courseParam || undefined)
      .then((c) => { setCards(c); setIndex(0); setRevealed(false); setRequeued([]); setCounts({ again: 0, hard: 0, good: 0, easy: 0 }); })
      .catch((e) => { setCards([]); setError(e instanceof Error ? e.message : 'Could not load cards.'); });
    api.reviewStats(courseParam || undefined).then(setStats).catch(() => setStats(null));
  }, [courseParam]);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
  }, []);
  useEffect(load, [load]);

  const queue = cards ? [...cards, ...requeued] : [];
  const card = queue[index] || null;
  const finished = cards !== null && !card;

  const grade = useCallback(async (rating: CardRating) => {
    if (!card || grading) return;
    setGrading(true);
    setError(null);
    try {
      await api.gradeCard(card, rating);
      setCounts((c) => ({ ...c, [rating]: c[rating] + 1 }));
      if (rating === 'again') setRequeued((r) => [...r, card]);
      setIndex((i) => i + 1);
      setRevealed(false);
    } catch (e) {
      // Don't advance on failure — otherwise the answer is silently lost.
      setError(e instanceof Error ? e.message : 'Could not save that answer.');
    } finally {
      setGrading(false);
    }
  }, [card, grading]);

  // Keyboard: space reveals, 1–4 grade. Deliberately ignored while the user
  // is in a real control so the shortcuts can't hijack normal interaction.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(t.tagName))) return;
      if (!card) return;
      if (!revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); setRevealed(true); return; }
      if (revealed) {
        const hit = RATINGS.find((r) => r.keycap === e.key);
        if (hit) { e.preventDefault(); grade(hit.key); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [card, revealed, grade]);

  const courseName = (id: string | null) => (id ? courses.find((c) => c.id === id)?.name || id : null);

  if (cards === null) return <p className="empty">Loading cards…</p>;

  return (
    <div className="review-page">
      <div className="review-head">
        <div>
          <h1 className="page-title" style={{ marginBottom: 2 }}>Review</h1>
          <p className="page-sub" style={{ margin: 0 }}>
            Flashcards from your study packs, scheduled so you see them right before you'd forget them.
          </p>
        </div>
        {stats && (
          <div className="review-stats">
            <span><b>{stats.due}</b> due</span>
            <span><b>{stats.new}</b> new</span>
            <span><b>{stats.mature}</b> known</span>
          </div>
        )}
      </div>

      {error && <div className="card" style={{ color: 'var(--danger)', marginBottom: 14 }}>{error}</div>}

      {finished && (
        <div className="review-done">
          <span className="review-done-icon"><Icon name="checkmark" size={28} /></span>
          {counts.again + counts.hard + counts.good + counts.easy === 0 ? (
            <>
              <h2>Nothing due right now</h2>
              <p className="page-sub">
                {stats && stats.total === 0
                  ? 'Generate a study pack in Learning Studio and its flashcards will show up here.'
                  : 'Everything scheduled for today is done. Come back tomorrow.'}
              </p>
            </>
          ) : (
            <>
              <h2>Session complete</h2>
              <p className="page-sub">
                {counts.again + counts.hard + counts.good + counts.easy} cards reviewed
                {counts.again > 0 && ` · ${counts.again} to revisit`}
              </p>
              <div className="review-tally">
                {RATINGS.map((r) => (
                  <span key={r.key} className={`tally tally-${r.tone}`}>{r.label} <b>{counts[r.key]}</b></span>
                ))}
              </div>
            </>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button className="btn secondary" onClick={load}>Check again</button>
            <a className="btn secondary" href="#/learning-studio">Learning Studio</a>
          </div>
        </div>
      )}

      {card && (
        <>
          <div className="review-progress">
            <span className="progress-track review-track">
              <span className="progress-fill" style={{ width: `${(index / queue.length) * 100}%` }} />
            </span>
            <span className="meta mono">{index + 1} / {queue.length}</span>
          </div>

          <div className="review-card">
            <div className="review-card-meta">
              {card.courseId && (
                <span className="review-course" style={{ color: courseMeta(card.courseId).accent }}>
                  <Icon name={courseMeta(card.courseId).icon} size={16} />
                  {courseName(card.courseId)}
                </span>
              )}
              <span className="meta">{card.sourceTitle}</span>
              {card.isNew
                ? <span className="review-chip chip-new">New</span>
                : <span className="review-chip">Seen {card.reps}×</span>}
            </div>

            <div className="review-question">{card.front}</div>

            {revealed ? (
              <div className="review-answer">{card.back}</div>
            ) : (
              <button className="btn review-reveal" onClick={() => setRevealed(true)}>
                Show answer <span className="review-kbd">Space</span>
              </button>
            )}
          </div>

          {revealed && (
            <div className="review-ratings">
              {RATINGS.map((r) => (
                <button
                  key={r.key}
                  className={`review-rate rate-${r.tone}`}
                  onClick={() => grade(r.key)}
                  disabled={grading}
                >
                  <span className="rate-label">{r.label}</span>
                  <span className="rate-hint">{r.hint}</span>
                  <span className="rate-interval">{intervalPreview(card, r.key)}</span>
                  <span className="review-kbd">{r.keycap}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
