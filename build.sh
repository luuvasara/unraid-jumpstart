#!/bin/bash
# build.sh [version] - build the package with the shared plugin kit (kit/). Workstation only, never on a server.
# Test data of the Timeline tab must never reach a package.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
if [ "${ALLOW_TEST_DATA:-no}" != yes ] && grep -rl 'TEST DATA' "$HERE/src"; then
  echo "FATAL: the files above hold test data"; exit 1
fi
exec "$HERE/kit/bin/build.sh" "$@"
