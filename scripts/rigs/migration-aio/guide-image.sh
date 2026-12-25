#!/usr/bin/env bash
# Can the all-in-one image the wiki names be pulled? Used by test-migration-aio.sh.
#   guide-image.sh ghcr.io/svenger87/tiedenwerk-aio:<tag>
# Exit 0: yes. Exit 3: `latest` has no release to come from yet. Exit 1: no.
#
# Only a stable release publishes `latest`, and 1.52.0 is the first one whose
# workflow does (AIO_IMAGE_TAGS in docker.yml). Until then a missing `latest`
# cannot be a failure: the rigs have to be green before that very release is
# tagged. It ends by itself: once 1.52.0 is in the registry, a missing
# `latest` fails. `next` has to answer, so an unreachable registry or a
# private package fails too.
set -uo pipefail
FIRST_WITH_LATEST=1.52.0
ref="${1:?usage: guide-image.sh <image:tag>}"
new=ghcr.io/svenger87/tiedenwerk-aio
published() { docker manifest inspect "$1" >/dev/null 2>&1; }

published "$ref" && { echo "$ref"; exit 0; }
# The same release is published under the old name too.
old="ghcr.io/svenger87/kinboard-aio:${ref##*:}"
if [ "${ref%:*}" = "$new" ] && published "$old"; then echo "$ref, checked as $old"; exit 0; fi
if [ "$ref" = "$new:latest" ] && published "$new:next" && ! published "$new:$FIRST_WITH_LATEST"; then
  echo "$ref does not exist yet: $FIRST_WITH_LATEST is the first release that publishes it"
  exit 3
fi
docker manifest inspect "$ref" 2>&1 | tail -1
exit 1
