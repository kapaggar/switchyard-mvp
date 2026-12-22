#!/usr/bin/env bash
# Build a reviewable service tree without changing the host or using sudo.
set -euo pipefail
[[ $# == 1 && "$1" == /* && ! -e "$1" && ! -L "$1" ]] || { echo "Supply a new, absolute staging directory." >&2; exit 2; }
if [[ "$(id -u)" = 0 ]];then echo "Stage the service as an unprivileged user." >&2;exit 2;fi
dest="$1"
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { echo "Use Linux x64 for this service layout." >&2; exit 2; }
[[ -f public/app.js && -f node_modules/pg/package.json && -f server/schema.sql ]] || { echo "Install locked dependencies and build the console first." >&2;exit 2; }
node node_modules/@embedded-postgres/linux-x64/scripts/hydrate-symlinks.js
umask 022
mkdir -m 0755 "$dest"
app="$dest/opt/switchyard"
mkdir -p "$app" "$dest/etc/systemd/system" "$dest/etc/switchyard"
for item in server public contracts node_modules package-lock.json package.json;do cp -a "$item" "$app/";done
mkdir -p "$app/scripts"
for item in start.mjs pilot.ts init.ts migrate.ts send.ts snapshot.ts status.ts;do cp -p "scripts/$item" "$app/scripts/";done
# No state, secret files or application-generated data belong in the immutable code tree.
if [[ -n "$(find "$app" -type f \( -name private.json -o -name enrollment.json -o -name .env -o -name '*.swy' \) -print -quit)" ]];then
 echo 'Unexpected state in application tree. Do not install.' >&2;exit 1
fi
chmod -R a+rX,go-w "$app"
install -m 0644 deploy/switchyard.service "$dest/etc/systemd/system/switchyard.service"
install -m 0644 deploy/proxy-private.inc deploy/nginx.conf.example deploy/pilot.env.example "$dest/etc/switchyard/"
printf '%s\n' 'STATE_DIR=/var/lib/switchyard' 'MODEL_MODE=cpu' 'POLICY_REVISION=1' >"$dest/etc/switchyard/pilot.env"
chmod 0600 "$dest/etc/switchyard/pilot.env"
cp deploy/activate-service.sh "$dest/activate-service.sh"
chmod 0755 "$dest/activate-service.sh"
echo "Staged the systemd unit and application in $dest. No host services changed."
