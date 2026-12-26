#!/usr/bin/env bash
# finish-release.sh — the last step of a version tag's release. Run by
# .github/workflows/desktop.yml once the desktop packages are attached.
#
#   scripts/finish-release.sh <tag> <release id>          ($REPO = owner/name)
#
#   - A stable release that publish-release.sh held back (a draft with the
#     marker below in its body) is published, and the marker removed.
#   - Any other draft is the owner's to finish, and stays one.
#   - Once the release is published, its latest.json must be downloadable,
#     and for a stable release also under releases/latest/, where installed
#     desktop apps look. If it isn't, this fails.
#
# Safe to run again: a published release is only checked.
set -euo pipefail

tag="${1:?usage: finish-release.sh <tag> <release id>}"
id="${2:?usage: finish-release.sh <tag> <release id>}"
repo="${REPO:?set REPO=owner/name}"
tries="${FINISH_TRIES:-12}"
interval="${FINISH_INTERVAL:-10}"
# The same line as in publish-release.sh (e2e/release-pipeline.spec.ts).
held_marker='<!-- Held back until the desktop packages are attached; the release workflow then publishes it. -->'

release="$(gh api "repos/$repo/releases/$id")"
if [ "$(jq -r .draft <<< "$release")" = true ]; then
  if ! jq -e --arg m "$held_marker" '(.body // "") | contains($m)' <<< "$release" > /dev/null; then
    echo "::notice::$tag stays a draft with the desktop packages attached; finish its notes and publish it by hand"
    exit 0
  fi
  if ! jq -e 'any(.assets[]; .name == "latest.json" and .state == "uploaded")' <<< "$release" > /dev/null; then
    echo "::error::$tag has no latest.json, so it stays a draft: published, it would break the update check of every installed desktop app"
    exit 1
  fi
  # "legacy": GitHub makes it the latest release only if it is the newest. Left
  # out, a release published late would take the latest link from a newer one.
  jq --arg m "$held_marker" '{draft: false, make_latest: "legacy", body: (.body | split($m) | join("") | sub("\\s+$"; "") + "\n")}' <<< "$release" |
    gh api -X PATCH "repos/$repo/releases/$id" --input - > /dev/null
  echo "published $tag"
fi

# served <url>: the version of the manifest there; empty when there is none.
served() {
  curl -fsSL -m 30 "$1" 2> /dev/null | jq -r '.version // empty' 2> /dev/null || true
}

# A release just published can take a moment to show up under its links.
check() {
  local url="$1" got="" i
  for ((i = 1; i <= tries; i++)); do
    got="$(served "$url")"
    if [ "$got" = "${tag#v}" ]; then
      echo "ok: $url serves $got"
      return 0
    fi
    [ "$i" = "$tries" ] || sleep "$interval"
  done
  if [ "${2:-}" = or-newer ] && [ -n "$got" ] && [ "$(printf '%s\n' "$got" "${tag#v}" | sort -V | tail -n 1)" = "$got" ]; then
    # A newer release is out already, e.g. when an older tag's run is repeated.
    echo "::warning::$url serves $got, not ${tag#v}"
    return 0
  fi
  echo "::error::$url serves ${got:-no update manifest}, expected ${tag#v}: installed desktop apps can't update from it"
  return 1
}

base="https://github.com/$repo/releases"
check "$base/download/$tag/latest.json"
[[ "$tag" == *-* ]] || check "$base/latest/download/latest.json" or-newer
