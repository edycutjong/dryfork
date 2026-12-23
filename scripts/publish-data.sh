#!/bin/bash
# The `data` branch is one commit, replaced each time: nightly files must not grow the history.
# usage (in Actions): scripts/publish-data.sh fetch|push <folder>
set -euo pipefail
url="https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}"
if [ "$1" = fetch ]; then
  if git ls-remote --exit-code --heads "$url" data >/dev/null; then
    git clone -q --depth 1 --branch data "$url" "$2"
    rm -rf "$2/.git"
  else
    mkdir -p "$2"
  fi
else
  cd "$2"
  # vercel reads this file from the branch that was pushed: this one is data, not a site
  echo '{ "git": { "deploymentEnabled": false } }' > vercel.json
  git init -q -b data
  git add -A
  git -c user.name='dryfork data' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit -qm "data of $(date -u +'%Y-%m-%d %H:%M') UTC"
  git push -q --force "$url" data
fi
