import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, type RequirementStatus, type ReviewChatTurn, type ReviewCommentState,
  type ReviewReport, type Severity,
} from '../lib/api';
import Icon, { type IconName } from './Icon';
import { SegmentedControl, StatusPill } from './ui';
import { IMAGE_TYPES, MAX_ATTACHMENTS, PDF_TYPE, isAttachment } from '../lib/attachments';
import type { Mistake, MistakeSuggestion, StudyImage } from '../lib/api';

/**
 * The review report, as something you can argue with.
 *
 * Every finding is a *comment*: resolvable, reopenable, editable, and
 * askable-about, with its suggested fix appliable straight into the
 * submission. Findings are ordered by severity so the thing most likely to
 * cost marks is read first.
 *
 * The conversation lives server-side against the review, so context survives
 * changing filters, leaving the page and restarting the app.
 */

type Section = 'correctness' | 'language' | 'structure';

/** A finding flattened out of its section, so everything sorts together. */
interface Finding {
  anchor: string;
  section: Section;
  level: Severity;
  file: string | null;
  title: string;
  detail: string;
  /** Only where there is a concrete before/after that can be applied. */
  fix?: { original: string; replacement: string };
}

const LEVEL_ORDER: Record<Severity, number> = { critical: 0, warning: 1, suggestion: 2, info: 3 };

const LEVEL_META: Record<Severity, { label: string; tone: 'danger' | 'warning' | 'accent' | 'neutral' }> = {
  critical: { label: 'Critical', tone: 'danger' },
  warning: { label: 'Warning', tone: 'warning' },
  suggestion: { label: 'Suggestion', tone: 'accent' },
  info: { label: 'Info', tone: 'neutral' },
};

const STATUS_META: Record<RequirementStatus, { icon: IconName; cls: string }> = {
  answered: { icon: 'checkmark', cls: 'req-answered' },
  partial: { icon: 'warning', cls: 'req-partial' },
  missing: { icon: 'dismiss', cls: 'req-missing' },
  unclear: { icon: 'alert', cls: 'req-unclear' },
};

const READINESS_LABEL = {
  ready: 'Ready to submit',
  minor: 'Minor changes needed',
  'needs-work': 'Needs work',
} as const;

/**
 * Reviews stored before severity levels existed have no `level` field, and
 * the report is read back from JSON rather than re-normalised — so coerce
 * here. Without this, opening an older review crashes the page.
 */
function levelOf(raw: unknown, fallback: Severity): Severity {
  return raw === 'critical' || raw === 'warning' || raw === 'suggestion' || raw === 'info'
    ? raw
    : fallback;
}

