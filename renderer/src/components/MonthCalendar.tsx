import { useState } from 'react';
import Icon from './Icon';

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function buildMonthGrid(year: number, month: number): (Date | null)[] {
  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7; // Monday-first
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/**
 * ISO-8601 week number — the "uke 35" convention USN's course plans, Canvas
 * and TimeEdit all use, so the calendar can be read against them directly.
 * Weeks start Monday and week 1 is the one containing the first Thursday.
 */
function isoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  // Shift to the Thursday of this week; its year is the ISO week-numbering year.
  const dayNum = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  return 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000));
}

/** First real date in a grid row, used to label that row's week. */
function weekOfRow(cells: (Date | null)[], row: number): Date | null {
  for (let i = row * 7; i < row * 7 + 7; i++) {
    if (cells[i]) return cells[i];
  }
  return null;
}

export default function MonthCalendar({
  large,
  selected,
  onSelect,
}: {
  large?: boolean;
  selected?: Date;
  onSelect?: (d: Date) => void;
}) {
  const today = new Date();
  const initial = selected || today;
  const [cursor, setCursor] = useState(new Date(initial.getFullYear(), initial.getMonth(), 1));

  const cells = buildMonthGrid(cursor.getFullYear(), cursor.getMonth());
  const label = cursor.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const rowCount = cells.length / 7;

  // Which grid row holds today, so the whole current week can be banded.
  // -1 when the displayed month isn't the one today falls in.
  const todayIndex = cells.findIndex((d) => d && d.toDateString() === today.toDateString());
  const currentWeekRow = todayIndex === -1 ? -1 : Math.floor(todayIndex / 7);

  function shift(delta: number) {
    setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1));
  }

  return (
    <div className={'mini-cal' + (large ? ' mini-cal-large' : '')}>
      <div className="mini-cal-head">
        <span>{label}</span>
        <span className="mini-cal-nav">
          <button onClick={() => shift(-1)} aria-label="Previous month"><Icon name="chevron-left" size={16} /></button>
          <button onClick={() => shift(1)} aria-label="Next month"><Icon name="chevron-right" size={16} /></button>
        </span>
      </div>

      <div className="mini-cal-grid mini-cal-weekdays">
        <span className="mini-cal-wk-head" title="Week number">Uke</span>
        {WEEKDAYS.map((w, i) => <span key={i}>{w}</span>)}
      </div>

      <div className="mini-cal-grid">
        {Array.from({ length: rowCount }, (_, row) => {
          const rowDate = weekOfRow(cells, row);
          const inCurrentWeek = row === currentWeekRow;
          return (
            <div className="mini-cal-row" key={row}>
              <span className={'mini-cal-wk' + (inCurrentWeek ? ' is-current' : '')}>
                {rowDate ? isoWeekNumber(rowDate) : ''}
              </span>
              {cells.slice(row * 7, row * 7 + 7).map((d, col) => {
                const isToday = d && d.toDateString() === today.toDateString();
                const isSelected = d && selected && d.toDateString() === selected.toDateString();
                return (
                  <span
                    key={col}
                    className={
                      'mini-cal-cell'
                      + (isToday && !isSelected ? ' is-today' : '')
                      + (isSelected ? ' is-selected' : '')
                      + (inCurrentWeek ? ' in-current-week' : '')
                      + (inCurrentWeek && col === 0 ? ' week-start' : '')
                      + (inCurrentWeek && col === 6 ? ' week-end' : '')
                      + (d ? '' : ' empty')
                    }
                    onClick={d && onSelect ? () => onSelect(d) : undefined}
                    style={d && onSelect ? { cursor: 'pointer' } : undefined}
                  >
                    {d ? d.getDate() : ''}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
