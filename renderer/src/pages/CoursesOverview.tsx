import { useEffect, useMemo, useState } from 'react';
import { api, type CalendarEvent, type Course, type Mastery, type Task } from '../lib/api';
import { CourseMark, PageHeader, StatusPill } from '../components/ui';

/**
 * Courses overview.
 *
 * Every row has to answer "what is next?" — the previous version was generic
 * cards repeating the course name and focus area, which told the student
 * nothing they didn't already know from the sidebar.
 */

function daysUntil(due: string): number {
  const d = new Date(`${due}T00:00:00`);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

function dueText(due: string): { text: string; tone: 'danger' | 'warning' | 'neutral' } {
  const n = daysUntil(due);
  if (n < 0) return { text: `${Math.abs(n)}d overdue`, tone: 'danger' };
  if (n === 0) return { text: 'Due today', tone: 'danger' };
  if (n === 1) return { text: 'Tomorrow', tone: 'warning' };
  if (n <= 7) return { text: `In ${n} days`, tone: 'warning' };
  return { text: `In ${n} days`, tone: 'neutral' };
}

export default function CoursesOverview() {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [mastery, setMastery] = useState<Mastery[]>([]);
  // "Next lecture" depends on the clock, so time is state rather than
  // something read during render — otherwise the row goes stale on an open
  // window and never corrects itself.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
    api.tasks('active').then(setTasks).catch(() => setTasks([]));
    api.timeeditEvents().then((r) => setEvents(r.events)).catch(() => setEvents([]));
    api.mastery().then(setMastery).catch(() => setMastery([]));
  }, []);

  const rows = useMemo(() => {
    if (!courses) return [];
    return courses.map((c) => {
      const next = tasks
        .filter((t) => t.course_id === c.id && t.due_date)
        .sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1))[0] || null;

      const lecture = events
        .filter((e) => e.courseId === c.id && e.start && new Date(e.start).getTime() >= now)
        .sort((a, b) => (a.start! < b.start! ? -1 : 1))[0] || null;

      const mine = mastery.filter((m) => m.course_id === c.id);
      const weak = mine.filter((m) => m.level === 'weak').length;
      const tested = mine.filter((m) => m.attempts > 0).length;

      return { course: c, next, lecture, weak, tested, concepts: mine.length };
    });
  }, [courses, tasks, events, mastery, now]);

  if (!courses) return <p className="empty">Loading…</p>;

  return (
    <div>
      <PageHeader
        title="Courses"
        subtitle="What is next in each course, and where your understanding is thin."
      />

      <div className="course-grid-2">
        {rows.map(({ course: c, next, lecture, weak, tested, concepts }) => (
          <a className="course-panel" href={`#/course/${c.id}`} key={c.id}>
            <div className="course-panel-head">
              <CourseMark courseId={c.id} size={20} />
              <div className="course-panel-id">
                <span className="course-panel-name">{c.name}</span>
                <span className="meta">{c.code}</span>
              </div>
            </div>

            <div className="course-panel-next">
              <div className="grouped-label" style={{ margin: '0 0 4px' }}>Next up</div>
              {next ? (
                <div className="course-next-row">
                  <span className="course-next-title">{next.title}</span>
                  <StatusPill tone={dueText(next.due_date!).tone}>{dueText(next.due_date!).text}</StatusPill>
                </div>
              ) : lecture ? (
                <div className="course-next-row">
                  <span className="course-next-title">
                    Lecture · {new Date(lecture.start!).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
                  </span>
                  {lecture.location && <span className="meta">{lecture.location}</span>}
                </div>
              ) : (
                <span className="meta">Nothing scheduled</span>
              )}
            </div>

            {/* Mastery only when it means something — an untouched course
                shouldn't display a fake "0% mastered". */}
            <div className="course-panel-foot">
              {concepts === 0
                ? <span className="meta">Not studied here yet</span>
                : weak > 0
                  ? <StatusPill tone="warning">{weak} weak {weak === 1 ? 'topic' : 'topics'}</StatusPill>
                  : <StatusPill tone="success">{tested} {tested === 1 ? 'topic' : 'topics'} on track</StatusPill>}
              {!c.in_focus && <span className="meta">Out of focus</span>}
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
