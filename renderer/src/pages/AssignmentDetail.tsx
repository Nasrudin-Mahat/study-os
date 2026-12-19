import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  api, type AssignmentReview, type Course, type ReviewReport, type StudyImage, type TaskDetail,
} from '../lib/api';
import { courseMeta } from '../lib/courseMeta';
import { IMAGE_TYPES, MAX_ATTACHMENTS, PDF_TYPE, isAttachment } from '../lib/attachments';
import Icon from '../components/Icon';
import ReviewReportView from '../components/ReviewReportView';

type Tab = 'instructions' | 'work' | 'review' | 'history';

function parseReport(json: string | null): ReviewReport | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json);
    if (!raw || typeof raw !== 'object') return null;
    // The server normalizes before saving, but a row written by an older
    // build could still be missing arrays — never let that blank the page.
    return {
      readiness: raw.readiness || 'needs-work',
      summary: typeof raw.summary === 'string' ? raw.summary : '',
      requirements: Array.isArray(raw.requirements) ? raw.requirements : [],
      correctness: Array.isArray(raw.correctness) ? raw.correctness : [],
      language: Array.isArray(raw.language) ? raw.language : [],
      structure: Array.isArray(raw.structure) ? raw.structure : [],
      missing: Array.isArray(raw.missing) ? raw.missing : [],
      checklist: Array.isArray(raw.checklist) ? raw.checklist : [],
    };
  } catch {
    return null;
  }
}

/**
 * Source files the review can read. Everything here is plain text, which is
 * why they can be inlined client-side instead of uploaded — the reviewer
 * needs the code, not the file.
 */
const CODE_EXTENSIONS = [
  'py', 'c', 'h', 'cpp', 'hpp', 'cc', 'java', 'js', 'ts', 'jsx', 'tsx',
  'sql', 'r', 'm', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'scala',
  'sh', 'ps1', 'bat', 'asm', 's', 'v', 'vhd', 'vhdl', 'ino',
  'txt', 'md', 'csv', 'json', 'xml', 'yaml', 'yml', 'html', 'css', 'tex',
];


const ACCEPT_LABEL = 'Source and text files, screenshots (PNG, JPEG, WebP) or PDFs';

/** Fence language hint, so the reviewer reads it as the right language. */
const LANG_BY_EXT: Record<string, string> = {
  py: 'python', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp',
  java: 'java', js: 'javascript', ts: 'typescript', jsx: 'jsx', tsx: 'tsx',
  sql: 'sql', cs: 'csharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php',
  swift: 'swift', kt: 'kotlin', sh: 'bash', ps1: 'powershell',
  vhd: 'vhdl', vhdl: 'vhdl', v: 'verilog', ino: 'cpp', asm: 'asm',
  json: 'json', xml: 'xml', yaml: 'yaml', yml: 'yaml',
  html: 'html', css: 'css', md: 'markdown', tex: 'latex',
};

// A whole submission goes into one prompt, so a runaway file has to be
// stopped here rather than failing later as an opaque model error.
const MAX_FILE_BYTES = 200 * 1024;
const MAX_TOTAL_CHARS = 400_000;

function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

/**
 * readAsText happily "decodes" a binary file into NULs and replacement
 * characters, so check a sample rather than trusting the extension alone — a
 * .docx renamed to .txt would otherwise be sent to the model as gibberish.
 */
function looksBinary(text: string): boolean {
  const sample = text.slice(0, 2000);
  let replacements = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;         // NUL — definitely not source code
    if (code === 0xfffd) replacements++; // U+FFFD replacement character
  }
  return replacements > 8;
}

