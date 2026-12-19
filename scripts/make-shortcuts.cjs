const path = require('node:path');
const fs = require('node:fs');
const { app, shell } = require('electron');

/**
 * Points every Study OS shortcut at the stock Electron binary.
 *
 * Why this exists: Windows Smart App Control, in enforcing mode, blocks
 * unsigned executables that have no reputation with Microsoft. The packaged
 * "Nasrudin Study OS.exe" is electron.exe rewritten by electron-packager to
 * embed the icon and product name — which gives it a hash nobody else on
 * earth has, and so no reputation at all. The untouched electron.exe in
 * node_modules is byte-identical to the copy on millions of machines, and
 * runs.
 *
 * So the app is launched as `electron.exe <project folder>` — the same
 * production build, from the same folder, with the same data — and the
 * shortcut supplies the icon and name instead of the binary. Smart App
 * Control stays on; nothing about the machine's security is changed.
 *
 * Run with:  npm run shortcuts
 */

const APP_ID = 'no.usn.nasrudin.studyos';
const NAME = 'Nasrudin Study OS';

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const options = {
    target: process.execPath,
    args: `"${root}"`,
    cwd: root,
    icon: path.join(root, 'electron', 'app-icon.ico'),
    iconIndex: 0,
    description: NAME,
    // Must match app.setAppUserModelId in main.cjs, or Windows shows the
    // running window as a separate taskbar button from the pinned shortcut.
    appUserModelId: APP_ID,
  };

  const appData = app.getPath('appData');
  const locations = [
    path.join(app.getPath('desktop'), `${NAME}.lnk`),
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${NAME}.lnk`),
    // Only rewritten if already pinned — pinning is the user's choice, not ours.
    path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', `${NAME}.lnk`),
  ];

  for (const link of locations) {
    const isPin = link.includes('User Pinned');
    if (isPin && !fs.existsSync(link)) continue;
    const ok = shell.writeShortcutLink(link, fs.existsSync(link) ? 'replace' : 'create', options);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${link}`);
  }
  app.quit();
});