function flatten(report: ReviewReport): Finding[] {
  const out: Finding[] = [];

  report.correctness.forEach((c, i) => out.push({
    anchor: `correctness:${i}`,
    section: 'correctness',
    level: levelOf(c.level, c.severity === 'confirmed' ? 'critical' : 'warning'),
    file: c.file,
    // "check" means it could not be verified — never imply certainty.
    title: c.severity === 'confirmed' ? c.issue : `${c.issue} (worth double-checking)`,
    detail: [c.where, c.suggestion].filter(Boolean).join(' — '),
  }));

  report.language.forEach((l, i) => out.push({
    anchor: `language:${i}`,
    section: 'language',
    level: levelOf(l.level, 'suggestion'),
    file: l.file,
    title: l.reason || 'Wording',
    detail: '',
    fix: { original: l.original, replacement: l.suggestion },
  }));

  report.structure.forEach((s, i) => out.push({
    anchor: `structure:${i}`,
    section: 'structure',
    level: levelOf(s.level, 'suggestion'),
    file: s.file,
    title: s.issue,
    detail: s.suggestion,
  }));

  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

export default function ReviewReportView({
  report,
  reviewId,
  onApplyFix,
}: {
  report: ReviewReport;
  reviewId: number;
  /** Applies a fix to the live submission; absent when viewing history. */
  onApplyFix?: (original: string, replacement: string) => boolean;
}) {
  const [turns, setTurns] = useState<ReviewChatTurn[]>([]);
  const [state, setState] = useState<Record<string, ReviewCommentState>>({});
  const [levelFilter, setLevelFilter] = useState<Severity | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'open' | 'resolved' | 'all'>('open');
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [openThread, setOpenThread] = useState<string | null>(null);

  const [busyAnchor, setBusyAnchor] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const liveRegion = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    api.reviewChat(reviewId)
      .then((r) => {
        setTurns(r.turns);
        setState(Object.fromEntries(r.comments.map((c) => [c.anchor, c])));
      })
      .catch(() => { /* the thread is additive; a failed load just shows none */ });
  }, [reviewId]);

  useEffect(load, [load]);

  const findings = useMemo(() => flatten(report), [report]);
  const files = useMemo(
    () => [...new Set(findings.map((f) => f.file).filter(Boolean) as string[])],
    [findings],
  );

  const visible = findings.filter((f) => {
    const st = state[f.anchor]?.status ?? 'open';
    if (statusFilter !== 'all' && st !== statusFilter) return false;
    if (levelFilter !== 'all' && f.level !== levelFilter) return false;
    if (fileFilter !== 'all' && f.file !== fileFilter) return false;
    return true;
  });

  const openCount = findings.filter((f) => (state[f.anchor]?.status ?? 'open') === 'open').length;

  /** Status changes are otherwise only visual; announce them. */
  function announce(msg: string) {
    if (liveRegion.current) liveRegion.current.textContent = msg;
  }

  async function patch(
    anchor: string,
    p: { status?: 'open' | 'resolved'; edited_text?: string; dismissed_fix?: boolean; applied_fix?: boolean },
    say?: string,
  ) {
    try {
      const next = await api.setCommentState(reviewId, anchor, p);
      setState((s) => ({ ...s, [anchor]: next }));
      if (say) announce(say);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update that comment.');
    }
  }

  async function ask(anchor: string | null, question: string, imageIds: number[] = []) {
    const q = question.trim();
    // A screenshot with no words is a real question in its own right.
    if (!q && imageIds.length === 0) return;
    setBusyAnchor(anchor ?? 'general');
    setError(null);
    announce('Thinking…');
    try {
      await api.askReview(reviewId, q, anchor, imageIds);
      load();
      announce('Reply ready.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not get an answer.');
      announce('That failed.');
    } finally {
      setBusyAnchor(null);
    }
  }

  const generalThread = turns.filter((t) => !t.anchor);

  return (
    <div className="review-report">
      <div ref={liveRegion} className="sr-only" role="status" aria-live="polite" />

      <div className={'readiness readiness-' + report.readiness}>
        <span className="readiness-dot" />
        {READINESS_LABEL[report.readiness]}
      </div>

      {report.summary && <p className="review-summary">{report.summary}</p>}

      {report.checklist.length > 0 && (
        <section className="review-section">
          <h3>Before you submit</h3>
          <ol className="review-checklist">
            {report.checklist.map((c, i) => <li key={i}>{c}</li>)}
          </ol>
        </section>
      )}

      {report.requirements.length > 0 && (
        <section className="review-section">
          <h3>Requirements</h3>
          <ul className="req-list">
            {report.requirements.map((r, i) => {
              const m = STATUS_META[r.status] ?? STATUS_META.unclear;
              return (
                <li key={i} className={m.cls}>
                  <span className="req-icon"><Icon name={m.icon} size={16} /></span>
                  <span>
                    <span className="req-text">{r.requirement}</span>
                    {r.note && <span className="req-note">{r.note}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {report.missing.length > 0 && (
        <section className="review-section">
          <h3>Missing</h3>
          <ul className="review-missing">
            {report.missing.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        </section>
      )}

      {findings.length > 0 && (
        <section className="review-section">
          <h3>Comments <span className="meta">{openCount} open</span></h3>

          <div className="comment-filters">
            <SegmentedControl
              ariaLabel="Filter comments by status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'open', label: 'Open' },
                { value: 'resolved', label: 'Resolved' },
                { value: 'all', label: 'All' },
              ]}
            />
            <label className="filter-select">
              <span className="meta">Severity</span>
              <select
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value as Severity | 'all')}
                aria-label="Filter comments by severity"
              >
                <option value="all">All</option>
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
                <option value="suggestion">Suggestion</option>
                <option value="info">Info</option>
              </select>
            </label>
            {files.length > 0 && (
              <label className="filter-select">
                <span className="meta">File</span>
                <select
                  value={fileFilter}
                  onChange={(e) => setFileFilter(e.target.value)}
                  aria-label="Filter comments by file"
                >
                  <option value="all">All files</option>
                  {files.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              </label>
            )}
          </div>

          {visible.length === 0 && (
            <p className="meta" style={{ marginTop: 12 }}>
              Nothing matches these filters{statusFilter === 'open' ? ' — everything here is resolved.' : '.'}
            </p>
          )}

          <ul className="comment-list">
            {visible.map((f) => {
              const st = state[f.anchor];
              const resolved = st?.status === 'resolved';
              const thread = turns.filter((t) => t.anchor === f.anchor);
              const meta = LEVEL_META[f.level] ?? LEVEL_META.info;
              return (
                <li key={f.anchor} className={'comment' + (resolved ? ' is-resolved' : '')}>
                  <div className="comment-top">
                    <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                    {f.file && <span className="comment-file mono">{f.file}</span>}
                    {resolved && <StatusPill tone="success">Resolved</StatusPill>}
                  </div>

                  {editing === f.anchor ? (
                    <div className="comment-edit">
                      <textarea
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        aria-label="Edit this comment"
                      />
                      <div className="comment-actions">
                        <button
                          className="btn"
                          onClick={async () => {
                            await patch(f.anchor, { edited_text: editText }, 'Comment updated.');
                            setEditing(null);
                          }}
                        >Save</button>
                        <button className="btn secondary" onClick={() => setEditing(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="comment-title">{st?.edited_text || f.title}</div>
                      {st?.edited_text && <span className="meta">edited by you</span>}
                      {f.detail && <p className="comment-detail">{f.detail}</p>}
                    </>
                  )}

                  {/* A concrete before/after — the reason "apply" exists. */}
                  {f.fix && !st?.dismissed_fix && (
                    <div className="fix-box">
                      <div className="fix-line fix-before">
                        <span className="fix-tag">Now</span><code>{f.fix.original}</code>
                      </div>
                      <div className="fix-line fix-after">
                        <span className="fix-tag">Suggested</span><code>{f.fix.replacement}</code>
                      </div>
                      <div className="comment-actions">
                        {st?.applied_fix ? (
                          <StatusPill tone="success">Applied</StatusPill>
                        ) : (
                          <button
                            className="btn"
                            disabled={!onApplyFix}
                            title={onApplyFix
                              ? 'Replace this text in your submission'
                              : 'Open the latest review to apply fixes'}
                            onClick={async () => {
                              const ok = onApplyFix?.(f.fix!.original, f.fix!.replacement);
                              if (ok) await patch(f.anchor, { applied_fix: true }, 'Fix applied to your work.');
                              else setError('Could not find that exact text in your submission — it may have changed since the review ran.');
                            }}
                          >Apply fix</button>
                        )}
                        <button
                          className="btn secondary"
                          onClick={() => patch(f.anchor, { dismissed_fix: true }, 'Suggestion dismissed.')}
                        >Dismiss</button>
                      </div>
                    </div>
                  )}

                  <div className="comment-actions">
                    <button
                      className="btn secondary"
                      onClick={() => setOpenThread(openThread === f.anchor ? null : f.anchor)}
                      aria-expanded={openThread === f.anchor}
                    >
                      <Icon name={openThread === f.anchor ? 'chevron-down' : 'chevron-right'} size={16} />
                      {thread.length > 0
                        ? `Discussion (${thread.filter((t) => t.role === 'user').length})`
                        : 'Ask about this'}
                    </button>
                    <button
                      className="btn secondary"
                      onClick={() => { setEditing(f.anchor); setEditText(st?.edited_text || f.title); }}
                    >Edit</button>
                    <button
                      className="btn secondary"
                      onClick={() => patch(
                        f.anchor,
                        { status: resolved ? 'open' : 'resolved' },
                        resolved ? 'Comment reopened.' : 'Comment resolved.',
                      )}
                    >{resolved ? 'Reopen' : 'Resolve'}</button>
                  </div>

                  {openThread === f.anchor && (
                    <div className="comment-thread">
                      {thread.map((t) => (
                        <div key={t.id} className={'turn turn-' + t.role}>
                          <span className="turn-who">{t.role === 'user' ? 'You' : 'Reviewer'}</span>
                          <p>{t.text}</p>
                          <TurnAttachments turn={t} />
                        </div>
                      ))}
                      {busyAnchor === f.anchor && <p className="meta">Thinking…</p>}
                      <QuickAsk
                        busy={busyAnchor === f.anchor}
                        onAsk={(q, imageIds) => ask(f.anchor, q, imageIds)}
                        suggestions={['Why is this a problem?', 'Explain this change', 'How do I fix it?']}
                        placeholder="Ask about this comment, or paste a screenshot…"
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <BankMistakes reviewId={reviewId} />

      <section className="review-section">
        <h3>Ask the reviewer</h3>
        <p className="meta" style={{ marginBottom: 8 }}>
          Questions about the whole submission. It keeps the assignment, your work and
          this conversation in mind as you move between files.
        </p>
        <div className="comment-thread">
          {generalThread.map((t) => (
            <div key={t.id} className={'turn turn-' + t.role}>
              <span className="turn-who">{t.role === 'user' ? 'You' : 'Reviewer'}</span>
              <p>{t.text}</p>
              <TurnAttachments turn={t} />
            </div>
          ))}
          {busyAnchor === 'general' && <p className="meta">Thinking…</p>}
          <QuickAsk
            busy={busyAnchor !== null}
            onAsk={(q, imageIds) => ask(null, q, imageIds)}
            placeholder="Ask about your work, or paste a screenshot…"
          />
        </div>
      </section>

      {error && <div className="inline-notice tone-danger" style={{ marginTop: 12 }}>{error}</div>}
    </div>
  );
}

/**
 * Turning this review's findings into scheduled practice.
 *
 * The review is the sharpest evidence of misconception the app produces, and
 * until now it was read once and forgotten. These candidates are extracted on
 * demand and filed only when the student picks them: an auto-filled mistake
 * bank becomes noise, and a bank you ignore teaches nothing.
 */
function BankMistakes({ reviewId }: { reviewId: number }) {
  const [suggestions, setSuggestions] = useState<MistakeSuggestion[] | null>(null);
  const [filed, setFiled] = useState<Mistake[]>([]);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justFiled, setJustFiled] = useState(0);

  // Only the already-filed list is fetched up front. Extracting candidates
  // costs a model call, so it waits for the student to ask.
  useEffect(() => {
    let stale = false;
    api.reviewMistakes(reviewId)
      .then((r) => {
        if (stale) return;
        setFiled(r.filed);
        // A cached result comes back immediately; an empty one may just mean
        // "not extracted yet", which the button below resolves.
        if (r.suggestions.length > 0) setSuggestions(r.suggestions);
      })
      .catch(() => { /* the panel simply offers the button instead */ });
    return () => { stale = true; };
  }, [reviewId]);

  async function findMistakes() {
    setLoading(true);
    setError(null);
    try {
      const r = await api.reviewMistakes(reviewId);
      setFiled(r.filed);
      setSuggestions(r.suggestions);
      // Pre-tick everything: the extractor is already told to be selective,
      // so the common action is "yes, all of these".
      setChosen(new Set(r.suggestions.map((_, i) => i)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the review for mistakes.');
    } finally {
      setLoading(false);
    }
  }

  async function fileChosen() {
    if (!suggestions) return;
    const items = suggestions.filter((_, i) => chosen.has(i));
    if (items.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api.fileReviewMistakes(reviewId, items);
      setFiled((f) => [...f, ...r.created]);
      setJustFiled(r.created.length);
      setSuggestions(null);
      setChosen(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add those.');
    } finally {
      setSaving(false);
    }
  }

  const alreadyFiled = filed.length > 0;

  return (
    <section className="review-section">
      <h3>Practise this later</h3>
      <p className="meta" style={{ marginBottom: 10 }}>
        Turn what this review found into questions that come back in a few days, and again
        weeks later — instead of a correction you read once.
      </p>

      {alreadyFiled && (
        <div className="grouped-list" style={{ marginBottom: 12 }}>
          {filed.map((m) => (
            <div className="list-row" key={m.id}>
              <div>
                <div className="list-title">{m.summary}</div>
                <div className="meta">
                  {m.concept_name || 'No concept'}
                  {m.times_seen > 1 && ` · seen ${m.times_seen} times`}
                  {m.resolved ? ' · resolved' : ' · in the Mistake Bank'}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {justFiled > 0 && (
        <div className="inline-notice tone-accent" style={{ marginBottom: 12 }}>
          Added {justFiled} to the Mistake Bank. {justFiled === 1 ? 'It' : 'They'} will come back
          in your next practice sessions.
        </div>
      )}

      {suggestions === null && (
        <button className="btn secondary" onClick={findMistakes} disabled={loading}>
          <Icon name="sparkles" size={16} />
          {loading ? 'Reading the review…' : alreadyFiled ? 'Look for more' : 'Find what to practise'}
        </button>
      )}

      {suggestions !== null && suggestions.length === 0 && (
        <p className="meta">
          Nothing here is worth banking — this review found wording and presentation points
          rather than misconceptions.
        </p>
      )}

      {suggestions !== null && suggestions.length > 0 && (
        <>
          <div className="grouped-list">
            {suggestions.map((s, i) => (
              <label className="list-row bank-row" key={`${s.concept}-${i}`}>
                <input
                  type="checkbox"
                  checked={chosen.has(i)}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(i); else next.delete(i);
                    setChosen(next);
                  }}
                />
                <div>
                  <div className="list-title">{s.summary}</div>
                  <div className="meta">{s.concept}</div>
                  {s.detail && <p className="bank-detail">{s.detail}</p>}
                </div>
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
            <button className="btn" onClick={fileChosen} disabled={saving || chosen.size === 0}>
              {saving ? 'Adding…' : `Add ${chosen.size} to Mistake Bank`}
            </button>
            <button className="btn secondary" onClick={() => { setSuggestions(null); setChosen(new Set()); }}>
              Not now
            </button>
          </div>
        </>
      )}

      {error && <div className="inline-notice tone-danger" style={{ marginTop: 10 }}>{error}</div>}
    </section>
  );
}

/**
 * Free-text box, one-tap common questions, and screenshots.
 *
 * Attaching a picture matters most here, not on the original submission: the
 * reviewer has just said something is missing or wrong, and the fastest honest
 * answer is often "here's the actual code" — pasted straight from a snip.
 */
function QuickAsk({
  onAsk, busy, suggestions = [], placeholder,
}: {
  onAsk: (q: string, imageIds: number[]) => void;
  busy: boolean;
  suggestions?: string[];
  placeholder: string;
}) {
  const [text, setText] = useState('');
  const [shots, setShots] = useState<StudyImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  async function attach(files: File[]) {
    const usable = files.filter(isAttachment);
    if (usable.length === 0) return;
    setAttachError(null);
    setUploading(true);
    const next = [...shots];
    for (const file of usable) {
      if (next.length >= MAX_ATTACHMENTS) {
        setAttachError(`Only ${MAX_ATTACHMENTS} attachments per question.`);
        break;
      }
      try {
        const img = await api.uploadImage(file, { caption: file.name, filename: file.name });
        next.push(img);
      } catch (e) {
        setAttachError(e instanceof Error ? e.message : `Could not add ${file.name}.`);
      }
    }
    setShots(next);
    setUploading(false);
  }

  function submit(q: string) {
    if (!q.trim() && shots.length === 0) return;
    onAsk(q, shots.map((s) => s.id));
    setText('');
    setShots([]);
    setAttachError(null);
  }

  return (
    <>
      {suggestions.length > 0 && (
        <div className="quick-asks">
          {suggestions.map((s) => (
            <button key={s} className="quick-ask" disabled={busy} onClick={() => submit(s)}>{s}</button>
          ))}
        </div>
      )}

      {shots.length > 0 && (
        <div className="attach-strip" style={{ margin: '8px 0' }}>
          {shots.map((img, i) => (
            <div className="attach-item" key={img.id}>
              {img.mime_type === PDF_TYPE
                ? <span className="attach-doc">PDF</span>
                : <img src={api.imageUrl(img.id)} alt={img.caption || 'Attached screenshot'} />}
              <span className="attach-name" title={img.caption || img.file_name}>
                {i + 1}. {img.caption || img.file_name}
              </span>
              <button
                className="attach-remove"
                onClick={() => setShots(shots.filter((s) => s.id !== img.id))}
                aria-label={`Remove ${img.caption || 'attachment'} from this question`}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
      {uploading && <p className="meta">Adding screenshot…</p>}
      {attachError && <p className="meta" style={{ color: 'var(--danger)' }}>{attachError}</p>}

      <form
        className="ask-row"
        onSubmit={(e) => { e.preventDefault(); submit(text); }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files].filter(isAttachment);
          if (files.length === 0) return;
          e.preventDefault();
          void attach(files);
        }}
      >
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          // Win+Shift+S then Ctrl+V lands here, which is the whole point.
          onPaste={(e) => {
            const files = [...e.clipboardData.items]
              .filter((i) => i.kind === 'file')
              .map((i) => i.getAsFile())
              .filter((f): f is File => f !== null && isAttachment(f));
            if (files.length === 0) return;
            e.preventDefault();
            void attach(files);
          }}
          placeholder={placeholder}
          aria-label={placeholder}
        />
        <button
          type="button"
          className="icon-btn"
          onClick={() => picker.current?.click()}
          disabled={busy || uploading}
          title="Attach a screenshot or PDF"
          aria-label="Attach a screenshot or PDF"
        >
          <Icon name="image" size={16} />
        </button>
        <input
          ref={picker} type="file" multiple style={{ display: 'none' }}
          accept={[...IMAGE_TYPES, PDF_TYPE].join(',')}
          onChange={(e) => { void attach([...(e.target.files || [])]); e.target.value = ''; }}
        />
        <button className="btn" type="submit" disabled={busy || (!text.trim() && shots.length === 0)}>
          Ask
        </button>
      </form>
    </>
  );
}

/** The screenshots a past turn was sent, so the thread reads back correctly. */
function TurnAttachments({ turn }: { turn: ReviewChatTurn }) {
  const ids = useMemo(() => {
    if (!turn.image_ids) return [];
    try {
      const raw = JSON.parse(turn.image_ids) as unknown[];
      return Array.isArray(raw) ? raw.map(Number).filter(Number.isInteger) : [];
    } catch {
      return [];
    }
  }, [turn.image_ids]);
  if (ids.length === 0) return null;
  return (
    <div className="turn-shots">
      {ids.map((id) => (
        <a key={id} href={api.imageUrl(id)} target="_blank" rel="noopener">
          <img src={api.imageUrl(id)} alt="Attachment sent with this question" />
        </a>
      ))}
    </div>
  );
}
