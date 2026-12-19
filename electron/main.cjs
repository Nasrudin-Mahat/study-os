const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');
const { app, BrowserWindow, Menu, session, ipcMain, safeStorage, dialog, shell } = require('electron');

let serverProcess = null;
let mainWindow = null;

// Regenerated every launch, handed to the backend via env and to the renderer
// via preload. A web page in the user's browser can reach 127.0.0.1:4310 but
// cannot read this value, so it can't call the API.
const API_TOKEN = require('node:crypto').randomBytes(32).toString('hex');

// Synchronous on purpose — preload needs the value before the renderer makes
// its first API call, and an async handshake would race the initial fetches.
ipcMain.on('app:get-api-token', (e) => { e.returnValue = API_TOKEN; });

// Electron auto-generates a File/Edit/View/Window/Help menu bar if nothing
// sets one explicitly. The app has never added a single item to it — it's
// pure unstyled default chrome that clashes with the rest of the design
// system — so drop it everywhere rather than leave a dead vestigial menu.
Menu.setApplicationMenu(null);

ipcMain.handle('backup:save', async (_e, jsonString) => {
  if (typeof jsonString !== 'string') return { saved: false, error: 'Nothing to export.' };
  const defaultName = `study-os-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Study OS backup',
    defaultPath: defaultName,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { saved: false };
  try {
    // Write to a temp file first, then rename: a failure partway through
    // (disk full, permissions) then can't leave a truncated file sitting
    // where the user believes a complete backup is.
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, jsonString, 'utf8');
    fs.renameSync(tmpPath, filePath);
    return { saved: true, path: filePath };
  } catch (err) {
    console.error('[main] backup save failed:', err);
    return { saved: false, error: err.message };
  }
});

// API keys are secrets: encrypted at rest via Electron's OS-level safeStorage
// (only available in this main process, not the plain-Node child process
// running the backend), and pushed to the backend in memory only — never
// written to SQLite or a .env file. Each provider gets its own file +
// internal push endpoint + IPC channel set, via this one factory.
function registerSecret(name, internalRoute) {
  function file() {
    return path.join(app.getPath('userData'), 'secrets', `${name}-key.enc`);
  }
  async function pushToBackend(plainKey) {
    const port = process.env.STUDY_OS_SERVER_PORT || '4310';
    // The backend's startup time varies (it was seen taking longer than the
    // old 5×500ms=2.5s budget at least once, silently leaving a stored key
    // un-pushed after a restart). 20×750ms=15s gives real headroom.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const res = await fetch(`http://localhost:${port}${internalRoute}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'x-study-os-token': API_TOKEN },
          body: JSON.stringify({ key: plainKey || '' }),
        });
        if (res.ok) return;
      } catch { /* backend not up yet — retry */ }
      await new Promise((r) => setTimeout(r, 750));
    }
    console.error(`[main] could not reach backend to push ${name} key`);
  }
  function loadAndPush() {
    const f = file();
    if (!fs.existsSync(f)) return;
    try {
      pushToBackend(safeStorage.decryptString(fs.readFileSync(f)));
    } catch (err) {
      console.error(`[main] failed to decrypt stored ${name} key:`, err.message);
    }
  }
  ipcMain.handle(`secrets:set-${name}-key`, async (_e, key) => {
    if (key !== undefined && key !== null && typeof key !== 'string') {
      return { hasKey: fs.existsSync(file()), error: 'Invalid key value.' };
    }
    try {
      const f = file();
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (!key) {
        fs.rmSync(f, { force: true });
        await pushToBackend('');
        return { hasKey: false };
      }
      // On a machine with no OS keyring available, encryptString throws a
      // fairly opaque error. Refusing up front — rather than falling back to
      // writing the key in plaintext — keeps the security guarantee intact.
      if (!safeStorage.isEncryptionAvailable()) {
        return { hasKey: false, error: 'OS secure storage is unavailable, so the key cannot be stored safely.' };
      }
      fs.writeFileSync(f, safeStorage.encryptString(key));
      await pushToBackend(key);
      return { hasKey: true };
    } catch (err) {
      console.error(`[main] failed to store ${name} key:`, err);
      return { hasKey: false, error: err.message };
    }
  });
  ipcMain.handle(`secrets:clear-${name}-key`, async () => {
    try {
      fs.rmSync(file(), { force: true });
      await pushToBackend('');
      return { hasKey: false };
    } catch (err) {
      console.error(`[main] failed to clear ${name} key:`, err);
      return { hasKey: false, error: err.message };
    }
  });
  ipcMain.handle(`secrets:get-${name}-key-status`, () => ({ hasKey: fs.existsSync(file()) }));
  return { loadAndPush };
}

