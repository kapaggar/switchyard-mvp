#!/usr/bin/env bash
# Assemble a private, offline pilot from a reviewed tree and a clean npm ci.
set -euo pipefail
umask 077
[[ $# == 1 && "$1" == /* && ! -e "$1" && ! -L "$1" ]] || { echo 'Supply a new absolute .tar.gz output path.' >&2; exit 2; }
[[ $(id -u) != 0 && $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { echo 'Run as an unprivileged Linux x64 user.' >&2; exit 2; }
file="$1"
cd "$(dirname "$0")/.."
sha256sum --check --quiet SHA256SUMS
node node_modules/@embedded-postgres/linux-x64/scripts/hydrate-symlinks.js
[[ -x node_modules/@embedded-postgres/linux-x64/native/bin/postgres ]]
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
app="$scratch/switchyard-mvp"
mkdir -p "$app/scripts" "$app/tests" "$app/contracts/design" "$app/docs" "$app/deploy" "$app/server" "$app/public"
# Use the reviewed manifest to exclude untracked files, local environments,
# private state, cloud bootstraps, service credentials and repository metadata.
while read -r hash path;do
  case "$path" in
    tests/adapter.ts|deploy/package-linux.sh) continue ;;
    public/*|server/*|docs/*|deploy/*|contracts/design/*|tests/*|tsconfig.json|package-lock.json|package.json|README.md|CODEX-HANDOVER.md|scripts/start.mjs|scripts/pilot.ts|scripts/status.ts|scripts/init.ts|scripts/migrate.ts|scripts/send.ts|scripts/evaluate.ts|scripts/snapshot.ts)
      [[ "$path" != /* && "$path" != *".."* && ! -L "$path" ]]
      mkdir -p "$app/$(dirname "$path")"
      cp -p -- "$path" "$app/$path"
      ;;
  esac
done < SHA256SUMS
cp -a node_modules "$app/"
cd "$app"
node --input-type=module <<'NODE'
import fs from 'node:fs'
const pkg = JSON.parse(fs.readFileSync('package.json','utf8'))
for(const key of ['build', 'start:apps', 'test:adapter']) delete pkg.scripts[key]
fs.writeFileSync('package.json',JSON.stringify(pkg,null,2)+'\n')
NODE
# The portable tree is self-contained. Do not follow links outside it.
while IFS= read -r -d '' link; do
  target="$(realpath -e "$link")"
  [[ "$target" == "$app/"* ]] || { echo 'Unexpected dependency link.' >&2; exit 1; }
done < <(find . -type l -print0)
if [[ -n "$(find . \( -name .git -o -name .state -o -name .env -o -name enrollment.json -o -name private.json -o -name '*.key' -o -name '*.swy' -o -name .npmrc \) -print -quit)" ]];then
 echo 'Unexpected state or credential file. Review the build directory.' >&2;exit 1
fi
find . -type f ! -path './node_modules/*' ! -path './SHA256SUMS' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
sha256sum -c --quiet SHA256SUMS
cd "$scratch"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -czf "$scratch/install.tar.gz" switchyard-mvp
( set -o noclobber; cat "$scratch/install.tar.gz" > "$file" )
sha256sum "$file"
