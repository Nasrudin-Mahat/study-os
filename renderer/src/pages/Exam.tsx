import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Course, type ExamSession } from '../lib/api';
import Icon from '../components/Icon';
import { PageHeader, StatusPill } from '../components/ui';

/**
 * Exam Mode.
 *
 * The one screen in the app that deliberately withholds feedback. Everywhere
 * else an answer is graded the moment it is given, which is right for
 * learning and wrong for a rehearsal — so here the whole paper is answerable
 * in any order, nothing is marked until it is handed in, and the clock is
 * visible throughout. The server enforces the withholding; this page could
 * not reveal an answer early even if it tried.
 */

const LENGTHS = [30, 60, 90, 120];

function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function Exam() {
  const [searchParams] = useSearchParams();
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState(searchParams.get('course') || '');
  const [minutes, setMinutes] = useState(60);

  const [examId, setExamId] = useState<number | null>(null);
  const [exam, setExam] = useState<ExamSession | null>(null);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
  }, []);

  // Poll while the paper is being set, and again while it is being marked.
  useEffect(() => {
    if (examId === null) return;
    let stop = false;
    const tick = async () => {
      const e = await api.exam(examId).catch(() => null);
      if (stop || !e) return;
      setExam(e);
      setRemaining(e.secondsRemaining);
      if (e.state === 'generating' || e.state === 'grading') setTimeout(tick, 1500);
    };
    void tick();
    return () => { stop = true; };
  }, [examId]);

  // A local countdown so the timer moves every second without polling the
  // server for it; the server's value still wins whenever one arrives.
  useEffect(() => {
    if (remaining === null || exam?.submitted_at) return;
    if (remaining <= 0) return;
    const t = setTimeout(() => setRemaining((r) => (r === null ? null : Math.max(0, r - 1))), 1000);
    return () => clearTimeout(t);
  }, [remaining, exam?.submitted_at]);

  const submit = useCallback(async () => {
    if (examId === null) return;
    setConfirmSubmit(false);
    await api.submitExam(examId).catch(() => {});
    const e = await api.exam(examId).catch(() => null);
    if (e) setExam(e);
    // Re-enter the poll loop so the marking progress shows.
    setExamId((id) => id);
    const poll = async () => {
      const fresh = await api.exam(examId).catch(() => null);
      if (!fresh) return;
      setExam(fresh);
      if (fresh.state === 'grading') setTimeout(poll, 1500);
    };
    void poll();
  }, [examId]);

  // Time up hands the paper in on its own. A rehearsal that silently let you
  // keep writing past the limit would be teaching the wrong habit.
  const autoSubmitted = useRef(false);
  useEffect(() => {
    if (remaining !== 0 || !exam || exam.submitted_at || exam.state !== 'active') return;
    if (autoSubmitted.current) return;
    autoSubmitted.current = true;
    void submit();
  }, [remaining, exam, submit]);

  async function begin() {
    if (!courseId) return;
    setStarting(true);
    setError(null);
    try {
      const r = await api.startExam(courseId, minutes);
      setExamId(r.sessionId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not set a paper.');
    } finally {
      setStarting(false);
    }
  }

  async function startClock() {
    if (examId === null) return;
    const r = await api.beginExam(examId).catch(() => null);
    if (r) setRemaining(r.secondsRemaining);
    const e = await api.exam(examId).catch(() => null);
    if (e) setExam(e);
  }

  // Answers save as you go, so closing the app mid-paper loses nothing.
  const saveTimers = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  function onAnswer(itemId: number, value: string) {
    setAnswers((a) => ({ ...a, [itemId]: value }));
    clearTimeout(saveTimers.current[itemId]);
    saveTimers.current[itemId] = setTimeout(() => {
      api.saveExamAnswer(itemId, value).catch(() => {});
    }, 700);
  }

  // ---------------------------------------------------------------- setup ---
  if (examId === null) {
    return (
      <div>
        <PageHeader title="Exam Mode" subtitle="A timed paper from your own course material. Nothing is marked until you hand in." />
        <div className="grouped-list" style={{ maxWidth: 560 }}>
          <div className="list-row">
            <div className="list-title">Course</div>
            <select className="status-select" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">Pick a course…</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
            </select>
          </div>
          <div className="list-row">
            <div className="list-title">Length</div>
            <div className="segmented">
              {LENGTHS.map((m) => (
                <button
                  key={m}
                  className={'segment' + (minutes === m ? ' is-active' : '')}
                  onClick={() => setMinutes(m)}
                >{m} min</button>
              ))}
            </div>
          </div>
        </div>
        <p className="meta" style={{ margin: '12px 0', maxWidth: '62ch' }}>
          The paper is weighted towards what you are currently weak on and the mistakes you have
          made before, but still covers the rest — you need to know whether that holds too.
        </p>
        <button className="btn" onClick={begin} disabled={!courseId || starting}>
          <Icon name="sparkles" size={16} /> {starting ? 'Setting the paper…' : 'Set a paper'}
        </button>
        {error && <div className="inline-notice tone-danger" style={{ marginTop: 12 }}>{error}</div>}
      </div>
    );
  }

  if (!exam || exam.state === 'generating') {
    return (
      <div>
        <PageHeader title="Exam Mode" subtitle="Setting your paper…" />
        <p className="meta">
          Reading your notes, screenshots and past mistakes to write questions. This takes a minute.
        </p>
      </div>
    );
  }

  if (exam.state === 'error') {
    return (
      <div>
        <PageHeader title="Exam Mode" />
        <div className="inline-notice tone-danger">{exam.error}</div>
        <button className="btn secondary" style={{ marginTop: 12 }} onClick={() => { setExamId(null); setExam(null); }}>
          Try again
        </button>
      </div>
    );
  }

  const submitted = !!exam.submitted_at;
  const marking = exam.state === 'grading';
  const notStarted = !exam.started_at;
  const total = exam.items.reduce((n, i) => n + i.marks, 0);

  // ------------------------------------------------------- ready to start ---
  if (notStarted) {
    return (
      <div>
        <PageHeader title={exam.title} subtitle={`${exam.items.length} questions · ${total} marks · ${exam.time_limit_minutes} minutes`} />
        <p className="meta" style={{ maxWidth: '62ch', marginBottom: 14 }}>
          The clock starts when you press begin, not when the paper was written. You can answer in
          any order and change answers freely. Nothing is marked, and no answers are shown, until
          you hand in.
        </p>
        <button className="btn" onClick={startClock}><Icon name="clock" size={16} /> Begin the paper</button>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={exam.title}
        subtitle={`${exam.items.length} questions · ${total} marks`}
        actions={
          submitted
            ? (exam.score && <StatusPill tone={exam.score.percent >= 60 ? 'success' : 'warning'}>
              {exam.score.earned} / {exam.score.total} · {exam.score.percent}%
            </StatusPill>)
            : (
              <span className={'exam-clock' + (remaining !== null && remaining < 300 ? ' is-low' : '')}>
                <Icon name="clock" size={16} />
                {remaining === null ? 'Untimed' : clock(remaining)}
              </span>
            )
        }
      />

      {marking && <div className="inline-notice tone-accent">Marking your paper…</div>}

      {!submitted && remaining === 0 && (
        <div className="inline-notice tone-danger">Time is up — handing in.</div>
      )}

      <ol className="exam-list">
        {exam.items.map((item, i) => {
          const value = answers[item.id] ?? item.answer ?? '';
          return (
            <li className="exam-q" key={item.id}>
              <div className="exam-q-head">
                <span className="exam-q-num">{i + 1}</span>
                <p className="exam-q-text">{item.question}</p>
                <span className="exam-marks">{item.marks} {item.marks === 1 ? 'mark' : 'marks'}</span>
              </div>

              {submitted ? (
                <div className="exam-result">
                  <div className={'exam-verdict v-' + (item.verdict || 'partial')}>
                    {item.verdict === 'correct' ? 'Correct'
                      : item.verdict === 'partial' ? 'Partly right' : 'Wrong'}
                    {item.concept_name && <span className="meta"> · {item.concept_name}</span>}
                  </div>
                  <div className="exam-answer-given">
                    <span className="meta">Your answer</span>
                    <p>{item.answer?.trim() || <em>Left blank</em>}</p>
                  </div>
                  {item.feedback?.explanation && <p className="exam-feedback">{item.feedback.explanation}</p>}
                  {item.expected && (
                    <details className="exam-expected">
                      <summary>Marking guide</summary>
                      <p>{item.expected}</p>
                    </details>
                  )}
                </div>
              ) : (
                <textarea
                  className="exam-answer"
                  value={value}
                  onChange={(e) => onAnswer(item.id, e.target.value)}
                  placeholder="Your answer…"
                  disabled={marking}
                />
              )}
            </li>
          );
        })}
      </ol>

      {!submitted && !marking && (
        <div className="exam-submit">
          {confirmSubmit ? (
            <>
              <span className="meta">
                {exam.items.filter((i) => !(answers[i.id] ?? i.answer ?? '').trim()).length} left blank.
                Hand in and see the marking?
              </span>
              <button className="btn" onClick={submit}>Yes, hand in</button>
              <button className="btn secondary" onClick={() => setConfirmSubmit(false)}>Keep working</button>
            </>
          ) : (
            <button className="btn" onClick={() => setConfirmSubmit(true)}>Hand in</button>
          )}
        </div>
      )}

      {submitted && !marking && (
        <div className="exam-submit">
          <span className="meta">
            What you got wrong has gone to your Mistake Bank and updated your weak topics.
          </span>
          <button className="btn secondary" onClick={() => { setExamId(null); setExam(null); setAnswers({}); autoSubmitted.current = false; }}>
            Another paper
          </button>
        </div>
      )}
    </div>
  );
}
