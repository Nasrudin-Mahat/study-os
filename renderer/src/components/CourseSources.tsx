import { useCallback, useEffect, useState } from 'react';
import { api, type AssignmentSource } from '../lib/api';
import Icon from './Icon';

/**
 * Per-course assignment sources.
 *
 * The point of showing this is the distinction the Assignments page can't
 * make on its own: a course with no assignments might genuinely have none, or
 * might simply have no source configured yet. "Checked, found 0" and "never
 * checked" look identical in a list of assignments and completely different
 * here.
 */
export default function CourseSources({ courseId }: { courseId: string }) {
  const [sources, setSources] = useState<AssignmentSource[] | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');

  // Course sites behind a login answer a server-side fetch with 401. There
  // are two ways past it: save the course login (below), or paste the page
  // from a browser that's already authenticated.
  const [pasteFor, setPasteFor] = useState<number | null>(null);
  const [pasteText, setPasteText] = useState('');

  // Which sources have a stored login. Ids only — the app can never read a
  // saved password back out, by design.
  const [loginFor, setLoginFor] = useState<number | null>(null);
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [savedLogins, setSavedLogins] = useState<number[]>([]);

  const load = useCallback(() => {
    api.assignmentSources(courseId).then(setSources).catch(() => setSources([]));
    window.studyOS?.listSourceLogins?.().then(setSavedLogins).catch(() => setSavedLogins([]));
  }, [courseId]);

  useEffect(load, [load]);

  async function saveLogin(sourceId: number) {
    setError(null);
    const bridge = window.studyOS;
    if (!bridge?.setSourceLogin) {
      setError('Saving a login needs the desktop app — it uses your OS keychain to encrypt it.');
      return;
    }
    setBusyId(sourceId);
    try {
      const r = await bridge.setSourceLogin(sourceId, loginUser, loginPass);
      if (!r.ok) { setError(r.error || 'Could not save that login.'); return; }
      setLoginFor(null);
      setLoginUser(''); setLoginPass('');
      setMessage('Login saved. Checking the site…');
      load();
      await checkSource({ ...(sources!.find((s) => s.id === sourceId) as AssignmentSource) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that login.');
    } finally {
      setBusyId(null);
    }
  }

  async function forgetLogin(sourceId: number) {
    setError(null);
    try {
      await window.studyOS?.clearSourceLogin?.(sourceId);
      setMessage('Login removed.');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove that login.');
    }
  }

  async function checkSource(s: AssignmentSource) {
    setBusyId(s.id);
    setMessage(null);
    setError(null);
    try {
      const r = await api.syncSources(s.id);
      if (r.ok) {
        const created = r.created ?? 0;
        const updated = r.updated ?? 0;
        setMessage(created || updated
          ? `${s.label}: ${created} new, ${updated} updated.`
          : `${s.label}: nothing new.`);
      } else {
        setError(r.error || 'Could not check that source.');
        // Offer the login form first when the site wants a password and none
        // is saved; fall back to pasting only if a login won't help.
        if (r.needsLogin && !savedLogins.includes(s.id)) setLoginFor(s.id);
        else if (r.badCredentials) setLoginFor(s.id);
        else if (r.needsManualPaste) setPasteFor(s.id);
      }
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check that source.');
    } finally {
      setBusyId(null);
    }
  }

  async function runPaste(sourceId: number) {
    setBusyId(sourceId);
    setError(null);
    try {
      const r = await api.extractFromPage(sourceId, pasteText);
      if (r.ok) {
        setMessage(`Found ${r.total ?? 0} — ${r.created ?? 0} new, ${r.updated ?? 0} updated.`);
        setPasteFor(null);
        setPasteText('');
      } else {
        setError(r.error || 'Could not read that page.');
      }
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that page.');
    } finally {
      setBusyId(null);
    }
  }

  async function addSource(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim() || !url.trim()) return;
    setError(null);
    try {
      await api.createAssignmentSource(courseId, label.trim(), url.trim());
      setLabel(''); setUrl(''); setAdding(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add that source.');
    }
  }

  async function removeSource(s: AssignmentSource) {
    setError(null);
    try {
      await api.deleteAssignmentSource(s.id);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove that source.');
    }
  }

  function statusText(s: AssignmentSource) {
    if (s.last_status === 'ok') {
      return { cls: 'source-ok', text: `Checked · ${s.last_found} found` };
    }
    if (s.last_status === 'error') return { cls: 'source-error', text: 'Could not check' };
    return { cls: 'source-never', text: 'Not checked yet' };
  }

  if (!sources) return null;

  return (
    <div style={{ marginTop: 30 }}>
      <div className="section-head" style={{ marginTop: 0, marginBottom: 10 }}>
        <span>Assignment sources</span>
        {!adding && (
          <button className="btn secondary" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} /> Add course site
          </button>
        )}
      </div>
      <p className="meta" style={{ marginBottom: 12 }}>
        Where this course's coursework is collected from. Canvas isn't always the whole picture —
        some lecturers publish obligs only on their own site.
      </p>

      {adding && (
        <form className="card" onSubmit={addSource} style={{ marginBottom: 14 }}>
          <div className="field">
            <label htmlFor="src-label">Name</label>
            <input id="src-label" type="text" value={label} onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Kursnettsted" />
          </div>
          <div className="field">
            <label htmlFor="src-url">Page address</label>
            <input id="src-url" type="text" value={url} onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…" />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" type="submit" disabled={!label.trim() || !url.trim()}>Add</button>
            <button className="btn secondary" type="button" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      )}

      <div>
        {sources.map((s) => {
          const st = statusText(s);
          return (
            <div key={s.id}>
              <div className="source-row">
                <span className="source-main">
                  <span className="source-label">{s.label}</span>
                  {s.url
                    ? <span className="source-url">{s.url}</span>
                    : <span className="source-url">Account-wide Canvas feed</span>}
                  {s.last_status === 'error' && s.last_error && (
                    <span className="source-url source-error">{s.last_error}</span>
                  )}
                </span>
                <span className={'source-status ' + st.cls}>{st.text}</span>
                {s.kind !== 'canvas' && (
                  savedLogins.includes(s.id) ? (
                    <button
                      className="source-login-chip"
                      onClick={() => forgetLogin(s.id)}
                      title="Remove the saved login for this site"
                    >
                      <Icon name="checkmark" size={16} /> Login saved
                    </button>
                  ) : (
                    <button className="btn secondary" onClick={() => { setLoginFor(s.id); setPasteFor(null); }}>
                      Add login
                    </button>
                  )
                )}
                <button className="btn secondary" onClick={() => checkSource(s)} disabled={busyId === s.id}>
                  {busyId === s.id ? 'Checking…' : 'Check'}
                </button>
                {s.kind !== 'canvas' && (
                  <button className="btn secondary" onClick={() => removeSource(s)} aria-label={`Remove ${s.label}`}>
                    <Icon name="dismiss" size={16} />
                  </button>
                )}
              </div>

              {loginFor === s.id && (
                <div className="card" style={{ margin: '4px 0 14px' }}>
                  <p className="meta" style={{ marginBottom: 10 }}>
                    This site asks for a username and password (HTTP Basic). Saved logins are encrypted
                    with your OS keychain, kept only on this machine, and never written to the database
                    or sent anywhere except this course site. Best used for a shared course password
                    rather than your personal university account.
                  </p>
                  <div className="field">
                    <label htmlFor={`u-${s.id}`}>Username</label>
                    <input
                      id={`u-${s.id}`} type="text" autoComplete="off"
                      value={loginUser} onChange={(e) => setLoginUser(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`p-${s.id}`}>Password</label>
                    <input
                      id={`p-${s.id}`} type="password" autoComplete="new-password"
                      value={loginPass} onChange={(e) => setLoginPass(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="btn" onClick={() => saveLogin(s.id)}
                      disabled={busyId === s.id || !loginUser.trim() || !loginPass}
                    >
                      {busyId === s.id ? 'Saving…' : 'Save and check'}
                    </button>
                    <button className="btn secondary" onClick={() => { setLoginFor(null); setLoginUser(''); setLoginPass(''); }}>
                      Cancel
                    </button>
                    <button className="btn secondary" onClick={() => { setLoginFor(null); setPasteFor(s.id); }}>
                      Paste the page instead
                    </button>
                  </div>
                </div>
              )}

              {pasteFor === s.id && (
                <div className="card" style={{ margin: '4px 0 14px' }}>
                  <p className="meta" style={{ marginBottom: 8 }}>
                    That page needs a login, so Study OS can't fetch it directly. Open it in your browser,
                    select all (Ctrl+A), copy, and paste it here — the assignments will be read from that.
                  </p>
                  <div className="field">
                    <textarea
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      placeholder="Paste the course page here…"
                      style={{ minHeight: 160 }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn" onClick={() => runPaste(s.id)}
                      disabled={busyId === s.id || pasteText.trim().length < 200}>
                      {busyId === s.id ? 'Reading…' : 'Read assignments'}
                    </button>
                    <button className="btn secondary" onClick={() => { setPasteFor(null); setPasteText(''); }}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {message && <p className="meta" style={{ marginTop: 10 }}>{message}</p>}
      {error && <p style={{ color: 'var(--danger)', fontSize: '0.82rem', marginTop: 10 }}>{error}</p>}
    </div>
  );
}
