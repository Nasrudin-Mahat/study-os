import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type CalendarEvent, type Course } from '../lib/api';
import WeekAgenda from '../components/WeekAgenda';
import Icon from '../components/Icon';

function mondayOf(d: Date): Date {
  const copy = new Date(d);
  const day = (copy.getDay() + 6) % 7; // 0 = Monday
  copy.setDate(copy.getDate() - day);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export default function CalendarPage() {
  const [params] = useSearchParams();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [stale, setStale] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [weekStart, setWeekStart] = useState(() => {
    const dateParam = params.get('date');
    if (dateParam) {
      const parsed = new Date(dateParam);
      if (!isNaN(parsed.getTime())) return mondayOf(parsed);
    }
    return mondayOf(new Date());
  });

  useEffect(() => {
    const dateParam = params.get('date');
    if (dateParam) {
      const parsed = new Date(dateParam);
      if (!isNaN(parsed.getTime())) setWeekStart(mondayOf(parsed));
    }
  }, [params]);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
    api.timeeditEvents().then((r) => {
      setConnected(r.connected);
      setStale(r.stale);
      setLastUpdated(r.lastUpdated);
      setError(r.error);
      setEvents(r.events);
    }).catch(() => setConnected(false));
  }, []);

  function shiftWeek(delta: number) {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + delta * 7);
    setWeekStart(d);
  }

  if (connected === null) {
    return <div><h1 className="page-title">Calendar</h1><p className="empty">Loading…</p></div>;
  }

  if (!connected) {
    return (
      <div>
        <h1 className="page-title">Calendar</h1>
        <p className="page-sub">Week view from TimeEdit.</p>
        <div className="card">
          <span className="status-dot status-bad" />Not connected. {error ? <span className="meta">({error})</span> : null}
          <p className="meta" style={{ marginTop: 8 }}>Add your TimeEdit calendar-feed URL in Settings → Calendar &amp; Assignments to see your real schedule here. Nothing fabricated shows in the meantime.</p>
        </div>
      </div>
    );
  }

  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 4);
  const rangeLabel = `${weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${weekEnd.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;

  return (
    <div>
      <div className="section-head" style={{ marginBottom: 18 }}>
        <h1 className="page-title" style={{ marginBottom: 0 }}>Calendar</h1>
        <span className="meta">
          <span className={'status-dot ' + (stale ? 'status-bad' : 'status-ok')} />
          {stale ? 'Showing last-known schedule' : 'Connected to TimeEdit'}
          {lastUpdated && ` · updated ${new Date(lastUpdated).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`}
        </span>
      </div>

      <div className="week-nav">
        <button className="btn secondary" onClick={() => shiftWeek(-1)}><Icon name="chevron-left" size={16} /> Prev</button>
        <span className="week-nav-label">{rangeLabel}</span>
        <button className="btn secondary" onClick={() => setWeekStart(mondayOf(new Date()))}>Today</button>
        <button className="btn secondary" onClick={() => shiftWeek(1)}>Next <Icon name="chevron-right" size={16} /></button>
      </div>

      <WeekAgenda events={events} weekStart={weekStart} courses={courses} />
    </div>
  );
}
