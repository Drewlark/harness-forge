// Copying a notebook to a backup directory and restoring it from one.
import path from 'node:path';
import { CATALOG_FILE, assertOpen, entryIds, loadCatalog, saveCatalog } from './catalog.mjs';
import { CONFIG_FILE } from './config.mjs';
import { copyFile, ensureDir, exists, isMissing, readJson, remove, writeJson } from './fsx.mjs';
import { JOURNAL_FILE, appendEvent } from './journal.mjs';
import { NOTES_DIR, notePath } from './storage.mjs';

export const MANIFEST_FILE = 'MANIFEST.json';

/** Copies notebook.json, catalog.json, journal.log and every note into destDir, plus a MANIFEST.json. Resolves to { notes }. */
export async function backup(nb, destDir) {
  assertOpen(nb);
  const ids = entryIds(nb);
  await saveCatalog(nb);
  await ensureDir(path.join(destDir, NOTES_DIR));
  await copyFile(path.join(nb.dir, CONFIG_FILE), path.join(destDir, CONFIG_FILE));
  await copyFile(path.join(nb.dir, CATALOG_FILE), path.join(destDir, CATALOG_FILE));
  if (await exists(path.join(nb.dir, JOURNAL_FILE))) {
    await copyFile(path.join(nb.dir, JOURNAL_FILE), path.join(destDir, JOURNAL_FILE));
  }
  for (const id of ids) await copyFile(notePath(nb, id), path.join(destDir, NOTES_DIR, `${id}.json`));
  await writeJson(path.join(destDir, MANIFEST_FILE), { name: nb.config.name, notes: ids.length, ids });
  return { notes: ids.length };
}

/** Replaces the notebook's notes and catalog with those of a backup made by backup(). Resolves to { notes }. */
export async function restore(nb, srcDir) {
  assertOpen(nb);
  let manifest;
  try {
    manifest = await readJson(path.join(srcDir, MANIFEST_FILE));
  } catch (err) {
    if (isMissing(err)) throw new Error(`not a backup: ${srcDir}`);
    throw err;
  }
  const catalog = await loadCatalog(srcDir);
  for (const id of entryIds(nb)) {
    try {
      await remove(notePath(nb, id));
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  for (const id of manifest.ids) await copyFile(path.join(srcDir, NOTES_DIR, `${id}.json`), notePath(nb, id));
  nb.catalog = catalog;
  await saveCatalog(nb);
  await appendEvent(nb, 'restore', null);
  return { notes: manifest.ids.length };
}
