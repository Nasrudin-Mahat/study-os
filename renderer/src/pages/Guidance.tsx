import { useEffect, useMemo, useState } from 'react';
import { api, type Course, type GuidancePlan, type Task } from '../lib/api';
import { courseMeta } from '../lib/courseMeta';
import Icon from '../components/Icon';
import PlanRunner from '../components/PlanRunner';
import {
  CourseMark, EmptyState, GroupedList, ListRow, PageHeader, SegmentedControl,
} from '../components/ui';

type Priority = 'high' | 'medium' | 'low' | 'done' | 'none';
type SortKey = 'priority' | 'deadline' | 'course' | 'progress';
type Filter = 'all' | 'attention';

interface CuratedCourse {
  /** "Do this, in order" — the syllabus's real dependency chain. */
  sequence: string[];
  /** "Why this order" — the traps that aren't obvious from the chain alone. */
  warnings: string[];
}

/**
 * Hand-researched syllabus structure (Canvas syllabus pages + TimeEdit + each
 * lecturer's own microsite), not something the live assignment pipeline can
 * derive on its own. This is content, not data — it only supplies the detail
 * panel's "Do this, in order" / "Why this order" sections; every number on
 * the overview table below (next up, priority, progress) comes from real
 * tasks, not from this map. A course with no entry here just shows its live
 * task list with no order/warnings section — nothing is invented for it.
 */
