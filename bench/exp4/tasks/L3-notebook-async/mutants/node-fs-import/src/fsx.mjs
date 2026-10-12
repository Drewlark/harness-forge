// File-system helpers used by the rest of the store. Every function returns a Promise.
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Reads a UTF-8 file. */
export async function readText(file) {
  return fs.readFile(file, 'utf8');
}

/** Writes a UTF-8 file atomically (temporary file, then rename). */
export async function writeText(file, text) {
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file);
}

/** Reads and parses a JSON file. A parse failure names the file. */
export async function readJson(file) {
  const text = await readText(file);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`invalid JSON in ${path.basename(file)}`);
  }
}

/** Writes a value as pretty-printed JSON with a trailing newline. */
export async function writeJson(file, value) {
  await writeText(file, JSON.stringify(value, null, 2) + '\n');
}

/** Creates a directory (and its parents) if it does not exist. */
export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

/** Lists the names in a directory, sorted. */
export async function listDir(dir) {
  const names = await fs.readdir(dir);
  return names.sort();
}

/** Whether a path exists. Never fails. */
export async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Deletes a file. */
export async function remove(file) {
  await fs.unlink(file);
}

/** Copies a file. */
export async function copyFile(from, to) {
  await fs.copyFile(from, to);
}

/** Appends one line (a newline is added). */
export async function appendLine(file, line) {
  await fs.appendFile(file, line + '\n');
}

/** Whether an error is "file not found". */
export function isMissing(err) {
  return Boolean(err) && err.code === 'ENOENT';
}
