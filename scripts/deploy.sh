#!/usr/bin/env bash
# Roll out origin/main to this checkout and reload the installed plugin.
# Run it on the BB server's machine, where Slackoff is path-installed from this
# directory. From another machine:
#   bb terminal create --machine ck0 --cwd /home/bits/code/bb-slackoff --command "bash scripts/deploy.sh"
set -euo pipefail
cd "$(dirname "$0")/.."

before=$(git rev-parse HEAD)
git fetch --quiet origin main
git checkout --quiet main
git merge --quiet --ff-only origin/main
after=$(git rev-parse HEAD)

# Reinstall dependencies only when the lockfile changed.
if [ ! -d node_modules ] || ! git diff --quiet "$before" "$after" -- package-lock.json; then
  npm ci --no-audit --no-fund
fi

bb plugin build >/dev/null
bb plugin reload slackoff
echo "Deployed $(git log --oneline -1)"
bb slackoff status
