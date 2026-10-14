#!/bin/sh
set -e
node summarize.mjs
node -e "const a=require(\"./report.json\"),b=require(\"./expected-report.json\");require(\"assert\").deepStrictEqual(a,b)"
echo "all checks passed"
