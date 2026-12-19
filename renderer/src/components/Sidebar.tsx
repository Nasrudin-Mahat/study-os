import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { api, type Course, type SearchResult, type Notification } from '../lib/api';
import { courseMeta } from '../lib/courseMeta';
import Icon, { type IconName } from './Icon';

const NAV: { to: string; label: string; icon: IconName; end?: boolean; badgeKey?: string }[] = [
  { to: '/', label: 'Today', icon: 'home', end: true },
  { to: '/assignments', label: 'Assignments', icon: 'check-circle', badgeKey: 'openTasks' },
  { to: '/review', label: 'Review', icon: 'layers', badgeKey: 'dueCards' },
  { to: '/calendar', label: 'Calendar', icon: 'calendar' },
  { to: '/learning-studio', label: 'Learning Studio', icon: 'sparkles' },
  { to: '/guidance', label: 'Study Guidance', icon: 'compass' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

const TYPE_ICON: Record<SearchResult['type'], IconName> = {
  course: 'book', note: 'note', task: 'check-circle', recording: 'mic', session: 'sparkles',
  image: 'document-text', mistake: 'alert', concept: 'layers',
  review: 'check-circle', 'review-chat': 'person',
};
// A result type the server knows about but this build doesn't must not blank
// the search dropdown — Icon throws on an unknown name.
const iconFor = (type: SearchResult['type']): IconName => TYPE_ICON[type] || 'document-text';
const NOTIF_ICON: Record<Notification['type'], IconName> = {
  overdue: 'alert', 'due-soon': 'clock', transcribed: 'note', 'study-pack': 'sparkles',
};

export default function Sidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const [courses, setCourses] = useState<Course[]>([]);
  const [openTasks, setOpenTasks] = useState(0);
  const [dueCards, setDueCards] = useState(0);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unseenCount, setUnseenCount] = useState(0);

  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [showNotePicker, setShowNotePicker] = useState(false);

  const searchRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const newMenuRef = useRef<HTMLDivElement>(null);

  // Electron reports the real platform, so label the shortcut with the key
  // the user actually has to press.
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const searchShortcutLabel = isMac ? '⌘K' : 'Ctrl K';

  function refreshCourses() {
    api.courses().then(setCourses).catch(() => setCourses([]));
  }
  function refreshTasks() {
    api.tasks().then((t) => setOpenTasks(t.filter((x) => !x.done).length)).catch(() => {});
  }
  // Due count includes cards never seen yet — otherwise a freshly generated
  // pack would sit at "0 due" and never prompt a first pass.
  function refreshDueCards() {
    api.reviewStats().then((s) => setDueCards(s.due + s.new)).catch(() => {});
  }
  function refreshNotifications() {
    api.notifications().then((r) => { setNotifications(r.notifications); setUnseenCount(r.unseenCount); }).catch(() => {});
  }

  useEffect(() => {
    refreshCourses();
    const interval = setInterval(refreshNotifications, 60000);
    return () => clearInterval(interval);
  }, []);

  // The sidebar outlives every route, so counts fetched once at mount go
  // stale the moment work is completed elsewhere — re-read them on each
  // navigation, which is exactly when the user can see them change.
  useEffect(() => {
    refreshTasks();
    refreshDueCards();
    refreshNotifications();
  }, [location.pathname]);

  // Close any open dropdown on outside click.
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setSearchOpen(false);
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false); setShowTaskForm(false); setShowNotePicker(false);
      }
    }
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  useEffect(() => {
    if (query.trim().length < 2) { setResults([]); return; }
    const handle = setTimeout(() => {
      api.search(query.trim()).then(setResults).catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(handle);
  }, [query]);

  // The search box has always displayed a ⌘K hint, but nothing implemented
  // the shortcut — and on Windows the hint named the wrong key entirely.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSearchOpen(true);
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setNotifOpen(false);
        setNewMenuOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function goToResult(r: SearchResult) {
    setSearchOpen(false);
    setQuery('');
    navigate(r.route);
  }

  function toggleNotifications() {
    const next = !notifOpen;
    setNotifOpen(next);
    if (next && unseenCount > 0) {
      api.markNotificationsSeen()
        .then(() => setUnseenCount(0))
        .catch(() => { /* badge stays lit; it'll clear on the next successful open */ });
    }
  }

  async function submitNewTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    try {
      await api.createTask(newTaskTitle.trim());
      setNewTaskTitle('');
      setShowTaskForm(false);
      setNewMenuOpen(false);
      refreshTasks();
    } catch {
      // Keep the dropdown open with the text intact so the typing isn't lost.
      setNewTaskTitle((t) => t);
    }
  }

  function goToCourseForNote(courseId: string) {
    setNewMenuOpen(false);
    setShowNotePicker(false);
    navigate(`/course/${courseId}`);
  }

  return (
    <aside className="sidebar">
      <div className="ws-switcher">
        <span className="ws-avatar"><Icon name="person" size={16} /></span>
        <span className="ws-name">Nasrudin</span>
        <span className="ws-chevron"><Icon name="chevron-down" size={16} /></span>
        <div className="ws-bell-wrap" ref={notifRef}>
          <button className="ws-bell" title="Notifications" aria-label="Notifications" onClick={toggleNotifications}>
            <Icon name="bell" size={20} />
            {unseenCount > 0 && <span className="ws-bell-badge">{unseenCount}</span>}
          </button>
          {notifOpen && (
            <div className="dropdown-panel notif-panel">
              {notifications.length === 0 && <div className="dropdown-empty">Nothing to show.</div>}
              {notifications.map((n) => (
                <button key={n.id} className="dropdown-item" onClick={() => { setNotifOpen(false); navigate(n.route); }}>
                  <span className="dropdown-icon"><Icon name={NOTIF_ICON[n.type]} size={16} /></span>
                  <span>
                    <span className="dropdown-title">{n.title}</span>
                    <span className="dropdown-sub">{n.detail}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="ws-search" ref={searchRef}>
        <span><Icon name="search" size={16} /></span>
        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSearchOpen(true); }}
          onFocus={() => setSearchOpen(true)}
        />
        <span className="ws-kbd">{searchShortcutLabel}</span>
        {searchOpen && query.trim().length >= 2 && (
          <div className="dropdown-panel search-panel">
            {results.length === 0 && <div className="dropdown-empty">No matches.</div>}
            {results.map((r) => (
              <button key={`${r.type}-${r.id}`} className="dropdown-item" onClick={() => goToResult(r)}>
                <span className="dropdown-icon"><Icon name={iconFor(r.type)} size={16} /></span>
                <span>
                  <span className="dropdown-title">{r.title}</span>
                  {r.snippet && <span className="dropdown-sub">{r.snippet}</span>}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="ws-new-wrap" ref={newMenuRef}>
        <button className="ws-new-btn" onClick={() => setNewMenuOpen((v) => !v)}>
          <Icon name="plus" size={16} /> New
        </button>
        {newMenuOpen && (
          <div className="dropdown-panel new-panel">
            {!showTaskForm && !showNotePicker && (
              <>
                <button className="dropdown-item" onClick={() => setShowTaskForm(true)}><span className="dropdown-icon"><Icon name="check-circle" size={16} /></span><span className="dropdown-title">Task</span></button>
                <button className="dropdown-item" onClick={() => setShowNotePicker(true)}><span className="dropdown-icon"><Icon name="note" size={16} /></span><span className="dropdown-title">Note in a course</span></button>
                <button className="dropdown-item" onClick={() => { setNewMenuOpen(false); navigate('/learning-studio'); }}><span className="dropdown-icon"><Icon name="sparkles" size={16} /></span><span className="dropdown-title">Study pack from notes</span></button>
              </>
            )}
            {showTaskForm && (
              <form className="new-inline-form" onSubmit={submitNewTask}>
                <input
                  type="text" autoFocus placeholder="Task title…"
                  value={newTaskTitle} onChange={(e) => setNewTaskTitle(e.target.value)}
                />
                <button className="btn" type="submit" disabled={!newTaskTitle.trim()}>Add</button>
              </form>
            )}
            {showNotePicker && courses.map((c) => (
              <button key={c.id} className="dropdown-item" onClick={() => goToCourseForNote(c.id)}>
                <span className="dropdown-icon course-glyph">
                  <Icon name={courseMeta(c.id).icon} size={16} />
                </span>
                <span className="dropdown-title">{c.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <nav className="ws-nav">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            // The label is hidden in the compact layout, so the name and
            // tooltip have to come from the element itself.
            title={item.label}
            aria-label={item.label}
            className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}
          >
            {({ isActive }) => (
              <>
                {/* Filled marks the selected item — the Fluent/Windows 11
                    convention, so the active state doesn't rest on colour alone. */}
                <span className="nav-icon"><Icon name={item.icon} size={20} filled={isActive} /></span>
                <span className="nav-label">{item.label}</span>
                {item.badgeKey === 'openTasks' && openTasks > 0 && <span className="nav-badge">{openTasks}</span>}
                {item.badgeKey === 'dueCards' && dueCards > 0 && <span className="nav-badge">{dueCards}</span>}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="ws-spaces-head">
        <span>Courses</span>
        <NavLink to="/courses" className="ws-spaces-all">See all</NavLink>
      </div>
      <div className="ws-spaces">
        {courses.map((c) => {
          const meta = courseMeta(c.id);
          return (
            <NavLink key={c.id} to={`/course/${c.id}`} className="space-link">
              {/* Same glyph as the course tile, at sidebar scale — neutral,
                  since course colour differentiation belongs to Study
                  Guidance/Assignments, not to navigation. */}
              <span className="space-icon">
                <Icon name={meta.icon} size={16} />
              </span>
              <span className="space-name">{c.name}</span>
            </NavLink>
          );
        })}
      </div>
    </aside>
  );
}
