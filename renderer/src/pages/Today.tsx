import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api, type CalendarEvent, type Course, type Note, type ReviewStats, type Task,
} from '../lib/api';
import Icon from '../components/Icon';
import LecturePrompts from '../components/LecturePrompts';
import {
  CourseMark, EmptyState, GroupedList, ListRow, PageHeader, SectionHeader, StatusPill,
} from '../components/ui';

/**
 * Today answers two questions and nothing else: "what is next?" and "what
 * matters today?".
 *
 * It used to be a dashboard of dashboards — greeting, four quick-action
 * tiles, four course cards, the full task list, a month calendar, upcoming,
 * quick notes and activity, all at equal visual weight. The quick actions and
 * course grid duplicated the sidebar, so they're gone; what remains is one
 * lead surface (the next lecture) and one short ranked list.
 */

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function timeAgo(iso: string): string {
  const diffMin = Math.round((Date.now() - new Date(iso + 'Z').getTime()) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const h = Math.round(diffMin / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function daysUntil(due: string): number {
  const d = new Date(`${due}T00:00:00`);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

/** Human-readable first, exact date second — the brief's rule for deadlines. */
function dueLabel(due: string): { text: string; tone: 'danger' | 'warning' | 'neutral' } {
  const n = daysUntil(due);
  if (n < 0) return { text: `${Math.abs(n)}d overdue`, tone: 'danger' };
  if (n === 0) return { text: 'Due today', tone: 'danger' };
  if (n === 1) return { text: 'Due tomorrow', tone: 'warning' };
  if (n <= 7) return { text: `In ${n} days`, tone: 'warning' };
  return { text: `In ${n} days`, tone: 'neutral' };
}

/** One entry in "What matters now", already ranked. */
interface Priority {
  key: string;
  icon: 'layers' | 'check-circle' | 'calendar';
  title: string;
  sub: string;
  href: string;
  courseId: string | null;
  pill?: { text: string; tone: 'danger' | 'warning' | 'neutral' | 'accent' };
  rank: number;
}

export default function Today() {
  const navigate = useNavigate();
  const [courses, setCourses] = useState<Course[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [reviewStats, setReviewStats] = useState<ReviewStats | null>(null);
  const [quickNote, setQuickNote] = useState('');
  const [serverOk, setServerOk] = useState<boolean | null>(null);
  const [openingNote, setOpeningNote] = useState(false);
  const [showMore, setShowMore] = useState(false);
  // Time is an input to "what's next", not something to read during render:
  // with Date.now() inline the memos never recompute, so a lecture that
  // finished while the app sat open would still show as the next class.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    api.health().then(() => setServerOk(true)).catch(() => setServerOk(false));
    api.courses().then(setCourses).catch(() => setCourses([]));
    api.notes().then(setNotes).catch(() => setNotes([]));
    api.tasks('active').then(setTasks).catch(() => setTasks([]));
    api.reviewStats().then(setReviewStats).catch(() => setReviewStats(null));
    api.settings().then((s) => setQuickNote(s.quickNote || '')).catch(() => {});
    api.timeeditEvents().then((r) => setEvents(r.events)).catch(() => setEvents([]));
  }, []);

  const courseName = (id: string | null) => (id ? courses.find((c) => c.id === id)?.name || id : null);

  /** Today's lectures, split into what's still ahead and what's finished. */
  const { nextEvent, doneToday } = useMemo(() => {
    const todayStr = isoDate(new Date(now));
    const todays = events
      .filter((e) => e.start && isoDate(new Date(e.start)) === todayStr)
      .sort((a, b) => (a.start! < b.start! ? -1 : 1));
    const ahead = todays.filter((e) => new Date(e.end || e.start!).getTime() >= now);
    return { nextEvent: ahead[0] || null, doneToday: todays.length > 0 && ahead.length === 0 };
  }, [events, now]);

  /**
   * "What matters now": at most five items drawn from review, assignments and
   * the rest of today's schedule, ranked by genuine urgency rather than by
   * which feature produced them.
   */
  const priorities = useMemo<Priority[]>(() => {
    const out: Priority[] = [];
    // Resolved inside the memo so `courses` is an honest dependency rather
    // than one the linter can't see through a closure.
    const nameOf = (id: string | null) => (id ? courses.find((c) => c.id === id)?.name || id : null);

    if (reviewStats && reviewStats.due + reviewStats.new > 0) {
      const due = reviewStats.due;
      out.push({
        key: 'review',
        icon: 'layers',
        title: `${due + reviewStats.new} flashcards to review`,
        sub: due > 0 ? `${due} due${reviewStats.new ? `, ${reviewStats.new} new` : ''}` : `${reviewStats.new} new`,
        href: '#/review',
        courseId: null,
        pill: due > 0 ? { text: 'Due', tone: 'accent' } : undefined,
        // Overdue cards beat everything except an overdue assignment.
        rank: due > 0 ? 15 : 60,
      });
    }

    const asPriority = (t: Task, n: number): Priority => {
      const label = dueLabel(t.due_date!);
      return {
        key: `task-${t.id}`,
        icon: 'check-circle',
        title: t.title,
        sub: nameOf(t.course_id) || 'No course',
        href: `#/assignments/${t.id}`,
        courseId: t.course_id,
        pill: { text: label.text, tone: label.tone },
        rank: n < 0 ? 0 : n === 0 ? 5 : 20 + n,
      };
    };

    const dated = tasks
      .filter((t) => t.due_date)
      .map((t) => ({ t, n: daysUntil(t.due_date!) }))
      .sort((a, b) => a.n - b.n);

    // A week is the normal horizon. But early in a semester nothing is due
    // for weeks, and an almost-empty "what matters now" is worse than a
    // slightly longer view — so top up with the next-soonest work instead of
    // showing a near-empty page.
    for (const { t, n } of dated.filter((d) => d.n <= 7)) out.push(asPriority(t, n));
    if (out.length < 3) {
      for (const { t, n } of dated.filter((d) => d.n > 7)) {
        if (out.length >= 3) break;
        out.push(asPriority(t, n));
      }
    }

    // Later lectures today, so the day's remaining shape is visible.
    const todayStr = isoDate(new Date(now));
    for (const e of events) {
      if (!e.start || isoDate(new Date(e.start)) !== todayStr) continue;
      if (new Date(e.end || e.start).getTime() < now) continue;
      if (nextEvent && e.uid === nextEvent.uid && e.start === nextEvent.start) continue;
      out.push({
        key: `ev-${e.uid}-${e.start}`,
        icon: 'calendar',
        title: nameOf(e.courseId) || e.title,
        sub: `${fmtTime(e.start)}${e.location ? ` · ${e.location}` : ''}`,
        href: '#/calendar',
        courseId: e.courseId,
        rank: 40,
      });
    }

    return out.sort((a, b) => a.rank - b.rank).slice(0, 5);
  }, [tasks, events, reviewStats, courses, nextEvent, now]);

  // Quick note autosave — debounced, and flushed on unmount so navigating
  // away inside the debounce window doesn't throw the edit away.
  const noteSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingNote = useRef<string | null>(null);
  function saveQuickNote(value: string) {
    pendingNote.current = null;
    api.setSetting('quickNote', value).catch(() => {});
  }
  function onQuickNoteChange(v: string) {
    setQuickNote(v);
    pendingNote.current = v;
    if (noteSaveTimer.current) clearTimeout(noteSaveTimer.current);
    noteSaveTimer.current = setTimeout(() => saveQuickNote(v), 500);
  }
  useEffect(() => () => {
    if (noteSaveTimer.current) clearTimeout(noteSaveTimer.current);
    if (pendingNote.current !== null) saveQuickNote(pendingNote.current);
  }, []);

  async function takeLectureNotes(e: CalendarEvent) {
    if (!e.courseId || openingNote) return;
    setOpeningNote(true);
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
      setOpeningNote(false);
    }
  }

  const activity = [...notes].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 4);
  const today = new Date(now);
  // Uses the ticking `now` so "On now" starts showing when the class actually
  // starts, without needing a reload.
  const live = !!nextEvent && !!nextEvent.start && new Date(nextEvent.start).getTime() <= now;

  return (
    <div className="today-page">
      {serverOk === false && (
        <div className="inline-notice tone-danger" style={{ marginBottom: 16 }}>
          Local backend not reachable — is it running?
        </div>
      )}

      <PageHeader
        eyebrow={today.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
        title="Today"
        subtitle={
          priorities.length > 0
            ? 'Your next class and the few things worth doing now.'
            : 'Nothing pressing today — a good moment to get ahead.'
        }
      />

      {/* Time-critical and easy to miss: the window right after a lecture,
          and the one just before the next. Renders nothing outside them. */}
      <LecturePrompts />

      {/* Lead surface: the next class. */}
      {nextEvent ? (
        <div className="next-class">
          <div className="next-class-main">
            <div className="next-class-meta">
              {nextEvent.courseId && <CourseMark courseId={nextEvent.courseId} size={20} />}
              <StatusPill tone={live ? 'accent' : 'neutral'}>{live ? 'On now' : 'Next class'}</StatusPill>
            </div>
            <div className="next-class-title">{courseName(nextEvent.courseId) || nextEvent.title}</div>
            <div className="next-class-sub">
              {nextEvent.start && fmtTime(nextEvent.start)}
              {nextEvent.end ? `–${fmtTime(nextEvent.end)}` : ''}
              {nextEvent.location ? ` · ${nextEvent.location}` : ''}
            </div>
          </div>
          {nextEvent.courseId && (
            <button className="btn" onClick={() => takeLectureNotes(nextEvent)} disabled={openingNote}>
              {openingNote ? 'Opening…' : 'Take notes'}
            </button>
          )}
        </div>
      ) : (
        <div className="next-class is-quiet">
          <div className="next-class-main">
            <div className="next-class-title">
              {doneToday ? 'You are done with classes today' : 'No classes scheduled today'}
            </div>
            <div className="next-class-sub">
              {priorities.length > 0
                ? `${priorities.length} thing${priorities.length === 1 ? '' : 's'} still worth doing.`
                : 'Nothing scheduled and nothing due.'}
            </div>
          </div>
          <a className="btn secondary" href="#/calendar">Open calendar</a>
        </div>
      )}

      <SectionHeader
        title="What matters now"
        action={<a className="section-link" href="#/assignments">All assignments</a>}
      />

      {priorities.length === 0 ? (
        <div className="grouped-list">
          <EmptyState
            icon="checkmark"
            title="Nothing needs you right now"
            body="No deadlines in the next week and no cards due. Study Guidance can suggest what to get ahead on."
            action={<a className="btn secondary" href="#/guidance">Open Study Guidance</a>}
          />
        </div>
      ) : (
        <GroupedList>
          {priorities.map((p) => (
            <ListRow
              key={p.key}
              href={p.href}
              leading={p.courseId ? <CourseMark courseId={p.courseId} size={20} /> : <span className="row-glyph"><Icon name={p.icon} size={20} /></span>}
              title={p.title}
              subtitle={p.sub}
              trailing={p.pill ? <StatusPill tone={p.pill.tone}>{p.pill.text}</StatusPill> : undefined}
            />
          ))}
        </GroupedList>
      )}

      {/* Secondary, behind a disclosure — present but not competing. */}
      <div className="today-more">
        <button
          className="disclosure"
          onClick={() => setShowMore((v) => !v)}
          aria-expanded={showMore}
        >
          <Icon name={showMore ? 'chevron-down' : 'chevron-right'} size={16} />
          Quick notes &amp; recent activity
        </button>

        {showMore && (
          <div className="today-more-body">
            <div className="quick-note-block">
              <div className="grouped-label">Quick notes</div>
              <textarea
                value={quickNote}
                onChange={(e) => onQuickNoteChange(e.target.value)}
                placeholder="Jot something down…"
              />
            </div>

            <div>
              <div className="grouped-label">Recent activity</div>
              {activity.length === 0 ? (
                <p className="meta">No activity yet.</p>
              ) : (
                <GroupedList>
                  {activity.map((n) => (
                    <ListRow
                      key={n.id}
                      href={`#/course/${n.course_id}?note=${n.id}`}
                      leading={<CourseMark courseId={n.course_id} size={16} />}
                      title={n.title}
                      subtitle={`${courseName(n.course_id)} · ${timeAgo(n.created_at)}`}
                    />
                  ))}
                </GroupedList>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
