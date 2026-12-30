#!/bin/sh
# Makes and checks out the merge a run asked for by Callboard
# (callboard ci run, a workflow_dispatch) is to test, and names it in a
# notice for Callboard to read (src/core/cirun.ts). The checkout is of the
# branch asked about; from the environment, which is how the workflow's
# inputs get here, come two commit IDs:
#   BASE   the commit to merge the branch into
#   AFTER  one commit to merge into BASE first, or empty
# The merge has the base as its first parent, as GitHub's own test merge
# does. AFTER goes in as a squash would, a commit on BASE alone, and the notice
# then names the tree that gives:
#   head <sha> merged with base <sha>
#   head <sha> merged with base <sha> after <sha> giving tree <sha>
#
# An input is only ever compared, or handed to git once it is a full commit
# ID on a branch of this repository: GitHub also serves commits of forks by
# their ID. It needs no credentials where the repository is public.
set -eu

fail() {
  echo "::error::$1"
  exit 1
}

# $1 the value, $2 what it is, as below. A bad value is not printed: it could be anything.
full_id() {
  case "$1" in
    *[!0-9a-f]*) fail "$2 is not a full commit ID" ;;
  esac
  case "${#1}" in
    40 | 64) ;;
    *) fail "$2 is not a full commit ID" ;;
  esac
}

# The value is the commit's own ID, and not a tag's or the start of a longer one, and a branch holds the commit.
on_a_branch() {
  commit=$(git rev-parse --verify --quiet "$1^{commit}") || commit=
  [ -z "$commit" ] || [ "$commit" = "$1" ] || fail "$2, $1, is not the full ID of a commit"
  if [ -z "$commit" ] || [ -z "$(git for-each-ref --count=1 --contains="$1" refs/remotes/origin/)" ]; then
    fail "$2, $1, is on no branch of this repository"
  fi
}

# Merges $2 into $1 and prints the tree; $3 says what conflicts with what.
merged_tree() {
  if out=$(git merge-tree --write-tree --name-only --no-messages "$1" "$2"); then
    printf '%s\n' "$out"
  else
    [ $? -eq 1 ] || fail "git could not merge: $3"
    fail "$3 ($(printf '%s\n' "$out" | sed 1d | paste -sd ' ' -))"
  fi
}

# All in one function, read whole before it runs: the checkout below replaces this file.
main() {
  base=${BASE:-}
  after=${AFTER:-}
  full_id "$base" 'the base asked for'
  [ -z "$after" ] || full_id "$after" 'the commit to merge first'

  if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
    git fetch --quiet --no-tags --unshallow origin '+refs/heads/*:refs/remotes/origin/*'
  else
    git fetch --quiet --no-tags origin '+refs/heads/*:refs/remotes/origin/*'
  fi
  on_a_branch "$base" 'the base asked for'
  [ -z "$after" ] || on_a_branch "$after" 'the commit to merge first'

  export GIT_AUTHOR_NAME=callboard GIT_AUTHOR_EMAIL=callboard@localhost GIT_COMMITTER_NAME=callboard GIT_COMMITTER_EMAIL=callboard@localhost
  head=$(git rev-parse --verify 'HEAD^{commit}')
  onto=$base
  said="head $head merged with base $base"
  with='the base'
  if [ -n "$after" ]; then
    tree=$(merged_tree "$base" "$after" 'the commit to merge first conflicts with the base') || { echo "$tree"; exit 1; }
    onto=$(git commit-tree "$tree" -p "$base" -m "Merge $after first")
    said="$said after $after giving tree $tree"
    with='the base and the commit merged first'
  fi
  tree=$(merged_tree "$onto" "$head" "this branch conflicts with $with") || { echo "$tree"; exit 1; }
  merge=$(git commit-tree "$tree" -p "$onto" -p "$head" -m "Merge $head into $onto")
  git checkout --quiet --detach "$merge"
  echo "::notice title=callboard check::$said"
}

main
exit
