// Copying a notebook to a backup directory and restoring it from one.
import path from 'node:path';
import { eachSeries, waterfall } from '../vendor/mini-async.mjs';
import { CATALOG_FILE, closedError, entryIds, loadCatalog, saveCatalog } from './catalog.mjs';
import { CONFIG_FILE } from './config.mjs';
import { copyFile, ensureDir, exists, isMissing, readJson, remove, writeJson } from './fsx.mjs';
import { JOURNAL_FILE, appendEvent } from './journal.mjs';
import { NOTES_DIR, notePath } from './storage.mjs';

export const MANIFEST_FILE = 'MANIFEST.json';

/** Copies notebook.json, catalog.json, journal.log and every note into destDir, plus a MANIFEST.json. Gives { notes }. */
export function backup(nb, destDir, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  const ids = entryIds(nb);
  waterfall(
    [
      (next) => saveCatalog(nb, next),
      (next) => ensureDir(path.join(destDir, NOTES_DIR), next),
      (next) => copyFile(path.join(nb.dir, CONFIG_FILE), path.join(destDir, CONFIG_FILE), next),
      (next) => copyFile(path.join(nb.dir, CATALOG_FILE), path.join(destDir, CATALOG_FILE), next),
      (next) => exists(path.join(nb.dir, JOURNAL_FILE), next),
      (hasJournal, next) => {
        if (!hasJournal) return next(null);
        copyFile(path.join(nb.dir, JOURNAL_FILE), path.join(destDir, JOURNAL_FILE), next);
      },
      (next) => eachSeries(ids, (id, done) => copyFile(notePath(nb, id), path.join(destDir, NOTES_DIR, `${id}.json`), done), next),
      (next) => writeJson(path.join(destDir, MANIFEST_FILE), { name: nb.config.name, notes: ids.length, ids }, next),
    ],
    (err) => {
      if (err) return cb(err);
      cb(null, { notes: ids.length });
    },
  );
}

/** Replaces the notebook's notes and catalog with those of a backup made by backup(). Gives { notes }. */
export function restore(nb, srcDir, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  readJson(path.join(srcDir, MANIFEST_FILE), (err, manifest) => {
    if (isMissing(err)) return cb(new Error(`not a backup: ${srcDir}`));
    if (err) return cb(err);
    loadCatalog(srcDir, (err2, catalog) => {
      if (err2) return cb(err2);
      const current = entryIds(nb);
      eachSeries(
        current,
        (id, next) => remove(notePath(nb, id), (e) => next(isMissing(e) ? null : e)),
        (err3) => {
          if (err3) return cb(err3);
          eachSeries(
            manifest.ids,
            (id, next) => copyFile(path.join(srcDir, NOTES_DIR, `${id}.json`), notePath(nb, id), next),
            (err4) => {
              if (err4) return cb(err4);
              nb.catalog = catalog;
              saveCatalog(nb, (err5) => {
                if (err5) return cb(err5);
                appendEvent(nb, 'restore', null, (err6) => {
                  if (err6) return cb(err6);
                  cb(null, { notes: manifest.ids.length });
                });
              });
            },
          );
        },
      );
    });
  });
}
