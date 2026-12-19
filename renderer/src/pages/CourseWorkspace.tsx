import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, type Course, type ExamPlan, type Note, type Recording, type StudyImage, type StudySession, type Task } from '../lib/api';
import {
  CourseMark, EmptyState, GroupedList, ListRow, PageHeader, SegmentedControl, StatusPill,
} from '../components/ui';
import RecordingItem from '../components/RecordingItem';
import CourseSources from '../components/CourseSources';
import CourseMastery from '../components/CourseMastery';
import CourseImages from '../components/CourseImages';
import Icon from '../components/Icon';

/**
 * A screenshot pasted into a note is stored as a plain-text marker at the
 * point it was inserted; these two components turn markers back into
 * pictures. Keeping the marker in the text (rather than a rich-text model)
 * means the note stays a normal editable string.
 */
const IMAGE_MARKER = /!\[\[image:(\d+)\]\]/g;

function NoteBody({ body, images }: { body: string; images: Record<number, StudyImage> }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  // matchAll clones the regex, so the shared IMAGE_MARKER's lastIndex is
  // never advanced and two notes can render in any order.
  for (const m of body.matchAll(IMAGE_MARKER)) {
    if (m.index > last) parts.push(body.slice(last, m.index));
    const id = Number(m[1]);
    const img = images[id];
    parts.push(
      img && img.mime_type !== 'application/pdf' ? (
        <a key={`i${id}-${m.index}`} className="note-image" href={api.imageUrl(id)} target="_blank" rel="noopener">
          <img src={api.imageUrl(id)} alt={img.caption || 'Screenshot in note'} loading="lazy" />
        </a>
      ) : (
        <span key={`i${id}-${m.index}`} className="note-image-missing">
          {img ? `📄 ${img.caption || 'PDF'}` : 'Image not found'}
        </span>
      )
    );
    last = m.index + m[0].length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return <div className="body note-body">{parts}</div>;
}

/** Thumbnails of a note's embedded images while the textarea is open. */
function NoteImageStrip({ body, images }: { body: string; images: Record<number, StudyImage> }) {
  const ids: number[] = [];
  for (const m of body.matchAll(IMAGE_MARKER)) {
    const id = Number(m[1]);
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0) return null;
  return (
    <div className="note-strip">
      {ids.map((id) => {
        const img = images[id];
        return (
          <span className="note-strip-item" key={id}>
            {img && img.mime_type !== 'application/pdf'
              ? <img src={api.imageUrl(id)} alt={img.caption || 'Attached'} />
              : <span className="note-strip-doc">PDF</span>}
            <span className="meta">
              {!img ? 'missing'
                : img.analysis_state === 'analyzing' ? 'reading…'
                  : img.analysis_state === 'done' ? 'read' : 'not read'}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** Local sections, so the page stops being one very long scroll. */
type CourseTab = 'overview' | 'notes' | 'learning' | 'materials' | 'sources';

const COURSE_TABS: { value: CourseTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'notes', label: 'Notes' },
  { value: 'learning', label: 'Learning' },
  { value: 'materials', label: 'Materials' },
  { value: 'sources', label: 'Sources' },
];

export default function CourseWorkspace() {
  const { courseId } = useParams<{ courseId: string }>();
  // "Take notes" on a lecture lands here with ?note=<id> so the right note is
  // already open and focused — the whole point is to remove the friction at
  // the moment the lecture starts.
  const [searchParams] = useSearchParams();
  const [course, setCourse] = useState<Course | null>(null);
  const [examPlan, setExamPlan] = useState<ExamPlan | null>(null);
  const [topicsBusy, setTopicsBusy] = useState(false);
  const [topicsMsg, setTopicsMsg] = useState<string | null>(null);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [recordings, setRecordings] = useState<Recording[] | null>(null);
  const [courseAssignments, setCourseAssignments] = useState<Task[]>([]);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  // Local section, kept in the URL so a section is linkable and a deep link
  // to a note can open the right one.
  const [tab, setTab] = useState<CourseTab>(() =>
    (searchParams.get('note') ? 'notes' : (searchParams.get('tab') as CourseTab) || 'overview'));
  const [packNoteId, setPackNoteId] = useState<number | null>(null);
  const [packSessionId, setPackSessionId] = useState<number | null>(null);
  const [packMsg, setPackMsg] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Inline note editing. Notes used to be display-only, which made a note
  // created from a lecture impossible to actually write in.
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<{ id: number; body: string } | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const focusOnOpen = useRef(false);
  const noteFileInput = useRef<HTMLInputElement>(null);
  // Which note id the ?note= deep link has already opened, so it can't
  // reopen the editor after the user closes it.
  const openedFromUrl = useRef<number | null>(null);
  // Screenshots pasted while writing a note.
  const [attaching, setAttaching] = useState(false);
  const [noteImages, setNoteImages] = useState<Record<number, StudyImage>>({});

  /** Every image referenced by any note in this course, for inline rendering. */
  const loadNoteImages = useCallback(() => {
    if (!courseId) return;
    api.images({ courseId })
      .then((all) => setNoteImages(Object.fromEntries(all.map((i) => [i.id, i]))))
      .catch(() => {});
  }, [courseId]);

  /**
   * Uploads a pasted/dropped screenshot, drops a marker at the caret, and
   * kicks off the reading so the note's images become study material too.
   */
  async function attachImage(noteId: number, file: Blob, filename?: string) {
    if (attaching) return;
    setAttaching(true);
    setError(null);
    try {
      const img = await api.uploadImage(file, { courseId, noteId, filename });
      const marker = `![[image:${img.id}]]`;
      const el = editorRef.current;
      // Insert at the caret so the screenshot lands where the user was
      // writing, not appended at the end.
      const at = el ? el.selectionStart : draft.length;
      const next = `${draft.slice(0, at)}\n${marker}\n${draft.slice(at)}`;
      setDraft(next);
      onDraftChange(noteId, next);
      loadNoteImages();
      api.analyzeImage(img.id).catch(() => {});
      // Poll briefly so the thumbnail and its reading appear without a reload.
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const fresh = await api.images({ courseId }).catch(() => null);
        if (!fresh) continue;
        setNoteImages(Object.fromEntries(fresh.map((x) => [x.id, x])));
        const mine = fresh.find((x) => x.id === img.id);
        if (mine && mine.analysis_state !== 'analyzing') break;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not attach that image.');
    } finally {
      setAttaching(false);
    }
  }

  function flushNote() {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    api.updateNote(p.id, { body: p.body })
      .then(() => setSavedAt(new Date().toLocaleTimeString()))
      .catch(() => { /* keeps the text on screen; next keystroke retries */ });
  }

  function onDraftChange(id: number, value: string) {
    setDraft(value);
    pending.current = { id, body: value };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushNote, 600);
  }

  function openEditor(id: number, body: string) {
    flushNote(); // don't lose the note being switched away from
    setEditingId(id);
    setDraft(body);
    setSavedAt(null);
  }

  function closeEditor() {
    flushNote();
    setEditingId(null);
    refresh();
  }

  // Leaving the page inside the debounce window would otherwise silently
  // discard whatever was typed last.
  useEffect(() => () => flushNote(), []);

  function refresh() {
    if (!courseId) return;
    api.courses().then((all) => setCourse(all.find((c) => c.id === courseId) ?? null));
    api.notes(courseId).then(setNotes).catch(() => setNotes([]));
    api.recordings(courseId).then(setRecordings).catch(() => setRecordings([]));
    // Active only — finished work belongs in Assignments → Completed, not on
    // the course page competing with what's still outstanding.
    api.tasks('active')
      .then((all) => setCourseAssignments(all.filter((t) => t.course_id === courseId)))
      .catch(() => setCourseAssignments([]));
    api.studySessions(courseId).then(setSessions).catch(() => setSessions([]));
    // Without this, images already embedded in saved notes would only appear
    // after the next upload.
    loadNoteImages();
  }

  useEffect(refresh, [courseId]);

  // The revision plan, reloaded whenever the exam date changes — that date is
  // what makes a plan exist at all. Must sit above the early return below:
  // hooks have to run in the same order on every render.
  useEffect(() => {
    if (!courseId) return;
    api.examPlan(courseId).then(setExamPlan).catch(() => setExamPlan(null));
  }, [courseId, course?.exam_date]);

  // Debounce for the topic fields, declared up here for the same reason.
  const topicTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Once the notes have loaded, open the one named in ?note= and put the
  // cursor at the end of it, ready to type.
  //
  // This must fire ONCE per deep link. It used to re-fire on every `notes`
  // update, and since closing the editor calls refresh(), pressing Done
  // reopened the editor immediately — the button looked completely dead.
  useEffect(() => {
    const wanted = Number(searchParams.get('note'));
    if (!wanted || !notes) return;
    if (openedFromUrl.current === wanted) return;
    const target = notes.find((n) => n.id === wanted);
    if (!target) return;
    openedFromUrl.current = wanted;
    setEditingId(wanted);
    setDraft(target.body);
    focusOnOpen.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, searchParams]);

  // Focus has to wait for the editor to actually be in the DOM — doing it in
  // the effect above (even inside rAF) runs before React commits the
  // textarea, so the caret ends up nowhere and the user has to click.
  useEffect(() => {
    if (editingId === null || !focusOnOpen.current) return;
    const el = editorRef.current;
    if (!el) return;
    focusOnOpen.current = false;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [editingId]);

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    if (!courseId || !title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.createNote(courseId, title.trim(), body);
      setTitle('');
      setBody('');
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save note');
    } finally {
      setSaving(false);
    }
  }

  // Generation runs server-side and takes a while; poll the session it
  // creates so the button can stop saying "Generating…" and hand the user a
  // link to the finished pack.
  async function makePackFromNote(noteId: number) {
    setPackNoteId(noteId);
    setPackMsg(null);
    setError(null);
    try {
      const { sessionId } = await api.generatePackFromNote(noteId);
      for (let i = 0; i < 80; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        const s = await api.studySession(sessionId).catch(() => null);
        if (!s) continue;
        if (s.pack_state === 'done') {
          setPackMsg(`Study pack ready — open it in Learning Studio.`);
          setPackSessionId(sessionId);
          break;
        }
        if (s.pack_state === 'error') {
          setError(s.pack_error || 'Study pack generation failed.');
          break;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start generation.');
    } finally {
      setPackNoteId(null);
    }
  }

  async function removeNote(id: number) {
    await api.deleteNote(id);
    refresh();
  }

  if (!course) {
    return <p className="empty">{course === null ? 'Loading course…' : 'Course not found.'}</p>;
  }

  async function saveExam(patch: { exam_date?: string; exam_kind?: string }) {
    if (!courseId) return;
    // Optimistic: a date picker that snaps back while a request flies feels
    // broken, and the failure path just refreshes from the server anyway.
    setCourse((c) => (c ? { ...c, ...patch } as Course : c));
    try {
      await api.setExam(courseId, patch);
    } finally {
      refresh();
    }
  }

  /**
   * Saves a topic after the student stops typing.
   *
   * Both fields were previously display-only — the columns existed and the
   * PATCH route accepted them, but nothing in the app could ever write one,
   * so every course read "Not set yet" forever. Debounced rather than saved
   * per keystroke, and deliberately not refreshed afterwards: pulling the
   * server's value back mid-sentence would fight the cursor.
   */
  /**
   * Re-reads this course's fremdriftsplan and updates the two topics.
   * Reports what happened either way — a silent no-op would leave the
   * student unable to tell "unchanged" from "couldn't find the plan".
   */
  async function refreshTopics() {
    if (!courseId) return;
    setTopicsBusy(true);
    setTopicsMsg(null);
    try {
      const r = await api.refreshTopics(courseId);
      const result = r.results.find((x) => x.courseId === courseId);
      if (!result) setTopicsMsg('No result came back for this course.');
      else if (result.ok) setTopicsMsg(`Read week ${r.week} from ${result.origin}.`);
      else setTopicsMsg(result.error || 'Could not read a plan for this course.');
      refresh();
    } catch (e) {
      setTopicsMsg(e instanceof Error ? e.message : 'Could not refresh the topics.');
    } finally {
      setTopicsBusy(false);
    }
  }

  function saveTopic(patch: { current_topic?: string; next_topic?: string }) {
    if (!courseId) return;
    setCourse((c) => (c ? { ...c, ...patch } as Course : c));
    if (topicTimer.current) clearTimeout(topicTimer.current);
    topicTimer.current = setTimeout(() => {
      api.updateCourse(courseId, patch).catch(() => {});
    }, 500);
  }

  function examCountdown(date: string): string {
    const d = new Date(`${date}T00:00:00`);
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const n = Math.round((d.getTime() - now.getTime()) / 86400000);
    if (n < 0) return 'Exam has passed';
    if (n === 0) return 'Exam is today';
    if (n === 1) return 'Exam tomorrow';
    return `Exam in ${n} days`;
  }

  // Only approved counts — submitted or rejected obligs still block you.
  const unapprovedCount = courseAssignments.filter((t) => t.status !== 'approved').length;
  const latestNote = notes && notes.length > 0 ? notes[0] : null;
  const readyPack = sessions.find((s) => s.pack_state === 'done') || null;
  const nextUp = [...courseAssignments].sort((a, b) => {
    if (!a.due_date) return 1;
    if (!b.due_date) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  });

  return (
    <div className="course-page">
      <PageHeader
        eyebrow={course.code}
        title={course.name}
        subtitle={course.focus_area}
        actions={<a className="btn secondary" href="#/guidance">Study guidance</a>}
      />

      <div className="course-tabs">
        <SegmentedControl
          ariaLabel="Course section"
          value={tab}
          onChange={setTab}
          options={COURSE_TABS}
        />
      </div>

      {/* ---------------------------------------------------------- overview */}
      {tab === 'overview' && (
        <>
          {/* What the course is on right now and what is coming — the thing
              that makes a lecture land, and the anchor for what to revise. */}
          <GroupedList label="Topics">
            <ListRow
              title="Current topic"
              trailing={
                <input
                  type="text"
                  className="topic-input"
                  value={course.current_topic || ''}
                  onChange={(e) => saveTopic({ current_topic: e.target.value })}
                  placeholder="Not set"
                  aria-label="Current topic"
                />
              }
            />
            <ListRow
              title="Next topic"
              trailing={
                <input
                  type="text"
                  className="topic-input"
                  value={course.next_topic || ''}
                  onChange={(e) => saveTopic({ next_topic: e.target.value })}
                  placeholder="Not set"
                  aria-label="Next topic"
                />
              }
            />
          </GroupedList>

          {/* The exam is what the obligs are really for — Guidance can't warn
              about the 2-week approval rule without knowing this date. */}
          <GroupedList label="Exam">
            <ListRow
              title="Exam date"
              trailing={
                <input
                  type="date"
                  className="exam-date-input"
                  value={course.exam_date || ''}
                  onChange={(e) => saveExam({ exam_date: e.target.value })}
                  aria-label="Exam date"
                />
              }
            />
            <ListRow
              title="Format"
              trailing={
                <select
                  className="status-select"
                  value={course.exam_kind || ''}
                  onChange={(e) => saveExam({ exam_kind: e.target.value })}
                  aria-label="Exam format"
                >
                  <option value="">Not set</option>
                  <option value="written">Written</option>
                  <option value="oral">Oral</option>
                  <option value="project">Project</option>
                  <option value="other">Other</option>
                </select>
              }
            />
            {course.exam_date && (
              <ListRow
                title="Practise under exam conditions"
                subtitle="A timed paper from this course's own material. Nothing is marked until you hand in."
                trailing={<a className="btn secondary" href={`#/exam?course=${courseId}`}>Start a paper</a>}
              />
            )}
            {course.exam_date && (
              <ListRow
                title={examCountdown(course.exam_date)}
                subtitle={
                  unapprovedCount > 0
                    ? `${unapprovedCount} oblig${unapprovedCount === 1 ? '' : 's'} not approved yet`
                    : 'All tracked obligs approved'
                }
                trailing={
                  unapprovedCount > 0
                    ? <StatusPill tone="warning">Needs approval</StatusPill>
                    : <StatusPill tone="success">Clear</StatusPill>
                }
              />
            )}
          </GroupedList>

          {/* Provenance, so the two topics above are checkable rather than
              two strings you have to take on trust. */}
          <div className="topics-meta">
            <span className="meta">
              {course.topics_source
                ? `From ${course.topics_source}${course.topics_week ? ` · week ${course.topics_week}` : ''}`
                : 'Set by hand — not yet read from a course plan.'}
            </span>
            <button className="btn secondary" onClick={refreshTopics} disabled={topicsBusy}>
              <Icon name="arrow-sync" size={16} />
              {topicsBusy ? 'Reading the plan…' : 'Refresh from course plan'}
            </button>
          </div>
          {topicsMsg && <div className="inline-notice tone-accent" style={{ marginBottom: 14 }}>{topicsMsg}</div>}

          {/* Recomputed on every visit from current mastery — a revision plan
              written once and stored would be stale the moment you learn
              something. */}
          {examPlan && examPlan.phases.length > 0 && (
            <>
              <div className="grouped-label">
                Revision plan · {examPlan.daysLeft} days to the exam
              </div>
              <div className="grouped-list" style={{ marginBottom: 18 }}>
                {examPlan.phases.map((p) => (
                  <div className="list-row" key={p.key}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="list-title">
                        {p.title}
                        {p.urgent && <span className="mastery-stale">Urgent</span>}
                      </div>
                      <div className="meta">{p.window} — {p.why}</div>
                      {p.concepts.length > 0 && (
                        <div className="image-concepts" style={{ marginTop: 6 }}>
                          {p.concepts.map((c) => <span className="learn-concept" key={c}>{c}</span>)}
                        </div>
                      )}
                    </div>
                    <a className="btn secondary" href={p.action.href}>{p.action.label}</a>
                  </div>
                ))}
              </div>
            </>
          )}

          <GroupedList label="Next assignments">
            {nextUp.length === 0 ? (
              <EmptyState title="Nothing outstanding" body="No active assignments for this course." />
            ) : nextUp.slice(0, 4).map((t) => (
              <ListRow
                key={t.id}
                href={`#/assignments/${t.id}`}
                leading={<CourseMark courseId={course.id} size={16} />}
                title={t.title}
                trailing={<span className="meta mono">{t.due_date || 'No date'}</span>}
              />
            ))}
          </GroupedList>

          <GroupedList label="Continue learning">
            {readyPack ? (
              <ListRow
                href={`#/learning-studio?session=${readyPack.id}`}
                leading={<span className="row-glyph"><Icon name="sparkles" size={20} /></span>}
                title={readyPack.title}
                subtitle="Study pack ready"
                trailing={<StatusPill tone="success">Ready</StatusPill>}
              />
            ) : (
              <ListRow
                href="#/learning-studio"
                leading={<span className="row-glyph"><Icon name="sparkles" size={20} /></span>}
                title="No study pack yet"
                subtitle="Make one from a note in this course"
              />
            )}
            <ListRow
              href={`#/learn?mode=session&kind=course&course=${course.id}`}
              leading={<span className="row-glyph"><Icon name="layers" size={20} /></span>}
              title="Start a learning session"
              subtitle="Orientation, recall, practice, then a final pass"
            />
          </GroupedList>

          <GroupedList label="Latest">
            {latestNote ? (
              <ListRow
                onClick={() => { setTab('notes'); openEditor(latestNote.id, latestNote.body); }}
                leading={<span className="row-glyph"><Icon name="note" size={20} /></span>}
                title={latestNote.title}
                subtitle={`Note · ${new Date(latestNote.updated_at + 'Z').toLocaleDateString()}`}
              />
            ) : (
              <ListRow title="No notes yet" subtitle="Write one in the Notes section" />
            )}
            {recordings && recordings.length > 0 && (
              <ListRow
                onClick={() => setTab('materials')}
                leading={<span className="row-glyph"><Icon name="mic" size={20} /></span>}
                title={recordings[0].title}
                subtitle={`Recording · ${recordings.length} in this course`}
              />
            )}
          </GroupedList>
        </>
      )}

      {/* ------------------------------------------------------------- notes */}
      {tab === 'notes' && (
        <>
      <form className="card" onSubmit={addNote} style={{ marginBottom: 16 }}>
        <div className="field">
          <label htmlFor="note-title">Title</label>
          <input id="note-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. ER-modelling — key rules" />
        </div>
        <div className="field">
          <label htmlFor="note-body">Notes</label>
          <textarea id="note-body" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write your note…" />
        </div>
        {error && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginBottom: 10 }}>{error}</p>}
        <button className="btn" type="submit" disabled={saving || !title.trim()}>{saving ? 'Saving…' : 'Save note'}</button>
      </form>

      {packMsg && (
        <p className="meta" style={{ marginBottom: 10 }}>
          {packMsg}{' '}
          {packSessionId !== null && (
            <a href={`#/learning-studio?session=${packSessionId}`}>Open study pack</a>
          )}
        </p>
      )}

      {notes === null && <p className="empty">Loading notes…</p>}
      {notes && notes.length === 0 && <p className="empty">No notes yet for this course.</p>}
      {notes && notes.length > 0 && (
        <div className="card">
          {notes.map((n) => {
            const isEditing = editingId === n.id;
            return (
              <div className={'note-item' + (isEditing ? ' is-editing' : '')} key={n.id}>
                <div className="note-item-head">
                  <div className="title">{n.title}</div>
                  {n.lecture_uid && <span className="note-lecture-tag">Lecture</span>}
                </div>

                {isEditing ? (
                  <>
                    <textarea
                      ref={editorRef}
                      className="note-editor"
                      value={draft}
                      onChange={(e) => onDraftChange(n.id, e.target.value)}
                      // Paste a screenshot straight into the note. The
                      // course-level gallery listener ignores textareas, so
                      // this is the only handler that fires here.
                      onPaste={(e) => {
                        const item = [...e.clipboardData.items].find((i) => i.type.startsWith('image/'));
                        const file = item?.getAsFile();
                        if (!file) return;
                        e.preventDefault();
                        attachImage(n.id, file, file.name || 'pasted.png');
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        const file = [...e.dataTransfer.files]
                          .find((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
                        if (!file) return;
                        e.preventDefault();
                        attachImage(n.id, file, file.name);
                      }}
                      placeholder="Write as the lecture goes… paste a screenshot with Ctrl+V"
                    />
                    <div className="note-actions">
                      <button className="btn" onClick={closeEditor}>Done</button>
                      <button
                        className="btn secondary"
                        onClick={() => noteFileInput.current?.click()}
                        disabled={attaching}
                      >
                        <Icon name="plus" size={16} /> {attaching ? 'Adding…' : 'Add screenshot'}
                      </button>
                      <input
                        ref={noteFileInput} type="file" style={{ display: 'none' }}
                        accept="image/png,image/jpeg,image/gif,image/webp,application/pdf"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) attachImage(n.id, f, f.name);
                          e.target.value = '';
                        }}
                      />
                      <span className="meta">
                        {attaching ? 'Reading the screenshot…' : savedAt ? `Saved ${savedAt}` : 'Saves as you type'}
                      </span>
                    </div>
                    {/* Thumbnails of what's embedded, since a textarea can't
                        show the images inline while editing. */}
                    <NoteImageStrip body={draft} images={noteImages} />
                  </>
                ) : (
                  <>
                    {n.body
                      ? <NoteBody body={n.body} images={noteImages} />
                      : <div className="body empty-note">Empty — click Edit to start writing.</div>}
                    <div className="note-actions">
                      <button className="btn secondary" onClick={() => openEditor(n.id, n.body)}>
                        <Icon name="document-text" size={16} /> Edit
                      </button>
                      {/* Retrieval beats rereading — so a note's first
                          offer is to be tested on it, not to reread it. */}
                      {n.body.trim() && (
                        <a className="btn secondary" href={`#/learn?mode=recall&kind=note&id=${n.id}`}>
                          <Icon name="layers" size={16} /> Quiz me
                        </a>
                      )}
                      <button
                        className="btn secondary"
                        onClick={() => makePackFromNote(n.id)}
                        disabled={packNoteId === n.id || !n.body.trim()}
                      >
                        <Icon name="sparkles" size={16} />
                        {packNoteId === n.id ? 'Generating…' : 'Make study pack'}
                      </button>
                      <span className="meta">
                        {new Date(n.updated_at + 'Z').toLocaleString()}
                        {' · '}
                        <a href="#" onClick={(e) => { e.preventDefault(); removeNote(n.id); }} style={{ color: 'var(--danger)' }}>delete</a>
                      </span>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

        </>
      )}

      {/* ---------------------------------------------------------- learning */}
      {tab === 'learning' && courseId && <CourseMastery courseId={courseId} />}

      {/* --------------------------------------------------------- materials */}
      {tab === 'materials' && (
        <>
          {courseId && <CourseImages courseId={courseId} />}
          {recordings && recordings.length > 0 ? (
            <>
              <h2 style={{ fontSize: '1.05rem', margin: '26px 0 10px' }}>Recordings</h2>
              {recordings.map((r) => (
                <RecordingItem key={r.id} recording={r} onChanged={refresh} onDeleted={refresh} />
              ))}
            </>
          ) : (
            <div style={{ marginTop: 26 }}>
              <div className="grouped-label">Recordings</div>
              <div className="grouped-list">
                <EmptyState title="No recordings" body="Past lecture recordings and transcripts appear here." />
              </div>
            </div>
          )}
        </>
      )}

      {/* ----------------------------------------------------------- sources */}
      {tab === 'sources' && courseId && <CourseSources courseId={courseId} />}
    </div>
  );
}
