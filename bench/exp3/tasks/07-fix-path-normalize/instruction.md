`paths.mjs` has bugs. Please make `normalize`, `join` and `relative` follow this spec exactly. All paths are POSIX strings (`/` separator); nothing touches the file system or the current directory.

**`normalize(path)`**

- `.` segments are removed and a `..` segment removes the segment before it: `normalize('/a/b/../c/./d')` is `'/a/c/d'`.
- Runs of slashes count as one: `normalize('a//b///c')` is `'a/b/c'` and `normalize('//a')` is `'/a'`.
- A path starting with `/` is absolute and stays absolute. A `..` at the root of an absolute path is dropped: `normalize('/../a')` is `'/a'` and `normalize('/..')` is `'/'`.
- In a relative path, a `..` that has nothing before it to remove is kept, at the front: `normalize('../a/../../b')` is `'../../b'` and `normalize('a/../..')` is `'..'`.
- If the input ends with `/`, so does the output: `normalize('/a/b/')` is `'/a/b/'`, `normalize('a/b/../')` is `'a/'`. The root `'/'` stays `'/'`.
- A relative path that becomes empty is `'.'`: `normalize('')`, `normalize('.')`, `normalize('./.')` and `normalize('a/..')` are all `'.'`.

**`join(...parts)`** leaves out empty-string arguments, joins the others with `/` and normalizes the result. A later part that starts with `/` does not restart the path: `join('/a', '/b')` is `'/a/b'`, `join('a', '', 'b/')` is `'a/b/'`, `join('a', '../..', 'c')` is `'../c'`. With no non-empty arguments, `join()` and `join('', '')` are `'.'`.

**`relative(from, to)`** returns the relative path that leads from directory `from` to `to`. Both are normalized first and trailing slashes are ignored. Paths are compared segment by segment, never as plain strings: the result is one `..` for each segment of `from` after the common segments, followed by the rest of `to`. `relative('/a/b/c', '/a/d')` is `'../../d'`, `relative('/a/b', '/a/bc')` is `'../bc'`, `relative('/a', '/a/b/c')` is `'b/c'`. Equal paths give `'.'`. If one path is absolute and the other relative, throw a `TypeError`.

Run `node test.mjs` to check your work.
