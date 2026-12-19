import { useCallback, useEffect, useState } from 'react';
import { api, type PlanRun } from '../lib/api';
import Icon from './Icon';

/**
 * Running the study plan instead of reading it.
 *
 * Study Guidance already produces the right ordered plan for a given number
 * of minutes. What it could not do was be *started* — it handed back a list
 * of links, leaving a decision to make between every activity, which is
 * where a study session usually dies.
 *
 * The run is held server-side, so closing the app mid-session resumes rather
 * than restarts, and the plan is snapshotted so it cannot reshuffle beneath
 * you as your mastery changes while you work through it.
 */

const LENGTHS = [15, 30, 60];

export default function PlanRunner() {
  const [run, setRun] = useState<PlanRun | null>(null);
  const [minutes, setMinutes] = useState(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justFinished, setJustFinished] = useState<PlanRun | null>(null);

  const load = useCallback(() => {
    api.activePlanRun().then(setRun).catch(() => setRun(null));
  }, []);
  useEffect(load, [load]);

  async function start() {
    setBusy(true);
    setError(null);
    setJustFinished(null);
    try {
      setRun(await api.startPlanRun(minutes));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build a session.');
    } finally {
      setBusy(false);
    }
  }

  async function mark(itemId: number, state: 'done' | 'skipped') {
    if (!run) return;
    const next = await api.setPlanItemState(run.id, itemId, state).catch(() => null);
    if (next) setRun(next);
  }

  async function finish() {
    if (!run) return;
    const done = await api.finishPlanRun(run.id).catch(() => null);
    setJustFinished(done);
    setRun(null);
  }

  // The first thing not yet dealt with — the one the runner is pointing at.
  const current = run ? run.items.find((i) => i.state === 'pending') : null;
  const allHandled = run ? !current : false;

  if (justFinished) {
    const skipped = justFinished.items.filter((i) => i.state === 'skipped').length;
    return (
      <div className="grouped-list" style={{ padding: '16px 18px' }}>
        <div className="list-title" style={{ marginBottom: 6 }}>Session finished</div>
        <p className="meta" style={{ marginBottom: 10 }}>
          {justFinished.doneCount} of {justFinished.items.length} done, about {justFinished.doneMinutes} minutes
          {skipped > 0 && ` · ${skipped} skipped`}.
        </p>
        <button className="btn secondary" onClick={() => setJustFinished(null)}>Start another</button>
      </div>
    );
  }

  if (!run) {
    return (
      <div className="grouped-list" style={{ padding: '16px 18px' }}>
        <div className="list-title">How long have you got?</div>
        <p className="meta" style={{ margin: '4px 0 10px' }}>
          Study OS builds a session from your deadlines, weak topics and the mistakes that are due,
          then walks you through it.
        </p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="segmented">
            {LENGTHS.map((m) => (
              <button
                key={m}
                className={'segment' + (minutes === m ? ' is-active' : '')}
                onClick={() => setMinutes(m)}
              >{m} min</button>
            ))}
          </div>
          <button className="btn" onClick={start} disabled={busy}>
            <Icon name="sparkles" size={16} /> {busy ? 'Building…' : 'Start'}
          </button>
        </div>
        {error && <div className="inline-notice tone-danger" style={{ marginTop: 10 }}>{error}</div>}
      </div>
    );
  }

  return (
    <div>
      <div className="run-progress">
        <span className="meta">
          <b>{run.doneCount}</b> of {run.items.length} done · about <b>{run.doneMinutes}</b> of {run.plannedMinutes} min
        </span>
        <button className="btn secondary" onClick={finish}>
          {allHandled ? 'Finish session' : 'End early'}
        </button>
      </div>

      <div className="grouped-list">
        {run.items.map((item, i) => (
          <div
            className={'run-item'
              + (item.state === 'done' ? ' is-done' : '')
              + (item.state === 'skipped' ? ' is-skipped' : '')
              + (current && current.id === item.id ? ' is-current' : '')}
            key={item.id}
          >
            <span className="run-num">{i + 1}</span>
            <div className="run-body">
              <div className="run-title">
                {item.course_code ? `${item.course_code} · ` : ''}{item.title}
              </div>
              {/* The reasons are shown verbatim: a recommendation you can't
                  interrogate is one you won't trust. */}
              <div className="meta">
                {item.reasons.join(' · ')}{item.reasons.length > 0 && ' · '}{item.est_minutes} min
              </div>

              {current && current.id === item.id && (
                <div className="run-actions">
                  {item.href && (
                    <a className="btn" href={item.href}>
                      {item.action_label || 'Open'}
                    </a>
                  )}
                  <button className="btn secondary" onClick={() => mark(item.id, 'done')}>Done</button>
                  <button className="btn secondary" onClick={() => mark(item.id, 'skipped')}>Skip</button>
                </div>
              )}
              {item.state !== 'pending' && (
                <div className="meta">{item.state === 'done' ? 'Done' : 'Skipped'}</div>
              )}
            </div>
          </div>
        ))}
      </div>

      {allHandled && (
        <p className="meta" style={{ marginTop: 10 }}>
          That is the whole session. Finish it to see what you got through.
        </p>
      )}
    </div>
  );
}
