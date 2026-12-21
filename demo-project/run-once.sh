#!/bin/sh
# usage: run-once.sh <outfile.xml>
npx vitest run --root demo-project --reporter=junit --outputFile="$1" >/dev/null 2>&1
