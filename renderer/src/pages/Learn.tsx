import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  api, type Course, type GradeResponse, type LearnMode, type MaterialKind,
  type RecallHelp, type RecallSession, type Verdict,
} from '../lib/api';
import { courseMeta } from '../lib/courseMeta';
import Icon from '../components/Icon';

/**
 * The active-learning session runner — one page for all three modes, since
 * they differ only in how questions are framed, not in the loop:
 *
 *   answer in your own words -> get graded -> see what you missed -> continue
 *
 * The reference answer is never fetched before the student answers; the
 * server withholds it. That constraint is the entire point of the feature, so
 * this page must never render an answer it wasn't given.
 */

/** Stage framing for a structured session (§10). */
const STAGE_LABEL: Record<string, { name: string; hint: string }> = {
  recall: { name: 'Active recall', hint: 'What do you already remember?' },
  practice: { name: 'Practice', hint: 'Apply it to a new problem.' },
  final: { name: 'Final recall', hint: 'The concepts that matter most, once more.' },
};

const MODE_LABEL: Record<LearnMode, { title: string; blurb: string; verb: string }> = {
  recall: {
    title: 'Active recall',
    blurb: 'Answer from memory first. You will see the reference answer only after you commit to one.',
    verb: 'Answer',
  },
  'teach-back': {
    title: 'Teach it back',
    blurb: 'Explain each concept in your own words, as if teaching it to someone else.',
    verb: 'Explain',
  },
  practice: {
    title: 'Practice',
    blurb: 'Work through each problem. Show your reasoning, not just the final answer.',
    verb: 'Submit',
  },
  prime: {
    title: 'Before the lecture',
    blurb: 'A short warm-up on what the coming lecture builds on, so more of it lands.',
    verb: 'Answer',
  },
  session: {
    title: 'Learning session',
    blurb: 'Recall, then practice, then a final pass over what matters most.',
    verb: 'Answer',
  },
};

const VERDICT_META: Record<Verdict, { label: string; tone: string; icon: 'checkmark' | 'warning' | 'dismiss' }> = {
  correct: { label: 'Correct', tone: 'ok', icon: 'checkmark' },
  partial: { label: 'Partially correct', tone: 'partial', icon: 'warning' },
  incorrect: { label: 'Incorrect', tone: 'bad', icon: 'dismiss' },
};

