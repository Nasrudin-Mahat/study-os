/**
 * HTTP Basic credentials for assignment sources that sit behind a password.
 *
 * Several USN course sites (debbie.usn.no, for one) put the whole host behind
 * Apache Basic auth — `WWW-Authenticate: Basic realm="Begrenset omraade"` —
 * so a server-side fetch gets a flat 401 no matter what headers it sends.
 *
 * Security shape, deliberately identical to the Anthropic/OpenAI key path:
 * this process keeps credentials **in memory only**. They are never written
 * to SQLite, never logged, and never returned by any API route. The encrypted
 * copy at rest is owned by the Electron main process (safeStorage, OS
 * keyring) which re-pushes them here on every startup. Killing the backend
 * loses nothing; reading the database reveals nothing.
 *
 * Intended for a shared, lecturer-issued course password — not a personal
 * university account.
 */

// sourceId (number) → { username, password }
const store = new Map();

/** Replaces the whole set — main.cjs pushes its full view on every change. */
function setAll(entries) {
  store.clear();
  if (!entries || typeof entries !== 'object') return;
  for (const [id, cred] of Object.entries(entries)) {
    if (!cred || typeof cred.username !== 'string' || typeof cred.password !== 'string') continue;
    store.set(Number(id), { username: cred.username, password: cred.password });
  }
}

function has(sourceId) {
  return store.has(Number(sourceId));
}

/** Source ids only — never the credentials themselves. Safe to expose. */
function configuredIds() {
  return [...store.keys()];
}

/**
 * The `Authorization` header for a source, or null if none is stored.
 * Basic auth is base64(user:pass) — no hashing, which is exactly why this
 * must only ever travel over HTTPS and never touch disk here.
 */
function authHeader(sourceId) {
  const cred = store.get(Number(sourceId));
  if (!cred) return null;
  return 'Basic ' + Buffer.from(`${cred.username}:${cred.password}`, 'utf8').toString('base64');
}

module.exports = { setAll, has, configuredIds, authHeader };
