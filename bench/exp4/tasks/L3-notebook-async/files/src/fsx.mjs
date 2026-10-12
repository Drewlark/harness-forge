// File-system helpers used by the rest of the store. Node-style callbacks: cb(err, value).
import fs from 'node:fs';
import path from 'node:path';

/** Reads a UTF-8 file. */
export function readText(file, cb) {
  fs.readFile(file, 'utf8', cb);
}

/** Writes a UTF-8 file atomically (temporary file, then rename). */
export function writeText(file, text, cb) {
  const tmp = file + '.tmp';
  fs.writeFile(tmp, text, (err) => {
    if (err) return cb(err);
    fs.rename(tmp, file, (err2) => cb(err2 || null));
  });
}

/** Reads and parses a JSON file. A parse failure names the file. */
export function readJson(file, cb) {
  readText(file, (err, text) => {
    if (err) return cb(err);
    let value;
    try {
      value = JSON.parse(text);
    } catch (e) {
      return cb(new Error(`invalid JSON in ${path.basename(file)}`));
    }
    cb(null, value);
  });
}

/** Writes a value as pretty-printed JSON with a trailing newline. */
export function writeJson(file, value, cb) {
  writeText(file, JSON.stringify(value, null, 2) + '\n', cb);
}

/** Creates a directory (and its parents) if it does not exist. */
export function ensureDir(dir, cb) {
  fs.mkdir(dir, { recursive: true }, (err) => cb(err || null));
}

/** Lists the names in a directory, sorted. */
export function listDir(dir, cb) {
  fs.readdir(dir, (err, names) => {
    if (err) return cb(err);
    cb(null, names.sort());
  });
}

/** Whether a path exists. Never fails. */
export function exists(file, cb) {
  fs.access(file, (err) => cb(null, !err));
}

/** Deletes a file. */
export function remove(file, cb) {
  fs.unlink(file, (err) => cb(err || null));
}

/** Copies a file. */
export function copyFile(from, to, cb) {
  fs.copyFile(from, to, (err) => cb(err || null));
}

/** Appends one line (a newline is added). */
export function appendLine(file, line, cb) {
  fs.appendFile(file, line + '\n', (err) => cb(err || null));
}

/** Whether an error is "file not found". */
export function isMissing(err) {
  return Boolean(err) && err.code === 'ENOENT';
}
