// Opening and closing a notebook directory.
import path from 'node:path';
import { closedError, loadCatalog, saveCatalog } from './catalog.mjs';
import { DEFAULTS, loadConfig, saveConfig } from './config.mjs';
import { ensureDir, exists } from './fsx.mjs';
import { acquireLock, releaseLock } from './lock.mjs';
import { NOTES_DIR } from './storage.mjs';

/**
 * Opens (and by default creates) the notebook in `dir`.
 * options: { create? = true, name?, clock? = Date.now }. Resolves to the notebook handle.
 */
export async function open(dir, options) {
  const { create = true, name, clock = Date.now } = options || {};
  if (typeof dir !== 'string' || !dir) throw new Error('dir is required');
  if (typeof clock !== 'function') throw new Error('clock must be a function');
  const nb = { dir, config: null, catalog: null, clock, lockPath: null, closed: false };
  try {
    const found = await exists(dir);
    if (!found && !create) throw new Error(`not a notebook: ${dir}`);
    await ensureDir(dir);
    let config = await loadConfig(dir);
    if (!config) {
      if (!create) throw new Error(`not a notebook: ${dir}`);
      config = await saveConfig(dir, { ...DEFAULTS, name: name ?? path.basename(path.resolve(dir)) });
    }
    nb.config = config;
    nb.lockPath = await acquireLock(dir);
    await ensureDir(path.join(dir, NOTES_DIR));
    nb.catalog = await loadCatalog(dir);
  } catch (err) {
    if (nb.lockPath) {
      try {
        await releaseLock(nb.lockPath);
      } catch {
        // keep the original error
      }
    }
    throw err;
  }
  return nb;
}

/** Saves the catalog and releases the lock. Closing twice is fine. */
export async function close(nb) {
  if (closedError(nb)) return;
  await saveCatalog(nb);
  await releaseLock(nb.lockPath);
  nb.closed = true;
}
