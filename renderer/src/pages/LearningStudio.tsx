import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Course, type Recording, type StudySession, type StudyPack } from '../lib/api';
import { parseStudyPack } from '../lib/studyPack';
import Flashcards from '../components/Flashcards';
import QuizRunner from '../components/QuizRunner';
import Icon from '../components/Icon';
import {
  CourseMark, EmptyState, GroupedList, ListRow, PageHeader, SegmentedControl, StatusPill, Toolbar,
} from '../components/ui';

type SortBy = 'recent' | 'course' | 'title';

type Item =
  | { source: 'recording'; data: Recording }
  | { source: 'session'; data: StudySession };

function itemKey(item: Item) { return `${item.source}-${item.data.id}`; }
function itemTitle(item: Item) { return item.data.title; }
function itemCourseId(item: Item) { return item.data.course_id; }
function itemPackState(item: Item) { return item.data.pack_state; }
function itemUpdatedAt(item: Item): string {
  return item.source === 'session' ? (item.data.updated_at || item.data.created_at) : item.data.created_at;
}

export default function LearningStudio() {
  const [params, setParams] = useSearchParams();
  const [courses, setCourses] = useState<Course[]>([]);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [tab, setTab] = useState<'summary' | 'flashcards' | 'quiz'>('summary');

  const [showCreate, setShowCreate] = useState(false);
  const [libView, setLibView] = useState<'ready' | 'drafts'>('ready');
  const [sortBy, setSortBy] = useState<SortBy>('recent');
  const [newCourseId, setNewCourseId] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [notesEdit, setNotesEdit] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  function refresh() {
    api.recordings().then(setRecordings).catch(() => setRecordings([]));
    api.studySessions().then(setSessions).catch(() => setSessions([]));
  }

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
    refresh();
  }, []);

  // The URL is the single source of truth for what's selected. Mirroring it
  // into state meant two things to keep in sync — and left the selection
  // stale whenever the query string changed without the effect matching.
  const rec = params.get('recording');
  const sess = params.get('session');
  const selectedKey = rec ? `recording-${rec}` : sess ? `session-${sess}` : null;

  const items: Item[] = useMemo(() => [
    ...recordings.map((r): Item => ({ source: 'recording', data: r })),
    ...sessions.map((s): Item => ({ source: 'session', data: s })),
  ], [recordings, sessions]);

  const selected = items.find((it) => itemKey(it) === selectedKey) || null;
  const ready = items.filter((it) => itemPackState(it) === 'done').sort((a, b) => itemUpdatedAt(b).localeCompare(itemUpdatedAt(a)));
  const drafts = items.filter((it) => it.source === 'session' && itemPackState(it) !== 'done').sort((a, b) => itemUpdatedAt(b).localeCompare(itemUpdatedAt(a)));

  // The library list: which shelf, in which order.
  const shown = useMemo(() => {
    const list = [...(libView === 'ready' ? ready : drafts)];
    if (sortBy === 'title') list.sort((a, b) => itemTitle(a).localeCompare(itemTitle(b)));
    else if (sortBy === 'course') {
      list.sort((a, b) =>
        (courses.find((c) => c.id === itemCourseId(a))?.name || '')
          .localeCompare(courses.find((c) => c.id === itemCourseId(b))?.name || ''));
    }
    return list;
    // `ready`/`drafts` are recomputed each render, so depend on their inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, libView, sortBy, courses]);

  const pack: StudyPack | null = useMemo(
    () => parseStudyPack(selected?.data.study_pack ?? null),
    [selected],
  );

  // Load the editable copy of a session's notes. This depends on the notes
  // themselves, not just the selection: arriving via a URL renders once
  // before the sessions have loaded, and keying off the selection alone left
  // the textarea permanently blank for that (very common) case.
  const selectedNotes = selected?.source === 'session' ? selected.data.notes : null;
  useEffect(() => {
    if (selectedNotes !== null) setNotesEdit(selectedNotes);
  }, [selectedKey, selectedNotes]);

  // Poll while a session is generating. Depending on the `selected` object
  // would restart the interval on every render — it's rebuilt by .find() each
  // time — so the 3s timer effectively never elapsed. Depend on the two
  // primitives that actually decide whether polling should happen.
  const generatingSessionId =
    selected?.source === 'session' && selected.data.pack_state === 'generating' ? selected.data.id : null;
  useEffect(() => {
    if (generatingSessionId === null) return;
    const interval = setInterval(async () => {
      const fresh = await api.studySession(generatingSessionId).catch(() => null);
      if (fresh && fresh.pack_state !== 'generating') refresh();
    }, 3000);
    return () => clearInterval(interval);
  }, [generatingSessionId]);

  const courseName = (id: string) => courses.find((c) => c.id === id)?.name || id;
  function select(item: Item) {
    setTab('summary');
    setActionError(null);
    setParams(item.source === 'recording' ? { recording: String(item.data.id) } : { session: String(item.data.id) });
  }
  function goBack() {
    setTab('summary');
    setActionError(null);
    setParams({});
  }

  async function createSession(e: React.FormEvent) {
    e.preventDefault();
    if (!newCourseId || !newTitle.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await api.createStudySession(newCourseId, newTitle.trim(), newNotes);
      setShowCreate(false);
      setNewCourseId(''); setNewTitle(''); setNewNotes('');
      refresh();
      setParams({ session: String(created.id) });
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create.');
    } finally {
      setCreating(false);
    }
  }

  async function saveNotes() {
    if (selected?.source !== 'session') return;
    setSavingNotes(true);
    try {
      await api.updateStudySession(selected.data.id, { notes: notesEdit });
      refresh();
    } finally {
      setSavingNotes(false);
    }
  }

  async function generate() {
    if (!selected || selected.source !== 'session') return;
    setActionError(null);
    try {
      await api.generateSessionStudyPack(selected.data.id);
      refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to start generation.');
    }
  }

  async function deleteSession() {
    if (selected?.source !== 'session') return;
    await api.deleteStudySession(selected.data.id);
    goBack();
    refresh();
  }

  // ---------- List view ----------
  if (!selected) {
    return (
      <div className="studio-page">
        <PageHeader
          title="Learning Studio"
          subtitle="Summaries, flashcards, and quizzes generated from your own notes and recordings."
          actions={
            <button className="btn" onClick={() => setShowCreate((v) => !v)}>
              {showCreate ? 'Cancel' : <><Icon name="plus" size={16} /> New study pack</>}
            </button>
          }
        />

        {showCreate && (
          <form className="card" onSubmit={createSession} style={{ marginBottom: 20 }}>
            <div className="field">
              <label htmlFor="ls-course">Course</label>
              <select id="ls-course" value={newCourseId} onChange={(e) => setNewCourseId(e.target.value)}>
                <option value="">Choose a course…</option>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ls-title">Title</label>
              <input id="ls-title" type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="e.g. ER-modelling notes — week 34" />
            </div>
            <div className="field">
              <label htmlFor="ls-notes">Notes</label>
              <textarea id="ls-notes" value={newNotes} onChange={(e) => setNewNotes(e.target.value)} placeholder="Paste or type your notes on the topic…" style={{ minHeight: 160 }} />
            </div>
            {createError && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginBottom: 10 }}>{createError}</p>}
            <button className="btn" type="submit" disabled={creating || !newCourseId || !newTitle.trim()}>{creating ? 'Creating…' : 'Create'}</button>
          </form>
        )}

        <Toolbar>
          <SegmentedControl
            ariaLabel="Study pack library"
            value={libView}
            onChange={setLibView}
            options={[
              { value: 'ready', label: 'Ready', count: ready.length },
              { value: 'drafts', label: 'Drafts', count: drafts.length },
            ]}
          />
          <label className="filter-select">
            <span className="meta">Sort</span>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} aria-label="Sort study packs">
              <option value="recent">Most recent</option>
              <option value="course">Course</option>
              <option value="title">Title</option>
            </select>
          </label>
        </Toolbar>

        {shown.length === 0 ? (
          <div className="grouped-list">
            <EmptyState
              icon="sparkles"
              title={libView === 'drafts' ? 'No drafts' : 'No study packs yet'}
              body={
                libView === 'drafts'
                  ? 'Drafts are packs whose notes exist but that have not been generated yet.'
                  : 'Make one from a note on a course page, or start a new pack here.'
              }
            />
          </div>
        ) : (
          <GroupedList>
            {shown.map((it) => {
              const state = itemPackState(it);
              return (
                <ListRow
                  key={itemKey(it)}
                  onClick={() => select(it)}
                  leading={<CourseMark courseId={itemCourseId(it)} size={20} />}
                  title={itemTitle(it)}
                  subtitle={
                    `${courseName(itemCourseId(it))} · ${it.source === 'recording' ? 'from recording' : 'from notes'}`
                    + ` · ${new Date(itemUpdatedAt(it) + 'Z').toLocaleDateString()}`
                  }
                  trailing={
                    state === 'done'
                      ? <span className="pack-modes">Summary · Cards · Quiz</span>
                      : state === 'generating'
                        ? <StatusPill tone="warning">Generating…</StatusPill>
                        : state === 'error'
                          ? <StatusPill tone="danger">Failed</StatusPill>
                          : <StatusPill tone="neutral">Draft</StatusPill>
                  }
                />
              );
            })}
          </GroupedList>
        )}
      </div>
    );
  }

  // ---------- Draft (session, not yet generated) ----------
  if (selected.source === 'session' && selected.data.pack_state !== 'done') {
    const s = selected.data;
    return (
      <div>
        <button className="btn secondary" style={{ marginBottom: 16 }} onClick={goBack}><Icon name="chevron-left" size={16} /> All study packs</button>
        <span className="code" style={{ display: 'block', marginBottom: 4 }}>{courseName(s.course_id)}</span>
        <h1 className="page-title">{s.title}</h1>

        <div className="field" style={{ marginTop: 16 }}>
          <label htmlFor="edit-notes">Notes</label>
          <textarea id="edit-notes" value={notesEdit} onChange={(e) => setNotesEdit(e.target.value)} style={{ minHeight: 220 }} />
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          <button className="btn secondary" onClick={saveNotes} disabled={savingNotes || notesEdit === s.notes}>{savingNotes ? 'Saving…' : 'Save notes'}</button>
          <button className="btn" onClick={generate} disabled={s.pack_state === 'generating' || !notesEdit.trim()}>
            {s.pack_state === 'generating' ? 'Generating…' : s.pack_state === 'error' ? 'Retry' : (
              <><Icon name="sparkles" size={16} /> Generate study pack</>
            )}
          </button>
          <button className="btn secondary" onClick={deleteSession} style={{ marginLeft: 'auto', color: 'var(--danger)' }}>Delete</button>
        </div>
        {actionError && <p style={{ color: 'var(--danger)', fontSize: '0.82rem' }}>{actionError}</p>}
        {s.pack_state === 'error' && s.pack_error && <p style={{ color: 'var(--danger)', fontSize: '0.82rem' }}>{s.pack_error}</p>}
        {s.pack_state === 'generating' && <p className="meta"><span className="status-dot" style={{ background: 'var(--warn)' }} />Reading your notes and writing the study pack…</p>}
      </div>
    );
  }

  // ---------- Ready pack view ----------
  return (
    <div>
      <button className="btn secondary" style={{ marginBottom: 16 }} onClick={goBack}><Icon name="chevron-left" size={16} /> All study packs</button>
      <span className="code" style={{ display: 'block', marginBottom: 4 }}>{courseName(itemCourseId(selected))}</span>
      <h1 className="page-title">{itemTitle(selected)}</h1>

      <div className="task-tabs" style={{ marginBottom: 18 }}>
        <button className={'task-tab' + (tab === 'summary' ? ' active' : '')} onClick={() => setTab('summary')}>Summary</button>
        <button className={'task-tab' + (tab === 'flashcards' ? ' active' : '')} onClick={() => setTab('flashcards')}>Flashcards</button>
        <button className={'task-tab' + (tab === 'quiz' ? ' active' : '')} onClick={() => setTab('quiz')}>Quiz</button>
      </div>

      {!pack && <p className="empty">Couldn't read this study pack — try regenerating it.</p>}

      {pack && tab === 'summary' && (
        <div className="card">
          <p style={{ marginTop: 0 }}>{pack.summary}</p>
          <ul style={{ margin: 0, paddingLeft: '1.2em' }}>
            {pack.keyPoints.map((k, i) => <li key={i} style={{ marginBottom: 6 }}>{k}</li>)}
          </ul>
        </div>
      )}

      {pack && tab === 'flashcards' && <Flashcards cards={pack.flashcards} />}
      {pack && tab === 'quiz' && <QuizRunner questions={pack.quiz} source={{ kind: selected.source, id: selected.data.id }} />}

      {selected.source === 'session' && (
        <button className="btn secondary" style={{ marginTop: 20 }} onClick={generate}>Regenerate from notes</button>
      )}
    </div>
  );
}
