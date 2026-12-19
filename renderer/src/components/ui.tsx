import type { ReactNode } from 'react';
import { courseMeta } from '../lib/courseMeta';
import Icon, { type IconName } from './Icon';

/**
 * Shared UI primitives.
 *
 * These exist so pages stop inventing one-off inline style objects — the
 * reason the visual system drifted in the first place. Reach for one of these
 * before writing a `style={{ ... }}`.
 *
 * They are deliberately thin: layout and rhythm live in index.css, and each
 * component is mostly a named, semantic class boundary.
 */

/* ---------------------------------------------------------------- headers */

export function PageHeader({
  eyebrow, title, subtitle, actions,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {eyebrow && <div className="page-eyebrow">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}

export function SectionHeader({ title, action }: { title: ReactNode; action?: ReactNode }) {
  return (
    <div className="section-header">
      <h2>{title}</h2>
      {action}
    </div>
  );
}

export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="toolbar">{children}</div>;
}

/* ------------------------------------------------------------ list groups */

/**
 * A native-style grouped list: one hairline-separated surface rather than a
 * stack of individually-bordered cards.
 */
export function GroupedList({ children, label }: { children: ReactNode; label?: ReactNode }) {
  return (
    <>
      {label && <div className="grouped-label">{label}</div>}
      <div className="grouped-list">{children}</div>
    </>
  );
}

export function ListRow({
  leading, title, subtitle, trailing, onClick, href, className = '',
}: {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  href?: string;
  className?: string;
}) {
  const inner = (
    <>
      {leading && <span className="row-leading">{leading}</span>}
      <span className="row-text">
        <span className="row-title">{title}</span>
        {subtitle && <span className="row-sub">{subtitle}</span>}
      </span>
      {trailing && <span className="row-trailing">{trailing}</span>}
    </>
  );
  const cls = `list-row ${onClick || href ? 'is-interactive' : ''} ${className}`.trim();
  if (href) return <a className={cls} href={href}>{inner}</a>;
  if (onClick) return <button type="button" className={cls} onClick={onClick}>{inner}</button>;
  return <div className={cls}>{inner}</div>;
}

/* -------------------------------------------------------------- controls */

export function SegmentedControl<T extends string>({
  value, onChange, options, ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  ariaLabel?: string;
}) {
  return (
    <div className="segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          type="button"
          aria-selected={value === o.value}
          className={'segment' + (value === o.value ? ' is-active' : '')}
          onClick={() => onChange(o.value)}
        >
          {o.label}
          {o.count !== undefined && <span className="segment-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function IconButton({
  icon, label, onClick, href, size = 20, disabled,
}: {
  icon: IconName;
  /** Required: an icon-only control needs an accessible name and a tooltip. */
  label: string;
  onClick?: () => void;
  href?: string;
  size?: 16 | 20 | 24;
  disabled?: boolean;
}) {
  const inner = <Icon name={icon} size={size} />;
  if (href) return <a className="icon-button" href={href} title={label} aria-label={label}>{inner}</a>;
  return (
    <button type="button" className="icon-button" onClick={onClick} title={label} aria-label={label} disabled={disabled}>
      {inner}
    </button>
  );
}

/* ---------------------------------------------------------------- status */

export type PillTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export function StatusPill({ tone = 'neutral', children }: { tone?: PillTone; children: ReactNode }) {
  return <span className={`status-pill tone-${tone}`}>{children}</span>;
}

/**
 * A course's identity mark. Never colour alone — the glyph differs per course
 * too, so the mark still reads without colour vision.
 */
export function CourseMark({ courseId, size = 20, label }: { courseId: string; size?: 16 | 20 | 24; label?: string }) {
  const meta = courseMeta(courseId);
  return (
    <span className="course-mark" style={{ color: meta.accent }} aria-label={label} role={label ? 'img' : undefined}>
      <Icon name={meta.icon} size={size} />
    </span>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <span
      className="progress-track"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <span className="progress-fill" style={{ width: `${pct}%` }} />
    </span>
  );
}

/* ----------------------------------------------------------- empty/notice */

export function EmptyState({
  icon, title, body, action,
}: {
  icon?: IconName;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <span className="empty-icon"><Icon name={icon} size={24} /></span>}
      <div className="empty-title">{title}</div>
      {body && <p className="empty-body">{body}</p>}
      {action}
    </div>
  );
}

export function InlineNotice({
  tone = 'neutral', children,
}: {
  tone?: PillTone;
  children: ReactNode;
}) {
  return <div className={`inline-notice tone-${tone}`}>{children}</div>;
}

/* ------------------------------------------------------------------ drawer */

export function DetailDrawer({
  open, onClose, title, subtitle, children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div className="drawer-overlay" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div>
            <div className="drawer-title">{title}</div>
            {subtitle && <div className="meta">{subtitle}</div>}
          </div>
          <IconButton icon="dismiss" label="Close" onClick={onClose} />
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}
