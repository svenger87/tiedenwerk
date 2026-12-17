#!/usr/bin/env bash
# release-notes.sh — print a version's section of CHANGELOG.md, the notes of
# its GitHub release (RFC-024 §6). Used by the `release` job in
# .github/workflows/docker.yml, and by hand:
#
#   gh release create vX.Y.Z --notes-file <(scripts/release-notes.sh vX.Y.Z)
#
# Which section:
#   vX.Y.Z        `## [X.Y.Z]`
#   vX.Y.Z-rc.N   `## [X.Y.Z-rc.N]` if there is one, else `## [Unreleased]`,
#                 where release candidates collect entries until the stable cut
#
# The section runs to the next `## [` heading, without its own heading, and
# with leading and trailing blank lines trimmed: the same extraction RELEASE.md
# has always used. Exits 1, printing nothing, when the section is missing or
# has no text, so a release never goes out with empty notes by accident.
#
# GitHub refuses a release body over 125 000 characters. A section longer than
# RELEASE_NOTES_MAX (default 120 000) is printed as headlines only: every
# `### ` heading and every entry's bold lead, `- **…**` (an entry without
# one stays whole), behind a link to the
# full changelog at the tag. v1.52.0-rc.7's [Unreleased] was 138 000 and the
# release job failed with "body is too long".
set -euo pipefail

tag="${1:?usage: release-notes.sh <tag> [CHANGELOG.md]}"
changelog="${2:-$(dirname "$0")/../CHANGELOG.md}"
version="${tag#v}"

section() {
  awk -v want="## [$1]" '
    index($0, want) == 1 { f = 1; next }
    /^## \[/ { f = 0 }
    f
  ' "$changelog" | sed -e '/./,$!d' | sed -e ':a' -e '/^\n*$/{$d;N;ba' -e '}'
}

notes="$(section "$version")"
if [ -z "$notes" ] && [[ "$version" == *-* ]]; then
  notes="$(section Unreleased)"
fi

if [ -z "$notes" ]; then
  echo "release-notes.sh: no entries for $tag in $changelog" >&2
  exit 1
fi
max="${RELEASE_NOTES_MAX:-120000}"
if [ "${#notes}" -gt "$max" ]; then
  repo="${REPO:-${GITHUB_REPOSITORY:-svenger87/tiedenwerk}}"
  link="The full notes are in [CHANGELOG.md](https://github.com/$repo/blob/$tag/CHANGELOG.md); this list has each entry's headline only."
  notes="$(printf '%s\n' "$notes" | awk '
    /^### / { print; next }
    /^$/ { print; next }
    /^- \*\*/ { if (match($0, /^- \*\*[^*]+\*\*/)) print substr($0, 1, RLENGTH); else print; next }
    /^- / { print; next }
  ' | cat -s)"
  room=$(( max - ${#link} - 4 ))
  if [ "${#notes}" -gt "$room" ]; then
    notes="$(printf '%s\n' "$notes" | head -c "$room" | sed '$d')"
  fi
  notes="$(printf '%s\n\n%s' "$link" "$notes")"
fi
printf '%s\n' "$notes"
