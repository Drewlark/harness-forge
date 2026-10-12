// A lock file so that two processes do not open the same notebook at once.
import fs from 'node:fs';
import path from 'node:path';

export const LOCK_FILE = '.lock';

/** Creates <dir>/.lock. Fails if it already exists. Gives the lock file's path. */
export function acquireLock(dir, cb) {
  const lockPath = path.join(dir, LOCK_FILE);
  fs.writeFile(lockPath, String(process.pid), { flag: 'wx' }, (err) => {
    if (err && err.code === 'EEXIST') return cb(new Error(`notebook is locked: ${dir}`));
    if (err) return cb(err);
    cb(null, lockPath);
  });
}

/** Removes the lock file. A lock that is already gone is not an error. */
export function releaseLock(lockPath, cb) {
  fs.unlink(lockPath, (err) => {
    if (err && err.code !== 'ENOENT') return cb(err);
    cb(null);
  });
}

/** Whether <dir> is currently locked. */
export function isLocked(dir, cb) {
  fs.access(path.join(dir, LOCK_FILE), (err) => cb(null, !err));
}