const anthropicSecret = registerSecret('anthropic', '/api/internal/anthropic-key');
const openaiSecret = registerSecret('openai', '/api/internal/openai-key');
// A Canvas personal access token. Same shape as the others: encrypted at
// rest here, held in memory only by the backend. It unlocks the course pages
// and Files that the calendar feed cannot see — which is where every
// lecturer actually publishes their fremdriftsplan.
const canvasSecret = registerSecret('canvas', '/api/internal/canvas-token');

/**
 * Per-source course logins (HTTP Basic).
 *
 * Same security shape as registerSecret above — safeStorage at rest, pushed
 * to the backend in memory only — but keyed by assignment-source id and
 * holding a username/password pair rather than a single key, so it gets its
 * own small registry instead of contorting the singleton factory.
 *
 * Intended for a shared, lecturer-issued course password. The renderer can
 * ask *which* sources have a login stored, but can never read one back.
 */
function sourceLoginFile(id) {
  return path.join(app.getPath('userData'), 'secrets', `source-${Number(id)}.enc`);
}

function readAllSourceLogins() {
  const dir = path.join(app.getPath('userData'), 'secrets');
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const m = name.match(/^source-(\d+)\.enc$/);
    if (!m) continue;
    try {
      out[m[1]] = JSON.parse(safeStorage.decryptString(fs.readFileSync(path.join(dir, name))));
    } catch (err) {
      console.error(`[main] failed to decrypt stored login for source ${m[1]}:`, err.message);
    }
  }
  return out;
}

async function pushSourceLogins() {
  const port = process.env.STUDY_OS_SERVER_PORT || '4310';
  const credentials = readAllSourceLogins();
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const res = await fetch(`http://localhost:${port}/api/internal/source-credentials`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-study-os-token': API_TOKEN },
        body: JSON.stringify({ credentials }),
      });
      if (res.ok) return;
    } catch { /* backend not up yet — retry */ }
    await new Promise((r) => setTimeout(r, 750));
  }
  console.error('[main] could not reach backend to push source logins');
}

