#!/usr/bin/env bash
set -euo pipefail
umask 077
source tests/isolate.sh
nginx_bin="${NGINX_BIN:-nginx}"
command -v "$nginx_bin" >/dev/null || { echo 'Set NGINX_BIN to an installed Nginx with TLS support.' >&2;exit 1; }
root=$(mktemp -d /tmp/switchyard-tls-XXXXXX)
export STATE_DIR="$root/state" PG_PORT=55575 CONSOLE_PORT=18210 SIGNED_PORT=18211 LAB_PORT=18212 SINK_PORT=18213
export CONSOLE_ORIGIN=https://console.localhost:18443 SIGNED_ORIGIN=https://hooks.localhost:18443 LAB_ORIGIN=https://lab.localhost:18443
export TEST_QUOTAS=0 TEST_LOST_ACK=0
pilot="" proxy=""
finish(){
 if [[ -n "$proxy" ]];then kill -TERM "$proxy" 2>/dev/null||:; wait "$proxy"||:;fi
 if [[ -n "$pilot" ]];then kill -TERM "$pilot" 2>/dev/null||:; wait "$pilot"||:;fi
 if [[ ! -f "$STATE_DIR/postgres/postmaster.pid" ]];then rm -rf -- "$root";fi
}
trap finish EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$root/tls.key" -out "$root/tls.crt" \
 -subj '/CN=console.localhost' -addext 'subjectAltName=DNS:console.localhost,DNS:lab.localhost,DNS:hooks.localhost' 2>/dev/null
TEST_SPKI=$(openssl x509 -in "$root/tls.crt" -pubkey -noout|openssl pkey -pubin -outform DER|openssl dgst -sha256 -binary|openssl base64 -A)
export TEST_SPKI
sed 's/10\.23\.0\.0\/24/127.0.0.1\/32/g' deploy/proxy-private.inc >"$root/private.inc"
sed -E "s/10\\.23\\.0\\.20:443/127.0.0.1:18443/g; s/\\.corp\\.example\\.com/.localhost/g; s/hooks\\.example\\.com/hooks.localhost/g; s|/etc/switchyard/tls/[a-z]+\\.|$root/tls.|g; s|/etc/switchyard/proxy-private.inc|$root/private.inc|g; s/127\\.0\\.0\\.1:808([0-2])/127.0.0.1:1821\\1/g" \
 deploy/nginx.conf.example >"$root/hosts.conf"
cat >"$root/nginx.conf" <<EOF
pid $root/nginx.pid;
daemon off;
worker_processes 1;
error_log stderr error;
events { worker_connections 128; }
http {
  access_log off;
  client_body_temp_path $root/client;
  proxy_temp_path $root/proxy;
  fastcgi_temp_path $root/fastcgi;
  uwsgi_temp_path $root/uwsgi;
  scgi_temp_path $root/scgi;
  include $root/hosts.conf;
}
EOF
nginx_args=(-e stderr -p "$root" -c "$root/nginx.conf")
"$nginx_bin" "${nginx_args[@]}" -t
"$nginx_bin" "${nginx_args[@]}" &
proxy=$!
node scripts/start.mjs &
pilot=$!
tls(){
 curl -sS --noproxy '*' --cacert "$root/tls.crt" \
 --resolve 'console.localhost:18443:127.0.0.1' \
 --resolve 'lab.localhost:18443:127.0.0.1' \
 --resolve 'hooks.localhost:18443:127.0.0.1' "$@"
}
for _ in $(seq 1 200);do
 kill -0 "$pilot" && kill -0 "$proxy" || exit 1
 if tls -f "$CONSOLE_ORIGIN/ready" >/dev/null 2>&1;then break;fi
 sleep 0.25
done
test "$(tls "$CONSOLE_ORIGIN/ready")" = '{"ready":true}'
test "$(tls "$CONSOLE_ORIGIN/auth/config")" = '{"sso":false}'
for origin in "$SIGNED_ORIGIN" "$LAB_ORIGIN"; do
 test "$(tls -o /dev/null -w '%{http_code}' "$origin/auth/config")" = 404
done
test "$(tls -o /dev/null -w '%{http_code}' -X POST "$CONSOLE_ORIGIN/auth/login" -H 'Content-Type: application/json' -d '{}')" = 403
test "$(tls -o /dev/null -w '%{http_code}' "$CONSOLE_ORIGIN/auth/config" -H 'Host: lab.localhost:18443')" != 200
echo 'PASS TLS, proxy startup, API readiness, missing origin denial, private host separation'
node tests/browser.ts
