import assert from 'node:assert/strict';
import { slugify } from '../slugify.mjs';
assert.equal(slugify('Hello World'), 'hello-world');
assert.equal(slugify('Rock & Roll'), 'rock-and-roll');
assert.equal(slugify(''), 'n-a');
