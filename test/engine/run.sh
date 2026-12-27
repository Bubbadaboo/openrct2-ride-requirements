#!/bin/bash
# Retest every tracked ride in a park with the real engine, then compare with the plugin.
# usage: run.sh <openrct2-cli> <park file> [ticks]
set -e
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
cli="$(realpath "$1")"; park="$(realpath "$2")"
python3 "$here/make_check_js.py" "$here/../../dist/ride-requirements.js" "$work/check.js"
export HOME="$work"
RR_JS_AFTER="$work/check.js" RR_RETEST=1 RR_TRACE="$work/trace.txt" RR_RATE="$work/rate.txt" \
    "$cli" simulate "$park" "${3:-24000}" > "$work/run.log" 2>&1
grep RRJSON "$work/run.log" | tail -1 > "$work/after.log"
python3 "$here/compare.py" "$work/after.log"
grep -o "Checked .*" "$work/run.log" | tail -1
echo "trace.txt (per piece) and rate.txt (per scoring step) are in $work"
