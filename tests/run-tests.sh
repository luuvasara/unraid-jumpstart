#!/bin/bash
# Everything that runs without a server. Run in the test container (tools: php, shellcheck, node with jsdom).
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd); fail=0
mkdir -p "$HERE/tests/.work"
"$HERE/kit/bin/lint.sh" || fail=1
for t in unit pages-test; do
  php -d display_errors=stderr "$HERE/tests/$t.php" 2>"$HERE/tests/.work/$t.err" || fail=1
  if [ -s "$HERE/tests/.work/$t.err" ]; then echo "FAIL $t.php wrote to stderr:"; head -5 "$HERE/tests/.work/$t.err"; fail=1; fi
done
if node -e 'require("jsdom")' 2>/dev/null; then node "$HERE/tests/dom-test.js" || fail=1; else echo "SKIP dom-test.js: jsdom not installed here, run it in an image that has it"; fi
# the parts at the same time
timeout 400 node "$HERE/tests/daemon-test.js" replace >"$HERE/tests/.work/replace.txt" 2>&1 & REPLACE=$!
timeout 400 node "$HERE/tests/daemon-test.js" broken >"$HERE/tests/.work/broken.txt" 2>&1 & BROKEN=$!
timeout 400 node "$HERE/tests/daemon-test.js" late >"$HERE/tests/.work/late.txt" 2>&1 & LATE=$!
timeout 400 node "$HERE/tests/daemon-test.js" edge >"$HERE/tests/.work/edge.txt" 2>&1 & EDGE=$!
timeout 400 node "$HERE/tests/daemon-test.js" main || fail=1
wait "$EDGE" || fail=1
wait "$REPLACE" || fail=1
wait "$BROKEN" || fail=1
wait "$LATE" || fail=1
cat "$HERE/tests/.work/edge.txt" "$HERE/tests/.work/replace.txt" "$HERE/tests/.work/broken.txt" "$HERE/tests/.work/late.txt"
# the build refuses test data
D=$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/data/test-data.json
trap 'rm -f "$D"' EXIT
echo '"TEST DATA"' >"$D"
if "$HERE/build.sh" >/dev/null 2>&1; then echo "FAIL the build took test data"; fail=1; else echo "ok   the build refuses test data"; fi
rm -f "$D"
# the running version goes on until the new package is there
if php "$HERE/tests/plg-test.php"; then :; else fail=1; fi
if grep -q 'jumpstart stop' "$HERE/unraid-jumpstart.plg" && [ -s "$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/images/jumpstart.png" ]; then echo "ok   .plg stops the daemon, icon present"; else echo "FAIL .plg or icon"; fail=1; fi
[ $fail = 0 ] && echo "ALL PASSED" || echo "FAILED"
exit $fail
