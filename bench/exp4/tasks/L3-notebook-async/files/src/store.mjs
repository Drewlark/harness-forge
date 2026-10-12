// Opening and closing a notebook directory.
import path from 'node:path';
import { waterfall } from '../vendor/mini-async.mjs';
import { closedError, loadCatalog, saveCatalog } from './catalog.mjs';
import { DEFAULTS, loadConfig, saveConfig } from './config.mjs';
import { ensureDir, exists } from './fsx.mjs';
import { acquireLock, releaseLock } from './lock.mjs';
import { NOTES_DIR } from './storage.mjs';

/**
 * Opens (and by default creates) the notebook in `dir`.
 * options: { create? = true, name?, clock? = Date.now }. Gives the notebook handle.
 */
export function open(dir, options, cb) {
  const { create = true, name, clock = Date.now } = options || {};
  if (typeof dir !== 'string' || !dir) return process.nextTick(cb, new Error('dir is required'));
  if (typeof clock !== 'function') return process.nextTick(cb, new Error('clock must be a function'));
  const nb = { dir, config: null, catalog: null, clock, lockPath: null, closed: false };
  waterfall(
    [
      (next) => exists(dir, next),
      (found, next) => {
        if (!found && !create) return next(new Error(`not a notebook: ${dir}`));
        ensureDir(dir, next);
      },
      (next) => loadConfig(dir, next),
      (config, next) => {
        if (config) return next(null, config);
        if (!create) return next(new Error(`not a notebook: ${dir}`));
        saveConfig(dir, { ...DEFAULTS, name: name ?? path.basename(path.resolve(dir)) }, next);
      },
      (config, next) => {
        nb.config = config;
        acquireLock(dir, next);
      },
      (lockPath, next) => {
        nb.lockPath = lockPath;
        ensureDir(path.join(dir, NOTES_DIR), next);
      },
      (next) => loadCatalog(dir, next),
    ],
    (err, catalog) => {
      if (err) {
        if (!nb.lockPath) return cb(err);
        return releaseLock(nb.lockPath, () => cb(err));
      }
      nb.catalog = catalog;
      cb(null, nb);
    },
  );
}

/** Saves the catalog and releases the lock. Closing twice is fine. */
export function close(nb, cb) {
  if (closedError(nb)) return process.nextTick(cb, null);
  saveCatalog(nb, (err) => {
    if (err) return cb(err);
    releaseLock(nb.lockPath, (err2) => {
      if (err2) return cb(err2);
      nb.closed = true;
      cb(null);
    });
  });
}
