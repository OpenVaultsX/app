#!/usr/bin/env bash
# One JSON line out of a `forge test` log, for the audit record:
#   summarise-tests.sh <log> <profile> <seconds> [runs] [depth] [cut]
# Reads forge's closing line, "Ran N test suites in ...: A tests passed, B failed, C skipped (T total tests)"; a
# log without it (a build error, a cut run) gives passed/failed from the per-test lines instead.
# Used by the bounded deep campaign of contracts-audit.yml: `timeout` may cut it, and a cut `forge test --json`
# prints nothing, while the text log still has every finished test. The ci job reads `forge test --json` with jq.
set -euo pipefail

log=$1
profile=$2
seconds=${3:-0}
runs=${4:-}
depth=${5:-}
cut=${6:-false}

line=$(grep -E "^Ran [0-9]+ test suites? in" "$log" | tail -1 || true)
if [ -n "$line" ]; then
    passed=$(sed -E 's/.*: ([0-9]+) tests? passed.*/\1/' <<<"$line")
    failed=$(sed -E 's/.*, ([0-9]+) failed.*/\1/' <<<"$line")
    skipped=$(sed -E 's/.*, ([0-9]+) skipped.*/\1/' <<<"$line")
else
    passed=$(grep -c "^\[PASS\]" "$log" || true)
    failed=$(grep -c "^\[FAIL" "$log" || true)
    skipped=$(grep -c "^\[SKIP\]" "$log" || true)
fi

printf '{"profile":"%s","passed":%d,"failed":%d,"skipped":%d,"seconds":%d' "$profile" "$passed" "$failed" "$skipped" "$seconds"
[ -n "$runs" ] && printf ',"runs":%d,"depth":%d' "$runs" "$depth"
[ "$cut" = true ] && printf ',"cut":true'
printf ',"complete":%s}\n' "$([ -n "$line" ] && echo true || echo false)"
