#!/bin/bash
# shellcheck disable=SC2015
# The built package's tabs with Unraid's own stylesheets in headless Chrome, all four themes. OUT=<dir> keeps the shots.
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd); NAME=unraid-jumpstart
OUT=${OUT:-$HERE/tests/.work/render/shots}; mkdir -p "$OUT"
# shellcheck disable=SC1091
. "$HERE/kit/render/render-lib.sh"
PLUGIN_ROOT=$HERE "$HERE/kit/render/fetch-webgui.sh"
php "$HERE/tests/unit.php" >/dev/null && php "$HERE/tests/pages-test.php" >/dev/null || { echo "FAIL fixture"; exit 1; }
export JS_ROOT=$HERE/tests/.work/unit-root
W=$HERE/tests/.work/render-web; rm -rf "$W"; mkdir -p "$W"
fail=0; ok() { echo "ok   $*"; }; bad() { echo "FAIL $*"; fail=1; }
TABS="Containers=JumpStartContainers,Settings=JumpStartSettings,History=JumpStartHistory,Timeline=JumpStartTimeline,About=JumpStartAbout"
for theme in black white gray azure; do
  web=$W/web-$theme; stage_web "$web" || exit 1
  port=$(free_port); start_harness "$web" "$port" "$theme" "$TABS"
  for tab in 1 2 3 4 5; do
    shot "http://127.0.0.1:$port/?tab=$tab" "$OUT/$theme-$tab.png"
    [ -s "$OUT/$theme-$tab.png" ] || bad "no screenshot $theme tab $tab"
  done
  dom "http://127.0.0.1:$port/?tab=1" "$W/dom-$theme.html"
  grep -q 'Jump Start is' "$W/dom-$theme.html" && grep -q 'without a connection' "$W/dom-$theme.html" && grep -q 'General Public License' "$W/dom-$theme.html" && ok "$theme: status, history, About" || bad "$theme: content"
  if grep -m 5 -E "PHP (Warning|Fatal|Parse|Deprecated)" "$web.log"; then bad "$theme: PHP errors"; fi
done
[ $fail = 0 ] && echo "RENDER PASSED" || echo "RENDER FAILED"
exit $fail
