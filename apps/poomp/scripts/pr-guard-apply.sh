#!/usr/bin/env bash
# Applies the guard's verdict to one pull request. Used by both poomp workflows,
# always from a checkout of the DEFAULT branch (never from the pull request).
#
# It does four things, all through the GitHub API with the job's token:
#   1. lists the changed files (both names of a rename) and runs pr-guard.ts
#   2. keeps ONE comment up to date with the current list (so files added by a
#      later push show up, and the list shrinks when they are removed)
#   3. adds the label "needs-extra-review" when anything is flagged
#   4. sets the commit status "poomp/extra-review": failure while flagged files
#      have not been signed off, success otherwise. Make it a required check.
#
# Sign-off: a repository ADMIN adds the label "extra-review-done". A new push
# removes that label again. Anyone else adding it gets it removed.
#
# Needs: REPO, PR, HEAD_SHA, GH_TOKEN. Optional: EVENT_ACTION, EVENT_LABEL, SENDER.
# Nothing from the pull request is ever interpolated into a command: file names
# only travel through stdin and files.
set -euo pipefail

: "${REPO:?}" "${PR:?}" "${HEAD_SHA:?}" "${GH_TOKEN:?}"
case "$PR" in *[!0-9]*|'') echo "bad pull request number"; exit 1 ;; esac
case "$HEAD_SHA" in *[!0-9a-f]*|'') echo "bad sha"; exit 1 ;; esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="${RUNNER_TEMP:-$(mktemp -d)}"
report="$tmp/guard-report.md"
out="$tmp/guard-output.txt"
marker='<!-- poomp-guard -->'
: > "$out"

changed="$(gh api "repos/$REPO/pulls/$PR" --jq .changed_files)"
gh api "repos/$REPO/pulls/$PR/files" --paginate --jq '.[] | .filename, (.previous_filename // empty)' \
  | GUARD_CHANGED_FILES="$changed" GUARD_REPORT="$report" GITHUB_OUTPUT="$out" node "$here/pr-guard.ts"
flagged="$(grep -c '^flagged=true$' "$out" || true)"
forbidden="$(sed -n 's/^forbidden=//p' "$out" | tail -n 1)"

has_label() { gh api "repos/$REPO/issues/$PR/labels" --paginate --jq '.[].name' | grep -qx "$1"; }
drop_label() { gh api -X DELETE "repos/$REPO/issues/$PR/labels/$1" >/dev/null 2>&1 || true; }

# A new push invalidates an earlier sign-off.
if [ "${EVENT_ACTION:-}" = "synchronize" ]; then drop_label extra-review-done; fi
# Only an admin's sign-off counts.
if [ "${EVENT_ACTION:-}" = "labeled" ] && [ "${EVENT_LABEL:-}" = "extra-review-done" ]; then
  perm="$(gh api "repos/$REPO/collaborators/${SENDER:-}/permission" --jq .permission 2>/dev/null || echo none)"
  if [ "$perm" != "admin" ]; then
    echo "extra-review-done was added by someone who is not an admin: removing it"
    drop_label extra-review-done
  fi
fi

body="$tmp/guard-comment.md"
{
  echo "$marker"
  if [ "$flagged" != "0" ]; then
    echo "**This pull request touches paths that need extra review before anyone merges it.**"
    echo
    cat "$report"
    echo
    echo "The check \`poomp/extra-review\` stays red until a repository admin has read these files and added the label \`extra-review-done\`. A new push removes that label."
  else
    echo "poomp guard: no sensitive paths are touched by the current commits."
  fi
} > "$body"

existing="$(gh api "repos/$REPO/issues/$PR/comments" --paginate --jq "[.[] | select(.user.login == \"github-actions[bot]\" and (.body | startswith(\"$marker\")))][0].id // empty" | head -n 1)"
if [ -n "$existing" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$existing" -F "body=@$body" >/dev/null
elif [ "$flagged" != "0" ]; then
  gh api -X POST "repos/$REPO/issues/$PR/comments" -F "body=@$body" >/dev/null
fi

state=success
description="no sensitive paths touched"
if [ "$flagged" != "0" ]; then
  gh label create needs-extra-review --repo "$REPO" --color B60205 --description "touches programs, keys, deploy config, CI, dependencies or fund-moving code" 2>/dev/null || true
  gh api -X POST "repos/$REPO/issues/$PR/labels" -f "labels[]=needs-extra-review" >/dev/null
  if [ "${forbidden:-0}" != "0" ]; then
    state=failure; description="touches paths poomp may never change"
  elif has_label extra-review-done; then
    description="sensitive paths signed off by an admin"
  else
    state=failure; description="sensitive paths: an admin must review and add extra-review-done"
  fi
fi
gh api -X POST "repos/$REPO/statuses/$HEAD_SHA" -f "state=$state" -f "context=poomp/extra-review" -f "description=$description" >/dev/null
echo "poomp/extra-review: $state ($description)"
