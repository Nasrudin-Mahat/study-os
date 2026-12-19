import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { applyTheme, cacheTheme, isTheme, THEMES, type Theme } from '../lib/theme';
import Icon from '../components/Icon';
import { PageHeader } from '../components/ui';

type TranscriptionProvider = 'openai' | 'local';

export default function Settings() {
  const [theme, setTheme] = useState<Theme>('system');
  const [provider, setProvider] = useState<TranscriptionProvider>('openai');
  const [storage, setStorage] = useState<{ noteCount: number; recordingCount: number; dbSizeBytes: number; recordingsBytes: number; dbPath: string; recordingsDir: string } | null>(null);

  const [canvasConfigured, setCanvasConfigured] = useState<boolean | null>(null);
  const [canvasInput, setCanvasInput] = useState('');
  const [canvasBusy, setCanvasBusy] = useState(false);
  const [canvasMsg, setCanvasMsg] = useState<string | null>(null);
  const [anthropicConfigured, setAnthropicConfigured] = useState<boolean | null>(null);
  const [anthropicInput, setAnthropicInput] = useState('');
  const [anthropicBusy, setAnthropicBusy] = useState(false);
  const [anthropicMsg, setAnthropicMsg] = useState<string | null>(null);

  const [openaiConfigured, setOpenaiConfigured] = useState<boolean | null>(null);
  const [openaiInput, setOpenaiInput] = useState('');
  const [openaiBusy, setOpenaiBusy] = useState(false);
  const [openaiMsg, setOpenaiMsg] = useState<string | null>(null);

  const [timeeditUrl, setTimeeditUrl] = useState('');
  const [canvasUrl, setCanvasUrl] = useState('');
  const [calStatus, setCalStatus] = useState<{ timeedit: { connected: boolean }; canvas: { connected: boolean } } | null>(null);
  const [calMsg, setCalMsg] = useState<string | null>(null);
  const [calBusy, setCalBusy] = useState(false);
  // Private feed URLs stay masked until the user asks to edit them.
  const [editFeeds, setEditFeeds] = useState(false);
  // Filesystem paths are detail; kept behind a disclosure.
  const [showPaths, setShowPaths] = useState(false);

  function refreshKeyStatuses() {
    api.anthropicKeyStatus().then((s) => setAnthropicConfigured(s.configured)).catch(() => setAnthropicConfigured(null));
    api.canvasTokenStatus().then((s) => setCanvasConfigured(s.configured)).catch(() => setCanvasConfigured(null));
    api.openaiKeyStatus().then((s) => setOpenaiConfigured(s.configured)).catch(() => setOpenaiConfigured(null));
  }

  function refreshCalStatus() {
    api.calendarStatus().then(setCalStatus).catch(() => setCalStatus(null));
  }

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        const t = isTheme(s.theme) ? s.theme : 'system';
        setTheme(t);
        applyTheme(t);
        setProvider(s.transcriptionProvider === 'local' ? 'local' : 'openai');
        setTimeeditUrl(s.timeeditIcsUrl || '');
        setCanvasUrl(s.canvasIcsUrl || '');
      })
      .catch(() => {
        /* backend unreachable — leave the defaults in place */
      });
    api.storageInfo().then(setStorage).catch(() => setStorage(null));
    refreshKeyStatuses();
    refreshCalStatus();
  }, []);

  async function saveCalendarUrls() {
    const trimmedTimeedit = timeeditUrl.trim();
    const trimmedCanvas = canvasUrl.trim();
    // The backend rejects non-http(s) feeds anyway; catching it here explains
    // the problem next to the field instead of as a later "not connected".
    const invalid = [trimmedTimeedit, trimmedCanvas].filter((u) => u && !/^https?:\/\//i.test(u));
    if (invalid.length > 0) {
      setCalMsg('Feed URLs must start with http:// or https://');
      return;
    }
    setCalBusy(true);
    setCalMsg(null);
    try {
      await Promise.all([
        api.setSetting('timeeditIcsUrl', trimmedTimeedit),
        api.setSetting('canvasIcsUrl', trimmedCanvas),
      ]);
      setCalMsg('Saved.');
      refreshCalStatus();
    } catch (err) {
      setCalMsg(err instanceof Error ? err.message : 'Could not save the feed URLs.');
    } finally {
      setCalBusy(false);
    }
  }

  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  async function exportBackup() {
    if (!window.studyOS) { setBackupMsg('Not running inside the desktop app.'); return; }
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const data = await api.exportBackup();
      const result = await window.studyOS.saveBackup(JSON.stringify(data, null, 2));
      if (result.saved) setBackupMsg(`Saved to ${result.path}`);
      else setBackupMsg(result.error ? `Export failed: ${result.error}` : 'Export cancelled.');
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBackupBusy(false);
    }
  }

  async function syncCanvasNow() {
    setCalBusy(true);
    setCalMsg(null);
    try {
      const r = await api.syncCanvas();
      setCalMsg(`Synced: ${r.created} new, ${r.updated} updated (${r.total} total in feed).`);
    } catch (err) {
      setCalMsg(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setCalBusy(false);
    }
  }

  async function changeTheme(t: Theme) {
    setTheme(t);
    applyTheme(t);
    cacheTheme(t); // so the next launch paints the right theme immediately
    await api.setSetting('theme', t).catch(() => { /* visual change already applied */ });
  }

  async function changeProvider(p: TranscriptionProvider) {
    const previous = provider;
    setProvider(p);
    try {
      await api.setSetting('transcriptionProvider', p);
    } catch {
      // Don't leave the UI claiming a provider the backend never accepted.
      setProvider(previous);
    }
  }

  // The main process only resolves these once the key has been pushed to the
  // backend, so the status can be re-read immediately afterwards — the old
  // fixed 300ms delay was both slower than necessary and occasionally too
  // short. `error` is returned rather than thrown, so check for it.
  async function runKeyAction(
    action: () => Promise<{ hasKey: boolean; error?: string }>,
    setBusy: (b: boolean) => void,
    setMsg: (m: string | null) => void,
    successMessage: string,
  ) {
    if (!window.studyOS) {
      setMsg('Not running inside the desktop app — cannot store the key securely.');
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const result = await action();
      setMsg(result.error ? result.error : successMessage);
      refreshKeyStatuses();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Could not update the key.');
    } finally {
      setBusy(false);
    }
  }

  async function saveAnthropicKey() {
    if (!anthropicInput.trim()) return;
    const key = anthropicInput.trim();
    await runKeyAction(() => window.studyOS!.setAnthropicKey(key), setAnthropicBusy, setAnthropicMsg, 'Saved.');
    setAnthropicInput('');
  }

  async function clearAnthropicKey() {
    await runKeyAction(() => window.studyOS!.clearAnthropicKey(), setAnthropicBusy, setAnthropicMsg, 'Removed.');
  }

  async function saveCanvasToken() {
    if (!canvasInput.trim()) return;
    const key = canvasInput.trim();
    await runKeyAction(() => window.studyOS!.setCanvasToken(key), setCanvasBusy, setCanvasMsg, 'Saved.');
    setCanvasInput('');
    api.canvasTokenStatus().then((s) => setCanvasConfigured(s.configured)).catch(() => {});
  }

  async function clearCanvasToken() {
    await runKeyAction(() => window.studyOS!.clearCanvasToken(), setCanvasBusy, setCanvasMsg, 'Removed.');
    setCanvasConfigured(false);
  }

  async function saveOpenaiKey() {
    if (!openaiInput.trim()) return;
    const key = openaiInput.trim();
    await runKeyAction(() => window.studyOS!.setOpenAIKey(key), setOpenaiBusy, setOpenaiMsg, 'Saved.');
    setOpenaiInput('');
  }

  async function clearOpenaiKey() {
    await runKeyAction(() => window.studyOS!.clearOpenAIKey(), setOpenaiBusy, setOpenaiMsg, 'Removed.');
  }

  return (
    <div>
      <PageHeader title="Settings" subtitle="Appearance, connections, transcription, storage and backups." />

      <h2 className="settings-group">Appearance</h2>
      <div className="card" style={{ marginBottom: 20, display: 'flex', gap: 8 }}>
        {THEMES.map((t) => (
          <button
            key={t}
            className={'btn' + (theme === t ? '' : ' secondary')}
            onClick={() => changeTheme(t)}
          >
            {t[0].toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      <h2 className="settings-group">Calendar &amp; Assignments</h2>
      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ marginBottom: 8 }}>
          <span className={'status-dot ' + (calStatus?.timeedit.connected ? 'status-ok' : 'status-bad')} />
          TimeEdit — {calStatus === null ? 'checking…' : calStatus.timeedit.connected ? 'connected' : 'not connected'}
        </div>
        <div style={{ marginBottom: 14 }}>
          <span className={'status-dot ' + (calStatus?.canvas.connected ? 'status-ok' : 'status-bad')} />
          Canvas — {calStatus === null ? 'checking…' : calStatus.canvas.connected ? 'connected' : 'not connected'}
        </div>

        {/* Feed URLs are effectively passwords — anyone holding one can read
            the whole schedule — so they stay hidden until explicitly edited
            rather than sitting in plain sight on a settings page. */}
        {!editFeeds ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="meta">
              {timeeditUrl || canvasUrl ? 'Feed addresses are saved and hidden.' : 'No feed addresses saved yet.'}
            </span>
            <button className="btn secondary" onClick={() => setEditFeeds(true)}>Edit feeds</button>
            <button className="btn secondary" onClick={syncCanvasNow} disabled={calBusy}>Sync Canvas now</button>
          </div>
        ) : (
          <>
            <div className="field">
              <label htmlFor="timeedit-url">TimeEdit calendar feed URL (schedule — authoritative over Canvas)</label>
              <input id="timeedit-url" type="password" autoComplete="off" spellCheck={false} value={timeeditUrl} onChange={(e) => setTimeeditUrl(e.target.value)} placeholder="https://example.org/calendar.ics" />
            </div>
            <div className="field">
              <label htmlFor="canvas-url">Canvas calendar feed URL (assignments)</label>
              <input id="canvas-url" type="password" autoComplete="off" spellCheck={false} value={canvasUrl} onChange={(e) => setCanvasUrl(e.target.value)} placeholder="https://example.org/calendar.ics" />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" onClick={saveCalendarUrls} disabled={calBusy}>{calBusy ? 'Working…' : 'Save URLs'}</button>
              <button className="btn secondary" onClick={() => setEditFeeds(false)}>Done</button>
            </div>
            <p className="meta" style={{ marginTop: 8 }}>
              Each school account has its own private feed URL — find yours in Canvas (Calendar → Calendar Feed) and TimeEdit (Subscribe/Abonnér). Treat these like a password: anyone with the URL can read your schedule.
            </p>
          </>
        )}
        {calMsg && <p className="meta" style={{ marginTop: 8 }}>{calMsg}</p>}
      </div>

      <h2 className="settings-group">Transcription</h2>
      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <button className={'btn' + (provider === 'openai' ? '' : ' secondary')} onClick={() => changeProvider('openai')}>OpenAI (cloud)</button>
          <button className={'btn' + (provider === 'local' ? '' : ' secondary')} onClick={() => changeProvider('local')}>Local Whisper (offline)</button>
        </div>
        <p className="meta">
          {provider === 'openai'
            ? 'Fast (~1–5 min for an hour of audio), ~$0.006/min, needs the OpenAI key below, audio leaves your machine.'
            : 'Free, private, fully offline (whisper-medium) — runs roughly at or a bit slower than real-time on CPU, no key needed.'}
        </p>

        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
          <div style={{ marginBottom: 10 }}>
            <span className={'status-dot ' + (openaiConfigured ? 'status-ok' : 'status-bad')} />
            {openaiConfigured === null ? 'Checking…' : openaiConfigured ? 'OpenAI key configured' : 'No OpenAI key configured'}
          </div>
          <div className="field">
            <label htmlFor="openai-key">OpenAI API key</label>
            <input
              id="openai-key" type="password" value={openaiInput}
              onChange={(e) => setOpenaiInput(e.target.value)} placeholder="sk-…"
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={saveOpenaiKey} disabled={openaiBusy || !openaiInput.trim()}>{openaiBusy ? 'Saving…' : 'Save'}</button>
            {openaiConfigured && <button className="btn secondary" onClick={clearOpenaiKey} disabled={openaiBusy}>Remove</button>}
          </div>
          {openaiMsg && <p className="meta" style={{ marginTop: 8 }}>{openaiMsg}</p>}
          <p className="meta" style={{ marginTop: 8 }}>
            Encrypted at rest via Windows' OS-level credential storage (Electron <code>safeStorage</code>) — never written to the database or a plain config file. Get a key at{' '}
            <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com</a>.
          </p>
        </div>
      </div>

      {/* Canvas publishes each course's fremdriftsplan on a page or in Files,
          neither of which the calendar feed can see. */}
      <h2 className="settings-group">Canvas access token (course plans)</h2>
      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ marginBottom: 10 }}>
          <span className={'status-dot ' + (canvasConfigured ? 'status-ok' : 'status-bad')} />
          {canvasConfigured === null ? 'Checking…' : canvasConfigured ? 'Token configured' : 'No token configured'}
        </div>
        <p className="meta" style={{ marginBottom: 10, maxWidth: '62ch' }}>
          Lets Study OS read your Canvas course pages and files, so those courses' topics
          keep themselves up to date. Stored encrypted on this machine and never sent
          anywhere except Canvas.
        </p>
        <p className="meta" style={{ marginBottom: 10, maxWidth: '62ch' }}>
          Note: USN has disabled student-generated tokens — Canvas will refuse to create one
          and tell you to ask an administrator. Leave this empty unless an administrator
          issues you a token. Course sites with their own login (see a course's Sources tab)
          work without any of this.
        </p>
        <div className="field">
          <label htmlFor="canvas-token">Canvas access token</label>
          <input
            id="canvas-token" type="password" value={canvasInput}
            autoComplete="new-password"
            onChange={(e) => setCanvasInput(e.target.value)} placeholder="Paste the token"
          />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={saveCanvasToken} disabled={canvasBusy || !canvasInput.trim()}>
            {canvasBusy ? 'Saving…' : 'Save'}
          </button>
          {canvasConfigured && (
            <button className="btn secondary" onClick={clearCanvasToken} disabled={canvasBusy}>Remove</button>
          )}
        </div>
        {canvasMsg && <div className="inline-notice tone-accent" style={{ marginTop: 10 }}>{canvasMsg}</div>}
      </div>

      <h2 className="settings-group">Claude API key (study packs)</h2>
      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ marginBottom: 10 }}>
          <span className={'status-dot ' + (anthropicConfigured ? 'status-ok' : 'status-bad')} />
          {anthropicConfigured === null ? 'Checking…' : anthropicConfigured ? 'Key configured' : 'No key configured'}
        </div>
        <div className="field">
          <label htmlFor="anthropic-key">Anthropic API key</label>
          <input
            id="anthropic-key" type="password" value={anthropicInput}
            onChange={(e) => setAnthropicInput(e.target.value)} placeholder="sk-ant-…"
          />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={saveAnthropicKey} disabled={anthropicBusy || !anthropicInput.trim()}>{anthropicBusy ? 'Saving…' : 'Save'}</button>
          {anthropicConfigured && <button className="btn secondary" onClick={clearAnthropicKey} disabled={anthropicBusy}>Remove</button>}
        </div>
        {anthropicMsg && <p className="meta" style={{ marginTop: 8 }}>{anthropicMsg}</p>}
        <p className="meta" style={{ marginTop: 8 }}>
          Encrypted at rest the same way as the OpenAI key above. Get a key at{' '}
          <a href="https://console.anthropic.com" target="_blank" rel="noopener">console.anthropic.com</a>.
        </p>
      </div>

      <h2 className="settings-group">Storage</h2>
      <div className="card" style={{ marginBottom: 20 }}>
        {storage ? (
          <>
            <div>{storage.noteCount} note{storage.noteCount === 1 ? '' : 's'} · {storage.recordingCount} recording{storage.recordingCount === 1 ? '' : 's'}</div>
            {/* Full filesystem paths are detail, not something to read every
                time this page opens — the brief puts them behind Manage. */}
            <button
              className="disclosure"
              onClick={() => setShowPaths((v) => !v)}
              aria-expanded={showPaths}
              style={{ marginTop: 4 }}
            >
              <Icon name={showPaths ? 'chevron-down' : 'chevron-right'} size={16} />
              Manage
            </button>
            {showPaths && (
              <>
                <div className="meta" style={{ marginTop: 6, wordBreak: 'break-all' }}>
                  Database: {storage.dbPath} ({(storage.dbSizeBytes / 1024).toFixed(1)} KB)
                </div>
                <div className="meta" style={{ marginTop: 2, wordBreak: 'break-all' }}>
                  Recordings: {storage.recordingsDir} ({(storage.recordingsBytes / (1024 * 1024)).toFixed(1)} MB)
                </div>
              </>
            )}
          </>
        ) : (
          <span className="empty" style={{ padding: 0 }}>Loading…</span>
        )}
      </div>

      <h2 className="settings-group">Backup</h2>
      <div className="card">
        <button className="btn secondary" onClick={exportBackup} disabled={backupBusy}>{backupBusy ? 'Exporting…' : 'Export JSON backup'}</button>
        {backupMsg && <p className="meta" style={{ marginTop: 8 }}>{backupMsg}</p>}
        <p className="meta" style={{ marginTop: 8 }}>Exports tasks/notes/progress/transcripts/study packs as JSON. Audio files aren't included — they live separately as real files.</p>
      </div>
    </div>
  );
}
