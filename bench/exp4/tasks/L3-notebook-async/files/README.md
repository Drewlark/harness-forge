# notebook-store

A small file-backed notes store. A notebook is a directory:

```
notebook.json    settings (name, maxTitle, defaultFormat)
catalog.json     next id and a summary of every note
notes/<id>.json  one file per note
journal.log      JSON lines, one per change
.lock            present while the notebook is open
```

```js
import { open, addNote, search, close } from 'notebook-store';

const nb = await open('./my-notes', { name: 'work' });
await addNote(nb, { title: 'Standup', body: 'Talk about the release', tags: ['work'] });
console.log(await search(nb, 'release'));
await close(nb);
```

The public API is `index.mjs`; everything in it returns a Promise. The modules under `src/` are internal.
`vendor/` holds third-party code synced from upstream. Run the tests with `node tests/run.mjs`.
