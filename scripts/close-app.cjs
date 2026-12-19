const { execFileSync } = require('node:child_process');

/**
 * Closes the packaged app before packaging over it.
 *
 * electron-packager deletes and rewrites release/ under --overwrite, which
 * fails with `EBUSY: resource busy or locked, unlink ... icudtl.dat` while a
 * running instance still holds handles in that folder. Worse, it can fail
 * *after* deleting the old build, leaving no release at all.
 *
 * Run automatically as npm's `prepackage` hook. The app usually isn't
 * running, so taskkill failing is the normal case and is ignored.
 */
if (process.platform === 'win32') {
  try {
    execFileSync('taskkill', ['/IM', 'Nasrudin Study OS.exe', '/F', '/T'], { stdio: 'ignore' });
    console.log('[package] closed the running app so release/ can be replaced');
  } catch {
    // Not running — nothing to close.
  }
}
