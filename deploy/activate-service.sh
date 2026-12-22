#!/usr/bin/env bash
# Initial installation only. Run from the reviewed staging directory.
set -euo pipefail
[[ "$(id -u)" == 0 && "$#" == 1 && "$1" == --install ]] || { echo 'Run the staged script as root with --install.' >&2;exit 2; }
cd "$(dirname "$0")"
[[ -x opt/switchyard/node_modules/@embedded-postgres/linux-x64/native/bin/postgres ]] || { echo 'Run deploy/stage-service.sh before activation.' >&2;exit 1; }
[[ -d /run/systemd/system ]] || { echo 'A running systemd host is required.' >&2;exit 1; }
export PATH=/usr/local/bin:/usr/bin:/bin
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major===24&&minor>=12?0:1)' || { echo 'Install a supported Node 24 runtime on the system PATH.' >&2;exit 1; }
for target in /opt/switchyard /etc/switchyard /etc/systemd/system/switchyard.service /var/lib/switchyard;do
 [[ ! -e "$target" && ! -L "$target" ]] || { echo "Existing path $target. Use the documented upgrade procedure." >&2;exit 1; }
done
if id -u switchyard >/dev/null 2>&1;then
 [[ "$(id -u switchyard)" != 0 && "$(id -gn switchyard)" == switchyard ]] || { echo 'Check the dedicated switchyard account and group.' >&2;exit 1; }
else
 useradd --system --user-group --home-dir /var/lib/switchyard --no-create-home --shell /usr/sbin/nologin switchyard
fi
install -d -m 0755 /opt
cp -a --no-preserve=ownership opt/switchyard /opt/switchyard
install -d -m 0750 -g switchyard /etc/switchyard
install -m 0600 etc/switchyard/pilot.env /etc/switchyard/pilot.env
install -m 0644 etc/switchyard/{nginx.conf.example,pilot.env.example,proxy-private.inc} /etc/switchyard/
install -m 0644 etc/systemd/system/switchyard.service /etc/systemd/system/switchyard.service
install -d -m 0700 -o switchyard -g switchyard /var/lib/switchyard
systemctl daemon-reload
systemctl enable --now switchyard.service
for _ in $(seq 1 120); do
 if curl --noproxy '*' -fsS http://127.0.0.1:8080/ready 2>/dev/null | grep -q '"ready":true';then
  echo 'Switchyard is ready on loopback. Retrieve enrollment securely as the administrator.'
  exit 0
 fi
 sleep 1
done
echo 'Readiness failed. Review systemctl status switchyard and journalctl -u switchyard. Do not enable a reverse proxy yet.' >&2
exit 1
