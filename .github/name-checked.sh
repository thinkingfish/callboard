#!/bin/sh
# Names what this job checks in a notice, for Callboard's PR poll
# (src/core/ci.ts): on a pull_request run, the two parents of the merge
# checked out, the base first, as GitHub makes refs/pull/<n>/merge;
# otherwise the commit. Each job checks out the same commit, so each names it.
set -eu
if [ "$GITHUB_EVENT_NAME" = pull_request ]; then
  # A shallow clone keeps the merge's own object, and with it its parents.
  set -- $(git cat-file -p HEAD | sed -n 's/^parent //p')
  if [ $# -ne 2 ]; then
    echo "::error::HEAD is not a merge of two commits; a pull_request run checks out GitHub's merge of the PR"
    exit 1
  fi
  echo "::notice title=callboard check::head $2 merged with base $1"
else
  echo "::notice title=callboard check::commit $(git rev-parse HEAD)"
fi
