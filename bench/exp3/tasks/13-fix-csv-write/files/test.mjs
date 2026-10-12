import assert from 'node:assert/strict';
import { toCSV } from './csv.mjs';

assert.equal(toCSV([{ a: 1, b: 'x' }, { a: 2, b: 'y' }]), 'a,b\r\n1,x\r\n2,y\r\n');

assert.equal(toCSV([{ a: 'x,y', b: 'z' }]), 'a,b\r\n"x,y",z\r\n');
assert.equal(toCSV([{ a: 'cr\rhere' }]), 'a\r\n"cr\rhere"\r\n');

assert.equal(toCSV([{ a: null, b: undefined, c: 'x' }]), 'a,b,c\r\n,,x\r\n');
assert.equal(toCSV([{ a: 0, b: false }]), 'a,b\r\n0,false\r\n');

assert.equal(toCSV([{ a: 1, b: 'x' }], { eol: '\n' }), 'a,b\n1,x\n');

console.log('ok');
