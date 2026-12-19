const BASE = 'http://localhost:4310/api';

/** Error carrying the HTTP status, so callers can treat 404/409 specifically. */
export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * On a cold launch the window paints before the spawned backend has finished
 * starting, so the very first requests fail with a transport error. Without
 * this the packaged app showed "backend not reachable" and empty lists
 * permanently, because nothing ever refetched. Retry only unreachable-backend
 * failures, and only for reads — a failed POST must not be replayed.
 */
const COLD_START_RETRIES = 12;
const COLD_START_DELAY_MS = 600;

function isRetryableRead(init?: RequestInit): boolean {
  const method = (init?.method || 'GET').toUpperCase();
  return method === 'GET';
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  let attempt = 0;
  for (;;) {
    try {
      res = await fetch(`${BASE}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          // Identifies this renderer to the local backend. Absent when
          // running in a plain browser against the dev server, which the
          // backend allows by origin instead.
          ...(window.studyOS?.apiToken ? { 'x-study-os-token': window.studyOS.apiToken } : {}),
          ...(init?.headers || {}),
        },
      });
      break;
    } catch {
      // fetch only rejects on a transport failure, which here means the local
      // backend isn't up yet (or has stopped).
      if (isRetryableRead(init) && attempt < COLD_START_RETRIES) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, COLD_START_DELAY_MS));
        continue;
      }
      throw new ApiError('Cannot reach the local Study OS backend. Is the app still running?', 0);
    }
  }

  if (!res.ok) {
    const body: Record<string, unknown> = await res.json().catch(() => ({}));
    // Routes reporting a machine-readable reason put the human-readable text
    // in `message` (e.g. the no_api_key case); prefer it when present.
    const message =
      (typeof body.message === 'string' && body.message) ||
      (typeof body.error === 'string' && body.error) ||
      `Request failed: ${res.status}`;
    throw new ApiError(message, res.status, typeof body.error === 'string' ? body.error : undefined);
  }

  if (res.status === 204) return undefined as T;
  return res.json();
}

export interface Course {
  id: string;
  code: string;
  name: string;
  focus_area: string | null;
  current_topic: string | null;
  next_topic: string | null;
  /** Where the topics were last read from, and when. */
  topics_source: string | null;
  topics_updated_at: string | null;
  topics_week: number | null;
  in_focus: number;
  sort_order: number;
  /** ISO date. Drives the exam countdown and the oblig-approval warning. */
  exam_date: string | null;
  exam_kind: string | null;
  exam_note: string | null;
}

/**
 * A USN oblig is not finished when it is handed in — it is submitted, then
 * approved or rejected. Only `approved` counts as done.
 */
export type TaskStatus = 'todo' | 'submitted' | 'approved' | 'rejected';

export interface Note {
  id: number;
  course_id: string;
  title: string;
  body: string;
  /** Set when the note was opened from a timetable event; keeps them 1:1. */
  lecture_uid: string | null;
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: number;
  course_id: string | null;
  title: string;
  due_date: string | null;
  source: string;              // canvas | microsite | manual
  external_id: string | null;
  source_id: number | null;
  source_url: string | null;
  instructions: string | null; // what the lecturer asked for
  rubric: string | null;
  done: number;
  status: TaskStatus;
  completed_at: string | null;
  fingerprint: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssignmentSource {
  id: number;
  course_id: string;
  kind: 'canvas' | 'microsite' | 'manual';
  label: string;
  url: string | null;
  enabled: number;
  last_checked_at: string | null;
  last_status: 'never' | 'ok' | 'error';
  last_error: string | null;
  last_found: number;
}

export type Readiness = 'ready' | 'minor' | 'needs-work';
export type ReviewState = 'generating' | 'done' | 'error';
export type RequirementStatus = 'answered' | 'partial' | 'missing' | 'unclear';

/** Urgency of a finding, most to least. Drives ordering and filtering. */
export type Severity = 'critical' | 'warning' | 'suggestion' | 'info';

export interface ReviewReport {
  readiness: Readiness;
  summary: string;
  requirements: { requirement: string; status: RequirementStatus; note: string }[];
  correctness: {
    severity: 'confirmed' | 'check';
    level: Severity;
    file: string | null;
    issue: string; where: string; suggestion: string;
  }[];
  language: {
    original: string; suggestion: string; reason: string;
    level: Severity; file: string | null;
  }[];
  structure: { issue: string; suggestion: string; level: Severity; file: string | null }[];
  missing: string[];
  checklist: string[];
}

/** A turn in the conversation about a review. */
export interface ReviewChatTurn {
  id: number;
  review_id: number;
  role: 'user' | 'assistant';
  anchor: string | null;
  text: string;
  /** JSON array of image ids attached to this turn, or null. */
  image_ids: string | null;
  created_at: string;
}

/** Student-owned state for one finding, keyed by "section:index". */
export interface ReviewCommentState {
  review_id: number;
  anchor: string;
  status: 'open' | 'resolved';
  edited_text: string | null;
  dismissed_fix: number;
  applied_fix: number;
}

export interface AssignmentReview {
  id: number;
  task_id: number;
  submission: string;
  instructions_used: string | null;
  rubric_used: string | null;
  /** JSON array of the image ids this attempt was shown, or null. */
  image_ids: string | null;
  report: string | null;
  readiness: Readiness | null;
  state: ReviewState;
  error: string | null;
  created_at: string;
}

/** Task plus the extras the detail view needs. */
export interface TaskDetail extends Task {
  reviews: Pick<AssignmentReview, 'id' | 'readiness' | 'state' | 'error' | 'created_at'>[];
  sourceInfo: AssignmentSource | null;
}

export interface SyncResult {
  ok: boolean;
  error?: string;
  needsManualPaste?: boolean;
  /** Site wants a password and none is stored — offer the login form. */
  needsLogin?: boolean;
  /** A login IS stored but the site rejected it — offer to correct it. */
  badCredentials?: boolean;
  created?: number;
  updated?: number;
  skipped?: number;
  total?: number;
}

export type ProcessingState = 'none' | 'processing' | 'done' | 'error';
export type PackState = 'none' | 'generating' | 'done' | 'error';

export interface Flashcard { front: string; back: string; }
export interface QuizQuestion { question: string; options: string[]; correctIndex: number; explanation: string; }
export interface StudyPack {
  summary: string;
  keyPoints: string[];
  flashcards: Flashcard[];
  quiz: QuizQuestion[];
}

// ---- Guidance recommendations ----
export interface Recommendation {
  /**
   * `refresh` is a concept you knew and haven't been asked about in a while;
   * `exam-block` is an unapproved oblig that could bar you from an exam.
   */
  kind: 'assignment' | 'concept' | 'refresh' | 'mistakes' | 'cards' | 'exam' | 'exam-block';
  courseId: string | null;
  courseCode: string | null;
  courseName: string | null;
  title: string;
  /** Why this was suggested — shown verbatim so the ranking is auditable. */
  reasons: string[];
  estMinutes: number;
  action: { label: string; href: string };
}

export interface GuidancePlan {
  minutes: number;
  plannedMinutes: number;
  plan: Recommendation[];
  all: Recommendation[];
}

// ---- Images ----
export type AnalysisState = 'none' | 'analyzing' | 'done' | 'error';

/** The vision model's structured reading of an image. */
export interface ImageReading {
  title: string;
  kind: string;
  content: string;
  concepts: string[];
  hasStudyMaterial: boolean;
}

export interface StudyImage {
  id: number;
  course_id: string | null;
  note_id: number | null;
  file_name: string;
  mime_type: string;
  byte_size: number | null;
  caption: string | null;
  /** JSON-encoded ImageReading; parse with parseImageReading(). */
  description: string | null;
  /** A plain teaching explanation, generated on demand. */
  explanation: string | null;
  analysis_state: AnalysisState;
  analysis_error: string | null;
  created_at: string;
}

export function parseImageReading(img: StudyImage): ImageReading | null {
  if (!img.description) return null;
  try {
    return JSON.parse(img.description) as ImageReading;
  } catch {
    return null;
  }
}

// ---- Active learning ----
export type LearnMode = 'recall' | 'teach-back' | 'practice' | 'session' | 'prime';
/** Stage within a structured session; single-mode runs are all 'recall'. */
export type LearnStage = 'recall' | 'practice' | 'final';
export type Verdict = 'correct' | 'partial' | 'incorrect';
export type MasteryLevel = 'untested' | 'weak' | 'developing' | 'strong';
/** What a session is built from. 'mistakes' re-tests the Mistake Bank. */
export type MaterialKind = 'note' | 'session' | 'recording' | 'course' | 'mistakes' | 'image'
  | 'lecture' | 'primer';

export interface AnswerFeedback {
  verdict: Verdict;
  missed: string[];
  explanation: string;
  followUp: string;
  mistake: string | null;
}

export interface RecallItem {
  id: number;
  position: number;
  question: string;
  stage: LearnStage;
  concept_name: string | null;
  answer: string | null;
  verdict: Verdict | null;
  feedback: AnswerFeedback | null;
  answered_at: string | null;
  /** Null until answered — the server withholds it so recall stays recall. */
  expected: string | null;
  /** Help given because the student didn't remember; null if none. */
  help: RecallHelp | null;
}

/**
 * Help on a question the student couldn't answer: a hint from their notes
 * first (level 1), then a lesson with a check question (level 2).
 */
export interface RecallHelp {
  level: 1 | 2;
  hint: string | null;
  fromNote: string | null;
  lesson: string | null;
  keyPoints: string[];
  fromNotes: string[];
  /** True when the lesson had to go beyond what the student's notes cover. */
  notInNotes: boolean;
  check: {
    question: string;
    answer: string | null;
    verdict: Verdict | null;
    feedback: AnswerFeedback | null;
    /** Withheld until the check question is attempted. */
    expected: string | null;
  } | null;
}

export interface RecallSession {
  id: number;
  course_id: string | null;
  mode: LearnMode;
  title: string;
  material_kind: MaterialKind | null;
  material_id: number | null;
  /** Set only for mode 'session' — the opening framing. */
  orientation: string | null;
  state: 'generating' | 'active' | 'done' | 'error';
  error: string | null;
  items: RecallItem[];
}

export interface Mastery {
  concept_id: number;
  course_id: string | null;
  name: string;
  attempts: number;
  correct: number;
  partial: number;
  incorrect: number;
  score: number;
  level: MasteryLevel;
  last_tested_at: string | null;
  /** Whole days since it was last tested; null if it never has been. */
  idleDays: number | null;
  /** How long this concept may go untested before it's worth re-checking. */
  checkAfter: number;
  /** Known, but idle long enough that it's worth confirming you still know it. */
  dueForCheck: boolean;
}

export interface Mistake {
  id: number;
  course_id: string | null;
  concept_id: number | null;
  concept_name: string | null;
  summary: string;
  detail: string | null;
  origin: string;
  times_seen: number;
  resolved: number;
  created_at: string;
  last_seen_at: string;
}

/** A misconception a review turned up, offered for the Mistake Bank. */
export interface MistakeSuggestion {
  concept: string;
  summary: string;
  detail: string;
}

/** A timed paper. Reuses the recall session shape with exam-only extras. */
export interface ExamSession {
  id: number;
  course_id: string | null;
  title: string;
  state: 'generating' | 'active' | 'grading' | 'done' | 'error';
  error: string | null;
  time_limit_minutes: number | null;
  started_at: string | null;
  submitted_at: string | null;
  items: {
    id: number;
    position: number;
    question: string;
    marks: number;
    answer: string | null;
    /** All three stay null until the paper is handed in. */
    expected: string | null;
    verdict: Verdict | null;
    feedback: AnswerFeedback | null;
    concept_name: string | null;
  }[];
  secondsRemaining: number | null;
  expired: boolean;
  score: { total: number; earned: number; percent: number } | null;
}

export interface ExamPlan {
  courseId: string;
  examDate: string;
  examKind: string | null;
  daysLeft: number;
  basis: {
    weak: number; developing: number; untested: number;
    faded: number; openMistakes: number; unapproved: number;
  };
  phases: {
    key: string;
    title: string;
    window: string;
    why: string;
    urgent?: boolean;
    concepts: string[];
    action: { label: string; href: string };
  }[];
}

/** A lecture just finished, or about to start. */
export interface LecturePrompt {
  uid: string;
  courseId: string | null;
  courseCode: string | null;
  courseName: string | null;
  title: string;
  start: string;
  end: string;
  endedMinutesAgo?: number;
  startsInMinutes?: number;
  hasMaterial: boolean;
}

/** A study plan the student actually started working through. */
export interface PlanRun {
  id: number;
  minutes: number;
  created_at: string;
  finished_at: string | null;
  items: {
    id: number;
    position: number;
    kind: string;
    course_id: string | null;
    course_code: string | null;
    title: string;
    reasons: string[];
    est_minutes: number;
    href: string | null;
    action_label: string | null;
    state: 'pending' | 'done' | 'skipped';
  }[];
  doneCount: number;
  doneMinutes: number;
  plannedMinutes: number;
}

export interface GradeResponse extends AnswerFeedback {
  expected: string;
  mastery: Mastery | null;
  remaining: number;
  /** 'hint' when this answer came after a hint, so it counted for less. */
  helpUsed?: 'hint' | null;
}

/**
 * What answering returns: a grade, or — when the answer was "husker ikke" —
 * help instead of a grade.
 */
export type AnswerResponse = GradeResponse | { help: RecallHelp };

/** How well the card was recalled — drives the next interval. */
export type CardRating = 'again' | 'hard' | 'good' | 'easy';

/** A flashcard plus its spaced-repetition scheduling state. */
export interface DueCard {
  cardKey: string;
  courseId: string | null;
  sourceType: 'recording' | 'session';
  sourceId: number;
  sourceTitle: string;
  front: string;
  back: string;
  isNew: boolean;
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueDate: string | null;
  lastRating: CardRating | null;
  lastReviewedAt: string | null;
}

export interface ReviewStats {
  total: number;
  due: number;
  new: number;
  learning: number;
  mature: number;
}

export interface GradeResult {
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueDate: string;
  rating: CardRating;
}

export interface Recording {
  id: number;
  course_id: string;
  title: string;
  file_path: string;
  duration_sec: number | null;
  transcript: string | null;
  study_pack: string | null;
  processing_state: ProcessingState;
  processing_error: string | null;
  pack_state: PackState;
  pack_error: string | null;
  mime_type: string | null;
  created_at: string;
}

export interface StudySession {
  id: number;
  course_id: string;
  title: string;
  notes: string;
  study_pack: string | null;
  pack_state: PackState;
  pack_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface CalendarEvent {
  uid: string;
  title: string;
  description: string;
  location: string;
  start: string | null;
  end: string | null;
  courseId: string | null;
}

export interface FeedStatus {
  connected: boolean;
  stale: boolean;
  lastUpdated: number | null;
  error: string | null;
}

export const api = {
  health: () => request<{ ok: boolean; phase: number }>('/health'),
  courses: () => request<Course[]>('/courses'),
  updateCourse: (id: string, patch: Partial<Course>) =>
    request<Course>(`/courses/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  notes: (courseId?: string) => request<Note[]>(`/notes${courseId ? `?courseId=${courseId}` : ''}`),
  createNote: (courseId: string, title: string, body: string) =>
    request<Note>('/notes', { method: 'POST', body: JSON.stringify({ course_id: courseId, title, body }) }),
  updateNote: (id: number, patch: { title?: string; body?: string }) =>
    request<Note>(`/notes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteNote: (id: number) => request<void>(`/notes/${id}`, { method: 'DELETE' }),
  /**
   * Opens the note for a timetable event, creating it on first use. Safe to
   * call repeatedly — the server keys on lecture_uid and returns the existing
   * note with `created: false` rather than duplicating it.
   */
  noteFromLecture: (payload: {
    course_id: string;
    lecture_uid: string;
    title: string;
    location?: string | null;
    starts_at?: string | null;
  }) => request<{ note: Note; created: boolean }>('/notes/from-lecture', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),

  recommendations: (minutes: number) =>
    request<GuidancePlan>(`/guidance/recommendations?minutes=${minutes}`),

  // ---- Images ----
  images: (opts: { courseId?: string; noteId?: number } = {}) => {
    const q = opts.noteId ? `?noteId=${opts.noteId}` : opts.courseId ? `?courseId=${opts.courseId}` : '';
    return request<StudyImage[]>(`/images${q}`);
  },
  uploadImage: async (file: Blob, meta: { courseId?: string | null; noteId?: number | null; caption?: string; filename?: string }) => {
    const form = new FormData();
    form.append('file', file, meta.filename || 'pasted.png');
    if (meta.courseId) form.append('course_id', meta.courseId);
    if (meta.noteId) form.append('note_id', String(meta.noteId));
    if (meta.caption) form.append('caption', meta.caption);
    // Hand-set auth header: FormData must choose its own multipart boundary.
    const res = await fetch(`${BASE}/images`, {
      method: 'POST',
      body: form,
      headers: window.studyOS?.apiToken ? { 'x-study-os-token': window.studyOS.apiToken } : undefined,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Upload failed: ${res.status}`);
    return res.json() as Promise<StudyImage>;
  },
  image: (id: number) => request<StudyImage>(`/images/${id}`),
  explainImage: (id: number, regenerate = false) =>
    request<{ id: number; explanation: string }>(`/images/${id}/explain`, {
      method: 'POST',
      body: JSON.stringify({ regenerate }),
    }),
  analyzeImage: (id: number) =>
    request<{ id: number; analysis_state: AnalysisState }>(`/images/${id}/analyze`, { method: 'POST' }),
  updateImage: (id: number, patch: { caption?: string; course_id?: string }) =>
    request<StudyImage>(`/images/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteImage: (id: number) => request<void>(`/images/${id}`, { method: 'DELETE' }),
  // <img src> can't send a header, so the token rides in the query string.
  imageUrl: (id: number) => {
    const token = window.studyOS?.apiToken;
    return `${BASE}/images/${id}/file${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  },

  // ---- Active learning ----
  startLearning: (body: {
    mode: LearnMode;
    materialKind: MaterialKind;
    materialId?: number | null;
    courseId?: string | null;
    count?: number;
    /** A lecture is addressed by its timetable uid plus its own time window. */
    lectureUid?: string;
    lectureTitle?: string;
    lectureStart?: string;
    lectureEnd?: string;
  }) => request<{ sessionId: number; state: string }>('/recall/sessions', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  learningSession: (id: number) => request<RecallSession>(`/recall/sessions/${id}`),
  answerItem: (itemId: number, answer: string) =>
    request<AnswerResponse>(`/recall/items/${itemId}/answer`, {
      method: 'POST',
      body: JSON.stringify({ answer }),
    }),
  /** Ask for a hint or a lesson on a question you can't answer. */
  helpItem: (itemId: number, want: 'hint' | 'teach') =>
    request<{ help: RecallHelp }>(`/recall/items/${itemId}/help`, {
      method: 'POST',
      body: JSON.stringify({ want }),
    }),
  answerCheck: (itemId: number, answer: string) =>
    request<GradeResponse>(`/recall/items/${itemId}/check`, {
      method: 'POST',
      body: JSON.stringify({ answer }),
    }),
  finishHelp: (itemId: number) =>
    request<{ remaining: number }>(`/recall/items/${itemId}/finish-help`, { method: 'POST' }),
  mastery: (courseId?: string) =>
    request<Mastery[]>(`/mastery${courseId ? `?courseId=${courseId}` : ''}`),
  mistakes: (courseId?: string) =>
    request<Mistake[]>(`/mistakes${courseId ? `?courseId=${courseId}` : ''}`),
  resolveMistake: (id: number, resolved: boolean) =>
    request<Mistake>(`/mistakes/${id}`, { method: 'PATCH', body: JSON.stringify({ resolved }) }),

  // ---- Spaced repetition ----
  reviewStats: (courseId?: string) =>
    request<ReviewStats>(`/flashcards/stats${courseId ? `?courseId=${courseId}` : ''}`),
  dueCards: (courseId?: string, limit = 40) =>
    request<DueCard[]>(`/flashcards/due?limit=${limit}${courseId ? `&courseId=${courseId}` : ''}`),
  gradeCard: (card: DueCard, rating: CardRating) =>
    request<GradeResult>('/flashcards/grade', {
      method: 'POST',
      body: JSON.stringify({
        cardKey: card.cardKey,
        courseId: card.courseId,
        sourceType: card.sourceType,
        sourceId: card.sourceId,
        front: card.front,
        rating,
      }),
    }),
  // Generates a study pack straight from a course note — the note stays the
  // source, and the pack appears in Learning Studio.
  generatePackFromNote: (id: number) =>
    request<{ sessionId: number; pack_state: PackState }>(`/notes/${id}/generate-study-pack`, { method: 'POST' }),
  // Defaults to active only, so completed work leaves Today/Upcoming/counts
  // the moment it's ticked without being destroyed.
  tasks: (include: 'active' | 'completed' | 'all' = 'active') =>
    request<Task[]>(`/tasks?include=${include}`),
  task: (id: number) => request<TaskDetail>(`/tasks/${id}`),
  createTask: (title: string, courseId?: string, dueDate?: string, instructions?: string) =>
    request<Task>('/tasks', {
      method: 'POST',
      body: JSON.stringify({ title, course_id: courseId, due_date: dueDate, instructions }),
    }),
  toggleTask: (id: number, done: boolean) =>
    request<Task>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ done }) }),
  updateTask: (id: number, patch: Partial<Pick<Task, 'title' | 'due_date' | 'instructions' | 'rubric' | 'course_id'>>) =>
    request<Task>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTask: (id: number) => request<void>(`/tasks/${id}`, { method: 'DELETE' }),
  /** Only 'approved' completes an assignment; 'submitted' keeps it active. */
  setTaskStatus: (id: number, status: TaskStatus) =>
    request<Task>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  setExam: (courseId: string, patch: { exam_date?: string; exam_kind?: string; exam_note?: string }) =>
    request<Course>(`/courses/${courseId}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  assignmentSources: (courseId?: string) =>
    request<AssignmentSource[]>(`/assignment-sources${courseId ? `?courseId=${courseId}` : ''}`),
  createAssignmentSource: (courseId: string, label: string, url: string, kind: 'microsite' | 'manual' = 'microsite') =>
    request<AssignmentSource>('/assignment-sources', {
      method: 'POST',
      body: JSON.stringify({ course_id: courseId, label, url, kind }),
    }),
  updateAssignmentSource: (id: number, patch: { label?: string; url?: string; enabled?: boolean }) =>
    request<AssignmentSource>(`/assignment-sources/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteAssignmentSource: (id: number) =>
    request<void>(`/assignment-sources/${id}`, { method: 'DELETE' }),
  syncSources: (sourceId?: number) =>
    request<SyncResult>('/assignment-sources/sync', {
      method: 'POST',
      body: JSON.stringify(sourceId ? { sourceId } : {}),
    }),
  extractFromPage: (sourceId: number, text: string) =>
    request<SyncResult>(`/assignment-sources/${sourceId}/extract`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  reviews: (taskId: number) => request<AssignmentReview[]>(`/tasks/${taskId}/reviews`),
  review: (id: number) => request<AssignmentReview>(`/reviews/${id}`),
  createReview: (
    taskId: number, submission: string,
    instructions?: string, rubric?: string, imageIds?: number[],
  ) =>
    request<{ id: number; state: ReviewState }>(`/tasks/${taskId}/reviews`, {
      method: 'POST',
      body: JSON.stringify({ submission, instructions, rubric, imageIds }),
    }),
  deleteReview: (id: number) => request<void>(`/reviews/${id}`, { method: 'DELETE' }),

  // ---- Conversational review ----
  reviewChat: (reviewId: number) =>
    request<{ turns: ReviewChatTurn[]; comments: ReviewCommentState[] }>(`/reviews/${reviewId}/chat`),
  /** `anchor` pins the question to one finding; the thread is shared regardless. */
  askReview: (reviewId: number, question: string, anchor?: string | null, imageIds?: number[]) =>
    request<{ question: ReviewChatTurn; answer: ReviewChatTurn }>(`/reviews/${reviewId}/chat`, {
      method: 'POST',
      body: JSON.stringify({ question, anchor: anchor ?? null, imageIds }),
    }),
  /** Mistake-bank candidates from a review, plus what was already filed. */
  reviewMistakes: (reviewId: number) =>
    request<{ suggestions: MistakeSuggestion[]; filed: Mistake[] }>(`/reviews/${reviewId}/mistakes`),
  fileReviewMistakes: (reviewId: number, items: MistakeSuggestion[]) =>
    request<{ created: Mistake[] }>(`/reviews/${reviewId}/mistakes`, {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  // ---- Exam Mode ----
  startExam: (courseId: string, minutes: number) =>
    request<{ sessionId: number; state: string; minutes: number }>('/exams', {
      method: 'POST', body: JSON.stringify({ courseId, minutes }),
    }),
  exam: (id: number) => request<ExamSession>(`/recall/sessions/${id}`),
  beginExam: (id: number) =>
    request<{ startedAt: string; secondsRemaining: number }>(`/exams/${id}/start`, { method: 'POST' }),
  saveExamAnswer: (itemId: number, answer: string) =>
    request<{ saved: boolean }>(`/recall/items/${itemId}/answer`, {
      method: 'POST', body: JSON.stringify({ answer }),
    }),
  submitExam: (id: number) =>
    request<{ state: string }>(`/exams/${id}/submit`, { method: 'POST' }),
  examPlan: (courseId: string) => request<ExamPlan | null>(`/courses/${courseId}/exam-plan`),

  // ---- Lecture-linked retrieval ----
  lecturePrompts: () =>
    request<{ justEnded: LecturePrompt[]; upcoming: LecturePrompt[] }>('/lectures/prompts'),

  // ---- Running a study plan ----
  startPlanRun: (minutes: number) =>
    request<PlanRun>('/guidance/runs', { method: 'POST', body: JSON.stringify({ minutes }) }),
  activePlanRun: () => request<PlanRun | null>('/guidance/runs'),
  setPlanItemState: (runId: number, itemId: number, state: 'pending' | 'done' | 'skipped') =>
    request<PlanRun>(`/guidance/runs/${runId}/items/${itemId}`, {
      method: 'PATCH', body: JSON.stringify({ state }),
    }),
  finishPlanRun: (runId: number) =>
    request<PlanRun>(`/guidance/runs/${runId}/finish`, { method: 'POST' }),

  // ---- Topics read from each course's fremdriftsplan ----
  canvasTokenStatus: () => request<{ configured: boolean }>('/canvas-token-status'),
  refreshTopics: (courseId?: string) =>
    request<{
      week: number;
      results: {
        courseId: string; ok: boolean; error?: string; origin?: string;
        currentTopic?: string | null; nextTopic?: string | null;
      }[];
    }>('/topics/refresh', { method: 'POST', body: JSON.stringify({ courseId: courseId ?? null }) }),

  /** A new quiz round from a pack's source material, never repeating `asked`. */
  quizRound: (body: {
    source: 'recording' | 'session';
    id: number;
    asked: string[];
    missed: string[];
    allCorrect: boolean;
  }) => request<{ questions: QuizQuestion[]; exhausted: boolean }>('/quiz-round', {
    method: 'POST',
    body: JSON.stringify(body),
  }),

  setCommentState: (
    reviewId: number,
    anchor: string,
    patch: { status?: 'open' | 'resolved'; edited_text?: string; dismissed_fix?: boolean; applied_fix?: boolean },
  ) => request<ReviewCommentState>(`/reviews/${reviewId}/comments`, {
    method: 'PATCH',
    body: JSON.stringify({ anchor, ...patch }),
  }),
  settings: () => request<Record<string, string>>('/settings'),
  setSetting: (key: string, value: string) =>
    request<{ key: string; value: string }>(`/settings/${key}`, { method: 'PUT', body: JSON.stringify({ value }) }),
  storageInfo: () =>
    request<{ noteCount: number; recordingCount: number; dbSizeBytes: number; recordingsBytes: number; dbPath: string; recordingsDir: string }>('/storage-info'),

  recordings: (courseId?: string) => request<Recording[]>(`/recordings${courseId ? `?courseId=${courseId}` : ''}`),
  recording: (id: number) => request<Recording>(`/recordings/${id}`),
  uploadRecording: async (courseId: string, title: string, blob: Blob, durationSec: number, filename: string) => {
    const form = new FormData();
    form.append('course_id', courseId);
    form.append('title', title);
    form.append('duration_sec', String(Math.round(durationSec)));
    form.append('file', blob, filename);
    // Not via request(): FormData must set its own multipart Content-Type,
    // so the auth header is added by hand here.
    const res = await fetch(`${BASE}/recordings`, {
      method: 'POST',
      body: form,
      headers: window.studyOS?.apiToken ? { 'x-study-os-token': window.studyOS.apiToken } : undefined,
    });
    if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
    return res.json() as Promise<Recording>;
  },
  deleteRecording: (id: number) => request<void>(`/recordings/${id}`, { method: 'DELETE' }),
  transcribeRecording: (id: number) => request<{ processing_state: ProcessingState }>(`/recordings/${id}/transcribe`, { method: 'POST' }),
  updateRecording: (id: number, patch: { title?: string; transcript?: string }) =>
    request<Recording>(`/recordings/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  // Consumed as an <audio src>, which cannot carry a header — so the token
  // rides in the query string instead. The URL is loopback-only and never
  // leaves this machine, and the token is per-launch.
  audioUrl: (id: number) => {
    const token = window.studyOS?.apiToken;
    return `${BASE}/recordings/${id}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  },

  anthropicKeyStatus: () => request<{ configured: boolean }>('/anthropic-key-status'),
  openaiKeyStatus: () => request<{ configured: boolean }>('/openai-key-status'),
  generateStudyPack: (id: number) => request<{ pack_state: PackState }>(`/recordings/${id}/generate-study-pack`, { method: 'POST' }),

  studySessions: (courseId?: string) => request<StudySession[]>(`/study-sessions${courseId ? `?courseId=${courseId}` : ''}`),
  studySession: (id: number) => request<StudySession>(`/study-sessions/${id}`),
  createStudySession: (courseId: string, title: string, notes: string) =>
    request<StudySession>('/study-sessions', { method: 'POST', body: JSON.stringify({ course_id: courseId, title, notes }) }),
  updateStudySession: (id: number, patch: { title?: string; notes?: string }) =>
    request<StudySession>(`/study-sessions/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteStudySession: (id: number) => request<void>(`/study-sessions/${id}`, { method: 'DELETE' }),
  generateSessionStudyPack: (id: number) => request<{ pack_state: PackState }>(`/study-sessions/${id}/generate-study-pack`, { method: 'POST' }),

  calendarStatus: () => request<{ timeedit: FeedStatus; canvas: FeedStatus }>('/calendar/status'),
  timeeditEvents: () =>
    request<{ connected: boolean; stale: boolean; lastUpdated: number | null; error: string | null; events: CalendarEvent[] }>('/calendar/timeedit/events'),
  syncCanvas: () => request<{ ok: boolean; created: number; updated: number; total: number }>('/calendar/canvas/sync', { method: 'POST' }),

  exportBackup: () => request<Record<string, unknown>>('/backup/export'),
  search: (q: string) => request<SearchResult[]>(`/search?q=${encodeURIComponent(q)}`),
  notifications: () => request<{ notifications: Notification[]; unseenCount: number }>('/notifications'),
  markNotificationsSeen: () => request<{ ok: boolean }>('/notifications/mark-seen', { method: 'POST' }),
};

export interface SearchResult {
  type: 'course' | 'note' | 'task' | 'recording' | 'session' | 'image' | 'mistake'
  | 'concept' | 'review' | 'review-chat';
  id: number | string;
  title: string;
  snippet: string;
  courseId: string | null;
  route: string;
}

export interface Notification {
  id: string;
  type: 'overdue' | 'due-soon' | 'transcribed' | 'study-pack';
  title: string;
  detail: string;
  timestamp: string;
  route: string;
}
