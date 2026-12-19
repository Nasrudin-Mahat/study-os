/**
 * Canvas REST API access.
 *
 * The app already reads Canvas's *calendar* feed, which is a secret-token ICS
 * URL and shows only events. Everything a lecturer actually writes — the
 * course front page, Files, announcements — needs a real credential, and at
 * USN every course publishes its fremdriftsplan in exactly those places.
 *
 * The token lives in memory only, pushed in by the Electron main process
 * after decrypting it from safeStorage. Same shape as the Anthropic key: it
 * is never written to SQLite, never logged, and never readable back through
 * any route.
 */

const HOST = 'https://usn.instructure.com';
// Canvas is fine, but a hung request must not wedge a sync.
const TIMEOUT_MS = 20000;

let token = '';
function setToken(value) { token = value || ''; }
function hasToken() { return !!token; }

function requireToken() {
  if (!token) {
    const err = new Error('No Canvas token configured — add one in Settings.');
    err.code = 'no_canvas_token';
    throw err;
  }
}

/**
 * One authenticated Canvas request.
 * `path` may be a bare API path or a full Canvas URL (pagination and file
 * links come back absolute).
 */
async function call(path, { raw = false } = {}) {
  requireToken();
  const url = path.startsWith('http') ? path : `${HOST}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const e = new Error(err.name === 'AbortError' ? 'Canvas timed out.' : `Canvas unreachable: ${err.message}`);
    e.code = 'canvas_unreachable';
    throw e;
  }
  clearTimeout(timer);

  if (res.status === 401 || res.status === 403) {
    // Distinguish a bad token from a missing one, or the student spends an
    // afternoon re-pasting a token that was never the problem.
    const err = new Error('Canvas rejected the token — it may be expired or lack permission.');
    err.code = 'canvas_unauthorized';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Canvas returned ${res.status}`);
    err.code = 'canvas_error';
    err.status = res.status;
    throw err;
  }
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

/** Active courses for the current user. */
async function courses() {
  return call('/api/v1/courses?enrollment_state=active&per_page=100');
}

/**
 * The course front page's HTML body, or null when the course has none.
 * This is where IB1020 and PB1130 publish their plans.
 */
async function frontPage(courseId) {
  try {
    const page = await call(`/api/v1/courses/${courseId}/front_page`);
    return page && page.body ? page.body : null;
  } catch (err) {
    // 404 simply means "this course has no front page" — a normal answer,
    // not a failure worth aborting a whole sync for.
    if (err.status === 404) return null;
    throw err;
  }
}

/** Files in a course whose name matches a search term. */
async function findFiles(courseId, term) {
  try {
    return await call(`/api/v1/courses/${courseId}/files?search_term=${encodeURIComponent(term)}&per_page=50`);
  } catch (err) {
    // Some courses hide the Files tab from students; that is not an error.
    if (err.status === 404 || err.status === 403) return [];
    throw err;
  }
}

/** Downloads a Canvas file's bytes. */
async function downloadFile(file) {
  if (!file || !file.url) return null;
  return call(file.url, { raw: true });
}

module.exports = {
  setToken, hasToken, call, courses, frontPage, findFiles, downloadFile, HOST,
};