export default function Learn() {
  const [params] = useSearchParams();
  const mode = (params.get('mode') as LearnMode) || 'recall';
  const materialKind = (params.get('kind') as MaterialKind) || 'course';
  const materialId = params.get('id') ? Number(params.get('id')) : null;
  const courseId = params.get('course');
  const existing = params.get('session') ? Number(params.get('session')) : null;

  const [sessionId, setSessionId] = useState<number | null>(existing);
  const [session, setSession] = useState<RecallSession | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [index, setIndex] = useState(0);
  const [draft, setDraft] = useState('');
  const [grading, setGrading] = useState(false);
  const [result, setResult] = useState<GradeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [oriented, setOriented] = useState(false);
  // When the student doesn't remember: a hint first, then a lesson from their
  // notes and one check question. See server/recallHelp.cjs.
  const [help, setHelp] = useState<RecallHelp | null>(null);
  const [helping, setHelping] = useState<'hint' | 'teach' | null>(null);
  const [checkDraft, setCheckDraft] = useState('');
  const [checkResult, setCheckResult] = useState<GradeResponse | null>(null);
  // The lesson folds away once the check question gets focus: answering with
  // the explanation still on screen would be copying, not recalling.
  const [lessonOpen, setLessonOpen] = useState(true);
  const started = useRef(false);

  useEffect(() => { api.courses().then(setCourses).catch(() => setCourses([])); }, []);

  // Kick off generation once. The ref guards React 18 double-invoked effects,
  // which would otherwise create two sessions and bill two model calls.
  useEffect(() => {
    if (started.current || existing) return;
    started.current = true;
    api.startLearning({ mode, materialKind, materialId, courseId, count: 10 })
      .then((r) => setSessionId(r.sessionId))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not start the session.'));
  }, [mode, materialKind, materialId, courseId, existing]);

  const load = useCallback(() => {
    if (sessionId === null) return;
    api.learningSession(sessionId).then(setSession).catch(() => {});
  }, [sessionId]);

  useEffect(load, [load]);

  // Generation takes a while; poll until the questions exist.
  useEffect(() => {
    if (!session || session.state !== 'generating') return;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [session, load]);

  const items = session?.items ?? [];
  const current = items[index] || null;
  // A structured session opens on its orientation; every other mode starts
  // straight on question one.
  const needsOrientation = session?.mode === 'session' && !!session.orientation && !oriented;
  // Show the stage banner only when the stage actually changes.
  const stageChanged = !!current && (index === 0 || items[index - 1]?.stage !== current.stage);

  // Pick up help already given on this question, e.g. after a reload. Keyed on
  // the question id so the session poll doesn't keep overwriting local state.
  const currentId = current?.id ?? null;
  const serverHelp = current && !current.answered_at ? current.help ?? null : null;
  useEffect(() => {
    setHelp(serverHelp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId]);

  async function submit() {
    if (!current || !draft.trim() || grading) return;
    setGrading(true);
    setError(null);
    try {
      const r = await api.answerItem(current.id, draft.trim());
      if ('help' in r) {
        // "Husker ikke" isn't graded: help instead, and a fresh box to try again.
        setHelp(r.help);
        setDraft('');
      } else {
        setResult(r);
      }
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not grade that answer.');
    } finally {
      setGrading(false);
    }
  }

  async function askHelp(want: 'hint' | 'teach') {
    if (!current || helping) return;
    setHelping(want);
    setError(null);
    try {
      const r = await api.helpItem(current.id, want);
      setHelp(r.help);
      setDraft('');
      setLessonOpen(true);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not get help on this one.');
    } finally {
      setHelping(null);
    }
  }

  async function submitCheck() {
    if (!current || !checkDraft.trim() || grading) return;
    setGrading(true);
    setError(null);
    try {
      setCheckResult(await api.answerCheck(current.id, checkDraft.trim()));
      setLessonOpen(true);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check that answer.');
    } finally {
      setGrading(false);
    }
  }

  async function skipCheck() {
    if (!current) return;
    try { await api.finishHelp(current.id); } catch { /* move on regardless */ }
    load();
    next();
  }

  function next() {
    setResult(null);
    setDraft('');
    setHelp(null);
    setCheckDraft('');
    setCheckResult(null);
    setLessonOpen(true);
    setIndex((i) => i + 1);
  }

  const courseName = (id: string | null) => (id ? courses.find((c) => c.id === id)?.name || id : null);
  const meta = MODE_LABEL[mode] || MODE_LABEL.recall;

  if (error && !session) {
    return (
      <div>
        <a className="back-link" href="#/">← Back</a>
        <h1 className="page-title">{meta.title}</h1>
        <div className="card" style={{ color: 'var(--danger)' }}>{error}</div>
      </div>
    );
  }

  if (!session || session.state === 'generating') {
    return (
      <div className="learn-page">
        <h1 className="page-title">{meta.title}</h1>
        <p className="page-sub">{meta.blurb}</p>
        <div className="learn-loading">
          <span className="learn-spinner" />
          Building questions from your material…
        </div>
      </div>
    );
  }

  if (session.state === 'error') {
    return (
      <div className="learn-page">
        <h1 className="page-title">{meta.title}</h1>
        <div className="card" style={{ color: 'var(--danger)' }}>{session.error}</div>
      </div>
    );
  }

  const answered = items.filter((i) => i.answered_at).length;
  const finished = !current;

  return (
    <div className="learn-page">
      <div className="learn-head">
        <div>
          <h1 className="page-title" style={{ marginBottom: 2 }}>{meta.title}</h1>
          <p className="page-sub" style={{ margin: 0 }}>
            {session.course_id && (
              <span style={{ color: courseMeta(session.course_id).accent }}>
                {courseName(session.course_id)}
              </span>
            )}
            {session.title && <> · {session.title}</>}
          </p>
        </div>
        <span className="meta mono">{Math.min(answered + (finished ? 0 : 1), items.length)} / {items.length}</span>
      </div>

      <span className="progress-track learn-track">
        <span className="progress-fill" style={{ width: `${(answered / Math.max(items.length, 1)) * 100}%` }} />
      </span>

      {/* Stage 1 of a structured session: say what this is about before
          asking anything. */}
      {needsOrientation ? (
        <div className="learn-card">
          <span className="learn-concept">Orientation</span>
          <div className="orientation-text">{session.orientation}</div>
          <div className="orientation-plan">
            {(['recall', 'practice', 'final'] as const)
              .filter((s) => items.some((i) => i.stage === s))
              .map((s) => (
                <span key={s} className="orientation-step">
                  <b>{STAGE_LABEL[s].name}</b>
                  <span className="meta">{items.filter((i) => i.stage === s).length} questions</span>
                </span>
              ))}
          </div>
          <div className="learn-actions">
            <button className="btn" onClick={() => setOriented(true)}>Start</button>
            <span className="meta">Nothing is shown to you until you have answered.</span>
          </div>
        </div>
      ) : finished ? (
        <div className="learn-done">
          <span className="review-done-icon"><Icon name="checkmark" size={28} /></span>
          <h2>Session complete</h2>
          <p className="page-sub">
            {items.filter((i) => i.verdict === 'correct').length} correct ·{' '}
            {items.filter((i) => i.verdict === 'partial').length} partial ·{' '}
            {items.filter((i) => i.verdict === 'incorrect' && i.help?.level !== 2).length} incorrect
            {items.some((i) => i.help?.level === 2) && (
              <> · {items.filter((i) => i.help?.level === 2).length} taught</>
            )}
          </p>
          <p className="meta" style={{ maxWidth: 420, textAlign: 'center' }}>
            Anything you got wrong is in the Mistake Bank on the course page, and your
            mastery estimate has been updated.
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            {session.course_id && <a className="btn" href={`#/course/${session.course_id}`}>Back to course</a>}
            <a className="btn secondary" href="#/">Today</a>
          </div>
        </div>
      ) : (
        <>
          {/* Stage banner, only where the stage turns over. */}
          {session.mode === 'session' && stageChanged && STAGE_LABEL[current.stage] && (
            <div className="stage-banner">
              <b>{STAGE_LABEL[current.stage].name}</b>
              <span className="meta">{STAGE_LABEL[current.stage].hint}</span>
            </div>
          )}

          <div className="learn-card">
            {current.concept_name && <span className="learn-concept">{current.concept_name}</span>}
            <div className="learn-question">{current.question}</div>

            {checkResult && help?.check ? (
              <div className="learn-result">
                <div className="learn-label">Check question</div>
                <p className="help-check-q">{help.check.question}</p>
                <div className={`learn-verdict verdict-${VERDICT_META[checkResult.verdict].tone}`}>
                  <Icon name={VERDICT_META[checkResult.verdict].icon} size={20} />
                  {VERDICT_META[checkResult.verdict].label}
                </div>
                <div className="learn-yours">
                  <div className="learn-label">Your answer</div>
                  <p>{checkDraft}</p>
                </div>
                {checkResult.missed.length > 0 && (
                  <div className="learn-section">
                    <div className="learn-label">You missed</div>
                    <ul className="learn-missed">
                      {checkResult.missed.map((m, i) => <li key={i}>{m}</li>)}
                    </ul>
                  </div>
                )}
                {checkResult.explanation && (
                  <div className="learn-section">
                    <div className="learn-label">Explanation</div>
                    <p>{checkResult.explanation}</p>
                  </div>
                )}
                <details className="learn-reference">
                  <summary>Show the expected answer</summary>
                  <p>{checkResult.expected}</p>
                </details>
                <p className="meta help-footnote">
                  Recalling it right after being taught is a first step, not mastery — this topic
                  will come back later so you can get it without help.
                </p>
                <div className="learn-actions">
                  <button className="btn" onClick={next}>
                    {index + 1 >= items.length ? 'Finish' : 'Next question'}
                  </button>
                  {checkResult.mastery && (
                    <span className="meta">
                      {checkResult.mastery.name ?? current.concept_name}: <b>{checkResult.mastery.level}</b>
                    </span>
                  )}
                </div>
              </div>
            ) : help?.level === 2 ? (
              <>
                <div className="help-panel">
                  <button className="help-head help-toggle" onClick={() => setLessonOpen((o) => !o)}>
                    <Icon name="book" size={16} />
                    <span>Let&apos;s go through it</span>
                    <span className="meta">{lessonOpen ? 'Hide' : 'Show again'}</span>
                  </button>
                  {lessonOpen && (
                    <>
                      <div className="help-lesson">{help.lesson}</div>
                      {help.keyPoints.length > 0 && (
                        <div className="learn-section">
                          <div className="learn-label">Remember</div>
                          <ul className="learn-missed">
                            {help.keyPoints.map((k, i) => <li key={i}>{k}</li>)}
                          </ul>
                        </div>
                      )}
                      <p className="meta help-source">
                        {help.fromNotes.length > 0
                          ? <>From your notes: {help.fromNotes.join(' · ')}</>
                          : 'No note of yours covered this.'}
                        {help.notInNotes && help.fromNotes.length > 0 && ' — parts of it go beyond them.'}
                      </p>
                    </>
                  )}
                </div>

                {help.check ? (
                  <>
                    <div className="learn-label">Check that it stuck</div>
                    <div className="learn-question help-check-q">{help.check.question}</div>
                    <textarea
                      className="learn-answer"
                      value={checkDraft}
                      onChange={(e) => setCheckDraft(e.target.value)}
                      onFocus={() => setLessonOpen(false)}
                      placeholder="Answer from memory — the explanation folds away while you write."
                    />
                    <div className="learn-actions">
                      <button className="btn" onClick={submitCheck} disabled={grading || !checkDraft.trim()}>
                        {grading ? 'Checking…' : 'Answer'}
                      </button>
                      <button className="link-button" onClick={skipCheck} disabled={grading}>Skip the check</button>
                    </div>
                  </>
                ) : (
                  <div className="learn-actions">
                    <button className="btn" onClick={skipCheck}>
                      {index + 1 >= items.length ? 'Finish' : 'Next question'}
                    </button>
                  </div>
                )}
              </>
            ) : !result ? (
              <>
                {help?.level === 1 && help.hint && (
                  <div className="help-panel help-hint">
                    <div className="help-head">
                      <Icon name="sparkles" size={16} />
                      <span>Hint{help.fromNote ? ` — from your note «${help.fromNote}»` : ''}</span>
                    </div>
                    <p>{help.hint}</p>
                  </div>
                )}
                <textarea
                  className="learn-answer"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={help?.level === 1 ? 'Try again with the hint…' : 'Write your answer in your own words…'}
                  autoFocus
                />
                <div className="learn-actions">
                  <button className="btn" onClick={submit} disabled={grading || helping !== null || !draft.trim()}>
                    {grading ? 'Checking…' : meta.verb}
                  </button>
                  {help?.level === 1 ? (
                    <button className="btn secondary" onClick={() => askHelp('teach')} disabled={helping !== null || grading}>
                      {helping === 'teach' ? 'Preparing an explanation…' : 'Still don’t remember — teach me'}
                    </button>
                  ) : (
                    <button className="btn secondary" onClick={() => askHelp('hint')} disabled={helping !== null || grading}>
                      {helping === 'hint' ? 'Finding a hint…' : 'I don’t remember'}
                    </button>
                  )}
                  {!help && <span className="meta">No peeking — the answer appears after you commit.</span>}
                </div>
              </>
            ) : (
              <div className="learn-result">
                <div className={`learn-verdict verdict-${VERDICT_META[result.verdict].tone}`}>
                  <Icon name={VERDICT_META[result.verdict].icon} size={20} />
                  {VERDICT_META[result.verdict].label}
                </div>

                {result.helpUsed === 'hint' && (
                  <p className="meta help-footnote">
                    You got there with a hint, so this counts as partly remembered — it will come back
                    for a try without one.
                  </p>
                )}

                <div className="learn-yours">
                  <div className="learn-label">Your answer</div>
                  <p>{current.answer || draft}</p>
                </div>

                {result.missed.length > 0 && (
                  <div className="learn-section">
                    <div className="learn-label">You missed</div>
                    <ul className="learn-missed">
                      {result.missed.map((m, i) => <li key={i}>{m}</li>)}
                    </ul>
                  </div>
                )}

                {result.explanation && (
                  <div className="learn-section">
                    <div className="learn-label">Explanation</div>
                    <p>{result.explanation}</p>
                  </div>
                )}

                {result.mistake && (
                  <div className="learn-mistake">
                    <Icon name="alert" size={16} />
                    <span>Added to your Mistake Bank: <b>{result.mistake}</b></span>
                  </div>
                )}

                {result.followUp && (
                  <div className="learn-section">
                    <div className="learn-label">Think about this</div>
                    <p className="learn-followup">{result.followUp}</p>
                  </div>
                )}

                <details className="learn-reference">
                  <summary>Show the reference answer</summary>
                  <p>{result.expected}</p>
                </details>

                <div className="learn-actions">
                  <button className="btn" onClick={next}>
                    {index + 1 >= items.length ? 'Finish' : 'Next question'}
                  </button>
                  {result.mastery && (
                    <span className="meta">
                      {result.mastery.name ?? current.concept_name}: <b>{result.mastery.level}</b>
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {error && <p style={{ color: 'var(--danger)', fontSize: '0.82rem' }}>{error}</p>}
        </>
      )}
    </div>
  );
}