export default function AssignmentDetail() {
  const { id } = useParams<{ id: string }>();
  const taskId = Number(id);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [task, setTask] = useState<TaskDetail | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [tab, setTab] = useState<Tab>('instructions');

  const [instructions, setInstructions] = useState('');
  const [rubric, setRubric] = useState('');
  const [submission, setSubmission] = useState('');
  const [showRubric, setShowRubric] = useState(false);

  const [reviewId, setReviewId] = useState<number | null>(null);
  const [review, setReview] = useState<AssignmentReview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  // Dropped-in code files.
  const [dropping, setDropping] = useState(false);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  // Screenshots and PDFs attached to this attempt.
  const [attachments, setAttachments] = useState<StudyImage[]>([]);
  const [uploading, setUploading] = useState(false);
  // A past review's attachments are a fixed record of what that attempt was
  // shown, so they are held separately from the editable draft — opening a
  // review from History must not disturb the work in progress.
  const [pastAttachments, setPastAttachments] = useState<StudyImage[]>([]);
  const [viewingPast, setViewingPast] = useState(false);

  const load = useCallback(() => {
    if (!Number.isFinite(taskId)) { setNotFound(true); return; }
    api.task(taskId)
      .then((t) => {
        setTask(t);
        setInstructions((prev) => (prev ? prev : t.instructions || ''));
        setRubric((prev) => (prev ? prev : t.rubric || ''));
        if (t.rubric) setShowRubric(true);
      })
      .catch(() => setNotFound(true));
  }, [taskId]);

  useEffect(() => {
    api.courses().then(setCourses).catch(() => setCourses([]));
    load();
  }, [load]);

  // Draft submission is per-assignment and deliberately local: it's unfinished
  // work-in-progress, and syncing half-written answers to the DB on every
  // keystroke isn't worth it. It survives navigation, which is the real need.
  const draftKey = `studyos.submission.${taskId}`;
  useEffect(() => {
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) setSubmission(saved);
    } catch { /* storage unavailable */ }
  }, [draftKey]);
  // Attachments are already stored server-side, so the draft only has to
  // remember which ones belong to this unsent attempt. Any that were deleted
  // in the meantime simply drop out on reload.
  const attachKey = `studyos.attachments.${taskId}`;
  useEffect(() => {
    let stale = false;
    let ids: number[] = [];
    try {
      const saved = localStorage.getItem(attachKey);
      if (saved) ids = (JSON.parse(saved) as unknown[]).map(Number).filter(Number.isInteger);
    } catch { /* unreadable draft is the same as no draft */ }
    if (ids.length === 0) return;
    void Promise.all(ids.map((i) => api.image(i).catch(() => null)))
      .then((rows) => {
        if (!stale) setAttachments(rows.filter((r): r is StudyImage => r !== null));
      });
    return () => { stale = true; };
  }, [attachKey]);

  function rememberAttachments(next: StudyImage[]) {
    setAttachments(next);
    try { localStorage.setItem(attachKey, JSON.stringify(next.map((a) => a.id))); } catch { /* non-fatal */ }
  }

  // Search links straight to one review (?review=12). Opened once per id, the
  // same guard the note editor needed — without it, every refresh would drag
  // you back out of whatever you had navigated to since.
  const openedFromUrl = useRef<number | null>(null);
  useEffect(() => {
    const wanted = Number(searchParams.get('review'));
    if (!Number.isInteger(wanted) || wanted <= 0) return;
    if (openedFromUrl.current === wanted) return;
    openedFromUrl.current = wanted;
    void openPastReview(wanted);
    // openPastReview is stable for a given task and re-running on its identity
    // would reopen the review on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function onSubmissionChange(v: string) {
    setSubmission(v);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      try { localStorage.setItem(draftKey, v); } catch { /* non-fatal */ }
    }, 400);
  }

  // Poll while a review is running.
  useEffect(() => {
    if (reviewId === null) return;
    let stop = false;
    const tick = async () => {
      const r = await api.review(reviewId).catch(() => null);
      if (stop || !r) return;
      setReview(r);
      if (r.state === 'generating') return;
      setReviewing(false);
      load();
    };
    void tick();
    const interval = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(interval); };
  }, [reviewId, load]);

  const report = useMemo(
    () => (review && review.state === 'done' ? parseReport(review.report) : null),
    [review],
  );

  const course = task ? courses.find((c) => c.id === task.course_id) : undefined;
  const meta = task?.course_id ? courseMeta(task.course_id) : null;

  async function saveField(patch: { instructions?: string; rubric?: string }) {
    if (!task) return;
    try {
      await api.updateTask(task.id, patch);
      setSavedNote('Saved.');
      setTimeout(() => setSavedNote(null), 2000);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    }
  }

  /**
   * Reads code files and appends them to the submission as labelled, fenced
   * blocks. Inlining rather than uploading keeps the whole feature
   * client-side, and means the reviewer sees the filename and language —
   * which is most of what makes feedback on code useful.
   */
  async function addFiles(files: File[]) {
    if (!files.length) return;
    setFileError(null);
    setFileNote(null);

    const added: string[] = [];
    const skipped: string[] = [];
    let text = submission;

    // Screenshots and PDFs go up to the server so the reviewer can be shown
    // the actual picture; everything else is inlined as text below.
    const pictures = files.filter(isAttachment);
    const rest = files.filter((f) => !isAttachment(f));
    if (pictures.length) {
      await uploadAttachments(pictures, added, skipped);
    }

    for (const file of rest) {
      const ext = extensionOf(file.name);
      if (!CODE_EXTENSIONS.includes(ext)) {
        skipped.push(`${file.name} (unsupported type)`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        skipped.push(`${file.name} (${Math.round(file.size / 1024)} KB — over the 200 KB limit)`);
        continue;
      }
      let content: string;
      try {
        content = await file.text();
      } catch {
        skipped.push(`${file.name} (could not be read)`);
        continue;
      }
      if (looksBinary(content)) {
        skipped.push(`${file.name} (looks like a binary file, not source)`);
        continue;
      }
      if (text.length + content.length > MAX_TOTAL_CHARS) {
        skipped.push(`${file.name} (submission would get too long to review)`);
        continue;
      }
      const lang = LANG_BY_EXT[ext] || '';
      const fence = '```';
      const block = `\n\n--- file: ${file.name} ---\n${fence}${lang}\n${content.replace(/\s+$/, '')}\n${fence}\n`;
      text = text.replace(/\s+$/, '') + block;
      added.push(file.name);
    }

    if (text !== submission) {
      setSubmission(text);
      onSubmissionChange(text);
    }
    if (added.length) setFileNote(`Added ${added.join(', ')}.`);
    if (skipped.length) setFileError(`Skipped ${skipped.join('; ')}.`);
  }

  /**
   * Uploads screenshots and PDFs and attaches them to this attempt.
   *
   * The student's own filename is stored as the caption because the name on
   * disk is randomised — and "Attachment 2: er-diagram.png" is what makes a
   * review comment findable.
   */
  async function uploadAttachments(files: File[], added: string[], skipped: string[]) {
    setUploading(true);
    const next = [...attachments];
    try {
      for (const file of files) {
        if (next.length >= MAX_ATTACHMENTS) {
          skipped.push(`${file.name} (only ${MAX_ATTACHMENTS} attachments per review)`);
          continue;
        }
        try {
          const img = await api.uploadImage(file, {
            courseId: task?.course_id ?? null,
            caption: file.name,
            filename: file.name,
          });
          next.push(img);
          added.push(file.name);
        } catch (err) {
          skipped.push(`${file.name} (${err instanceof Error ? err.message : 'upload failed'})`);
        }
      }
      rememberAttachments(next);
    } finally {
      setUploading(false);
    }
  }

  /**
   * Detaches an attachment from the next review without deleting the file.
   *
   * A review stores the ids it was shown, so deleting the image here would
   * silently break the thumbnails on every past review that used it. Removing
   * it from *this* attempt is what the student is asking for; clearing out the
   * stored file belongs in the course's image gallery.
   */
  function removeAttachment(img: StudyImage) {
    rememberAttachments(attachments.filter((a) => a.id !== img.id));
  }

  /**
   * Applies a suggested fix by replacing the exact original text in the
   * submission. Returns false when the text is no longer there — the student
   * may have edited it since the review ran, and silently doing nothing (or
   * worse, appending) would be far more confusing than saying so.
   */
  function applyFix(original: string, replacement: string): boolean {
    if (!original || !submission.includes(original)) return false;
    const next = submission.replace(original, replacement);
    setSubmission(next);
    onSubmissionChange(next);
    return true;
  }

  function onDropFiles(e: React.DragEvent) {
    e.preventDefault();
    setDropping(false);
    addFiles([...e.dataTransfer.files]);
  }

  async function runReview() {
    if (!task || !canReview) return;
    setError(null);
    setReviewing(true);
    setReview(null);
    setViewingPast(false);
    setTab('review');
    try {
      const r = await api.createReview(
        task.id, submission, instructions || undefined, rubric || undefined,
        attachments.map((a) => a.id),
      );
      setReviewId(r.id);
    } catch (err) {
      setReviewing(false);
      setError(err instanceof Error ? err.message : 'Could not start the review.');
    }
  }

  async function openPastReview(rid: number) {
    setTab('review');
    setReviewId(rid);
    const r = await api.review(rid).catch(() => null);
    if (!r) return;
    setReview(r);
    setSubmission(r.submission);
    // Show the attachments that attempt was actually shown, not whatever is
    // attached now — otherwise a comment about "Attachment 2" points at the
    // wrong picture.
    setViewingPast(true);
    let ids: number[] = [];
    try {
      if (r.image_ids) ids = (JSON.parse(r.image_ids) as unknown[]).map(Number).filter(Number.isInteger);
    } catch { /* an unreadable list just means no thumbnails */ }
    const rows = await Promise.all(ids.map((i) => api.image(i).catch(() => null)));
    setPastAttachments(rows.filter((x): x is StudyImage => x !== null));
  }

  async function toggleDone() {
    if (!task) return;
    await api.toggleTask(task.id, !task.done).catch(() => {});
    load();
  }

  if (notFound) {
    return (
      <div>
        <h1 className="page-title">Assignment not found</h1>
        <p className="page-sub">It may have been deleted.</p>
        <Link className="btn" to="/assignments">Back to Assignments</Link>
      </div>
    );
  }
  if (!task) return <p className="empty">Loading…</p>;

  // Screenshots alone are a real submission — a photographed derivation or a
  // hand-drawn diagram needs no accompanying prose.
  const canReview = submission.trim().length > 0 || attachments.length > 0;

  return (
    <div className="assignment-detail">
      <Link to="/assignments" className="back-link">
        <Icon name="chevron-left" size={16} /> Assignments
      </Link>

      <div className="detail-head">
        <div>
          <div className="detail-course">
            {meta && <span style={{ color: meta.accent }}><Icon name={meta.icon} size={16} /></span>}
            <span>{course ? `${course.name} · ${course.code}` : 'No course'}</span>
          </div>
          <h1 className="page-title" style={{ marginBottom: 6 }}>{task.title}</h1>
          <p className="meta">
            {task.due_date ? `Due ${task.due_date}` : 'No due date'}
            {task.done && task.completed_at ? ` · Completed ${task.completed_at.slice(0, 10)}` : ''}
          </p>
        </div>
        <div className="detail-actions">
          <button className="btn" onClick={runReview} disabled={!canReview || reviewing}>
            <Icon name="sparkles" size={16} /> {reviewing ? 'Reviewing…' : 'Review my work'}
          </button>
          <button className="btn secondary" onClick={toggleDone}>
            {task.done ? 'Reopen' : 'Mark completed'}
          </button>
        </div>
      </div>

      {task.source_url && (
        <a className="source-link" href={task.source_url} target="_blank" rel="noopener noreferrer">
          <Icon name="link" size={16} />
          Source: {task.sourceInfo?.label || task.source}
        </a>
      )}

      {error && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginTop: 12 }}>{error}</p>}

      {/* A quiet local tab bar: this page already has a strong title and a
          primary action, so the tabs should not compete with either. */}
      <div className="local-tabs" role="tablist" aria-label="Assignment sections">
        {([
          { key: 'instructions', label: 'Instructions' },
          { key: 'work', label: 'My work' },
          { key: 'review', label: 'Review' },
          { key: 'history', label: 'History', count: task.reviews.length },
        ] as const).map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={'local-tab' + (tab === t.key ? ' is-active' : '')}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {'count' in t && t.count > 0 && <span className="segment-count">{t.count}</span>}
          </button>
        ))}
      </div>

      {tab === 'instructions' && (
        <div className="tab-body">
          <p className="meta" style={{ marginBottom: 10 }}>
            What the lecturer actually asked for. The review compares your work against this — without it,
            it can only check your writing, not whether you answered the question.
          </p>
          <div className="field">
            <textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Paste the assignment text here, or the task description from the course page…"
              style={{ minHeight: 220 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              className="btn secondary"
              onClick={() => saveField({ instructions })}
              disabled={instructions === (task.instructions || '')}
            >
              Save instructions
            </button>
            {!showRubric && (
              <button className="btn secondary" onClick={() => setShowRubric(true)}>+ Add rubric</button>
            )}
            {savedNote && <span className="meta">{savedNote}</span>}
          </div>

          {showRubric && (
            <div style={{ marginTop: 20 }}>
              <div className="field">
                <label htmlFor="rubric">Grading rubric (optional)</label>
                <textarea
                  id="rubric" value={rubric} onChange={(e) => setRubric(e.target.value)}
                  placeholder="Paste the marking criteria if the lecturer published them…"
                  style={{ minHeight: 140 }}
                />
              </div>
              <button
                className="btn secondary"
                onClick={() => saveField({ rubric })}
                disabled={rubric === (task.rubric || '')}
              >
                Save rubric
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'work' && (
        <div className="tab-body">
          <p className="meta" style={{ marginBottom: 10 }}>
            Paste your answer, or drop in code files and screenshots. Everything stays on this
            machine and is only sent when you run a review.
          </p>

          {/* Two kinds of drop, one target. Code files are read in the browser
              and inlined as text; screenshots and PDFs are uploaded, because
              the reviewer has to be shown the actual picture. */}
          <div
            className={'code-drop' + (dropping ? ' is-dragging' : '')}
            onDragOver={(e) => { e.preventDefault(); setDropping(true); }}
            onDragLeave={() => setDropping(false)}
            onDrop={onDropFiles}
          >
            <Icon name="document-text" size={20} />
            <span>
              Drop code files or screenshots here, or <button className="link-button" onClick={() => codeInput.current?.click()}>browse</button>
            </span>
            <span className="meta">{ACCEPT_LABEL}</span>
          </div>
          <input
            ref={codeInput} type="file" multiple style={{ display: 'none' }}
            accept={[...CODE_EXTENSIONS.map((e) => `.${e}`), ...IMAGE_TYPES, PDF_TYPE].join(',')}
            onChange={(e) => { addFiles([...(e.target.files || [])]); e.target.value = ''; }}
          />

          {uploading && <div className="inline-notice tone-accent" style={{ marginTop: 10 }}>Adding screenshots…</div>}
          {attachments.length > 0 && (
            <div className="attach-strip" style={{ marginTop: 10 }}>
              {attachments.map((img, i) => (
                <div className="attach-item" key={img.id}>
                  {img.mime_type === PDF_TYPE
                    ? <span className="attach-doc">PDF</span>
                    : <img src={api.imageUrl(img.id)} alt={img.caption || 'Attached screenshot'} />}
                  <span className="attach-name" title={img.caption || img.file_name}>
                    {i + 1}. {img.caption || img.file_name}
                  </span>
                  <button
                    className="attach-remove"
                    onClick={() => removeAttachment(img)}
                    aria-label={`Remove ${img.caption || 'attachment'} from this review`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          {fileNote && <div className="inline-notice tone-accent" style={{ marginTop: 10 }}>{fileNote}</div>}
          {fileError && <div className="inline-notice tone-danger" style={{ marginTop: 10 }}>{fileError}</div>}

          <div className="field" style={{ marginTop: 12 }}>
            <textarea
              value={submission}
              onChange={(e) => onSubmissionChange(e.target.value)}
              // Win+Shift+S then Ctrl+V is how a screenshot actually gets
              // taken on this machine, so paste has to attach it rather than
              // dropping a useless filename into the text.
              onPaste={(e) => {
                const files = [...e.clipboardData.items]
                  .filter((i) => i.kind === 'file')
                  .map((i) => i.getAsFile())
                  .filter((f): f is File => f !== null && isAttachment(f));
                if (files.length === 0) return; // ordinary text paste
                e.preventDefault();
                void addFiles(files);
              }}
              placeholder="Paste your assignment answer, code, or explanation… or press Ctrl+V to add a screenshot"
              style={{ minHeight: 320 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className="btn" onClick={runReview} disabled={!canReview || reviewing}>
              <Icon name="sparkles" size={16} /> {reviewing ? 'Reviewing…' : 'Review my work'}
            </button>
            <span className="meta">
              {submission.trim().length.toLocaleString()} characters
              {attachments.length > 0 && ` · ${attachments.length} attachment${attachments.length === 1 ? '' : 's'}`}
            </span>
          </div>
        </div>
      )}

      {tab === 'review' && (
        <div className="tab-body">
          {!review && !reviewing && (
            <p className="empty">
              Add your work under “My work”, then run a review to check it against the assignment.
            </p>
          )}
          {reviewing && review?.state !== 'done' && (
            <p className="meta">
              <span className="status-dot" style={{ background: 'var(--warn)' }} />
              Comparing your work against the assignment…
            </p>
          )}
          {review?.state === 'error' && (
            <p style={{ color: 'var(--danger)', fontSize: '0.85rem' }}>{review.error}</p>
          )}
          {review?.state === 'done' && !report && (
            <p style={{ color: 'var(--danger)', fontSize: '0.85rem' }}>
              That review couldn't be read. Try running it again.
            </p>
          )}
          {/* What this attempt was actually shown, so a comment naming
              "Attachment 2" can be matched to a picture. */}
          {viewingPast && pastAttachments.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <p className="meta" style={{ marginBottom: 6 }}>Reviewed with these attachments:</p>
              <div className="attach-strip">
                {pastAttachments.map((img, i) => (
                  <a
                    className="attach-item" key={img.id}
                    href={api.imageUrl(img.id)} target="_blank" rel="noopener"
                  >
                    {img.mime_type === PDF_TYPE
                      ? <span className="attach-doc">PDF</span>
                      : <img src={api.imageUrl(img.id)} alt={img.caption || 'Reviewed screenshot'} />}
                    <span className="attach-name" title={img.caption || img.file_name}>
                      {i + 1}. {img.caption || img.file_name}
                    </span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {report && reviewId !== null && (
            <ReviewReportView
              report={report}
              reviewId={reviewId}
              onApplyFix={applyFix}
            />
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="tab-body">
          {task.reviews.length === 0 && <p className="empty">No reviews yet.</p>}
          {task.reviews.map((r) => (
            <button className="review-history-row" key={r.id} onClick={() => openPastReview(r.id)}>
              <span className={'readiness-dot readiness-' + (r.readiness || 'needs-work')} />
              <span>
                <span className="rh-date">{new Date(r.created_at + 'Z').toLocaleString()}</span>
                <span className="rh-state">
                  {r.state === 'done'
                    ? (r.readiness === 'ready' ? 'Ready to submit'
                      : r.readiness === 'minor' ? 'Minor changes' : 'Needs work')
                    : r.state === 'error' ? 'Failed' : 'Running…'}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Destructive action lives at the very bottom, visually separated from
          everything else on the page. */}
      {task.source === 'manual' && (
        <div className="danger-zone">
          <div>
            <div className="danger-zone-title">Delete this assignment</div>
            <span className="meta">You added this one by hand, so it can be removed. This cannot be undone.</span>
          </div>
          <button
            className="btn secondary danger-text"
            onClick={async () => {
              await api.deleteTask(task.id).catch(() => {});
              navigate('/assignments');
            }}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}
