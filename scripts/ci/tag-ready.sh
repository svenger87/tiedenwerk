#!/usr/bin/env bash
# tag-ready.sh — may this version tag be published? For docker.yml's
# `tag-ready` job, which every job that writes an image tag waits for.
#
#   scripts/ci/tag-ready.sh <tag> <commit>          ($REPO = owner/name)
#
# Three conditions:
#   - the tag is a version: vX.Y.Z or vX.Y.Z-rc.N (`v*` starts the workflow);
#   - the commit is on origin/main, or on origin/hotfix/X.Y.Z when the tag is
#     vX.Y.Z (a patch cut from an older release, RELEASE.md);
#   - the CI workflow (ci.yml) passed for exactly that commit.
#
# A release candidate is tagged seconds after its version bump is pushed, so
# CI is normally still running, or not listed yet: then this waits, up to
# TAG_READY_TIMEOUT seconds (default 3600). A run that ended any other way
# than in success stops it at once, with what to do. GitHub not answering
# counts as "not known yet", never as passed.
#
# Needs a full clone (fetch-depth: 0) and `gh` with actions: read.
set -euo pipefail

tag="${1:?usage: tag-ready.sh <tag> <commit>}"
sha="${2:?usage: tag-ready.sh <tag> <commit>}"
repo="${REPO:?set REPO=owner/name}"
timeout="${TAG_READY_TIMEOUT:-3600}"
interval="${TAG_READY_INTERVAL:-30}"

if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]]; then
  echo "::error::this tag is not a version (vX.Y.Z or vX.Y.Z-rc.N). Nothing is published."
  exit 1
fi

on_branch() {
  git rev-parse --verify --quiet "refs/remotes/origin/$1" >/dev/null &&
    git merge-base --is-ancestor "$sha" "refs/remotes/origin/$1"
}

if on_branch main; then
  echo "$tag: ${sha:0:7} is on main"
elif on_branch "hotfix/${tag#v}"; then
  echo "$tag: ${sha:0:7} is on hotfix/${tag#v}"
else
  echo "::error::$tag is on ${sha:0:7}, which is neither on main nor on hotfix/${tag#v}. Nothing is published."
  exit 1
fi

deadline=$((SECONDS + timeout))
while :; do
  # Push runs only: a pull request's run tests its merge with main.
  runs="$(gh run list --repo "$repo" --workflow ci.yml --commit "$sha" --event push \
            --json status,conclusion,url)" || runs=""
  state="$(jq -r '
      if any(.[]; .conclusion == "success") then "passed"
      elif length == 0 then "no CI run yet"
      elif any(.[]; .status != "completed") then "CI is running"
      else "failed: CI ended as \(.[0].conclusion), \(.[0].url)" end' <<< "${runs:-[]}")"
  case "$state" in
    passed) echo "$tag: CI passed for ${sha:0:7}"; exit 0 ;;
    failed:*)
      echo "::error::$tag: ${state#failed: }. Nothing is published. Re-run CI for ${sha:0:7}; once it is green, re-run this workflow's failed jobs."
      exit 1 ;;
  esac
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::$tag: no CI result for ${sha:0:7} after ${timeout}s ($state). Nothing is published. Once CI is green for it, re-run this workflow's failed jobs."
    exit 1
  fi
  echo "$tag: $state for ${sha:0:7}; waiting"
  sleep "$interval"
done
