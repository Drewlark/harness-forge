// A lock file so that two processes do not open the same notebook at once.
import fs from 'node:fs/promises';
import path from 'node:path';

export const LOCK_FILE = '.lock';

/** Creates <dir>/.lock. Fails if it already exists. Resolves to the lock file's path. */
export async function acquireLock(dir) {
  const lockPath = path.join(dir, LOCK_FILE);
  try {
    await fs.writeFile(lockPath, String(process.pid), { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error(`notebook is locked: ${dir}`);
    throw err;
  }
  return lockPath;
}

/** Removes the lock file. A lock that is already gone is not an error. */
export async function releaseLock(lockPath) {
  try {
    await fs.unlink(lockPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/** Whether <dir> is currently locked. */
export async function isLocked(dir) {
  try {
    await fs.access(path.join(dir, LOCK_FILE));
    return true;
  } catch {
    return false;
  }
}
