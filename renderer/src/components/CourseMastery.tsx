import { useCallback, useEffect, useState } from 'react';
import { api, type Mastery, type MasteryLevel, type Mistake } from '../lib/api';
import Icon from './Icon';

/**
 * Per-course mastery estimate and Mistake Bank.
 *
 * Deliberately not a statistics dashboard: it exists to answer one question —
 * "what should I work on in this course?" — so concepts are ordered weakest
 * first, and every row is a starting point for a session rather than a number
 * to admire.
 */

const LEVEL_LABEL: Record<MasteryLevel, string> = {
  untested: 'Not tested',
  weak: 'Weak',
  developing: 'Developing',
  strong: 'Strong',
};

export default function CourseMastery({ courseId }: { courseId: string }) {
  const [mastery, setMastery] = useState<Mastery[] | null>(null);
  const [mistakes, setMistakes] = useState<Mistake[]>([]);

  const load = useCallback(() => {
    api.mastery(courseId).then(setMastery).catch(() => setMastery([]));
    api.mistakes(courseId).then(setMistakes).catch(() => setMistakes([]));
  }, [courseId]);

  useEffect(load, [load]);

  async function resolve(m: Mistake) {
    await api.resolveMistake(m.id, true).catch(() => {});
    load();
  }

  // Nothing tested and nothing logged yet — say so plainly instead of
  // rendering an empty scaffold that looks broken.
  const hasAnything = (mastery && mastery.length > 0) || mistakes.length > 0;

  return (
    <div style={{ marginTop: 30 }}>
      <div className="section-head" style={{ marginTop: 0, marginBottom: 10 }}>
        <span>Learning</span>
        <a href={`#/learn?mode=session&kind=course&course=${courseId}`}>Start a session</a>
      </div>

      {!hasAnything && (
        <p className="meta" style={{ marginBottom: 12 }}>
          Nothing tested yet. Run a recall session on this course's notes and your weak
          spots will start showing up here.
        </p>
      )}

      {mastery && mastery.length > 0 && (
        <div className="mastery-list">
          {mastery.map((m) => (
            <div className="mastery-row" key={m.concept_id}>
              <span className={`mastery-dot lvl-${m.level}`} />
              <span className="mastery-name">
                {m.name}
                {/* A level alone can't distinguish "strong, tested yesterday"
                    from "strong, untouched since August" — which is exactly
                    the concept most likely to have faded. */}
                {m.dueForCheck && <span className="mastery-stale">Due a check</span>}
              </span>
              <span className={`mastery-level lvl-${m.level}`}>{LEVEL_LABEL[m.level]}</span>
              <span className="meta mono" title={m.last_tested_at ? `Last tested ${m.last_tested_at}` : 'Never tested'}>
                {m.attempts > 0 ? `${m.correct}/${m.attempts}` : '—'}
                {m.idleDays !== null && ` · ${m.idleDays}d`}
              </span>
            </div>
          ))}
        </div>
      )}

      {mistakes.length > 0 && (
        <>
          <div className="section-head" style={{ marginBottom: 8 }}>
            <span>Mistake bank</span>
            <a href={`#/learn?mode=recall&kind=mistakes&course=${courseId}`}>Practise these</a>
          </div>
          <div className="mistake-list">
            {mistakes.map((m) => (
              <div className="mistake-row" key={m.id}>
                <span className="mistake-icon"><Icon name="alert" size={16} /></span>
                <span className="mistake-body">
                  <span className="mistake-summary">{m.summary}</span>
                  <span className="meta">
                    {m.concept_name ? `${m.concept_name} · ` : ''}
                    from {m.origin}
                    {m.times_seen > 1 && ` · repeated ${m.times_seen}×`}
                  </span>
                </span>
                <button
                  className="btn secondary"
                  onClick={() => resolve(m)}
                  title="Mark as understood — it stops being re-tested"
                >
                  Got it
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
