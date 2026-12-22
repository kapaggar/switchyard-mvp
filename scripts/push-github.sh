#!/usr/bin/env bash
# Mirror Origin main to kapaggar/switchyard-mvp on GitHub. Requires GH_TOKEN or gh auth login.
set -euo pipefail
REPO="${GITHUB_REPO:-kapaggar/switchyard-mvp}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if ! command -v gh >/dev/null 2>&1; then
  echo "Install GitHub CLI (gh) first." >&2
  exit 1
fi
if ! gh auth status -h github.com >/dev/null 2>&1; then
  if [[ -z "${GH_TOKEN:-}" ]]; then
    echo "Run: gh auth login   OR   export GH_TOKEN=<fine-grained PAT with repo access>" >&2
    exit 1
  fi
  export GITHUB_TOKEN="$GH_TOKEN"
fi
if ! gh repo view "$REPO" >/dev/null 2>&1; then
  gh repo create "$REPO" --private --description "Switchyard webhook inspector (mirror from Origin)" --source=. --remote=github
else
  git remote remove github 2>/dev/null || true
  git remote add github "https://github.com/${REPO}.git"
fi
git push -u github main
git push github 'refs/heads/cursor/*' 2>/dev/null || true
echo "Pushed main to https://github.com/${REPO}"