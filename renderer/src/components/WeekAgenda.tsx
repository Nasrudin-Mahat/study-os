import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type CalendarEvent, type Course } from '../lib/api';
import { courseMeta } from '../lib/courseMeta';
import Icon from './Icon';

const DAY_NAMES = ['MON', 'TUE', 'WED', 'THU', 'FRI'];

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export default function WeekAgenda({
  events,
  weekStart,
  courses,
}: {
  events: CalendarEvent[];
  weekStart: Date; // a Monday
  courses: Course[];
}) {
  const navigate = useNavigate();
  const today = new Date();
  const [busyUid, setBusyUid] = useState<string | null>(null);

  const days = useMemo(() => {
    return Array.from({ length: 5 }, (_, i) => {
      const d = new Date(weekStart);
      d.setDate(d.getDate() + i);
      const dayEvents = events
        .filter((e) => e.start && sameDay(new Date(e.start), d))
        .sort((a, b) => (a.start! < b.start! ? -1 : 1));
      return { date: d, events: dayEvents };
    });
  }, [events, weekStart]);

  const courseName = (id: string | null) => (id ? courses.find((c) => c.id === id)?.name : null);

  /**
   * Opens the note for this specific lecture, creating it the first time.
   * Keyed by uid + start because a recurring ICS event reuses one uid for
   * every occurrence — without the start, week 2's notes would reopen week
   * 1's note.
   */
  async function takeNotes(e: CalendarEvent) {
    if (!e.courseId || busyUid) return;
    const key = `${e.uid}-${e.start}`;
    setBusyUid(key);
    try {
      const when = e.start ? new Date(e.start) : new Date();
      const { note } = await api.noteFromLecture({
        course_id: e.courseId,
        lecture_uid: `${e.uid}@${e.start || ''}`,
        title: `${courseName(e.courseId) || e.title} — ${when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`,
        location: e.location || null,
        starts_at: e.start,
      });
      navigate(`/course/${e.courseId}?note=${note.id}`);
    } catch {
      setBusyUid(null);
    }
  }

  return (
    <div className="week-agenda">
      {days.map((day, i) => {
        const isToday = sameDay(day.date, today);
        return (
          <div className={'agenda-col' + (isToday ? ' is-today' : '')} key={i}>
            <div className="agenda-head">
              <span className="agenda-dname">{DAY_NAMES[i]}</span>
              <span className="agenda-dnum mono">{day.date.getDate()}</span>
            </div>
            <div className="agenda-events">
              {day.events.length === 0 && <div className="agenda-empty">—</div>}
              {day.events.map((e) => {
                const meta = e.courseId ? courseMeta(e.courseId) : null;
                const key = `${e.uid}-${e.start}`;
                return (
                  // A recurring ICS event repeats its UID across occurrences,
                  // so the start time is needed to keep sibling keys unique.
                  <div className="agenda-event" key={key} style={{ borderLeftColor: meta ? meta.accent : 'var(--text-3)' }}>
                    <time className="mono">{e.start && fmtTime(e.start)}{e.end ? `–${fmtTime(e.end)}` : ''}</time>
                    <span className="agenda-title">{courseName(e.courseId) || e.title}</span>
                    {e.location && <span className="agenda-location">{e.location}</span>}
                    {/* Only offered where it can actually work: an event we
                        matched to a real course. */}
                    {e.courseId && (
                      <button
                        className="agenda-note-btn"
                        onClick={() => takeNotes(e)}
                        disabled={busyUid === key}
                        title="Take notes for this lecture"
                      >
                        <Icon name="note" size={16} />
                        {busyUid === key ? 'Opening…' : 'Take notes'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