ipcMain.handle('secrets:set-source-login', async (_e, id, username, password) => {
  if (!Number.isFinite(Number(id)) || typeof username !== 'string' || typeof password !== 'string') {
    return { ok: false, error: 'Invalid login details.' };
  }
  if (!username || !password) return { ok: false, error: 'Both a username and a password are required.' };
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      // Never fall back to writing a password in plaintext.
      return { ok: false, error: 'OS secure storage is unavailable, so the login cannot be stored safely.' };
    }
    const f = sourceLoginFile(id);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, safeStorage.encryptString(JSON.stringify({ username, password })));
    await pushSourceLogins();
    return { ok: true };
  } catch (err) {
    console.error('[main] failed to store source login:', err);
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('secrets:clear-source-login', async (_e, id) => {
  try {
    fs.rmSync(sourceLoginFile(id), { force: true });
    await pushSourceLogins();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Ids only — the credentials themselves never cross back to the renderer.
ipcMain.handle('secrets:list-source-logins', () => Object.keys(readAllSourceLogins()).map(Number));

function loadStoredKeyAndPush() {
  anthropicSecret.loadAndPush();
  openaiSecret.loadAndPush();
  canvasSecret.loadAndPush();
  pushSourceLogins();
}

// Electron's own bundled Node build is older than the system Node we need
// (server/db.cjs uses `node:sqlite`, which the Electron 33 Node ABI predates).
// So the backend is spawned with the real system Node, not Electron's fork().
// TODO(Phase 8 packaging): a packaged installer can't assume the end user has
// Node installed — revisit then (bundle a Node runtime, or move off
// node:sqlite to a WASM/prebuilt-native option that runs inside Electron's
// own Node).
function resolveSystemNode() {
  if (process.env.STUDY_OS_NODE_BIN) return process.env.STUDY_OS_NODE_BIN;
  try {
    const finder = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(finder, ['node'], { encoding: 'utf8' });
    const first = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (first) return first;
  } catch (err) {
    console.error('[main] could not locate system node via PATH:', err.message);
  }
  // A double-clicked shortcut can inherit a stale PATH (e.g. Explorer hasn't
  // re-read env vars since Node was installed, no reboot yet) even though
  // Node is really there — so also try the well-known install locations
  // directly before giving up.
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe'),
    ];
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
  }
  return 'node';
}

let quitting = false;
let restartAttempts = 0;
let restartResetTimer = null;

/**
 * Where the backend's output goes: a log file, never an inherited console.
 *
 * It used to be `stdio: 'inherit'`, which hands the backend whatever console
 * launched the app. When that console goes away — a terminal closed after
 * `npm start`, or a tool session ending — the handles stay open but every
 * write to them fails. One failed console.error threw inside the
 * uncaught-exception handler, which logged the new error, which failed
 * again: an infinite loop pinning a core, the window up but the backend
 * answering nothing. A file cannot disappear out from under the process, and
 * the logs survive to be read afterwards, which the inherited console never
 * allowed in the first place.
 */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function openBackendLog(userDataDir) {
  const dir = path.join(userDataDir, 'logs');
  const file = path.join(dir, 'backend.log');
  try {
    fs.mkdirSync(dir, { recursive: true });
    // One generation of history is enough to see what happened before a
    // restart, without the file growing without bound over a semester.
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_LOG_BYTES) {
      fs.renameSync(file, path.join(dir, 'backend.old.log'));
    }
    const fd = fs.openSync(file, 'a');
    fs.writeSync(fd, `\n===== backend start ${new Date().toISOString()} =====\n`);
    return fd;
  } catch (err) {
    // No log is better than no backend: discard output rather than inherit.
    console.error('[main] could not open backend log, discarding output:', err.message);
    return 'ignore';
  }
}

function startServer() {
  const userDataDir = app.getPath('userData');
  const nodeBin = resolveSystemNode();
  const logOut = openBackendLog(userDataDir);
  serverProcess = spawn(nodeBin, [path.join(__dirname, '..', 'server', 'index.cjs')], {
    env: {
      ...process.env,
      STUDY_OS_USER_DATA: userDataDir,
      STUDY_OS_SERVER_PORT: '4310',
      // Shared secret proving a request came from this app's own renderer.
      // The backend binds loopback, but loopback is reachable from any web
      // page the user happens to have open, and the API has no auth of its
      // own — so without this, any website could read the whole database.
      STUDY_OS_API_TOKEN: API_TOKEN,
      // Lets the backend notice if this process disappears without being able
      // to signal it (Windows detached children get no such signal), so it
      // shuts down instead of holding port 4310 against the next launch.
      STUDY_OS_PARENT_PID: String(process.pid),
      // This network setup resets long-lived IPv6 HTTPS transfers (seen
      // downloading the Whisper model) — force IPv4 DNS resolution for the
      // backend process to avoid that.
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--dns-result-order=ipv4first'].filter(Boolean).join(' '),
    },
    // stdin unused; stdout and stderr to the log file (see openBackendLog).
    stdio: ['ignore', logOut, logOut],
    // On Windows, a console-attached child in the SAME process group as this
    // one can be killed by a console control event (Ctrl+C/Break, or one
    // some tooling sends) meant for a sibling — seen as an unexplained
    // STATUS_CONTROL_C_EXIT (3221225786) crash. Giving it its own process
    // group isolates it from that.
    detached: process.platform === 'win32',
  });
  // The child now holds its own duplicate of the log handle; ours is spare.
  // Closing it stops each auto-restart from leaking another open file.
  if (typeof logOut === 'number') {
    try { fs.closeSync(logOut); } catch { /* already closed */ }
  }
  serverProcess.on('error', (err) => {
    console.error('[main] failed to start local server:', err.message);
  });

  // The cap exists to stop a crash-loop, but it used to be a lifetime total:
  // three unrelated blips days apart would permanently disable recovery. Once
  // the server has stayed up a while, treat it as healthy again.
  clearTimeout(restartResetTimer);
  restartResetTimer = setTimeout(() => { restartAttempts = 0; }, 60_000);

  serverProcess.on('exit', (code) => {
    if (quitting) {
      // Expected: stopServer() force-terminates the tree on quit, which
      // surfaces as a non-zero code even though nothing went wrong.
      console.log('[main] local server stopped (app is quitting)');
      return;
    }
    console.log(`[main] local server exited with code ${code}`);
    if (code === 3) {
      // Port already taken (see the EADDRINUSE branch in server/index.cjs).
      // Restarting cannot help, and the existing backend is likely serving
      // this window perfectly well already.
      console.error('[main] backend port is already in use — not restarting.');
      return;
    }
    // Auto-recover from an unexpected crash rather than leaving the app
    // silently broken; cap retries so a persistent failure doesn't loop.
    if (restartAttempts < 3) {
      restartAttempts += 1;
      console.log(`[main] restarting local server (attempt ${restartAttempts})`);
      setTimeout(() => { startServer(); loadStoredKeyAndPush(); }, 500);
    } else {
      console.error('[main] local server crashed repeatedly — not restarting again');
    }
  });
}

// `detached` on Windows puts the backend in its own process group, so a plain
// .kill() can leave it (and anything it spawned, e.g. ffmpeg) running. Tear
// down the whole tree so the port is free for the next launch.
function stopServer() {
  if (!serverProcess || serverProcess.killed) return;
  const pid = serverProcess.pid;
  if (process.platform === 'win32' && pid) {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    } catch { /* already gone, or taskkill unavailable — fall through */ }
  }
  try { serverProcess.kill(); } catch { /* already gone */ }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 860,
    minHeight: 560,
    backgroundColor: '#0b1017',
    // .ico carries the multiple sizes Windows expects for the title bar and
    // Alt-Tab; the .png only ever supplied one.
    icon: path.join(__dirname, 'app-icon.ico'),
    show: false, // revealed on ready-to-show to avoid a white flash
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // The renderer only ever needs its own origin. Anything else — a stray
  // link, an injected redirect — should open in the user's real browser
  // rather than taking over the app window with a page that has preload
  // access. Both hooks are Electron security baseline.
  const allowedOrigin = process.env.STUDY_OS_DEV_URL
    ? new URL(process.env.STUDY_OS_DEV_URL).origin
    : null;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const isSameOrigin = allowedOrigin ? url.startsWith(allowedOrigin) : url.startsWith('file://');
    if (!isSameOrigin) {
      event.preventDefault();
      openExternal(url);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  const devUrl = process.env.STUDY_OS_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'dist', 'index.html'));
  }

  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    console.error(`[main] renderer failed to load (${errorCode} ${errorDescription}): ${validatedURL}`);
  });
}

// Only ever hand http(s) to the OS — shell.openExternal will happily launch
// other schemes, which is a well-known Electron footgun.
function openExternal(url) {
  try {
    const { protocol } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:') shell.openExternal(url);
  } catch { /* not a URL we can safely hand off */ }
}

// A second instance would fight the first over port 4310 and the SQLite file.
// Focus the existing window instead.
// The taskbar identity. Launched through the stock electron.exe (see
// scripts/make-shortcuts.cjs for why), Windows would otherwise file the window
// under "Electron". Must match the appUserModelId written into the shortcuts,
// or a pinned icon and the running window show up as two separate buttons.
if (process.platform === 'win32') app.setAppUserModelId('no.usn.nasrudin.studyos');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    // No feature in the app requests camera, microphone, geolocation or
    // notifications any more (the Lecture Recorder that needed mic access was
    // removed), so nothing legitimate should reach this handler.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);

    startServer();
    createWindow();
    loadStoredKeyAndPush();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  quitting = true;
  stopServer();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  stopServer();
});
