#!/bin/bash
set -e
node -e "import('./range.mjs').then(({range}) => { const a = JSON.stringify(range(0)), b = JSON.stringify(range(5)); if (a !== '[]' || b !== '[0,1,2,3,4]') { console.error(a, b); process.exit(1) } })"
