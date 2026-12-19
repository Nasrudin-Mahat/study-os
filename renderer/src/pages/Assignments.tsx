import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Course, type Task, type TaskStatus } from '../lib/api';
import Icon from '../components/Icon';
import {
  CourseMark, EmptyState, GroupedList, ListRow, PageHeader, SegmentedControl, StatusPill, Toolbar,
} from '../components/ui';

/**
 * Assignments.
 *
 * Scans by urgency rather than by source: within the active views the rows are
 * bucketed into Next deadlines / Later / No date, so the eye lands on what is
 * actually close. Creation lives behind a top-right action — the old
 * full-width add form sat above the deadlines it was competing with.
 */

type View = 'active' | 'upcoming' | 'overdue' | 'completed';

const VIEWS: { value: View; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'completed', label: 'Completed' },
];

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysUntil(due: string): number {
  const d = new Date(`${due}T00:00:00`);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

/** Relative first, exact date second — both, because both get used. */
function dueLabel(due: string | null): { text: string; exact: string; tone: 'danger' | 'warning' | 'neutral' } {
  if (!due) return { text: 'No date', exact: '', tone: 'neutral' };
  const n = daysUntil(due);
  const exact = new Date(`${due}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  if (n < 0) return { text: `${Math.abs(n)}d overdue`, exact, tone: 'danger' };
  if (n === 0) return { text: 'Today', exact, tone: 'danger' };
  if (n === 1) return { text: 'Tomorrow', exact, tone: 'warning' };
  if (n <= 7) return { text: `In ${n} days`, exact, tone: 'warning' };
  return { text: `In ${n} days`, exact, tone: 'neutral' };
}

export default function Assignments() {
  const [searchParams] = useSearchParams();
  const [active, setActive] = useState<Task[] | null>(null);
  const [completed, setCompleted] = useState<Task[] | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [view, setView] = useState<View>('active');
  const [courseFilter, setCourseFilter] = useState<string>(() => searchParams.get('course') || 'all');

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [newCourse, setNewCourse] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const [undo, setUndo] = useState<{ task: Task } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    api.tasks('active').then(setActive).catch(() => setActive([]));
    api.tasks('completed').then(setCompleted).catch(() => setCompleted([]));
  }, []);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
    refresh();
  }, [refresh]);

  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  const courseName = (id: string | null) =>
    (id && courses.find((c) => c.id === id)?.name) || 'No course';

  const source = view === 'completed' ? completed : active;

  const courseOptions = useMemo(() => {
    const ids = new Set((source || []).map((t) => t.course_id).filter(Boolean) as string[]);
    return courses.filter((c) => ids.has(c.id));
  }, [source, courses]);

  const visible = useMemo(() => {
    let rows = source || [];
    const today = todayIso();
    if (view === 'overdue') rows = rows.filter((t) => t.due_date && t.due_date < today);
    else if (view === 'upcoming') rows = rows.filter((t) => t.due_date && t.due_date >= today);
    if (courseFilter !== 'all') rows = rows.filter((t) => t.course_id === courseFilter);
    return rows;
  }, [source, view, courseFilter]);

  /**
   * Urgency buckets. Completed keeps a flat, date-ordered list — grouping
   * finished work by urgency would be meaningless.
   */
  const groups = useMemo(() => {
    if (view === 'completed') {
      const rows = [...visible].sort((a, b) => (a.completed_at || '') < (b.completed_at || '') ? 1 : -1);
      return [{ label: null as string | null, rows }];
    }
    const soon: Task[] = [], later: Task[] = [], undated: Task[] = [];
    for (const t of visible) {
      if (!t.due_date) undated.push(t);
      else if (daysUntil(t.due_date) <= 14) soon.push(t);
      else later.push(t);
    }
    const byDate = (a: Task, b: Task) => ((a.due_date || '') < (b.due_date || '') ? -1 : 1);
    soon.sort(byDate); later.sort(byDate);
    return [
      { label: 'Next deadlines', rows: soon },
      { label: 'Later', rows: later },
      { label: 'No date', rows: undated },
    ].filter((g) => g.rows.length > 0);
  }, [visible, view]);

  const counts = useMemo(() => {
    const today = todayIso();
    const a = active || [];
    return {
      active: a.length,
      upcoming: a.filter((t) => t.due_date && t.due_date >= today).length,
      overdue: a.filter((t) => t.due_date && t.due_date < today).length,
      completed: (completed || []).length,
    };
  }, [active, completed]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.createTask(title.trim(), newCourse || undefined);
      setTitle('');
      setAdding(false);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add that assignment.');
    } finally {
      setSaving(false);
    }
  }

  async function setDone(t: Task, done: boolean) {
    setError(null);
    // Drop it from view immediately — finished work should stop taking space.
    const drop = (prev: Task[] | null) => (prev ? prev.filter((x) => x.id !== t.id) : prev);
    if (done) setActive(drop); else setCompleted(drop);
    if (done) {
      setUndo({ task: t });
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setUndo(null), 8000);
    }
    try {
      await api.toggleTask(t.id, done);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update that assignment.');
      refresh();
    }
  }

  /** Approving completes the assignment; every other status keeps it active. */
  async function setStatus(t: Task, status: TaskStatus) {
    setError(null);
    if (status === 'approved') {
      setActive((prev) => (prev ? prev.filter((x) => x.id !== t.id) : prev));
      setUndo({ task: t });
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setUndo(null), 8000);
    }
    try {
      await api.setTaskStatus(t.id, status);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update that assignment.');
      refresh();
    }
  }

  async function runUndo() {
    if (!undo) return;
    const t = undo.task;
    setUndo(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    try { await api.toggleTask(t.id, false); } finally { refresh(); }
  }

  async function syncNow() {
    setSyncing(true);
    setSyncMsg(null);
    try {
      await api.syncSources();
      refresh();
      setSyncMsg('Checked every configured source.');
    } catch (err) {
      setSyncMsg(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  }

  const loading = active === null || completed === null;

  return (
    <div className="assignments-page">
      <PageHeader
        title="Assignments"
        subtitle="Everything due across your courses, gathered from Canvas and your lecturers' own course sites."
        actions={
          <>
            <button className="btn secondary" onClick={syncNow} disabled={syncing}>
              <Icon name="arrow-sync" size={16} /> {syncing ? 'Checking…' : 'Check sources'}
            </button>
            <button className="btn" onClick={() => setAdding((v) => !v)}>
              <Icon name="plus" size={16} /> New assignment
            </button>
          </>
        }
      />

      {adding && (
        <form className="add-panel" onSubmit={add}>
          <input
            type="text" value={title} autoFocus
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What needs doing?" aria-label="New assignment title"
          />
          <select value={newCourse} onChange={(e) => setNewCourse(e.target.value)} aria-label="Course">
            <option value="">No course</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
          </select>
          <button className="btn" type="submit" disabled={saving || !title.trim()}>
            {saving ? 'Adding…' : 'Add'}
          </button>
          <button className="btn secondary" type="button" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      )}

      {syncMsg && <p className="meta" style={{ marginBottom: 12 }}>{syncMsg}</p>}
      {error && <div className="inline-notice tone-danger" style={{ marginBottom: 12 }}>{error}</div>}

      <Toolbar>
        <SegmentedControl
          ariaLabel="Assignment view"
          value={view}
          onChange={setView}
          options={VIEWS.map((v) => ({ ...v, count: counts[v.value] }))}
        />
        <label className="filter-select">
          <span className="meta">Course</span>
          <select value={courseFilter} onChange={(e) => setCourseFilter(e.target.value)} aria-label="Filter by course">
            <option value="all">All courses</option>
            {courseOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </Toolbar>

      {loading && <p className="empty">Loading…</p>}

      {!loading && visible.length === 0 && (
        <div className="grouped-list">
          <EmptyState
            icon="checkmark"
            title={view === 'completed' ? 'Nothing completed yet' : 'Nothing here'}
            body={
              courseFilter !== 'all'
                ? 'No assignments for that course in this view.'
                : view === 'overdue'
                  ? 'Nothing is overdue — good.'
                  : 'Add one, or check your sources for new coursework.'
            }
          />
        </div>
      )}

      {!loading && groups.map((g) => (
        <GroupedList key={g.label ?? 'all'} label={g.label}>
          {g.rows.map((t) => {
            const due = dueLabel(t.due_date);
            return (
              <ListRow
                key={t.id}
                leading={
                  <span className="row-check">
                    <input
                      type="checkbox"
                      checked={!!t.done}
                      onChange={() => setDone(t, !t.done)}
                      aria-label={t.done ? `Restore ${t.title}` : `Complete ${t.title}`}
                    />
                  </span>
                }
                title={<a className="row-link" href={`#/assignments/${t.id}`}>{t.title}</a>}
                subtitle={
                  <span className="row-course">
                    {t.course_id && <CourseMark courseId={t.course_id} size={16} />}
                    {courseName(t.course_id)}
                    {/* Submitted-but-not-approved is still live work, and a
                        rejection is the thing most worth noticing. */}
                    {t.status === 'submitted' && <StatusPill tone="accent">Submitted</StatusPill>}
                    {t.status === 'rejected' && <StatusPill tone="danger">Rejected — redo</StatusPill>}
                  </span>
                }
                trailing={
                  t.done && t.completed_at
                    ? <span className="meta">Approved {t.completed_at.slice(0, 10)}</span>
                    : (
                      <>
                        {due.exact && <span className="meta mono due-exact">{due.exact}</span>}
                        <StatusPill tone={due.tone === 'neutral' ? 'neutral' : due.tone}>{due.text}</StatusPill>
                        <select
                          className="status-select"
                          value={t.status}
                          onChange={(e) => setStatus(t, e.target.value as TaskStatus)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Status for ${t.title}`}
                        >
                          <option value="todo">Not started</option>
                          <option value="submitted">Submitted</option>
                          <option value="approved">Approved</option>
                          <option value="rejected">Rejected</option>
                        </select>
                      </>
                    )
                }
              />
            );
          })}
        </GroupedList>
      ))}

      {undo && (
        <div className="undo-bar" role="status">
          <span>Completed “{undo.task.title}”</span>
          <button className="btn secondary" onClick={runUndo}>
            <Icon name="arrow-undo" size={16} /> Undo
          </button>
        </div>
      )}
    </div>
  );
}
