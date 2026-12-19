import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type LecturePrompt } from '../lib/api';
import Icon from './Icon';

/**
 * The two windows around a lecture that were going unused.
 *
 * The hour after a lecture is when retrieval is cheapest and most effective,
 * and it was being spent doing nothing. The morning before one is when a few
 * minutes on the prerequisites changes how much of the lecture lands at all.
 * TimeEdit knew when both were; nothing acted on it.
 *
 * Offered rather than nagged: a prompt appears only inside its window, and
 * only when there is actually material to build questions from.
 */
export default function LecturePrompts() {
  const [prompts, setPrompts] = useState<{ justEnded: LecturePrompt[]; upcoming: LecturePrompt[] } | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.lecturePrompts().then(setPrompts).catch(() => setPrompts(null));
  }, []);

  async function recall(lecture: LecturePrompt) {
    if (!lecture.courseId) return;
    setStarting(lecture.uid);
    setError(null);
    try {
      const r = await api.startLearning({
        mode: 'recall',
        materialKind: 'lecture',
        courseId: lecture.courseId,
        lectureUid: lecture.uid,
        lectureTitle: lecture.title,
        lectureStart: lecture.start,
        lectureEnd: lecture.end,
        count: 3,
      });
      navigate(`/learn?session=${r.sessionId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build that session.');
      setStarting(null);
    }
  }

  async function prime(lecture: LecturePrompt) {
    if (!lecture.courseId) return;
    setStarting(lecture.uid);
    setError(null);
    try {
      const r = await api.startLearning({
        mode: 'prime',
        materialKind: 'primer',
        courseId: lecture.courseId,
        count: 3,
      });
      navigate(`/learn?session=${r.sessionId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build that session.');
      setStarting(null);
    }
  }

  if (!prompts) return null;
  const items = [...prompts.justEnded, ...prompts.upcoming];
  if (items.length === 0) return null;

  return (
    <>
      {prompts.justEnded.map((l) => (
        <div className="lecture-prompt" key={l.uid}>
          <Icon name="sparkles" size={20} />
          <div className="lp-body">
            <div className="lp-title">
              {l.courseCode ? `${l.courseCode} — ` : ''}{l.title} just finished
            </div>
            <div className="meta">
              {l.hasMaterial
                ? `Ended ${l.endedMinutesAgo} min ago. Five minutes of recall now is worth an hour of rereading later.`
                : `Ended ${l.endedMinutesAgo} min ago. Nothing was captured, so there is nothing to recall from yet.`}
            </div>
          </div>
          {l.hasMaterial ? (
            <button className="btn" onClick={() => recall(l)} disabled={starting !== null}>
              {starting === l.uid ? 'Building…' : 'Recall it'}
            </button>
          ) : (
            <button className="btn secondary" onClick={() => navigate(`/course/${l.courseId}?tab=notes`)}>
              Add notes
            </button>
          )}
        </div>
      ))}

      {prompts.upcoming.map((l) => (
        <div className="lecture-prompt" key={l.uid}>
          <Icon name="clock" size={20} />
          <div className="lp-body">
            <div className="lp-title">
              {l.courseCode ? `${l.courseCode} — ` : ''}{l.title}
              {l.startsInMinutes !== undefined && l.startsInMinutes < 60
                ? ` in ${l.startsInMinutes} min`
                : ` in ${Math.round((l.startsInMinutes || 0) / 60)} h`}
            </div>
            <div className="meta">
              {l.hasMaterial
                ? 'A three-minute warm-up on what it builds on makes the lecture easier to follow.'
                : 'No material in this course yet to warm up on.'}
            </div>
          </div>
          {l.hasMaterial && (
            <button className="btn secondary" onClick={() => prime(l)} disabled={starting !== null}>
              {starting === l.uid ? 'Building…' : 'Warm up'}
            </button>
          )}
        </div>
      ))}

      {error && <div className="inline-notice tone-danger">{error}</div>}
    </>
  );
}