const CURATED: Record<string, CuratedCourse> = {
  ib1010: {
    sequence: [
      'Read the two intro tasks + standards/guidelines doc (week 34)',
      'Problem analysis & requirements (week 35)',
      'Library / academic-writing training (week 36)',
      'Oblig 1 — due Mon 21 Sep, 23:59',
      'Team-role test + guest lecture on teamwork (week 37)',
      'Oblig 2 — due Mon 19 Oct, 23:59',
      'Independent project work, plagiarism rules covered explicitly (week 42)',
      'Oral-presentation prep + reflection-note requirements (week 46)',
      'Project + reflection note submitted (week 47, exact date TBA)',
      'Oral presentation / exam (week 48–49)',
    ],
    warnings: [
      "The oral exam in week 48/49 IS built from Oblig 1 and Oblig 2 — there's nothing separate to cram in week 47 if the obligs were done properly. Treat them as exam prep, not homework.",
    ],
  },
  ib1020: {
    sequence: [
      'Variables & data types 1 — ch. 3 (week 34)',
      'Variables & data types 2 — ch. 4 (week 35)',
      'Writing your own functions — ch. 6.1–6.6 (week 36)',
      'Modules & functions — ch. 6.7–6.16 (week 37)',
      'Plotting — ch. 5, 6.10–6.11 (week 39)',
      'Prosjekt 1 — due Fri 2 Oct',
      'If-statements — ch. 9 (week 40)',
      'For-loops — ch. 10.1–10.11 (week 41)',
      'While-loops — ch. 10.12–10.20 (week 42)',
      'Files — ch. 11 (week 43)',
      'Applications 1 — Prosjekt 2 due Fri 30 Oct (week 44)',
      'Applications 2 (week 45), review + exam workshop (week 46)',
    ],
    warnings: [
      'Strictly sequential: variables → functions → modules → plotting → conditionals → loops → files → applications. Each week assumes the last one "clicked." If variables (ch. 3–4) feel shaky, fix that before functions — don\'t push through and hope it resolves.',
    ],
  },
  pb1110: {
    sequence: [
      'Intro & design methodology overview (week 33)',
      'ER-modelling / conceptual design — Oblig 1.1 (week 34)',
      'Sets, relations, the relational model (week 35)',
      'Normalisation / logical design — Oblig 1.2 (week 36)',
      'Relational algebra (week 37)',
      'SQL intro & data manipulation (week 38)',
      'SQL data definition & physical design — Oblig 2, SQLite (week 39)',
      'Project work',
    ],
    warnings: [
      "Don't skip ahead: the course's own dependency map runs conceptual (ER) → logical (normalisation) → physical (SQL). Practicing SQL before Oblig 1.1 is done teaches you the wrong instincts for it.",
      "Both obligs need APPROVAL ≥2 weeks before the exam — not just submission. A rejected attempt needs time to redo, so don't cut it close.",
    ],
  },
  pb1130: {
    sequence: [
      'Lab #0 — intro to Quartus (week 33–34, no lab content yet)',
      'Lab #1 — simplifying combinational logic (week 35)',
      'Lab #2 — multiplexer (week 36)',
      'Lab #3 — decoder (week 37)',
      'Lab #4 — register (week 38)',
      'Lab #5 — adder (week 39)',
      'Lab #6 — comparator (week 40)',
      'No teaching week 41',
      'Lab #7 — ALU (week 42)',
      'Lab #8 — counter (week 43)',
      'The processor, RISC-V, parallelism (week 44)',
      'Review (week 45)',
    ],
    warnings: [
      '8 labs, weekly and cumulative (adder → comparator/ALU → counters → processor). Falling two labs behind by October means catching up on RISC-V concepts with no lab scaffolding under you.',
    ],
  },
  pb1170: {
    sequence: [
      'Uke 33 — History/tools/build chain, code structure & functions, comments (ch. 1–2)',
      'Uke 34 — Data types, variables & constants, operators (ch. 3–5)',
      'Uke 35 — Conditionals, loops, enum types (ch. 6–8) + Oblig 1 & 2 due',
      'Uke 36 — Structs, typedefs, arrays (ch. 9–12)',
      'Uke 37 — Pointers (ch. 13)',
      'Uke 38 — Pointers & arrays, strings (ch. 14–15) + Oblig 3 & 4 due',
      'Uke 39 — Review: solving earlier obligs and/or past exam questions',
      'Uke ≥40 — Part 2: microcontrollers (watch the Canvas room\'s front page for when it lands)',
    ],
    warnings: [
      'Same USN-wide rule as PB1110: all obligs must be APPROVED (not just submitted) at least two weeks before the exam — a rejected attempt needs time to redo, so don\'t leave them for week 39.',
      'The microsite (debbie.usn.no/pb1170) publishes lecture notes/exercises week-by-week rather than all at once — weeks shown as "upublisert" just aren\'t posted yet, not missing by mistake.',
      "The microsite's V4 section has full solved past written exams with sensorveiledning — good self-test material once you've actually covered a topic.",
    ],
  },
  tres011: {
    sequence: [
      'Weekly lecture: Tuesdays, 14:15–18:00',
      'Oblig 1 (of 2) — due 10 Oct',
      'Oblig 2 — due 31 Oct',
    ],
    warnings: [
      'The detailed weekly topic plan lives as a PDF in Canvas → Files, not broken down here — check it directly for what to actually read each week.',
    ],
  },
  tres022: {
    sequence: [
      'Weekly lecture: normally Thursdays, 14:15–18:00',
      'Oblig 1 — due 14 Nov',
    ],
    warnings: [
      'The detailed weekly topic plan lives as a PDF in Canvas → Files, not broken down here — check it directly for what to actually read each week.',
      "The Thursday slot has genuinely alternated between Matte and Fysikk some weeks (a scheduling quirk on the teacher's side, confirmed against the real TimeEdit feed) — always check the Calendar page for that specific week rather than assuming it's always Fysikk.",
    ],
  },
};

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysIso(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysUntil(due: string): number {
  const d = new Date(`${due}T00:00:00`);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

function dueLabel(due: string | null): string {
  if (!due) return 'No date';
  const n = daysUntil(due);
  if (n < 0) return `${Math.abs(n)}d overdue`;
  if (n === 0) return 'Due today';
  if (n === 1) return 'Due tomorrow';
  if (n <= 7) return `Due in ${n} days`;
  return `Due ${due}`;
}

function priorityFor(nextUp: Task | null, hasAny: boolean): Priority {
  if (!nextUp) return hasAny ? 'done' : 'none';
  if (!nextUp.due_date) return 'medium';
  const n = daysUntil(nextUp.due_date);
  if (n <= 3) return 'high';
  if (n <= 14) return 'medium';
  return 'low';
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2, done: 3, none: 4 };
const PRIORITY_LABEL: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low', done: 'Done', none: '—' };

interface CourseRow {
  course: Course;
  active: Task[];
  completed: Task[];
  nextUp: Task | null;
  priority: Priority;
  /** null when the course has no tracked assignments at all — distinct from 0%. */
  progress: number | null;
}

export default function Guidance() {
  const [courses, setCourses] = useState<Course[] | null>(null);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('priority');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(30);
  const [plan, setPlan] = useState<GuidancePlan | null>(null);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
    api.tasks('all').then(setTasks).catch(() => setTasks([]));
  }, []);

  // Re-planned whenever the time budget changes — the plan is a function of
  // how long the student actually has.
  useEffect(() => {
    let cancelled = false;
    setPlan(null);
    api.recommendations(minutes)
      .then((p) => { if (!cancelled) setPlan(p); })
      .catch(() => { if (!cancelled) setPlan({ minutes, plannedMinutes: 0, plan: [], all: [] }); });
    return () => { cancelled = true; };
  }, [minutes]);

  const rows: CourseRow[] = useMemo(() => {
    if (!courses || !tasks) return [];
    return courses.map((c) => {
      const mine = tasks.filter((t) => t.course_id === c.id);
      const active = mine
        .filter((t) => !t.done)
        .sort((a, b) => {
          if (!a.due_date && !b.due_date) return 0;
          if (!a.due_date) return 1;
          if (!b.due_date) return -1;
          return a.due_date < b.due_date ? -1 : 1;
        });
      const completed = mine.filter((t) => !!t.done);
      const nextUp = active[0] || null;
      const priority = priorityFor(nextUp, mine.length > 0);
      const progress = mine.length > 0 ? Math.round((completed.length / mine.length) * 100) : null;
      return { course: c, active, completed, nextUp, priority, progress };
    });
  }, [courses, tasks]);

  const summary = useMemo(() => {
    if (!tasks) return { today: 0, week: 0, upcoming: 0, overdue: 0 };
    const todayStr = todayIso();
    const weekEnd = addDaysIso(todayStr, 7);
    let today = 0, week = 0, upcoming = 0, overdue = 0;
    for (const t of tasks) {
      if (t.done || !t.due_date) continue;
      if (t.due_date < todayStr) overdue++;
      else if (t.due_date === todayStr) today++;
      else if (t.due_date <= weekEnd) week++;
      else upcoming++;
    }
    return { today, week, upcoming, overdue };
  }, [tasks]);

  const visibleRows = useMemo(() => {
    const filtered = filter === 'attention' ? rows.filter((r) => r.priority === 'high') : rows;
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (sortKey === 'priority') return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (sortKey === 'deadline') {
        const ad = a.nextUp?.due_date, bd = b.nextUp?.due_date;
        if (!ad && !bd) return 0;
        if (!ad) return 1;
        if (!bd) return -1;
        return ad < bd ? -1 : 1;
      }
      if (sortKey === 'course') return a.course.name.localeCompare(b.course.name);
      if (sortKey === 'progress') return (b.progress ?? -1) - (a.progress ?? -1);
      return 0;
    });
    return sorted;
  }, [rows, filter, sortKey]);

  const selectedRow = rows.find((r) => r.course.id === selectedId) || null;
  const curated = selectedId ? CURATED[selectedId] : undefined;

  if (!courses || !tasks) {
    return <p className="empty">Loading guidance…</p>;
  }

  return (
    <div>
      {/* Header only — the summary cards, table, filters and drawer below are
          deliberately untouched; this page is a design reference, not a
          redesign target. */}
      <PageHeader
        title="Study Guidance"
        subtitle="What to actually work on right now — open a course for the full order and why it matters."
      />

      {/* The plan, as something you can actually start. Producing the right
          order was never the missing piece — being walked through it was. */}
      <div className="plan-block" style={{ marginBottom: 18 }}>
        <div className="grouped-label" style={{ marginTop: 0 }}>Study session</div>
        <PlanRunner />
      </div>

      {/* Smart Review (§8) + mastery-aware planning (§9): a concrete plan
          sized to the time available, with the reasoning shown. */}
      <div className="plan-block">
        <div className="plan-head">
          <div>
            <div className="grouped-label" style={{ margin: 0 }}>Recommended next</div>
            {plan && <span className="meta">About {plan.plannedMinutes} min of work</span>}
          </div>
          <SegmentedControl
            ariaLabel="Time available"
            value={String(minutes)}
            onChange={(v) => setMinutes(Number(v))}
            options={[
              { value: '15', label: '15 min' },
              { value: '30', label: '30 min' },
              { value: '60', label: '60 min' },
            ]}
          />
        </div>

        {!plan ? (
          <div className="grouped-list"><p className="empty" style={{ padding: 20 }}>Working out what matters…</p></div>
        ) : plan.plan.length === 0 ? (
          <div className="grouped-list">
            <EmptyState
              icon="checkmark"
              title="Nothing pressing"
              body="No deadlines close, no cards due and nothing flagged weak. Start a recall session on a course to find gaps."
            />
          </div>
        ) : (
          <GroupedList>
            {plan.plan.map((r, i) => (
              <ListRow
                key={`${r.kind}-${r.courseId}-${i}`}
                href={r.action.href}
                leading={
                  r.courseId
                    ? <CourseMark courseId={r.courseId} size={20} />
                    : <span className="row-glyph"><Icon name="layers" size={20} /></span>
                }
                title={r.title}
                subtitle={
                  <>
                    {r.courseName && <span>{r.courseName} · </span>}
                    <span className="plan-reasons">{r.reasons.join(' · ')}</span>
                  </>
                }
                trailing={<span className="meta mono">{r.estMinutes} min</span>}
              />
            ))}
          </GroupedList>
        )}
      </div>

      <div className="guidance-stats">
        <div className="guidance-stat" style={{ color: 'var(--accent-text)' }}>
          <span className="guidance-stat-num">{summary.today}</span>
          <span className="guidance-stat-label">Today</span>
        </div>
        <div className="guidance-stat" style={{ color: 'var(--success)' }}>
          <span className="guidance-stat-num">{summary.week}</span>
          <span className="guidance-stat-label">This week</span>
        </div>
        <div className="guidance-stat" style={{ color: 'var(--warn)' }}>
          <span className="guidance-stat-num">{summary.upcoming}</span>
          <span className="guidance-stat-label">Upcoming</span>
        </div>
        <div className="guidance-stat" style={{ color: 'var(--danger)' }}>
          <span className="guidance-stat-num">{summary.overdue}</span>
          <span className="guidance-stat-label">Overdue</span>
        </div>
      </div>

      <div className="guidance-controls">
        <div className="guidance-filter">
          <button className={'guidance-chip' + (filter === 'all' ? ' active' : '')} onClick={() => setFilter('all')}>All courses</button>
          <button className={'guidance-chip' + (filter === 'attention' ? ' active' : '')} onClick={() => setFilter('attention')}>Needs attention</button>
        </div>
        <label className="guidance-sort">
          Sort by
          <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
            <option value="priority">Priority</option>
            <option value="deadline">Deadline</option>
            <option value="course">Course</option>
            <option value="progress">Progress</option>
          </select>
        </label>
      </div>

      <div className="guidance-table">
        <div className="guidance-row guidance-head">
          <span>Course</span>
          <span>Next up</span>
          <span>Priority</span>
          <span>Progress</span>
          <span />
        </div>
        {visibleRows.length === 0 && <p className="empty">Nothing needs attention right now.</p>}
        {visibleRows.map((row) => {
          const meta = courseMeta(row.course.id);
          return (
            <div
              key={row.course.id}
              className="guidance-row guidance-row-body"
              onClick={() => setSelectedId(row.course.id)}
              role="button"
              tabIndex={0}
            >
              <span className="guidance-course-cell">
                <span style={{ color: meta.accent, display: 'grid', placeItems: 'center' }}>
                  <Icon name={meta.icon} size={20} />
                </span>
                <span>
                  <span className="guidance-course-name">{row.course.name}</span>
                  <span className="meta">{row.course.code}</span>
                </span>
              </span>
              <span className="guidance-next-cell">
                {row.nextUp
                  ? <><span className="guidance-next-title">{row.nextUp.title}</span><span className="meta">{dueLabel(row.nextUp.due_date)}</span></>
                  : <span className="empty" style={{ padding: 0 }}>{row.priority === 'done' ? 'All caught up' : 'No assignments tracked'}</span>}
              </span>
              <span>
                <span className={`priority-badge tone-${row.priority}`}>{PRIORITY_LABEL[row.priority]}</span>
              </span>
              <span className="guidance-progress-cell">
                {row.progress !== null ? (
                  <>
                    <span className="progress-track"><span className="progress-fill" style={{ width: `${row.progress}%` }} /></span>
                    <span className="meta">{row.progress}%</span>
                  </>
                ) : <span className="meta">—</span>}
              </span>
              <span className="guidance-action-cell">
                <a
                  className="btn secondary"
                  href={`#/course/${row.course.id}`}
                  onClick={(e) => e.stopPropagation()}
                >
                  Open course
                </a>
                <Icon name="chevron-right" size={16} />
              </span>
            </div>
          );
        })}
      </div>

      {selectedRow && (
        <>
          <div className="guidance-panel-overlay" onClick={() => setSelectedId(null)} />
          <aside className="guidance-panel">
            <button className="guidance-panel-close" onClick={() => setSelectedId(null)} aria-label="Close">
              <Icon name="dismiss" size={20} />
            </button>

            <div className="guidance-panel-head">
              <span style={{ color: courseMeta(selectedRow.course.id).accent, display: 'grid', placeItems: 'center' }}>
                <Icon name={courseMeta(selectedRow.course.id).icon} size={24} />
              </span>
              <div>
                <div style={{ fontWeight: 700, fontSize: '1rem' }}>{selectedRow.course.name}</div>
                <div className="meta">{selectedRow.course.code}</div>
              </div>
            </div>

            <div className="guidance-panel-section">
              <div className="guidance-panel-label">Next up</div>
              {selectedRow.nextUp ? (
                <>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>{selectedRow.nextUp.title}</div>
                  <div className="meta" style={{ marginBottom: 8 }}>{dueLabel(selectedRow.nextUp.due_date)} · <span className={`priority-badge tone-${selectedRow.priority}`}>{PRIORITY_LABEL[selectedRow.priority]}</span></div>
                </>
              ) : (
                <p className="empty" style={{ padding: 0, marginBottom: 8 }}>
                  {selectedRow.priority === 'done' ? 'Everything tracked for this course is complete.' : 'No assignments tracked yet for this course.'}
                </p>
              )}
              <div className="guidance-panel-actions">
                <a className="btn" href={`#/course/${selectedRow.course.id}`}>Open course</a>
                <a className="btn secondary" href={`#/assignments?course=${selectedRow.course.id}`}>View all tasks</a>
              </div>
            </div>

            {selectedRow.active.length > 1 && (
              <div className="guidance-panel-section">
                <div className="guidance-panel-label">Upcoming milestones</div>
                <ul className="guidance-milestones">
                  {selectedRow.active.slice(1, 5).map((t) => (
                    <li key={t.id}>{t.title}<span className="meta"> — {dueLabel(t.due_date)}</span></li>
                  ))}
                </ul>
              </div>
            )}

            <div className="guidance-panel-section">
              <div className="guidance-panel-label">Progress</div>
              {selectedRow.progress !== null ? (
                <>
                  <span className="progress-track" style={{ display: 'block' }}><span className="progress-fill" style={{ width: `${selectedRow.progress}%` }} /></span>
                  <div className="meta" style={{ marginTop: 4 }}>{selectedRow.completed.length} of {selectedRow.completed.length + selectedRow.active.length} complete ({selectedRow.progress}%)</div>
                </>
              ) : <p className="empty" style={{ padding: 0 }}>No assignments tracked yet — check this course's sources.</p>}
            </div>

            {curated && (
              <>
                <div className="guidance-panel-section">
                  <div className="guidance-panel-label">Do this, in order</div>
                  <ol className="guidance-sequence">
                    {curated.sequence.map((s, i) => <li key={i}>{s}</li>)}
                  </ol>
                </div>
                {curated.warnings.length > 0 && (
                  <div className="guidance-panel-section">
                    <div className="guidance-panel-label">Why this order</div>
                    {curated.warnings.map((w, i) => (
                      <div key={i} className="guidance-warning">{w}</div>
                    ))}
                  </div>
                )}
              </>
            )}
          </aside>
        </>
      )}
    </div>
  );
}
