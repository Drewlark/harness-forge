#!/bin/sh
set -e
for f in test/*.test.mjs; do node "$f"; done
echo "all checks passed"
