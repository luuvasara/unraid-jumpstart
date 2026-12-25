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
timeout 300 node "$HERE/tests/daemon-test.js" || fail=1
# the build refuses test data
D=$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/data/test-data.json
trap 'rm -f "$D"' EXIT
echo '"TEST DATA"' >"$D"
if "$HERE/build.sh" >/dev/null 2>&1; then echo "FAIL the build took test data"; fail=1; else echo "ok   the build refuses test data"; fi
rm -f "$D"
if grep -q 'jumpstart stop' "$HERE/unraid-jumpstart.plg" && [ -s "$HERE/src/usr/local/emhttp/plugins/unraid-jumpstart/images/jumpstart.png" ]; then echo "ok   .plg stops the daemon, icon present"; else echo "FAIL .plg or icon"; fail=1; fi
[ $fail = 0 ] && echo "ALL PASSED" || echo "FAILED"
exit $fail
